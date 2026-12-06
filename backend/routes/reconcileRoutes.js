// backend/routes/reconcileRoutes.js
const express = require('express');
const { verifyToken, checkRole } = require('../middleware/auth');
const { isValidObjectId, sendSafeError } = require('../middleware/security');
const { logAuditAction } = require('../utils/auditLogger');
const Payment = require('../models/Payment');
const AuditLog = require('../models/AuditLog');
const { formatPaymentsForClient } = require('../utils/helpers');
const { invalidateCacheKeys } = require('../utils/cacheService');
const {
  parseBankStatementText,
  reconcilePaymentsAgainstStatement
} = require('../utils/bankReconciler');
const { extractStatementTextFromUpload } = require('../utils/statementFileParser');
const {
  getOrTrainPaymentModel,
  trainPaymentModelFromDb,
  summarizeModelForClient
} = require('../utils/paymentMlModel');
const { migrateLegacyUtrs } = require('../utils/utrMigrator');

const router = express.Router();

/**
 * GET ACTIVE ML PAYMENT VERIFICATION MODEL METRICS & FEATURE WEIGHTS
 */
router.get('/ml-status', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const model = await getOrTrainPaymentModel(Payment, AuditLog);
    res.json({ mlModel: summarizeModelForClient(model) });
  } catch (error) {
    return sendSafeError(res, error, 'Error loading ML payment verification model.');
  }
});

/**
 * RETRAIN ML PAYMENT VERIFICATION MODEL ON HISTORICAL PAYMENTS & DUPLICATE FLAGS
 */
router.post('/train', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const trainedModel = await trainPaymentModelFromDb(Payment, AuditLog);
    await logAuditAction({
      req,
      action: 'ML_PAYMENT_MODEL_TRAINED',
      targetType: 'MlModelState',
      targetId: req.user.userId,
      details: {
        version: trainedModel.version,
        accuracy: trainedModel.metrics?.accuracy,
        f1Score: trainedModel.metrics?.f1Score,
        trainSamples: trainedModel.metrics?.trainSamples,
        realDbSamples: trainedModel.metrics?.realDbSamples
      }
    });
    res.json({
      message: `ML verification model v${trainedModel.version} trained (${trainedModel.metrics?.accuracy}% accuracy on ${trainedModel.metrics?.trainSamples} samples).`,
      mlModel: summarizeModelForClient(trainedModel)
    });
  } catch (error) {
    return sendSafeError(res, error, 'Error training ML payment verification model.');
  }
});

/**
 * PREVIEW BANK STATEMENT RECONCILIATION
 * Accessible to both Owner and Warden portals.
 * Supports PDF, XLSX, XLS (HTML/XML), CSV, TSV, TXT uploads or pasted rows,
 * matches credits against pending student payments, and surfaces duplicate fraud alerts.
 */
router.post('/preview', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const { statementText, fileBase64, fileName, month } = req.body || {};
    if ((!statementText || !String(statementText).trim()) && !fileBase64) {
      return res.status(400).json({ message: 'Please upload a bank statement (.pdf, .xlsx, .xls, .csv, .txt) or paste statement rows.' });
    }

    let extracted;
    try {
      extracted = extractStatementTextFromUpload({ fileBase64, fileName, statementText });
    } catch (parseErr) {
      return res.status(400).json({ message: parseErr.message || 'Could not read uploaded statement file.' });
    }

    if (!extracted.text || extracted.text.trim().length < 5) {
      return res.status(400).json({
        message: extracted.format === 'pdf'
          ? 'No selectable text found inside this PDF (it may be a scanned/image PDF). Please download the digital PDF / Excel (.xlsx) / CSV from netbanking, or copy-paste rows below.'
          : 'Uploaded file appears empty or unsupported.'
      });
    }

    const parsed = parseBankStatementText(extracted.text);
    if (!parsed.transactions || parsed.transactions.length === 0) {
      return res.status(400).json({
        message: `Parsed ${extracted.format.toUpperCase()} file, but found no credit transactions. Ensure the statement contains Date, Description/UTR, and Credit Amount columns.`
      });
    }

    const query = {
      status: { $in: ['pending', 'pending_verification', 'overdue'] }
    };
    if (month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      query.month = month;
    }

    const pendingPayments = await Payment.find(query)
      .populate('student', 'name username roomNumber phone')
      .populate('room', 'roomNumber')
      .sort({ createdAt: -1 })
      .lean();

    const mlModel = await getOrTrainPaymentModel(Payment, AuditLog);
    const report = reconcilePaymentsAgainstStatement(pendingPayments, parsed.transactions, { mlModel });

    res.json({
      detectedFormat: extracted.format,
      headersDetected: parsed.headersDetected,
      mlModel: summarizeModelForClient(mlModel),
      ...report
    });
  } catch (error) {
    return sendSafeError(res, error, 'Error reconciling bank statement.');
  }
});

/**
 * CONFIRM & VERIFY MATCHED BANK TRANSACTIONS IN BATCH
 * Accessible to both Warden and Owner portals.
 * Blocks batch-verification of duplicate-flagged receipts unless explicitly reviewed individually.
 */
router.post('/confirm', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const { matches } = req.body || {};
    if (!Array.isArray(matches) || matches.length === 0) {
      return res.status(400).json({ message: 'Select at least one matched payment to verify.' });
    }

    const verifiedIds = [];
    const skipped = [];

    for (const item of matches.slice(0, 200)) {
      const { paymentId, matchedAmount, bankUtr, bankDate, bankNarration, matchType, mlScore, mlDecision } = item || {};
      if (!isValidObjectId(paymentId)) {
        skipped.push({ paymentId, reason: 'Invalid payment ID' });
        continue;
      }

      const payment = await Payment.findById(paymentId);
      if (!payment) {
        skipped.push({ paymentId, reason: 'Payment record not found' });
        continue;
      }
      if (payment.status === 'paid') {
        skipped.push({ paymentId, reason: 'Already marked paid' });
        continue;
      }
      if (payment.duplicateAlert?.isDuplicate) {
        skipped.push({ paymentId, reason: 'Blocked: flagged as duplicate receipt/UTR' });
        continue;
      }

      const totalDue = (Number(payment.amount) || 8500) + (Number(payment.penaltyAmount) || 0);
      const bankCredit = Number(matchedAmount) || Number(payment.onlineAmount) || totalDue;
      const recordedOnline = Math.max(Number(payment.onlineAmount) || 0, Math.min(totalDue, bankCredit));
      const recordedCash = Number(payment.cashAmount) || 0;
      const totalSettled = recordedOnline + recordedCash;

      let parsedBankDate = null;
      if (bankDate) {
        const d = new Date(bankDate);
        if (!isNaN(d.getTime())) parsedBankDate = d;
      }

      const isFullySettled = totalSettled >= totalDue;
      payment.onlineAmount = recordedOnline;
      payment.status = isFullySettled ? 'paid' : 'pending';
      if (isFullySettled) {
        payment.paidDate = parsedBankDate || new Date();
      }
      payment.bankReconciliation = {
        reconciled: true,
        matchType: String(matchType || 'exact_utr_amount').slice(0, 40),
        bankUtr: bankUtr ? String(bankUtr).slice(0, 80) : undefined,
        bankAmount: bankCredit,
        bankDate: parsedBankDate || undefined,
        bankNarration: bankNarration ? String(bankNarration).slice(0, 220) : undefined,
        verifiedAt: new Date(),
        verifiedBy: req.user.userId
      };
      if (mlScore !== undefined) {
        payment.mlVerification = {
          score: Number(mlScore),
          decision: String(mlDecision || 'AUTO_APPROVE').slice(0, 40),
          scoredAt: new Date()
        };
      }

      await payment.save();
      verifiedIds.push(String(payment._id));
    }

    if (verifiedIds.length > 0) {
      await logAuditAction({
        req,
        action: 'PAYMENT_BATCH_RECONCILED',
        targetType: 'Payment',
        targetId: verifiedIds[0],
        details: { verifiedCount: verifiedIds.length, skippedCount: skipped.length }
      });
      await invalidateCacheKeys('owner:dashboard', 'reports:payments', 'reports:revenue', 'ai:predictions');
    }

    const updatedPayments = await Payment.find({ _id: { $in: verifiedIds } })
      .populate('student', 'name roomNumber')
      .populate('room', 'roomNumber')
      .lean();

    res.json({
      message: `Verified ${verifiedIds.length} payment(s) via bank statement reconciliation.`,
      verifiedCount: verifiedIds.length,
      skipped,
      updatedPayments: formatPaymentsForClient(updatedPayments)
    });
  } catch (error) {
    return sendSafeError(res, error, 'Error confirming reconciled payments.');
  }
});

/**
 * OWNER-ONLY NON-DESTRUCTIVE LEGACY UTR -> 12-DIGIT UTR CONVERTER
 * Defaults to dryRun=true unless explicitly invoked with { dryRun: false }.
 */
router.post('/migrate-legacy-utrs', verifyToken, checkRole(['owner']), async (req, res) => {
  try {
    const dryRun = req.body?.dryRun !== false;
    const summary = await migrateLegacyUtrs(Payment, { dryRun });

    if (!dryRun && summary.modifiedCount > 0) {
      await logAuditAction({
        req,
        action: 'LEGACY_UTRS_MIGRATED',
        targetType: 'Payment',
        targetId: req.user.userId,
        details: {
          modifiedCount: summary.modifiedCount,
          candidatesFound: summary.candidatesFound
        }
      });
      await invalidateCacheKeys('owner:dashboard', 'reports:payments', 'reports:revenue');
    }

    res.json({
      message: dryRun
        ? `Dry run complete: ${summary.candidatesFound} payment record(s) have non-12-digit UTRs.`
        : `Migrated ${summary.modifiedCount} payment record(s) to 12-digit UTR numbers.`,
      ...summary
    });
  } catch (error) {
    return sendSafeError(res, error, 'Error migrating legacy UTR numbers.');
  }
});

module.exports = router;

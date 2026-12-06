// backend/utils/paymentMlModel.js
const MlModelState = require('../models/MlModelState');

const MODEL_KEY = 'payment_verification_logreg_v1';

const FEATURE_NAMES = [
  'utrExactMatch',       // 1.0 = exact 12-digit UTR/RRN match in bank statement, 0.65 = app Txn ID / partial hit, 0 = none
  'utrPlausibility',     // 0..1 = structural bank/UPI reference plausibility + digit entropy + PhonePe timestamp check
  'amountMatchScore',    // exp(-|bankAmount - expectedOnline| / max(expectedOnline, 1))
  'timeProximityScore',  // exp(-deltaHours / 24), 0.50 neutral when timestamp unavailable
  'nameOverlapScore',    // 0..1 token overlap between student / OCR sender and bank narration
  'ocrAgreementScore',   // 0..1 OCR Vision confidence & corroboration across submitted receipt(s)
  'splitCoverageScore',  // 0..1 coverage of single or Mess+Rent split UPI bank credits
  'duplicateRiskSignal'  // 1.0 if duplicate UTR / SHA-256 / dHash / double-claim collision detected, else 0.0
];

const SIGNAL_LABELS = {
  utrExactMatch: 'Bank UTR Match',
  utrPlausibility: 'UTR / PhonePe Format Validity',
  amountMatchScore: 'Amount Agreement',
  timeProximityScore: 'Timestamp Proximity',
  nameOverlapScore: 'Payer Name Match',
  ocrAgreementScore: 'OCR Receipt Verification',
  splitCoverageScore: 'Split Receipt Coverage',
  duplicateRiskSignal: 'Duplicate / Friend-Receipt Flag'
};

/**
 * Decode an exact IST timestamp from PhonePe / UPI T-prefixed Transaction IDs.
 * Example: T2612051007435004893394 -> 2026-12-05T10:07:43+05:30
 */
function decodeUpiTxnTimestamp(rawId) {
  if (!rawId || typeof rawId !== 'string') return null;
  const clean = rawId.trim().toUpperCase();
  const m = clean.match(/^T(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (!m) return null;

  const year = 2000 + Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const min = Number(m[5]);
  const sec = Number(m[6]);

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || min > 59 || sec > 59) {
    return null;
  }

  const isoIst = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}+05:30`;
  const parsed = new Date(isoIst);
  return isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Compute Shannon entropy & structural validity score (0..1) for a transaction / UTR string.
 */
function scoreUtrPlausibility(utrList) {
  const list = (utrList || []).map((u) => String(u || '').trim().toUpperCase()).filter(Boolean);
  if (list.length === 0) return 0;

  let best = 0;
  for (const token of list) {
    const clean = token.replace(/[^A-Z0-9]/g, '');
    if (clean.length < 6) continue;

    // Repeated characters
    if (/^(.)\1+$/.test(clean)) continue;

    const counts = new Map();
    for (const ch of clean) counts.set(ch, (counts.get(ch) || 0) + 1);
    let entropy = 0;
    for (const c of counts.values()) {
      const p = c / clean.length;
      entropy -= p * Math.log2(p);
    }
    const entropyNorm = Math.min(1, entropy / 3.2);

    let formatBonus = 0.45;
    if (/^\d{12}$/.test(clean)) {
      formatBonus = 0.98; // Standard 12-digit NPCI RRN / UPI UTR
    } else if (/^T\d{18,26}$/.test(clean) && decodeUpiTxnTimestamp(clean)) {
      formatBonus = 0.94; // PhonePe TYYMMDDHHMMSS... Transaction ID with valid date/time
    } else if (/^[A-Z]{4}\d{10,16}$/.test(clean) || /^\d{10,22}$/.test(clean)) {
      formatBonus = 0.90; // Bank IMPS/NEFT/RRN reference
    }

    const score = Math.min(1, 0.35 * entropyNorm + 0.65 * formatBonus);
    if (score > best) best = score;
  }
  return Number(best.toFixed(4));
}

/**
 * Calibrated realistic baseline training corpus modeling genuine UPI/PhonePe receipts,
 * Mess+Rent split submissions, manual-review probable hits, and common fraud patterns
 * (shared friend screenshots, fake sequential UTRs, wrong amount, multi-student claims).
 * Features order matches FEATURE_NAMES.
 */
function buildCalibratedBaselineDataset() {
  return [
    // Positive verified examples (y = 1)
    { x: [1.0, 0.98, 1.00, 1.00, 0.90, 0.95, 1.00, 0.0], y: 1 }, // Perfect UTR + OCR + amount + exact minute
    { x: [1.0, 0.96, 1.00, 0.92, 0.70, 0.92, 1.00, 0.0], y: 1 }, // PhonePe Mess+Rent split exact UTR + OCR
    { x: [1.0, 0.95, 1.00, 0.85, 0.00, 0.90, 1.00, 0.0], y: 1 }, // UPI/DR with masked/merchant narration, exact UTR
    { x: [1.0, 0.92, 0.99, 0.50, 0.50, 0.00, 1.00, 0.0], y: 1 }, // Exact UTR + exact amount without OCR
    { x: [1.0, 0.90, 1.00, 0.95, 0.30, 0.85, 0.50, 0.0], y: 1 }, // Single leg match of a split payment
    { x: [1.0, 0.94, 0.98, 0.75, 0.80, 0.88, 1.00, 0.0], y: 1 }, // PhonePe Txn ID + OCR UTR cross-verified
    { x: [1.0, 0.88, 1.00, 0.60, 0.40, 0.75, 1.00, 0.0], y: 1 }, // IMPS ref match within same day
    { x: [0.65, 0.92, 1.00, 0.96, 0.85, 0.94, 1.00, 0.0], y: 1 }, // Strong PhonePe T-ID + name + minute + OCR amount
    { x: [0.0, 0.88, 1.00, 0.95, 0.95, 0.92, 1.00, 0.0], y: 1 }, // Strong probable match (name + timestamp + OCR + amount)
    { x: [1.0, 0.95, 0.99, 0.40, 0.00, 0.85, 1.00, 0.0], y: 1 }, // NEFT settled next day (+24h) exact UTR
    { x: [1.0, 0.97, 1.00, 0.98, 0.60, 0.89, 1.00, 0.0], y: 1 }, // Same-hour transfer with bank UTR
    { x: [1.0, 0.85, 1.00, 0.50, 0.00, 0.50, 1.00, 0.0], y: 1 }, // Exact bank UTR + amount baseline

    // Negative / Reject / Fraud / Manual-Escalation examples (y = 0)
    { x: [1.0, 0.95, 1.00, 0.90, 0.50, 0.90, 1.00, 1.0], y: 0 }, // Shared friend receipt / duplicate UTR collision!
    { x: [0.0, 0.90, 1.00, 0.80, 0.40, 0.85, 1.00, 1.0], y: 0 }, // Duplicate perceptual dHash screenshot from peer
    { x: [1.0, 0.94, 0.42, 0.90, 0.80, 0.85, 0.50, 0.0], y: 0 }, // UTR hits bank row, but amount short by half!
    { x: [1.0, 0.90, 0.60, 0.80, 0.60, 0.60, 0.50, 0.0], y: 0 }, // Significant amount mismatch
    { x: [0.0, 0.25, 0.00, 0.50, 0.00, 0.00, 0.00, 0.0], y: 0 }, // Fake sequential/non-matching UTR & no bank hit
    { x: [0.0, 0.70, 0.00, 0.20, 0.00, 0.30, 0.00, 0.0], y: 0 }, // Unmatched submission not in bank statement
    { x: [0.0, 0.85, 1.00, 0.15, 0.00, 0.00, 0.50, 0.0], y: 0 }, // Coincidental amount match with wrong UTR & old date
    { x: [0.0, 0.40, 1.00, 0.50, 0.00, 0.20, 0.50, 0.0], y: 0 }, // Non-matching weak UTR without student name
    { x: [0.65, 0.88, 0.35, 0.50, 0.20, 0.40, 0.50, 0.0], y: 0 }, // Partial token hit but huge amount discrepancy
    { x: [0.0, 0.10, 0.00, 0.10, 0.00, 0.00, 0.00, 1.0], y: 0 }, // Junk + duplicate
    { x: [1.0, 0.92, 0.75, 0.70, 0.30, 0.30, 0.50, 1.0], y: 0 }, // Second student claiming already-claimed bank credit
    { x: [0.0, 0.75, 0.50, 0.25, 0.00, 0.50, 0.50, 0.0], y: 0 }  // Missing UTR in bank + low amount agreement
  ];
}

/**
 * Convert raw DB historical Payment records (and rejection AuditLogs) into labeled feature vectors.
 */
async function extractHistoricalTrainingSamples(PaymentModel, AuditLogModel) {
  const [historicalPayments, rejectedLogs] = await Promise.all([
    PaymentModel.find({
      $or: [
        { status: 'paid' },
        { 'duplicateAlert.isDuplicate': true },
        { 'bankReconciliation.reconciled': true }
      ]
    })
      .select('amount onlineAmount cashAmount penaltyAmount status transactionId messTransactionId rentTransactionId normalizedUtrs paymentDateTime submittedAt paidDate ocrDetails duplicateAlert bankReconciliation')
      .limit(500)
      .lean(),
    AuditLogModel
      ? AuditLogModel.find({ action: { $in: ['PAYMENT_REJECTED', 'DUPLICATE_RECEIPT_FLAGGED'] } })
          .select('action details createdAt')
          .limit(200)
          .lean()
      : Promise.resolve([])
  ]);

  const samples = [];

  for (const p of historicalPayments) {
    const utrs = [
      ...(p.normalizedUtrs || []),
      p.messTransactionId,
      p.rentTransactionId,
      p.transactionId,
      p.ocrDetails?.utr,
      p.ocrDetails?.appTransactionId
    ].filter(Boolean);

    const expectedOnline = Number(p.onlineAmount) || ((Number(p.amount) || 8500) + (Number(p.penaltyAmount) || 0));
    const bankAmount = p.bankReconciliation?.bankAmount || expectedOnline;
    const isReconciled = Boolean(p.bankReconciliation?.reconciled);
    const isDup = Boolean(p.duplicateAlert?.isDuplicate);
    const hasOcr = Boolean(p.ocrDetails?.utr || p.ocrDetails?.appTransactionId || p.ocrDetails?.confidenceScore > 0);
    const ocrConf = hasOcr ? Math.min(1, Math.max(0.4, (Number(p.ocrDetails?.confidenceScore) || 75) / 100)) : 0.45;

    let timeProx = 0.55;
    if (p.paymentDateTime && (p.bankReconciliation?.bankDate || p.paidDate)) {
      const refDate = new Date(p.bankReconciliation?.bankDate || p.paidDate).getTime();
      const subDate = new Date(p.paymentDateTime).getTime();
      const deltaH = Math.abs(refDate - subDate) / 3600000;
      timeProx = Math.exp(-Math.min(deltaH, 168) / 24);
    }

    const amtRatioScore = expectedOnline > 0
      ? Math.exp(-Math.abs(bankAmount - expectedOnline) / Math.max(expectedOnline, 1))
      : 0.5;

    if (isDup) {
      samples.push({
        x: [
          isReconciled ? 1.0 : 0.0,
          scoreUtrPlausibility(utrs),
          amtRatioScore,
          timeProx,
          0.3,
          ocrConf,
          0.5,
          1.0
        ],
        y: 0
      });
    } else if (p.status === 'paid' && (utrs.length > 0 || isReconciled)) {
      const matchType = p.bankReconciliation?.matchType;
      const utrMatchFeat = matchType === 'exact_utr_amount' || isReconciled ? 1.0 : (utrs.length > 0 ? 0.85 : 0.4);
      samples.push({
        x: [
          utrMatchFeat,
          Math.max(0.65, scoreUtrPlausibility(utrs)),
          amtRatioScore,
          timeProx,
          isReconciled ? 0.65 : 0.5,
          ocrConf,
          1.0,
          0.0
        ],
        y: 1
      });
    }
  }

  for (const log of rejectedLogs) {
    if (log.action === 'PAYMENT_REJECTED') {
      samples.push({
        x: [0.0, 0.4, 0.25, 0.3, 0.0, 0.2, 0.25, 0.0],
        y: 0
      });
    }
  }

  return samples;
}

function sigmoid(z) {
  if (z > 35) return 1 - 1e-15;
  if (z < -35) return 1e-15;
  return 1 / (1 + Math.exp(-z));
}

/**
 * Pure-Node L2-regularized Logistic Regression trainer using standardized features.
 */
function fitLogisticRegression(dataset, { epochs = 900, learningRate = 0.25, l2Lambda = 0.02 } = {}) {
  const dim = FEATURE_NAMES.length;
  const n = dataset.length;
  if (n === 0) {
    throw new Error('Cannot train ML model with empty dataset.');
  }

  const means = new Array(dim).fill(0);
  const stds = new Array(dim).fill(0);

  for (const row of dataset) {
    for (let j = 0; j < dim; j++) means[j] += row.x[j];
  }
  for (let j = 0; j < dim; j++) means[j] /= n;

  for (const row of dataset) {
    for (let j = 0; j < dim; j++) {
      const d = row.x[j] - means[j];
      stds[j] += d * d;
    }
  }
  for (let j = 0; j < dim; j++) {
    stds[j] = Math.sqrt(stds[j] / n) || 1;
  }

  const normalized = dataset.map((row) => ({
    x: row.x.map((val, j) => (val - means[j]) / stds[j]),
    y: row.y
  }));

  const weights = new Array(dim).fill(0);
  let bias = 0;
  let finalLoss = 0;

  for (let epoch = 0; epoch < epochs; epoch++) {
    const gradW = new Array(dim).fill(0);
    let gradB = 0;
    let loss = 0;

    for (const row of normalized) {
      let z = bias;
      for (let j = 0; j < dim; j++) z += weights[j] * row.x[j];
      const pred = sigmoid(z);
      const err = pred - row.y;

      loss += -(row.y * Math.log(pred + 1e-12) + (1 - row.y) * Math.log(1 - pred + 1e-12));
      gradB += err;
      for (let j = 0; j < dim; j++) {
        gradW[j] += err * row.x[j];
      }
    }

    for (let j = 0; j < dim; j++) {
      loss += 0.5 * l2Lambda * weights[j] * weights[j];
      weights[j] -= learningRate * (gradW[j] / n + (l2Lambda / n) * weights[j]);
    }
    bias -= learningRate * (gradB / n);
    finalLoss = loss / n;
  }

  // Evaluate metrics on dataset
  let tp = 0;
  let tn = 0;
  let fp = 0;
  let fn = 0;
  for (const row of normalized) {
    let z = bias;
    for (let j = 0; j < dim; j++) z += weights[j] * row.x[j];
    const predLabel = sigmoid(z) >= 0.5 ? 1 : 0;
    if (predLabel === 1 && row.y === 1) tp++;
    else if (predLabel === 0 && row.y === 0) tn++;
    else if (predLabel === 1 && row.y === 0) fp++;
    else fn++;
  }

  const accuracy = (tp + tn) / n;
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1Score = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  return {
    weights: weights.map((w) => Number(w.toFixed(6))),
    bias: Number(bias.toFixed(6)),
    featureMeans: means.map((m) => Number(m.toFixed(6))),
    featureStds: stds.map((s) => Number(s.toFixed(6))),
    metrics: {
      accuracy: Number((accuracy * 100).toFixed(1)),
      precision: Number((precision * 100).toFixed(1)),
      recall: Number((recall * 100).toFixed(1)),
      f1Score: Number((f1Score * 100).toFixed(1)),
      trainSamples: n,
      positiveSamples: dataset.filter((d) => d.y === 1).length,
      negativeSamples: dataset.filter((d) => d.y === 0).length,
      finalLoss: Number(finalLoss.toFixed(4))
    }
  };
}

let cachedModel = null;

/**
 * Train model from MongoDB Payments + AuditLogs combined with calibrated PhonePe/UPI baselines,
 * persist to MlModelState collection, and update in-memory cache.
 */
async function trainPaymentModelFromDb(PaymentModel, AuditLogModel) {
  const baseline = buildCalibratedBaselineDataset();
  let realSamples = [];
  if (PaymentModel) {
    try {
      realSamples = await extractHistoricalTrainingSamples(PaymentModel, AuditLogModel);
    } catch (err) {
      console.error('ML historical sample extraction fallback:', err.message);
    }
  }

  const combined = [...baseline, ...realSamples];
  const fitted = fitLogisticRegression(combined);
  fitted.metrics.realDbSamples = realSamples.length;

  let version = 1;
  try {
    const prev = await MlModelState.findOne({ modelKey: MODEL_KEY }).lean();
    version = prev ? (prev.version || 1) + 1 : 1;
    await MlModelState.findOneAndUpdate(
      { modelKey: MODEL_KEY },
      {
        modelKey: MODEL_KEY,
        version,
        algorithm: 'l2_logistic_regression',
        featureNames: FEATURE_NAMES,
        weights: fitted.weights,
        bias: fitted.bias,
        featureMeans: fitted.featureMeans,
        featureStds: fitted.featureStds,
        metrics: fitted.metrics,
        trainedAt: new Date()
      },
      { upsert: true, new: true }
    );
  } catch (err) {
    console.error('ML model DB persistence skipped:', err.message);
  }

  cachedModel = {
    modelKey: MODEL_KEY,
    version,
    algorithm: 'l2_logistic_regression',
    featureNames: FEATURE_NAMES,
    ...fitted,
    trainedAt: new Date().toISOString()
  };

  return cachedModel;
}

/**
 * Load persisted trained model from MongoDB (or train baseline immediately on first use).
 */
async function getOrTrainPaymentModel(PaymentModel, AuditLogModel) {
  if (cachedModel) return cachedModel;

  try {
    const existing = await MlModelState.findOne({ modelKey: MODEL_KEY }).lean();
    if (existing && Array.isArray(existing.weights) && existing.weights.length === FEATURE_NAMES.length) {
      cachedModel = existing;
      return cachedModel;
    }
  } catch (_) {
    // Fall back to baseline training in unit-test or offline mode
  }

  return trainPaymentModelFromDb(PaymentModel, AuditLogModel);
}

/**
 * Train deterministic offline baseline synchronously (for pure unit tests without DB).
 */
function getBaselineModelSync() {
  if (cachedModel) return cachedModel;
  const baseline = buildCalibratedBaselineDataset();
  const fitted = fitLogisticRegression(baseline);
  fitted.metrics.realDbSamples = 0;
  cachedModel = {
    modelKey: MODEL_KEY,
    version: 1,
    algorithm: 'l2_logistic_regression',
    featureNames: FEATURE_NAMES,
    ...fitted,
    trainedAt: new Date().toISOString()
  };
  return cachedModel;
}

/**
 * Score a payment reconciliation candidate using the trained ML Logistic Regression model.
 * Returns { mlScore (0..100), probability (0..1), decision, featureVector, topSignals }.
 */
function scorePaymentWithMl(model, featureValues) {
  const activeModel = model || getBaselineModelSync();
  const dim = FEATURE_NAMES.length;
  let z = activeModel.bias || 0;
  const contributions = [];

  for (let j = 0; j < dim; j++) {
    const raw = Number(featureValues[j]) || 0;
    const mean = activeModel.featureMeans?.[j] ?? 0;
    const std = activeModel.featureStds?.[j] || 1;
    const weight = activeModel.weights?.[j] ?? 0;
    const contrib = weight * ((raw - mean) / std);
    z += contrib;
    contributions.push({
      feature: FEATURE_NAMES[j],
      label: SIGNAL_LABELS[FEATURE_NAMES[j]],
      value: Number(raw.toFixed(3)),
      impact: Number(contrib.toFixed(3))
    });
  }

  const prob = sigmoid(z);
  const mlScore = Number((prob * 100).toFixed(1));
  const isDuplicateFlag = Number(featureValues[7]) >= 0.5;

  let decision = 'MANUAL_REVIEW';
  if (isDuplicateFlag || mlScore < 35) {
    decision = 'HIGH_RISK_FLAG';
  } else if (mlScore >= 82 && Number(featureValues[2]) >= 0.92) {
    decision = 'AUTO_APPROVE';
  }

  const topSignals = contributions
    .slice()
    .sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact))
    .slice(0, 3)
    .map((c) => ({
      feature: c.feature,
      label: c.label,
      direction: c.impact >= 0 ? 'positive' : 'risk',
      impact: c.impact
    }));

  return {
    mlScore,
    probability: Number(prob.toFixed(4)),
    decision,
    mlDecision: decision,
    topSignals
  };
}

function summarizeModelForClient(model) {
  if (!model) return null;
  const featureImportances = FEATURE_NAMES.map((name, idx) => ({
    feature: name,
    label: SIGNAL_LABELS[name],
    weight: Number((model.weights?.[idx] ?? 0).toFixed(3))
  })).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));

  return {
    modelKey: model.modelKey || MODEL_KEY,
    version: model.version || 1,
    algorithm: 'L2 Logistic Regression',
    trainedAt: model.trainedAt,
    metrics: model.metrics || {},
    featureImportances
  };
}

module.exports = {
  MODEL_KEY,
  FEATURE_NAMES,
  decodeUpiTxnTimestamp,
  scoreUtrPlausibility,
  buildCalibratedBaselineDataset,
  fitLogisticRegression,
  trainPaymentModelFromDb,
  getOrTrainPaymentModel,
  getBaselineModelSync,
  scorePaymentWithMl,
  summarizeModelForClient
};

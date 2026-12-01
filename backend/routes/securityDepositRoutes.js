// backend/routes/securityDepositRoutes.js
const express = require('express');
const { verifyToken, checkRole } = require('../middleware/auth');
const { isValidObjectId, validateObjectIdParam, sendSafeError } = require('../middleware/security');
const { logAuditAction } = require('../utils/auditLogger');
const { invalidateCacheKeys } = require('../utils/cacheService');
const User = require('../models/User');
const SecurityDeposit = require('../models/SecurityDeposit');

const router = express.Router();

const ALLOWED_REFUND_MODES = new Set(['UPI', 'Bank Transfer', 'Cash', 'Other']);
const ALLOWED_STATUS_FILTERS = new Set(['pending_clearance', 'refunded', 'all']);

const sanitizeBankDetails = (raw) => {
  if (!raw || typeof raw !== 'object') return {};
  return {
    upiId: typeof raw.upiId === 'string' ? raw.upiId.trim().slice(0, 80) : '',
    accountNumber: typeof raw.accountNumber === 'string' ? raw.accountNumber.trim().slice(0, 40) : '',
    ifscCode: typeof raw.ifscCode === 'string' ? raw.ifscCode.trim().toUpperCase().slice(0, 20) : '',
    accountHolderName: typeof raw.accountHolderName === 'string' ? raw.accountHolderName.trim().slice(0, 80) : ''
  };
};

/**
 * GET ALL SECURITY DEPOSIT CLEARANCES (WARDEN & OWNER)
 */
router.get('/', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const { status } = req.query;
    const filter = {};
    if (status && ALLOWED_STATUS_FILTERS.has(status) && status !== 'all') {
      filter.refundStatus = status;
    }

    const deposits = await SecurityDeposit.find(filter)
      .populate('student', 'name username phone email aadharNumber roomNumber')
      .populate('refundDetails.refundedBy', 'name role')
      .sort({ vacatedAt: -1 });

    const allRecords = await SecurityDeposit.find();
    const pendingRecords = allRecords.filter(d => d.refundStatus === 'pending_clearance');
    const refundedRecords = allRecords.filter(d => d.refundStatus === 'refunded');

    const totalPendingRefundAmount = pendingRecords.reduce((sum, d) => sum + (d.netRefundAmount || d.originalDepositAmount || 0), 0);
    const totalRefundedAmount = refundedRecords.reduce((sum, d) => sum + (d.netRefundAmount || 0), 0);
    const totalDeductionsAmount = refundedRecords.reduce((sum, d) => sum + (d.deductionAmount || 0), 0);

    res.json({
      deposits,
      stats: {
        totalDeposits: allRecords.length,
        pendingCount: pendingRecords.length,
        refundedCount: refundedRecords.length,
        totalPendingRefundAmount,
        totalRefundedAmount,
        totalDeductionsAmount
      }
    });
  } catch (error) {
    return sendSafeError(res, error, 'Error loading security deposits.');
  }
});

/**
 * INITIATE STUDENT CHECKOUT & MOVE TO SECURITY DEPOSIT LIST (WARDEN / OWNER)
 */
router.post('/checkout-student', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const { studentId, leaveReason, originalDepositAmount, deductionAmount, deductionReason, bankDetails } = req.body;

    if (!isValidObjectId(studentId)) {
      return res.status(400).json({ message: 'Valid Student ID is required.' });
    }

    const student = await User.findOne({ _id: studentId, role: 'student' });
    if (!student) {
      return res.status(404).json({ message: 'Student not found.' });
    }

    if (student.status === 'archived') {
      return res.status(400).json({ message: 'Student is already archived.' });
    }

    const depositAmt = originalDepositAmount !== undefined ? Number(originalDepositAmount) : 5000;
    if (!Number.isFinite(depositAmt) || depositAmt < 0 || depositAmt > 100000) {
      return res.status(400).json({ message: 'Invalid original deposit amount.' });
    }

    const deductAmt = deductionAmount !== undefined ? Number(deductionAmount) : 0;
    if (!Number.isFinite(deductAmt) || deductAmt < 0 || deductAmt > depositAmt) {
      return res.status(400).json({ message: 'Deduction amount must be between 0 and original deposit amount.' });
    }

    const cleanReason = typeof leaveReason === 'string' && leaveReason.trim()
      ? leaveReason.trim().slice(0, 300)
      : 'Checkout & Hostel Exit';

    const wardenId = req.user.userId;
    const { depositRecord } = await student.leaveHostel(
      cleanReason,
      wardenId,
      depositAmt,
      sanitizeBankDetails(bankDetails)
    );

    if (deductionAmount !== undefined) {
      depositRecord.deductionAmount = deductAmt;
      depositRecord.deductionReason = typeof deductionReason === 'string' ? deductionReason.trim().slice(0, 300) : '';
      depositRecord.netRefundAmount = Math.max(0, depositRecord.originalDepositAmount - deductAmt);
      await depositRecord.save();
    }

    await logAuditAction({
      req,
      action: 'SECURITY_DEPOSIT_CHECKOUT',
      targetType: 'SecurityDeposit',
      targetId: depositRecord._id,
      details: { studentId: student._id, username: student.username, depositAmt, deductAmt }
    });

    await invalidateCacheKeys('owner:dashboard', 'rooms:all', 'reports:students:', `auth:user:${student._id}`);
    const safeStudent = student.toObject();
    delete safeStudent.password;

    res.json({
      message: `Student ${student.name} has vacated their room and passed to the Security Deposit Exchange list.`,
      depositRecord,
      student: safeStudent
    });
  } catch (error) {
    return sendSafeError(res, error, 'Error initiating student checkout.');
  }
});

/**
 * STUDENT SELF-SERVICE CHECKOUT REQUEST
 */
router.post('/student-request', verifyToken, checkRole(['student']), async (req, res) => {
  try {
    const { leaveReason, bankDetails } = req.body;

    const student = await User.findById(req.user.userId);
    if (!student) {
      return res.status(404).json({ message: 'Student account not found.' });
    }

    if (student.status === 'pending_security_refund') {
      return res.status(400).json({
        message: 'You have already submitted a hostel exit request. Your security deposit clearance is currently pending with the warden.'
      });
    }

    const cleanReason = typeof leaveReason === 'string' && leaveReason.trim()
      ? leaveReason.trim().slice(0, 300)
      : 'Student Requested Hostel Exit';

    const { depositRecord } = await student.leaveHostel(
      cleanReason,
      null,
      5000,
      sanitizeBankDetails(bankDetails)
    );

    res.json({
      message: 'Your hostel exit request has been submitted. Your room has been vacated and your security deposit refund is pending with the warden.',
      depositRecord
    });
  } catch (error) {
    return sendSafeError(res, error, 'Error submitting checkout request.');
  }
});

/**
 * PROCESS & PASS SECURITY DEPOSIT REFUND (WARDEN / OWNER)
 */
router.put('/:id/refund', verifyToken, checkRole(['warden', 'owner']), validateObjectIdParam('id'), async (req, res) => {
  try {
    const { deductionAmount, deductionReason, refundMode, transactionId, notes, roomKeyReturned, roomInspectionPassed } = req.body;

    if (!refundMode || !ALLOWED_REFUND_MODES.has(refundMode)) {
      return res.status(400).json({ message: 'Valid refund payment mode (UPI, Bank Transfer, Cash, or Other) is required.' });
    }

    if (['UPI', 'Bank Transfer'].includes(refundMode) && (typeof transactionId !== 'string' || !transactionId.trim())) {
      return res.status(400).json({ message: 'Transaction Reference / UTR ID is required for online refunds.' });
    }

    const deposit = await SecurityDeposit.findById(req.params.id);
    if (!deposit) {
      return res.status(404).json({ message: 'Security deposit record not found.' });
    }

    if (deposit.refundStatus === 'refunded') {
      return res.status(400).json({ message: 'This security deposit has already been refunded and cleared.' });
    }

    const deductions = Number(deductionAmount) || 0;
    if (!Number.isFinite(deductions) || deductions < 0 || deductions > deposit.originalDepositAmount) {
      return res.status(400).json({ message: 'Deduction amount must be between 0 and original deposit amount.' });
    }

    deposit.deductionAmount = deductions;
    deposit.deductionReason = typeof deductionReason === 'string' && deductionReason.trim()
      ? deductionReason.trim().slice(0, 300)
      : (deductions > 0 ? 'Room repair / maintenance deductions' : 'No deductions');
    deposit.netRefundAmount = Math.max(0, deposit.originalDepositAmount - deductions);

    if (roomKeyReturned !== undefined) deposit.checklist.roomKeyReturned = Boolean(roomKeyReturned);
    if (roomInspectionPassed !== undefined) deposit.checklist.roomInspectionPassed = Boolean(roomInspectionPassed);

    deposit.refundStatus = 'refunded';
    deposit.refundDetails = {
      refundMode,
      transactionId: typeof transactionId === 'string' && transactionId.trim() ? transactionId.trim().slice(0, 80) : 'CASH_SETTLED',
      refundedAt: new Date(),
      refundedBy: req.user.userId,
      refundedByName: req.user.name || 'Warden',
      notes: typeof notes === 'string' && notes.trim() ? notes.trim().slice(0, 300) : 'Security deposit refunded back upon hostel exit'
    };

    await deposit.save();

    if (deposit.student) {
      await User.findByIdAndUpdate(deposit.student, {
        status: 'archived',
        isActive: false
      });
    }

    await logAuditAction({
      req,
      action: 'SECURITY_DEPOSIT_REFUNDED',
      targetType: 'SecurityDeposit',
      targetId: deposit._id,
      details: { netRefundAmount: deposit.netRefundAmount, refundMode, deductions }
    });

    if (deposit.student) {
      await invalidateCacheKeys(`auth:user:${deposit.student}`);
    }
    await invalidateCacheKeys('owner:dashboard', 'rooms:all', 'reports:students:');
    res.json({
      message: `Security deposit of ₹${deposit.netRefundAmount} successfully refunded via ${refundMode}. Clearance complete!`,
      deposit
    });
  } catch (error) {
    return sendSafeError(res, error, 'Error processing security deposit refund.');
  }
});

/**
 * STUDENT GET MY SECURITY DEPOSIT STATUS
 */
router.get('/my-status', verifyToken, checkRole(['student']), async (req, res) => {
  try {
    const deposit = await SecurityDeposit.findOne({ student: req.user.userId }).sort({ createdAt: -1 });
    res.json({ deposit });
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching security deposit status.');
  }
});

module.exports = router;

// backend/routes/wardenExtendedRoutes.js
const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();

const passwordChangeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many password change attempts. Please try again later.' }
});
const User = require('../models/User');
const Payment = require('../models/Payment');
const Complaint = require('../models/Complaint');
const { verifyToken, checkRole } = require('../middleware/auth');
const {
  isValidObjectId,
  validateObjectIdParam,
  validateImageDataUri,
  sendSafeError
} = require('../middleware/security');
const { logAuditAction } = require('../utils/auditLogger');
const { getOrSetCache, invalidateCacheKeys } = require('../utils/cacheService');
const {
  generateSecurePassword,
  generatePaymentReport,
  generateStudentRoster,
  generateComplaintReport
} = require('../utils/helpers');

// 1. STUDENT ARCHIVAL SYSTEM

router.post('/warden/archive-student/:id', verifyToken, checkRole(['warden', 'owner']), validateObjectIdParam('id'), async (req, res) => {
  try {
    const { reason } = req.body;
    const student = await User.findOne({ _id: req.params.id, role: 'student' });

    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (student.status === 'archived') return res.status(400).json({ message: 'Already archived' });

    const pendingPayments = await Payment.countDocuments({ student: student._id, status: 'pending' });
    if (pendingPayments > 0) {
      return res.status(400).json({ message: `Cannot archive: Student has ${pendingPayments} pending payments.` });
    }

    const openComplaints = await Complaint.countDocuments({
      student: student._id,
      status: { $in: ['open', 'in-progress', 'in_progress'] }
    });
    if (openComplaints > 0) {
      return res.status(400).json({ message: `Cannot archive: Student has ${openComplaints} open complaints.` });
    }

    const wardenId = req.user.userId;
    const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 300) : 'Checkout';
    await student.archiveStudent(cleanReason, wardenId);

    await logAuditAction({
      req,
      action: 'STUDENT_ARCHIVED',
      targetType: 'User',
      targetId: student._id,
      details: { username: student.username, reason: cleanReason }
    });

    await invalidateCacheKeys('owner:dashboard', 'rooms:all', 'reports:', `auth:user:${student._id}`);
    const safeStudent = student.toObject();
    delete safeStudent.password;
    res.json({ message: 'Student archived successfully', student: safeStudent });
  } catch (error) {
    return sendSafeError(res, error, 'Error archiving student.');
  }
});

router.put('/warden/reactivate-student/:id', verifyToken, checkRole(['warden', 'owner']), validateObjectIdParam('id'), async (req, res) => {
  try {
    const student = await User.findOne({ _id: req.params.id, role: 'student' });

    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (student.status !== 'archived') return res.status(400).json({ message: 'Student is not archived' });

    await student.reactivateStudent();

    await logAuditAction({
      req,
      action: 'STUDENT_REACTIVATED',
      targetType: 'User',
      targetId: student._id,
      details: { username: student.username }
    });

    await invalidateCacheKeys('owner:dashboard', 'rooms:all', 'reports:', `auth:user:${student._id}`);
    const safeStudent = student.toObject();
    delete safeStudent.password;
    res.json({ message: 'Student reactivated successfully', student: safeStudent });
  } catch (error) {
    return sendSafeError(res, error, 'Error reactivating student.');
  }
});

// 2. PASSWORD MANAGEMENT SYSTEM

router.put('/warden/reset-password/:id', verifyToken, checkRole(['warden', 'owner']), validateObjectIdParam('id'), async (req, res) => {
  try {
    const student = await User.findOne({ _id: req.params.id, role: 'student' });
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const newPassword = generateSecurePassword();
    student.password = newPassword;
    await student.save();

    await logAuditAction({
      req,
      action: 'STUDENT_PASSWORD_RESET',
      targetType: 'User',
      targetId: student._id,
      details: { username: student.username }
    });

    res.json({
      message: 'Password reset successfully',
      credentials: { username: student.username, newPassword }
    });
  } catch (error) {
    return sendSafeError(res, error, 'Error resetting password.');
  }
});

router.post('/warden/bulk-reset-passwords', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const { studentIds } = req.body;
    if (!studentIds || !Array.isArray(studentIds) || studentIds.length === 0 || studentIds.length > 200) {
      return res.status(400).json({ message: 'Please provide between 1 and 200 valid studentIds.' });
    }

    const validIds = studentIds.filter(isValidObjectId);
    if (validIds.length !== studentIds.length) {
      return res.status(400).json({ message: 'One or more studentIds are invalid.' });
    }

    const students = await User.find({ _id: { $in: validIds }, role: 'student' });
    const results = [];

    for (const student of students) {
      const newPassword = generateSecurePassword();
      student.password = newPassword;
      await student.save();
      results.push({ username: student.username, name: student.name, newPassword });
    }

    await logAuditAction({
      req,
      action: 'BULK_PASSWORD_RESET',
      targetType: 'User',
      details: { count: results.length }
    });

    res.json({ message: 'Passwords reset successfully', credentials: results });
  } catch (error) {
    return sendSafeError(res, error, 'Error performing bulk password reset.');
  }
});

router.put('/student/change-password', passwordChangeLimiter, verifyToken, checkRole(['student']), async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      return res.status(400).json({ message: 'Current and new passwords are required.' });
    }

    const student = await User.findById(req.user.userId);
    if (!student) return res.status(404).json({ message: 'User not found' });

    const isMatch = await student.comparePassword(currentPassword);
    if (!isMatch) return res.status(400).json({ message: 'Current password is incorrect' });

    if (newPassword.length < 8) {
      return res.status(400).json({ message: 'New password must be at least 8 characters' });
    }

    student.password = newPassword;
    await student.save();

    await logAuditAction({
      req,
      action: 'STUDENT_PASSWORD_CHANGED',
      targetType: 'User',
      targetId: student._id
    });

    res.json({ message: 'Password changed successfully' });
  } catch (error) {
    return sendSafeError(res, error, 'Error changing password.');
  }
});

// 3. ADVANCED REPORTING & ANALYTICS

router.get('/warden/report/payments', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const payload = await getOrSetCache('reports:payments', 45, async () => {
      const payments = await Payment.find().populate('student', 'name email _id');
      const reportData = generatePaymentReport(payments);

      const totalAmount = payments.filter(p => p.status === 'paid').reduce((sum, p) => sum + p.amount, 0);
      const pendingAmount = payments.filter(p => p.status === 'pending').reduce((sum, p) => sum + p.amount, 0);

      return {
        data: reportData,
        stats: { totalCollected: totalAmount, totalPending: pendingAmount }
      };
    });

    res.json(payload);
  } catch (error) {
    return sendSafeError(res, error, 'Error generating payment report.');
  }
});

router.get('/warden/report/students', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const allowedStatuses = new Set(['active', 'pending_security_refund', 'archived', 'all']);
    const status = allowedStatuses.has(req.query.status) ? req.query.status : 'active';
    const payload = await getOrSetCache(`reports:students:${status}`, 45, async () => {
      const query = { role: 'student' };
      if (status !== 'all') {
        query.status = status;
      }

      const students = await User.find(query).select('-password');
      const reportData = generateStudentRoster(students);
      return { data: reportData, stats: { total: students.length } };
    });

    res.json(payload);
  } catch (error) {
    return sendSafeError(res, error, 'Error generating student report.');
  }
});

router.get('/warden/report/complaints', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const payload = await getOrSetCache('reports:complaints', 45, async () => {
      const complaints = await Complaint.find().populate('student', 'name roomNumber');
      const reportData = generateComplaintReport(complaints);

      const stats = {
        total: complaints.length,
        open: complaints.filter(c => c.status === 'open').length,
        inProgress: complaints.filter(c => ['in-progress', 'in_progress'].includes(c.status)).length,
        resolved: complaints.filter(c => c.status === 'resolved').length
      };

      return { data: reportData, stats };
    });

    res.json(payload);
  } catch (error) {
    return sendSafeError(res, error, 'Error generating complaint report.');
  }
});

router.get('/warden/report/revenue', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const payload = await getOrSetCache('reports:revenue', 45, async () => {
      const payments = await Payment.find({ status: 'paid' });

      const monthlyRevenue = payments.reduce((acc, curr) => {
        const key = curr.month;
        acc[key] = (acc[key] || 0) + curr.amount;
        return acc;
      }, {});

      const totalRevenue = Object.values(monthlyRevenue).reduce((sum, val) => sum + val, 0);

      return {
        data: monthlyRevenue,
        stats: { totalRevenue }
      };
    });

    res.json(payload);
  } catch (error) {
    return sendSafeError(res, error, 'Error generating revenue report.');
  }
});

/**
 * PRIVATE PAYMENT PROOF DOWNLOAD ENDPOINT
 * Enforces authentication + strict IDOR ownership check (Warden, Owner, or owning Student only)
 * Only serves binary image bytes validated by MIME/magic-bytes (never reflects arbitrary URLs into HTML).
 */
router.get('/payment/:id/screenshot', verifyToken, validateObjectIdParam('id'), async (req, res) => {
  try {
    const payment = await Payment.findById(req.params.id);
    if (!payment) return res.status(404).json({ message: 'Payment not found.' });

    const isAdmin = req.user.role === 'warden' || req.user.role === 'owner';
    const isOwnerStudent = req.user.role === 'student' && payment.student && payment.student.toString() === req.user.userId;

    if (!isAdmin && !isOwnerStudent) {
      await logAuditAction({
        req,
        action: 'SCREENSHOT_IDOR_BLOCKED',
        targetType: 'Payment',
        targetId: payment._id,
        status: 'blocked'
      });
      return res.status(403).json({ message: 'Unauthorized access to payment proof.' });
    }

    const { type } = req.query;
    let targetScreenshot = null;

    if (type === 'mess') {
      targetScreenshot = payment.messScreenshotUrl || null;
    } else if (type === 'rent') {
      targetScreenshot = payment.rentScreenshotUrl || null;
    } else if (!type) {
      targetScreenshot = payment.messScreenshotUrl || payment.rentScreenshotUrl || payment.screenshotUrl || null;
    } else {
      return res.status(400).json({ message: 'Invalid proof type requested.' });
    }

    if (!targetScreenshot) {
      return res.status(404).json({ message: 'No screenshot available for this payment.' });
    }

    const validation = validateImageDataUri(targetScreenshot);
    if (!validation.valid) {
      return res.status(400).json({ message: 'Stored proof format is invalid or unsupported.' });
    }

    res.setHeader('Content-Type', validation.mime);
    res.setHeader('Content-Length', validation.buffer.length);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Content-Disposition', 'inline; filename="payment-proof"');
    return res.end(validation.buffer);
  } catch (error) {
    return sendSafeError(res, error, 'Error loading screenshot.');
  }
});

module.exports = router;

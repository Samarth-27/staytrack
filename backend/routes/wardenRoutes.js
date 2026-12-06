// backend/routes/wardenRoutes.js
const express = require('express');
const { verifyToken, checkRole } = require('../middleware/auth');
const { isValidObjectId, validateObjectIdParam, sendSafeError } = require('../middleware/security');
const { logAuditAction } = require('../utils/auditLogger');
const User = require('../models/User');
const Room = require('../models/Room');
const Payment = require('../models/Payment');
const Complaint = require('../models/Complaint');
const { generateMissingPayments } = require('../utils/paymentGenerator');
const { formatPaymentsForClient, buildLiveRoomsSnapshot } = require('../utils/helpers');
const { getOrSetCache, invalidateCacheKeys } = require('../utils/cacheService');

const router = express.Router();

const ALLOWED_COMPLAINT_STATUSES = new Set(['open', 'in-progress', 'resolved']);

/**
 * GET ALL STUDENTS
 */
router.get('/students', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const students = await User.find({ role: 'student' }).select('-password').sort({ createdAt: -1 });
    res.json(students);
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching students.');
  }
});

/**
 * GET SINGLE STUDENT FULL DOSSIER
 */
router.get('/student/:id', verifyToken, checkRole(['warden', 'owner']), validateObjectIdParam('id'), async (req, res) => {
  try {
    const student = await User.findOne({ _id: req.params.id, role: 'student' }).select('-password');
    if (!student) {
      return res.status(404).json({ message: 'Student not found' });
    }

    let room = null;
    if (student.roomNumber) {
      room = await Room.findOne({ roomNumber: student.roomNumber }).populate('students', 'name phone email username');
    }

    const payments = await Payment.find({ student: student._id }).sort({ createdAt: -1 }).limit(12).lean();
    const complaints = await Complaint.find({ student: student._id }).sort({ createdAt: -1 }).limit(5);

    res.json({
      student,
      room,
      payments: formatPaymentsForClient(payments),
      complaints
    });
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching student dossier.');
  }
});

/**
 * UPDATE STUDENT DETAILS
 */
router.put('/student/:id', verifyToken, checkRole(['warden']), validateObjectIdParam('id'), async (req, res) => {
  try {
    const { name } = req.body;
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
      return res.status(400).json({ message: 'Valid student name (1-80 chars) is required.' });
    }

    const student = await User.findOneAndUpdate(
      { _id: req.params.id, role: 'student' },
      { name: name.trim() },
      { new: true }
    ).select('-password');

    if (!student) return res.status(404).json({ message: 'Student not found' });

    await logAuditAction({
      req,
      action: 'STUDENT_UPDATED',
      targetType: 'User',
      targetId: student._id,
      details: { name: student.name }
    });

    await invalidateCacheKeys('rooms:all', 'reports:students:');
    res.json(student);
  } catch (error) {
    return sendSafeError(res, error, 'Error updating student.');
  }
});

/**
 * ASSIGN STUDENT TO ROOM
 */
router.post('/assign-room', verifyToken, checkRole(['warden']), async (req, res) => {
  try {
    const { studentId, roomNumber } = req.body;

    if (!isValidObjectId(studentId)) {
      return res.status(400).json({ message: 'Valid studentId is required.' });
    }

    const parsedRoom = Number(roomNumber);
    if (!Number.isInteger(parsedRoom) || parsedRoom < 100 || parsedRoom > 999) {
      return res.status(400).json({ message: 'Valid roomNumber is required.' });
    }

    const student = await User.findOne({ _id: studentId, role: 'student' });
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const oldRoomNumber = student.roomNumber;

    let room = await Room.findOne({ roomNumber: parsedRoom });
    if (!room) {
      room = new Room({ roomNumber: parsedRoom });
    }

    const occupants = await User.countDocuments({ roomNumber: parsedRoom, status: { $ne: 'archived' } });
    if (occupants >= room.capacity) {
      return res.status(400).json({ message: 'Room is full' });
    }

    room.status = occupants + 1 >= room.capacity ? 'occupied' : 'vacant';
    await room.save();

    await User.findByIdAndUpdate(studentId, { roomNumber: parsedRoom });

    if (oldRoomNumber && oldRoomNumber !== parsedRoom) {
      const oldRoom = await Room.findOne({ roomNumber: oldRoomNumber });
      if (oldRoom) {
        const oldOccupants = await User.countDocuments({ roomNumber: oldRoomNumber, status: { $ne: 'archived' } });
        oldRoom.status = oldOccupants >= oldRoom.capacity ? 'occupied' : 'vacant';
        await oldRoom.save();
      }
    }

    await logAuditAction({
      req,
      action: 'ROOM_ASSIGNED',
      targetType: 'User',
      targetId: student._id,
      details: { oldRoomNumber, newRoomNumber: parsedRoom }
    });

    await invalidateCacheKeys('owner:dashboard', 'rooms:all', 'reports:students:');
    res.json({ message: 'Student assigned to room', room });
  } catch (error) {
    return sendSafeError(res, error, 'Error assigning room.');
  }
});

/**
 * GET ALL ROOMS
 */
router.get('/rooms', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const roomsWithOccupants = await getOrSetCache('rooms:all', 60, async () => {
      const [rooms, students] = await Promise.all([
        Room.find().sort({ roomNumber: 1 }).lean(),
        User.find({ role: 'student', status: { $ne: 'archived' } }).select('-password').lean()
      ]);

      return buildLiveRoomsSnapshot(rooms, students).rooms;
    });

    res.json(roomsWithOccupants);
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching rooms.');
  }
});

/**
 * GET ALL COMPLAINTS
 */
router.get('/complaints', verifyToken, checkRole(['warden']), async (req, res) => {
  try {
    const complaints = await Complaint.find()
      .populate('student', 'name roomNumber')
      .populate('room', 'roomNumber')
      .sort({ createdAt: -1 });
    res.json(complaints);
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching complaints.');
  }
});

/**
 * UPDATE COMPLAINT STATUS
 */
router.put('/complaint/:id', verifyToken, checkRole(['warden']), validateObjectIdParam('id'), async (req, res) => {
  try {
    const { status, wardenResponse } = req.body;
    if (!ALLOWED_COMPLAINT_STATUSES.has(status)) {
      return res.status(400).json({ message: 'Invalid complaint status.' });
    }

    const cleanResponse = typeof wardenResponse === 'string' ? wardenResponse.trim().slice(0, 1000) : '';
    const complaint = await Complaint.findByIdAndUpdate(
      req.params.id,
      { status, wardenResponse: cleanResponse, resolvedAt: status === 'resolved' ? Date.now() : null },
      { new: true }
    );
    if (!complaint) return res.status(404).json({ message: 'Complaint not found' });

    await logAuditAction({
      req,
      action: 'COMPLAINT_UPDATED',
      targetType: 'Complaint',
      targetId: complaint._id,
      details: { status }
    });

    await invalidateCacheKeys('owner:dashboard', 'reports:complaints', 'ai:predictions');
    res.json(complaint);
  } catch (error) {
    return sendSafeError(res, error, 'Error updating complaint.');
  }
});

/**
 * GET ALL PAYMENTS
 */
router.get('/payments', verifyToken, checkRole(['warden']), async (req, res) => {
  try {
    await generateMissingPayments();
    const payments = await Payment.find()
      .populate('student', 'name roomNumber')
      .populate('room', 'roomNumber')
      .sort({ createdAt: -1 })
      .lean();
    res.json(formatPaymentsForClient(payments));
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching payments.');
  }
});

/**
 * MARK PAYMENT AS PAID
 */
router.put('/payment/:id', verifyToken, checkRole(['warden']), validateObjectIdParam('id'), async (req, res) => {
  try {
    const existingPayment = await Payment.findById(req.params.id);
    if (!existingPayment) {
      return res.status(404).json({ message: 'Payment not found' });
    }

    const totalDue = (existingPayment.amount || 8500) + (existingPayment.penaltyAmount || 0);
    const currentOnline = Number(existingPayment.onlineAmount) || 0;
    const currentCash = Number(existingPayment.cashAmount) || 0;
    const paidSoFar = currentOnline + currentCash;
    const verifyPartialOnly = Boolean(req.body?.verifyPartialOnly) && paidSoFar > 0 && paidSoFar < totalDue;

    const updateFields = verifyPartialOnly
      ? { status: 'pending' }
      : { status: 'paid', paidDate: Date.now() };

    if (!verifyPartialOnly && paidSoFar < totalDue) {
      updateFields.cashAmount = currentCash + (totalDue - paidSoFar);
    }

    const payment = await Payment.findByIdAndUpdate(req.params.id, updateFields, { new: true }).lean();

    await logAuditAction({
      req,
      action: 'PAYMENT_APPROVED',
      targetType: 'Payment',
      targetId: req.params.id,
      details: { amount: payment.amount, month: payment.month }
    });

    await invalidateCacheKeys('owner:dashboard', 'reports:payments', 'reports:revenue', 'ai:predictions');
    res.json(formatPaymentsForClient([payment])[0]);
  } catch (error) {
    return sendSafeError(res, error, 'Error updating payment.');
  }
});

/**
 * REJECT PAYMENT
 */
router.put('/payment/:id/reject', verifyToken, checkRole(['warden']), validateObjectIdParam('id'), async (req, res) => {
  try {
    const payment = await Payment.findByIdAndUpdate(
      req.params.id,
      {
        status: 'pending',
        screenshotUrl: null,
        messScreenshotUrl: null,
        rentScreenshotUrl: null,
        hasScreenshot: false,
        transactionId: null,
        messTransactionId: null,
        rentTransactionId: null,
        paymentDateTime: null,
        normalizedUtrs: [],
        messProofSha256: null,
        rentProofSha256: null,
        messProofDHash: null,
        rentProofDHash: null,
        duplicateAlert: { isDuplicate: false, severity: 'none', reasons: [] },
        onlineAmount: 0,
        cashAmount: 0,
        amount: 8500
      },
      { new: true }
    ).lean();
    if (!payment) return res.status(404).json({ message: 'Payment not found' });

    await logAuditAction({
      req,
      action: 'PAYMENT_REJECTED',
      targetType: 'Payment',
      targetId: req.params.id,
      details: { month: payment.month }
    });

    await invalidateCacheKeys('owner:dashboard', 'reports:payments', 'reports:revenue', 'ai:predictions');
    res.json(formatPaymentsForClient([payment])[0]);
  } catch (error) {
    return sendSafeError(res, error, 'Error rejecting payment.');
  }
});

/**
 * WAIVE LATE FEE PENALTY
 */
router.put('/payment/:id/waive-penalty', verifyToken, checkRole(['warden']), validateObjectIdParam('id'), async (req, res) => {
  try {
    const payment = await Payment.findByIdAndUpdate(
      req.params.id,
      {
        penaltyAmount: 0,
        penaltyWaived: true
      },
      { new: true }
    ).lean();
    if (!payment) return res.status(404).json({ message: 'Payment not found' });

    await logAuditAction({
      req,
      action: 'PENALTY_WAIVED',
      targetType: 'Payment',
      targetId: req.params.id,
      details: { month: payment.month }
    });

    await invalidateCacheKeys('owner:dashboard', 'reports:payments', 'reports:revenue');
    res.json(formatPaymentsForClient([payment])[0]);
  } catch (error) {
    return sendSafeError(res, error, 'Error waiving penalty.');
  }
});

module.exports = router;

// backend/routes/ownerRoutes.js
const express = require('express');
const { verifyToken, checkRole } = require('../middleware/auth');
const { validateObjectIdParam, sendSafeError } = require('../middleware/security');
const User = require('../models/User');
const Room = require('../models/Room');
const Payment = require('../models/Payment');
const Complaint = require('../models/Complaint');
const AuditLog = require('../models/AuditLog');
const { generateMissingPayments } = require('../utils/paymentGenerator');
const { formatPaymentsForClient, buildLiveRoomsSnapshot } = require('../utils/helpers');
const { getOrSetCache, getCacheStats } = require('../utils/cacheService');

const router = express.Router();

/**
 * OWNER DASHBOARD OVERVIEW
 */
router.get('/dashboard', verifyToken, checkRole(['owner']), async (req, res) => {
  try {
    const dashboardData = await getOrSetCache('owner:dashboard', 30, async () => {
      await generateMissingPayments();
      const [
        totalStudents,
        allRooms,
        activeRoomStudents,
        pendingPayments,
        paidPayments,
        openComplaints,
        totalPending,
        studentsInMess
      ] = await Promise.all([
        User.countDocuments({ role: 'student' }),
        Room.find().select('roomNumber capacity').lean(),
        User.find({ role: 'student', status: { $ne: 'archived' }, roomNumber: { $ne: null } }).select('roomNumber').lean(),
        Payment.countDocuments({ status: 'pending' }),
        Payment.countDocuments({ status: 'paid' }),
        Complaint.countDocuments({ status: 'open' }),
        Payment.aggregate([
          { $match: { status: 'pending' } },
          { $group: { _id: null, total: { $sum: { $add: ['$amount', { $ifNull: ['$penaltyAmount', 0] }] } } } }
        ]),
        User.countDocuments({ role: 'student', status: 'active', presenceStatus: 'in_hostel' })
      ]);

      const roomStats = buildLiveRoomsSnapshot(allRooms, activeRoomStudents);

      return {
        totalStudents,
        studentsInMess,
        totalRooms: roomStats.totalRooms,
        occupiedRooms: roomStats.occupiedRooms,
        vacantRooms: roomStats.vacantRooms,
        emptySeats: roomStats.emptySeats,
        pendingPayments,
        paidPayments,
        openComplaints,
        totalPendingAmount: totalPending[0]?.total || 0
      };
    });

    res.json(dashboardData);
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching dashboard.');
  }
});

/**
 * GET ALL COMPLAINTS
 */
router.get('/complaints', verifyToken, checkRole(['owner']), async (req, res) => {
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
 * GET ALL PAYMENTS
 */
router.get('/payments', verifyToken, checkRole(['owner']), async (req, res) => {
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
 * GET PENDING STUDENTS REPORT
 */
router.get('/pending-students', verifyToken, checkRole(['owner']), async (req, res) => {
  try {
    await generateMissingPayments();

    const pendingPayments = await Payment.find({ status: 'pending' })
      .populate('student', 'name phone roomNumber')
      .populate('room', 'roomNumber')
      .sort({ createdAt: -1 })
      .lean();
    res.json(formatPaymentsForClient(pendingPayments));
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching pending students.');
  }
});

/**
 * GET ALL STUDENTS (OWNER DIRECTORY)
 */
router.get('/students', verifyToken, checkRole(['owner']), async (req, res) => {
  try {
    const students = await User.find({ role: 'student' }).select('-password').sort({ createdAt: -1 });
    res.json(students);
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching students.');
  }
});

/**
 * GET STUDENT DOSSIER (OWNER)
 */
router.get('/student/:id', verifyToken, checkRole(['owner']), validateObjectIdParam('id'), async (req, res) => {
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
 * GET ADMIN AUDIT LOGS (OWNER ONLY)
 */
router.get('/audit-logs', verifyToken, checkRole(['owner']), async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const logs = await AuditLog.find().sort({ createdAt: -1 }).limit(limit).lean();
    res.json(logs);
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching audit logs.');
  }
});

/**
 * GET CACHE HEALTH & HIT METRICS (OWNER ONLY)
 */
router.get('/cache-stats', verifyToken, checkRole(['owner']), (req, res) => {
  res.json(getCacheStats());
});

module.exports = router;

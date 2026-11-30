// backend/routes/authRoutes.js
const express = require('express');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Room = require('../models/Room');
const Payment = require('../models/Payment');
const Complaint = require('../models/Complaint');
const Poll = require('../models/Poll');
const SecurityDeposit = require('../models/SecurityDeposit');
const AIMemory = require('../models/AIMemory');

const { verifyToken, checkRole } = require('../middleware/auth');
const router = express.Router();

/**
 * LOGIN ROUTE
 * Takes username & password, returns JWT token
 */
router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    const user = await User.findOne({ username });
    if (!user) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    if (user.status === 'archived') {
      return res.status(403).json({ message: 'Account suspended. Please contact the warden.' });
    }

    const isPasswordValid = await user.comparePassword(password);
    if (!isPasswordValid) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    const token = jwt.sign(
      { userId: user._id, username: user.username, role: user.role, name: user.name },
      process.env.JWT_SECRET || 'staytrack-secret-2024',
      { expiresIn: '7d' }
    );

    res.json({
      message: 'Login successful',
      token,
      user: {
        id: user._id,
        name: user.name,
        role: user.role,
        roomNumber: user.roomNumber
      }
    });
  } catch (error) {
    res.status(500).json({ message: 'Login error', error: error.message });
  }
});

/**
 * REGISTER ROUTE
 * Creates new user account (student/warden/owner)
 */
router.post('/register', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const { name, username, password, role, phone, roomNumber } = req.body;

    if (!name || !username || !password || !role) {
      return res.status(400).json({ message: 'Missing required fields' });
    }

    if (role !== 'student') {
      return res.status(403).json({ message: 'Unauthorized: Can only register as student' });
    }

    const existingUser = await User.findOne({ username });
    if (existingUser) {
      return res.status(400).json({ message: 'Username already exists' });
    }

    const user = new User({
      name,
      username,
      password,
      role,
      phone,
      roomNumber: role === 'student' ? roomNumber : null
    });

    await user.save();
    res.status(201).json({ message: 'User created successfully', userId: user._id });
  } catch (error) {
    res.status(500).json({ message: 'Error creating user', error: error.message });
  }
});

/**
 * SYSTEM INITIALIZATION
 * Creates default owner and warden (run once)
 */
router.post('/init', async (req, res) => {
  try {
    const existingOwner = await User.findOne({ role: 'owner' });
    if (existingOwner) {
      return res.json({ message: 'System already initialized' });
    }

    const owner = new User({
      name: 'StayTrack Owner',
      username: 'owner',
      password: 'owner@123',
      role: 'owner',
      phone: '9999999999'
    });

    const warden = new User({
      name: 'StayTrack Warden',
      username: 'warden',
      password: 'warden@123',
      role: 'warden',
      phone: '9999999998'
    });

    await owner.save();
    await warden.save();

    res.json({
      message: 'System initialized successfully',
      credentials: {
        owner: { username: 'owner', password: 'owner@123' },
        warden: { username: 'warden', password: 'warden@123' }
      }
    });
  } catch (error) {
    res.status(500).json({ message: 'Error initializing system', error: error.message });
  }
});

/**
 * CHANGE PASSWORD
 * Allows any logged-in user to change their password safely
 */
router.put('/change-password', verifyToken, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const user = await User.findById(req.user.userId);
    
    if (!user) return res.status(404).json({ message: 'User not found' });

    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) return res.status(400).json({ message: 'Current password is incorrect' });

    if (newPassword.length < 6) {
      return res.status(400).json({ message: 'New password must be at least 6 characters' });
    }

    user.password = newPassword;
    await user.save();
    res.json({ message: 'Password changed successfully' });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

/**
 * PRODUCTION DATABASE CLEANUP & RESET
 * Endpoint: POST /api/auth/clean-live-data
 * Completely wipes mock/prefilled testing records:
 * - Deletes all student accounts
 * - Deletes all transactions and invoice records
 * - Deletes all complaints
 * - Deletes all service polls
 * - Deletes all security deposits
 * - Deletes all AI chat history
 * - Resets all 39 rooms (101-118, 201-221) to 100% vacant state with 0 occupants
 * - Ensures Owner ('owner') and Warden ('warden') accounts exist with clean active status
 */
router.post('/clean-live-data', async (req, res) => {
  try {
    const { secret } = req.body;
    const expectedSecret = process.env.RESET_SECRET || 'staytrack-prod-clean-2026';

    if (secret !== expectedSecret) {
      return res.status(403).json({ message: 'Unauthorized: Invalid production cleanup secret key' });
    }

    // 1. Delete all student accounts
    const studentDeleteRes = await User.deleteMany({
      $or: [
        { role: 'student' },
        { username: 'student' }
      ]
    });

    // 2. Delete all payments & transactions
    const paymentDeleteRes = await Payment.deleteMany({});

    // 3. Delete all complaints
    const complaintDeleteRes = await Complaint.deleteMany({});

    // 4. Delete all polls & surveys
    const pollDeleteRes = await Poll.deleteMany({});

    // 5. Delete all security deposit records
    const depositDeleteRes = await SecurityDeposit.deleteMany({});

    // 6. Delete all AI chat memory logs
    const aiMemoryDeleteRes = await AIMemory.deleteMany({});

    // 7. Reset all existing rooms to vacant and clear occupants
    await Room.updateMany({}, { students: [], status: 'vacant' });

    // Ensure all 39 standard hostel rooms exist and are vacant
    const standardRoomNumbers = [];
    for (let i = 101; i <= 118; i++) standardRoomNumbers.push(i);
    for (let i = 201; i <= 221; i++) standardRoomNumbers.push(i);

    for (let num of standardRoomNumbers) {
      const room = await Room.findOne({ roomNumber: num });
      if (!room) {
        await new Room({
          roomNumber: num,
          capacity: 2,
          rentAmount: 3500,
          status: 'vacant',
          students: []
        }).save();
      } else {
        room.students = [];
        room.status = 'vacant';
        await room.save();
      }
    }

    const totalRooms = await Room.countDocuments();
    const vacantRooms = await Room.countDocuments({ status: 'vacant' });

    // 8. Ensure Owner & Warden exist with clean status
    let owner = await User.findOne({ username: 'owner' });
    if (!owner) {
      owner = new User({
        name: 'StayTrack Owner',
        username: 'owner',
        password: 'owner@123',
        role: 'owner',
        phone: '9999999999',
        status: 'active'
      });
      await owner.save();
    } else {
      owner.status = 'active';
      owner.roomNumber = undefined;
      await owner.save();
    }

    let warden = await User.findOne({ username: 'warden' });
    if (!warden) {
      warden = new User({
        name: 'StayTrack Warden',
        username: 'warden',
        password: 'warden@123',
        role: 'warden',
        phone: '9999999998',
        status: 'active'
      });
      await warden.save();
    } else {
      warden.status = 'active';
      warden.roomNumber = undefined;
      await warden.save();
    }

    console.log('🧹 Live database cleaned successfully for real production deployment!');

    res.json({
      success: true,
      message: 'StayTrack live database has been completely cleaned and prepared for real hostel deployment.',
      summary: {
        deletedStudentsCount: studentDeleteRes.deletedCount,
        deletedPaymentsCount: paymentDeleteRes.deletedCount,
        deletedComplaintsCount: complaintDeleteRes.deletedCount,
        deletedPollsCount: pollDeleteRes.deletedCount,
        deletedDepositsCount: depositDeleteRes.deletedCount,
        deletedMemoriesCount: aiMemoryDeleteRes.deletedCount,
        totalRooms,
        vacantRooms,
        activeAdminAccounts: ['owner', 'warden']
      }
    });
  } catch (error) {
    console.error('Cleanup error:', error);
    res.status(500).json({ message: 'Error cleaning database', error: error.message });
  }
});

module.exports = router;

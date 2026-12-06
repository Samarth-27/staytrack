// backend/routes/authRoutes.js
const express = require('express');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const User = require('../models/User');
const Room = require('../models/Room');
const Payment = require('../models/Payment');
const Complaint = require('../models/Complaint');
const Poll = require('../models/Poll');
const SecurityDeposit = require('../models/SecurityDeposit');
const AIMemory = require('../models/AIMemory');

const { verifyToken, checkRole, getJwtSecret } = require('../middleware/auth');
const { sendSafeError } = require('../middleware/security');
const { createCaptchaChallenge, verifyCaptchaChallenge } = require('../utils/captchaService');
const { logAuditAction } = require('../utils/auditLogger');
const { invalidateCacheKeys } = require('../utils/cacheService');
const { toDeterministic12DigitUtr } = require('../utils/utrMigrator');

const router = express.Router();

const captchaLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many CAPTCHA requests. Please wait a few minutes.' }
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many login attempts from this IP. Please try again after 15 minutes.' }
});

const maintenanceLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many administrative maintenance requests.' }
});

const verifyMaintenanceSecret = (providedSecret) => {
  const expectedSecret = process.env.RESET_SECRET;
  if (!expectedSecret || typeof providedSecret !== 'string') {
    return false;
  }
  const a = Buffer.from(providedSecret);
  const b = Buffer.from(expectedSecret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/**
 * CAPTCHA CHALLENGE ROUTE
 * Generates an SVG visual challenge + signed single-use token for public login form
 */
router.get('/captcha', captchaLimiter, (req, res) => {
  try {
    const challenge = createCaptchaChallenge();
    res.json(challenge);
  } catch (error) {
    return sendSafeError(res, error, 'Unable to generate security CAPTCHA.');
  }
});

/**
 * VERIFY SESSION / CURRENT USER ROUTE
 * Frontend validates role and account status directly from backend instead of trusting localStorage
 */
router.get('/me', verifyToken, async (req, res) => {
  res.json({
    user: {
      id: req.user.userId,
      name: req.user.name,
      username: req.user.username,
      role: req.user.role,
      roomNumber: req.user.roomNumber,
      status: req.user.status
    }
  });
});

/**
 * LOGIN ROUTE
 * Verifies CAPTCHA, validates credentials, logs security events, and returns short-lived JWT
 */
router.post('/login', loginLimiter, async (req, res) => {
  try {
    const { username, password, captchaToken, captchaAnswer, turnstileToken } = req.body;

    const captchaResult = await verifyCaptchaChallenge({
      captchaToken,
      captchaAnswer,
      turnstileToken,
      remoteIp: req.ip
    });

    if (!captchaResult.valid) {
      await logAuditAction({
        req,
        action: 'LOGIN_CAPTCHA_FAILED',
        status: 'blocked',
        details: { username: typeof username === 'string' ? username : '' }
      });
      return res.status(400).json({ message: captchaResult.reason });
    }

    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
      return res.status(400).json({ message: 'Username and password are required.' });
    }

    const cleanUsername = username.trim();
    const user = await User.findOne({ username: cleanUsername });
    if (!user) {
      await logAuditAction({
        req,
        action: 'LOGIN_FAILED',
        status: 'failure',
        details: { username: cleanUsername, reason: 'unknown_user' }
      });
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    if (user.status === 'archived') {
      await logAuditAction({
        req,
        actor: user,
        action: 'LOGIN_BLOCKED_ARCHIVED',
        status: 'blocked'
      });
      return res.status(403).json({ message: 'Account suspended. Please contact the warden.' });
    }

    const isPasswordValid = await user.comparePassword(password);
    if (!isPasswordValid) {
      await logAuditAction({
        req,
        actor: user,
        action: 'LOGIN_FAILED',
        status: 'failure',
        details: { reason: 'bad_password' }
      });
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    const token = jwt.sign(
      { userId: user._id, username: user.username, role: user.role, name: user.name },
      getJwtSecret(),
      { expiresIn: '24h', algorithm: 'HS256' }
    );

    await logAuditAction({
      req,
      actor: user,
      action: 'LOGIN_SUCCESS',
      status: 'success'
    });

    res.json({
      message: 'Login successful',
      token,
      user: {
        id: user._id,
        name: user.name,
        username: user.username,
        role: user.role,
        roomNumber: user.roomNumber
      }
    });
  } catch (error) {
    return sendSafeError(res, error, 'Login error.');
  }
});

/**
 * REGISTER ROUTE
 * Creates new student account (Warden/Owner only)
 */
router.post('/register', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const { name, username, password, role, phone, roomNumber } = req.body;

    if (!name || !username || !password || !role) {
      return res.status(400).json({ message: 'Missing required fields' });
    }

    if (role !== 'student') {
      return res.status(403).json({ message: 'Unauthorized: Can only register student accounts.' });
    }

    const cleanUsername = String(username).trim();
    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(cleanUsername)) {
      return res.status(400).json({ message: 'Username must be 3-32 alphanumeric characters (._- allowed).' });
    }

    if (typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({ message: 'Password must be at least 8 characters long.' });
    }

    if (phone !== undefined && phone !== '' && !/^\d{10}$/.test(String(phone).replace(/[\s-]/g, ''))) {
      return res.status(400).json({ message: 'Phone number must be 10 digits.' });
    }

    let parsedRoomNumber = null;
    if (roomNumber !== undefined && roomNumber !== null && roomNumber !== '') {
      parsedRoomNumber = Number(roomNumber);
      if (!Number.isInteger(parsedRoomNumber) || parsedRoomNumber < 100 || parsedRoomNumber > 999) {
        return res.status(400).json({ message: 'Invalid room number.' });
      }
    }

    const existingUser = await User.findOne({ username: cleanUsername });
    if (existingUser) {
      return res.status(400).json({ message: 'Username already exists' });
    }

    const user = new User({
      name: String(name).trim().slice(0, 80),
      username: cleanUsername,
      password,
      role: 'student',
      phone: phone ? String(phone).replace(/[\s-]/g, '') : undefined,
      roomNumber: parsedRoomNumber
    });

    await user.save();

    await logAuditAction({
      req,
      action: 'STUDENT_REGISTERED',
      targetType: 'User',
      targetId: user._id,
      details: { username: user.username, roomNumber: parsedRoomNumber }
    });

    await invalidateCacheKeys('owner:dashboard', 'rooms:all', 'reports:students:');
    res.status(201).json({ message: 'User created successfully', userId: user._id });
  } catch (error) {
    return sendSafeError(res, error, 'Error creating user.');
  }
});

/**
 * SYSTEM INITIALIZATION
 * Creates default owner and warden once when explicitly enabled outside already-initialized environments
 */
router.post('/init', maintenanceLimiter, async (req, res) => {
  try {
    if (process.env.NODE_ENV === 'production' && process.env.ALLOW_SYSTEM_INIT !== 'true') {
      return res.status(403).json({ message: 'System initialization endpoint is disabled in production.' });
    }

    const existingOwner = await User.findOne({ role: 'owner' });
    if (existingOwner) {
      return res.status(403).json({ message: 'System already initialized' });
    }

    const owner = new User({
      name: 'StayTrack Owner',
      username: 'owner',
      password: process.env.DEFAULT_OWNER_PASSWORD || 'owner@123',
      role: 'owner',
      phone: '9999999999'
    });

    const warden = new User({
      name: 'StayTrack Warden',
      username: 'warden',
      password: process.env.DEFAULT_WARDEN_PASSWORD || 'warden@123',
      role: 'warden',
      phone: '9999999998'
    });

    await owner.save();
    await warden.save();

    await logAuditAction({
      req,
      action: 'SYSTEM_INITIALIZED',
      targetType: 'System'
    });

    res.json({ message: 'System initialized successfully' });
  } catch (error) {
    return sendSafeError(res, error, 'Error initializing system.');
  }
});

/**
 * CHANGE PASSWORD
 * Allows authenticated users to change their password safely
 */
router.put('/change-password', loginLimiter, verifyToken, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      return res.status(400).json({ message: 'Current and new passwords are required.' });
    }

    const user = await User.findById(req.user.userId);
    if (!user) return res.status(404).json({ message: 'User not found' });

    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) return res.status(400).json({ message: 'Current password is incorrect' });

    if (newPassword.length < 8) {
      return res.status(400).json({ message: 'New password must be at least 8 characters' });
    }

    user.password = newPassword;
    await user.save();

    await logAuditAction({
      req,
      action: 'PASSWORD_CHANGED',
      targetType: 'User',
      targetId: user._id
    });

    res.json({ message: 'Password changed successfully' });
  } catch (error) {
    return sendSafeError(res, error, 'Error changing password.');
  }
});

/**
 * PRODUCTION DATABASE CLEANUP & RESET
 * Strictly requires Owner JWT + configured RESET_SECRET (constant-time verified)
 */
router.post('/clean-live-data', maintenanceLimiter, verifyToken, checkRole(['owner']), async (req, res) => {
  try {
    const { secret } = req.body;
    if (!verifyMaintenanceSecret(secret)) {
      await logAuditAction({
        req,
        action: 'DB_CLEAN_BLOCKED',
        status: 'blocked'
      });
      return res.status(403).json({ message: 'Unauthorized: Invalid or unconfigured cleanup secret key.' });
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
        password: process.env.DEFAULT_OWNER_PASSWORD || crypto.randomBytes(16).toString('hex'),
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
        password: process.env.DEFAULT_WARDEN_PASSWORD || crypto.randomBytes(16).toString('hex'),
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

    await logAuditAction({
      req,
      action: 'DB_CLEANED',
      targetType: 'System',
      details: { deletedStudentsCount: studentDeleteRes.deletedCount, totalRooms }
    });

    await invalidateCacheKeys('owner:dashboard', 'rooms:all', 'polls:', 'reports:', 'ai:', 'auth:user:');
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
    return sendSafeError(res, error, 'Error cleaning database.');
  }
});

/**
 * POPULATE ALL 39 ROOMS WITH DIVERSE INDIAN STUDENTS
 * Strictly requires Owner JWT + configured RESET_SECRET
 */
router.post('/populate-indian-students', maintenanceLimiter, verifyToken, checkRole(['owner']), async (req, res) => {
  try {
    const { secret } = req.body;
    if (!verifyMaintenanceSecret(secret)) {
      await logAuditAction({
        req,
        action: 'DB_POPULATE_BLOCKED',
        status: 'blocked'
      });
      return res.status(403).json({ message: 'Unauthorized: Invalid or unconfigured population secret key.' });
    }

    const indianStudentsData = [
      // Floor 1 (Rooms 101 - 118)
      { room: 101, suffix: 'a', name: 'Aarav Sharma', college: 'Institute of Engineering & Tech', course: 'B.Tech CSE', year: '2nd Year', city: 'Jaipur', state: 'Rajasthan', food: 'Veg', blood: 'B+' },
      { room: 101, suffix: 'b', name: 'Vivaan Patel', college: 'Institute of Engineering & Tech', course: 'B.Tech IT', year: '2nd Year', city: 'Ahmedabad', state: 'Gujarat', food: 'Veg', blood: 'O+' },
      { room: 102, suffix: 'a', name: 'Aditya Verma', college: 'City College of Commerce', course: 'BBA', year: '1st Year', city: 'Lucknow', state: 'Uttar Pradesh', food: 'Non-Veg', blood: 'A+' },
      { room: 102, suffix: 'b', name: 'Vihaan Mehta', college: 'City College of Commerce', course: 'B.Com', year: '1st Year', city: 'Surat', state: 'Gujarat', food: 'Veg', blood: 'B+' },
      { room: 103, suffix: 'a', name: 'Arjun Gupta', college: 'National Institute of Tech', course: 'B.Tech Civil', year: '3rd Year', city: 'Delhi', state: 'Delhi', food: 'Veg', blood: 'AB+' },
      { room: 103, suffix: 'b', name: 'Sai Pranav Reddy', college: 'National Institute of Tech', course: 'B.Tech ECE', year: '3rd Year', city: 'Hyderabad', state: 'Telangana', food: 'Non-Veg', blood: 'O+' },
      { room: 104, suffix: 'a', name: 'Reyansh Joshi', college: 'Govt Polytechnic', course: 'Diploma Mechanical', year: '2nd Year', city: 'Pune', state: 'Maharashtra', food: 'Veg', blood: 'A+' },
      { room: 104, suffix: 'b', name: 'Aayush Nair', college: 'Govt Polytechnic', course: 'Diploma Electrical', year: '2nd Year', city: 'Thiruvananthapuram', state: 'Kerala', food: 'Non-Veg', blood: 'B+' },
      { room: 105, suffix: 'a', name: 'Krishna Kumar', college: 'Institute of Engineering & Tech', course: 'B.Tech CSE', year: '4th Year', city: 'Patna', state: 'Bihar', food: 'Veg', blood: 'O+' },
      { room: 105, suffix: 'b', name: 'Ishan Malhotra', college: 'Institute of Engineering & Tech', course: 'B.Tech CSE', year: '4th Year', city: 'Chandigarh', state: 'Punjab', food: 'Non-Veg', blood: 'B+' },
      { room: 106, suffix: 'a', name: 'Shaurya Chauhan', college: 'Apex Institute of Design', course: 'B.Des', year: '2nd Year', city: 'Dehradun', state: 'Uttarakhand', food: 'Veg', blood: 'A+' },
      { room: 106, suffix: 'b', name: 'Atharva Kulkarni', college: 'Apex Institute of Design', course: 'B.Des', year: '2nd Year', city: 'Kolhapur', state: 'Maharashtra', food: 'Veg', blood: 'AB+' },
      { room: 107, suffix: 'a', name: 'Rohan Deshmukh', college: 'COEP Technological University', course: 'B.Tech Mech', year: '3rd Year', city: 'Nagpur', state: 'Maharashtra', food: 'Veg', blood: 'O+' },
      { room: 107, suffix: 'b', name: 'Kabir Bansal', college: 'COEP Technological University', course: 'B.Tech Mech', year: '3rd Year', city: 'Ludhiana', state: 'Punjab', food: 'Veg', blood: 'B+' },
      { room: 108, suffix: 'a', name: 'Siddharth Bhatt', college: 'Institute of Engineering & Tech', course: 'BCA', year: '1st Year', city: 'Udaipur', state: 'Rajasthan', food: 'Veg', blood: 'A+' },
      { room: 108, suffix: 'b', name: 'Dhruv Agarwal', college: 'Institute of Engineering & Tech', course: 'BCA', year: '1st Year', city: 'Agra', state: 'Uttar Pradesh', food: 'Veg', blood: 'B+' },
      { room: 109, suffix: 'a', name: 'Aryan Mishra', college: 'National Law College', course: 'BA LLB', year: '2nd Year', city: 'Varanasi', state: 'Uttar Pradesh', food: 'Veg', blood: 'O+' },
      { room: 109, suffix: 'b', name: 'Devansh Rao', college: 'National Law College', course: 'BA LLB', year: '2nd Year', city: 'Indore', state: 'Madhya Pradesh', food: 'Non-Veg', blood: 'A+' },
      { room: 110, suffix: 'a', name: 'Harshvardhan Tiwari', college: 'VJTI Mumbai', course: 'B.Tech Production', year: '3rd Year', city: 'Kanpur', state: 'Uttar Pradesh', food: 'Veg', blood: 'B+' },
      { room: 110, suffix: 'b', name: 'Kunal Saxena', college: 'VJTI Mumbai', course: 'B.Tech Production', year: '3rd Year', city: 'Bhopal', state: 'Madhya Pradesh', food: 'Veg', blood: 'O+' },
      { room: 111, suffix: 'a', name: 'Pranav Nambiar', college: 'Institute of Management Studies', course: 'BBA', year: '1st Year', city: 'Kochi', state: 'Kerala', food: 'Non-Veg', blood: 'A+' },
      { room: 111, suffix: 'b', name: 'Rishabh Pandey', college: 'Institute of Management Studies', course: 'BBA', year: '1st Year', city: 'Prayagraj', state: 'Uttar Pradesh', food: 'Veg', blood: 'B+' },
      { room: 112, suffix: 'a', name: 'Manan Kapoor', college: 'Institute of Engineering & Tech', course: 'B.Tech AI & DS', year: '2nd Year', city: 'Amritsar', state: 'Punjab', food: 'Veg', blood: 'O+' },
      { room: 112, suffix: 'b', name: 'Tanmay Singhal', college: 'Institute of Engineering & Tech', course: 'B.Tech AI & DS', year: '2nd Year', city: 'Meerut', state: 'Uttar Pradesh', food: 'Veg', blood: 'A+' },
      { room: 113, suffix: 'a', name: 'Yash Singhania', college: 'City College of Commerce', course: 'B.Com Honours', year: '2nd Year', city: 'Kolkata', state: 'West Bengal', food: 'Veg', blood: 'AB+' },
      { room: 113, suffix: 'b', name: 'Utkarsh Dubey', college: 'City College of Commerce', course: 'B.Com Honours', year: '2nd Year', city: 'Gwalior', state: 'Madhya Pradesh', food: 'Veg', blood: 'B+' },
      { room: 114, suffix: 'a', name: 'Nikhil Iyer', college: 'National Institute of Tech', course: 'B.Tech Chemical', year: '4th Year', city: 'Chennai', state: 'Tamil Nadu', food: 'Veg', blood: 'O+' },
      { room: 114, suffix: 'b', name: 'Ayush Chawla', college: 'National Institute of Tech', course: 'B.Tech Chemical', year: '4th Year', city: 'Jalandhar', state: 'Punjab', food: 'Non-Veg', blood: 'A+' },
      { room: 115, suffix: 'a', name: 'Tejas Patil', college: 'Institute of Engineering & Tech', course: 'B.Tech IT', year: '1st Year', city: 'Nashik', state: 'Maharashtra', food: 'Veg', blood: 'B+' },
      { room: 115, suffix: 'b', name: 'Samarth Jain', college: 'Institute of Engineering & Tech', course: 'B.Tech IT', year: '1st Year', city: 'Kota', state: 'Rajasthan', food: 'Jain', blood: 'O+' },
      { room: 116, suffix: 'a', name: 'Sanchit Jain', college: 'Institute of Engineering & Tech', course: 'B.Tech CSE', year: '3rd Year', city: 'Sagar', state: 'Madhya Pradesh', food: 'Jain', blood: 'A+' },
      { room: 116, suffix: 'b', name: 'Varun Grover', college: 'Institute of Engineering & Tech', course: 'B.Tech CSE', year: '3rd Year', city: 'Noida', state: 'Uttar Pradesh', food: 'Veg', blood: 'B+' },
      { room: 117, suffix: 'a', name: 'Tushar Bhatia', college: 'City College of Science', course: 'B.Sc Physics', year: '2nd Year', city: 'Faridabad', state: 'Haryana', food: 'Veg', blood: 'O+' },
      { room: 117, suffix: 'b', name: 'Chirag Sethi', college: 'City College of Science', course: 'B.Sc Mathematics', year: '2nd Year', city: 'Gurugram', state: 'Haryana', food: 'Non-Veg', blood: 'A+' },
      { room: 118, suffix: 'a', name: 'Mohit Goyal', college: 'COEP Technological University', course: 'B.Tech Electrical', year: '4th Year', city: 'Bhiwani', state: 'Haryana', food: 'Veg', blood: 'B+' },
      { room: 118, suffix: 'b', name: 'Gaurav Khatri', college: 'COEP Technological University', course: 'B.Tech Electrical', year: '4th Year', city: 'Jodhpur', state: 'Rajasthan', food: 'Veg', blood: 'O+' },

      // Floor 2 (Rooms 201 - 221)
      { room: 201, suffix: 'a', name: 'Aman Rawat', college: 'Institute of Engineering & Tech', course: 'B.Tech CSE', year: '1st Year', city: 'Shimla', state: 'Himachal Pradesh', food: 'Veg', blood: 'A+' },
      { room: 201, suffix: 'b', name: 'Kartik Pillai', college: 'Institute of Engineering & Tech', course: 'B.Tech CSE', year: '1st Year', city: 'Thiruvananthapuram', state: 'Kerala', food: 'Non-Veg', blood: 'O+' },
      { room: 202, suffix: 'a', name: 'Alok Tripathy', college: 'National Institute of Tech', course: 'B.Tech Mining', year: '2nd Year', city: 'Bhubaneswar', state: 'Odisha', food: 'Veg', blood: 'B+' },
      { room: 202, suffix: 'b', name: 'Mayank Srivastava', college: 'National Institute of Tech', course: 'B.Tech Mining', year: '2nd Year', city: 'Gorakhpur', state: 'Uttar Pradesh', food: 'Veg', blood: 'AB+' },
      { room: 203, suffix: 'a', name: 'Piyush Mathur', college: 'Institute of Management Studies', course: 'BMS', year: '3rd Year', city: 'Ajmer', state: 'Rajasthan', food: 'Veg', blood: 'O+' },
      { room: 203, suffix: 'b', name: 'Parth Das', college: 'Institute of Management Studies', course: 'BMS', year: '3rd Year', city: 'Guwahati', state: 'Assam', food: 'Non-Veg', blood: 'A+' },
      { room: 204, suffix: 'a', name: 'Abhinav Mukherjee', college: 'Institute of Engineering & Tech', course: 'B.Tech Electronics', year: '2nd Year', city: 'Kolkata', state: 'West Bengal', food: 'Non-Veg', blood: 'B+' },
      { room: 204, suffix: 'b', name: 'Ritwik Chatterjee', college: 'Institute of Engineering & Tech', course: 'B.Tech Electronics', year: '2nd Year', city: 'Durgapur', state: 'West Bengal', food: 'Non-Veg', blood: 'O+' },
      { room: 205, suffix: 'a', name: 'Sanket Hegde', college: 'COEP Technological University', course: 'B.Tech Metallurgy', year: '3rd Year', city: 'Hubli', state: 'Karnataka', food: 'Veg', blood: 'A+' },
      { room: 205, suffix: 'b', name: 'Chetan Shinde', college: 'COEP Technological University', course: 'B.Tech Metallurgy', year: '3rd Year', city: 'Satara', state: 'Maharashtra', food: 'Veg', blood: 'B+' },
      { room: 206, suffix: 'a', name: 'Deepak Negi', college: 'Govt Polytechnic', course: 'Diploma Civil', year: '1st Year', city: 'Dehradun', state: 'Uttarakhand', food: 'Veg', blood: 'O+' },
      { room: 206, suffix: 'b', name: 'Harshit Rathi', college: 'Govt Polytechnic', course: 'Diploma Civil', year: '1st Year', city: 'Rohtak', state: 'Haryana', food: 'Veg', blood: 'A+' },
      { room: 207, suffix: 'a', name: 'Shubham Mahajan', college: 'Institute of Engineering & Tech', course: 'B.Tech CSE', year: '4th Year', city: 'Jammu', state: 'Jammu & Kashmir', food: 'Veg', blood: 'B+' },
      { room: 207, suffix: 'b', name: 'Saurabh Bajpai', college: 'Institute of Engineering & Tech', course: 'B.Tech CSE', year: '4th Year', city: 'Kanpur', state: 'Uttar Pradesh', food: 'Veg', blood: 'O+' },
      { room: 208, suffix: 'a', name: 'Tarun Menghani', college: 'City College of Commerce', course: 'BBA Finance', year: '2nd Year', city: 'Ulhasnagar', state: 'Maharashtra', food: 'Veg', blood: 'AB+' },
      { room: 208, suffix: 'b', name: 'Vaibhav Mittal', college: 'City College of Commerce', course: 'BBA Finance', year: '2nd Year', city: 'Alwar', state: 'Rajasthan', food: 'Veg', blood: 'A+' },
      { room: 209, suffix: 'a', name: 'Sameer Khan', college: 'Institute of Engineering & Tech', course: 'BCA', year: '3rd Year', city: 'Bhopal', state: 'Madhya Pradesh', food: 'Non-Veg', blood: 'B+' },
      { room: 209, suffix: 'b', name: 'Farhan Qureshi', college: 'Institute of Engineering & Tech', course: 'BCA', year: '3rd Year', city: 'Bareilly', state: 'Uttar Pradesh', food: 'Non-Veg', blood: 'O+' },
      { room: 210, suffix: 'a', name: 'Zaid Ali', college: 'National Law College', course: 'BBA LLB', year: '1st Year', city: 'Aligarh', state: 'Uttar Pradesh', food: 'Non-Veg', blood: 'A+' },
      { room: 210, suffix: 'b', name: 'Arman Sheikh', college: 'National Law College', course: 'BBA LLB', year: '1st Year', city: 'Aurangabad', state: 'Maharashtra', food: 'Non-Veg', blood: 'B+' },
      { room: 211, suffix: 'a', name: 'Gurpreet Singh', college: 'COEP Technological University', course: 'B.Tech Mech', year: '2nd Year', city: 'Patiala', state: 'Punjab', food: 'Veg', blood: 'O+' },
      { room: 211, suffix: 'b', name: 'Manpreet Singh', college: 'COEP Technological University', course: 'B.Tech Mech', year: '2nd Year', city: 'Bathinda', state: 'Punjab', food: 'Veg', blood: 'AB+' },
      { room: 212, suffix: 'a', name: 'Jaswinder Gill', college: 'Institute of Engineering & Tech', course: 'B.Tech Agri', year: '3rd Year', city: 'Moga', state: 'Punjab', food: 'Veg', blood: 'A+' },
      { room: 212, suffix: 'b', name: 'Navdeep Sandhu', college: 'Institute of Engineering & Tech', course: 'B.Tech Agri', year: '3rd Year', city: 'Firozpur', state: 'Punjab', food: 'Veg', blood: 'B+' },
      { room: 213, suffix: 'a', name: 'Akashdeep Sidhu', college: 'National Institute of Tech', course: 'B.Tech IT', year: '4th Year', city: 'Mohali', state: 'Punjab', food: 'Non-Veg', blood: 'O+' },
      { room: 213, suffix: 'b', name: 'Hardik Dave', college: 'National Institute of Tech', course: 'B.Tech IT', year: '4th Year', city: 'Rajkot', state: 'Gujarat', food: 'Veg', blood: 'B+' },
      { room: 214, suffix: 'a', name: 'Bhavin Solanki', college: 'Institute of Engineering & Tech', course: 'B.Tech Civil', year: '1st Year', city: 'Vadodara', state: 'Gujarat', food: 'Veg', blood: 'A+' },
      { room: 214, suffix: 'b', name: 'Jignesh Panchal', college: 'Institute of Engineering & Tech', course: 'B.Tech Civil', year: '1st Year', city: 'Bhavnagar', state: 'Gujarat', food: 'Veg', blood: 'O+' },
      { room: 215, suffix: 'a', name: 'Hiren Vora', college: 'City College of Commerce', course: 'B.Com', year: '2nd Year', city: 'Jamnagar', state: 'Gujarat', food: 'Veg', blood: 'B+' },
      { room: 215, suffix: 'b', name: 'Rakesh Jadhav', college: 'City College of Commerce', course: 'B.Com', year: '2nd Year', city: 'Solapur', state: 'Maharashtra', food: 'Non-Veg', blood: 'AB+' },
      { room: 216, suffix: 'a', name: 'Omkar Gaikwad', college: 'COEP Technological University', course: 'B.Tech E&TC', year: '3rd Year', city: 'Pune', state: 'Maharashtra', food: 'Veg', blood: 'O+' },
      { room: 216, suffix: 'b', name: 'Swapnil More', college: 'COEP Technological University', course: 'B.Tech E&TC', year: '3rd Year', city: 'Thane', state: 'Maharashtra', food: 'Veg', blood: 'A+' },
      { room: 217, suffix: 'a', name: 'Ganesh Kale', college: 'Govt Polytechnic', course: 'Diploma IT', year: '2nd Year', city: 'Nanded', state: 'Maharashtra', food: 'Veg', blood: 'B+' },
      { room: 217, suffix: 'b', name: 'Koushik Roy', college: 'Govt Polytechnic', course: 'Diploma IT', year: '2nd Year', city: 'Siliguri', state: 'West Bengal', food: 'Non-Veg', blood: 'O+' },
      { room: 218, suffix: 'a', name: 'Subhashish Ghosh', college: 'Institute of Engineering & Tech', course: 'B.Tech CSE', year: '4th Year', city: 'Asansol', state: 'West Bengal', food: 'Non-Veg', blood: 'A+' },
      { room: 218, suffix: 'b', name: 'Anirudh Bhattacharya', college: 'Institute of Engineering & Tech', course: 'B.Tech CSE', year: '4th Year', city: 'Howrah', state: 'West Bengal', food: 'Non-Veg', blood: 'B+' },
      { room: 219, suffix: 'a', name: 'Vignesh Balasubramanian', college: 'National Institute of Tech', course: 'B.Tech Mechanical', year: '2nd Year', city: 'Madurai', state: 'Tamil Nadu', food: 'Veg', blood: 'AB+' },
      { room: 219, suffix: 'b', name: 'Ashwin Ramanathan', college: 'National Institute of Tech', course: 'B.Tech Mechanical', year: '2nd Year', city: 'Coimbatore', state: 'Tamil Nadu', food: 'Veg', blood: 'O+' },
      { room: 220, suffix: 'a', name: 'Karthikeyan Swaminathan', college: 'Institute of Engineering & Tech', course: 'B.Tech IT', year: '3rd Year', city: 'Tiruchirappalli', state: 'Tamil Nadu', food: 'Veg', blood: 'A+' },
      { room: 220, suffix: 'b', name: 'Madhavan Natarajan', college: 'Institute of Engineering & Tech', course: 'B.Tech IT', year: '3rd Year', city: 'Salem', state: 'Tamil Nadu', food: 'Veg', blood: 'B+' },
      { room: 221, suffix: 'a', name: 'Eashan Namboodiri', college: 'COEP Technological University', course: 'B.Tech CSE', year: '1st Year', city: 'Thrissur', state: 'Kerala', food: 'Veg', blood: 'O+' },
      { room: 221, suffix: 'b', name: 'Ishaan Jain', college: 'COEP Technological University', course: 'B.Tech CSE', year: '1st Year', city: 'Indore', state: 'Madhya Pradesh', food: 'Jain', blood: 'A+' }
    ];

    // 1. Clear previous students and payments to avoid duplicate username errors
    await User.deleteMany({ role: 'student' });
    await Payment.deleteMany({});
    await Complaint.deleteMany({});
    await Poll.deleteMany({});
    await Room.updateMany({}, { students: [], status: 'vacant' });

    // Ensure all 39 rooms exist
    const standardRoomNumbers = [];
    for (let i = 101; i <= 118; i++) standardRoomNumbers.push(i);
    for (let i = 201; i <= 221; i++) standardRoomNumbers.push(i);

    const roomDocMap = {};
    for (const num of standardRoomNumbers) {
      let r = await Room.findOne({ roomNumber: num });
      if (!r) {
        r = new Room({
          roomNumber: num,
          capacity: 2,
          rentAmount: 3500,
          status: 'vacant',
          students: []
        });
        await r.save();
      } else {
        r.students = [];
        r.status = 'vacant';
        await r.save();
      }
      roomDocMap[num] = r;
    }

    // 2. Create all 78 students and assign to rooms
    const createdStudentRecords = [];
    let paidCount = 0;
    let pendingCount = 0;

    for (let i = 0; i < indianStudentsData.length; i++) {
      const item = indianStudentsData[i];
      const username = `stu${item.room}${item.suffix}`;
      const phoneDigits = String(9820000000 + (item.room * 10) + (item.suffix === 'a' ? 1 : 2));
      const aadharDigits = `7284 ${String(1000 + i * 7).padStart(4, '0')} ${String(2000 + item.room * 3).padStart(4, '0')}`;
      const isOnLeave = (i === 11 || i === 33 || i === 58); // realistic occasional leaves

      const student = new User({
        name: item.name,
        username,
        password: 'student@123',
        role: 'student',
        roomNumber: item.room,
        phone: phoneDigits,
        email: `${username}@staytrack.in`,
        status: 'active',
        isActive: true,
        presenceStatus: isOnLeave ? 'on_leave' : 'in_hostel',
        aadharNumber: aadharDigits,
        dob: `200${2 + (i % 4)}-0${(i % 9) + 1}-15`,
        gender: 'Male',
        bloodGroup: item.blood || 'B+',
        studyStatus: 'Pursuing Degree',
        collegeName: item.college,
        course: item.course,
        currentYear: item.year,
        fatherName: `${item.name.split(' ')[0]}'s Father`,
        fatherPhone: String(9811000000 + (item.room * 10) + (item.suffix === 'a' ? 1 : 2)),
        motherName: `${item.name.split(' ')[0]}'s Mother`,
        emergencyContactName: `${item.name.split(' ')[0]}'s Father`,
        emergencyContactPhone: String(9811000000 + (item.room * 10) + (item.suffix === 'a' ? 1 : 2)),
        permanentAddress: `${item.room}, Residency Enclave, Near Civil Lines`,
        city: item.city,
        state: item.state,
        pincode: String(400001 + (i % 800)),
        foodPreference: item.food || 'Veg',
        profileCompleted: true,
        profileCompletionPercentage: 100
      });

      await student.save();
      createdStudentRecords.push(student);

      // Link student to Room
      const targetRoom = roomDocMap[item.room];
      if (targetRoom) {
        targetRoom.students.push(student._id);
        targetRoom.status = 'occupied';
      }

      // Generate realistic Payment record for November 2026
      const isPaid = (i % 3 !== 2); // ~67% paid, 33% pending
      if (isPaid) {
        paidCount++;
        const paidDt = new Date(`2026-11-0${(i % 5) + 2}T10:30:00Z`);
        const rentUtr = toDeterministic12DigitUtr(`UPI-RNT-${item.room}${item.suffix.toUpperCase()}`, { month: '2026-11', paidDate: paidDt });
        const messUtr = toDeterministic12DigitUtr(`UPI-MSS-${item.room}${item.suffix.toUpperCase()}`, { month: '2026-11', paidDate: paidDt });
        const payRecord = new Payment({
          student: student._id,
          room: targetRoom ? targetRoom._id : null,
          amount: 8500,
          onlineAmount: 8500,
          cashAmount: 0,
          penaltyAmount: 0,
          month: '2026-11',
          status: 'paid',
          hasScreenshot: true,
          rentTransactionId: rentUtr,
          messTransactionId: messUtr,
          normalizedUtrs: [rentUtr, messUtr].filter(Boolean),
          paymentDateTime: paidDt,
          paidDate: paidDt,
          dueDate: new Date('2026-11-10T23:59:59Z')
        });
        await payRecord.save();
      } else {
        pendingCount++;
        const payRecord = new Payment({
          student: student._id,
          room: targetRoom ? targetRoom._id : null,
          amount: 8500,
          onlineAmount: 0,
          cashAmount: 0,
          penaltyAmount: 0,
          month: '2026-11',
          status: 'pending',
          hasScreenshot: false,
          dueDate: new Date('2026-11-10T23:59:59Z')
        });
        await payRecord.save();
      }
    }

    // Save all rooms with their new occupants
    for (const num of standardRoomNumbers) {
      const room = roomDocMap[num];
      if (room) {
        room.status = 'occupied';
        await room.save();
      }
    }

    // 3. Create realistic active complaints
    const wardenUser = await User.findOne({ role: 'warden' });
    const sampleRoom104 = roomDocMap[104];
    const sampleStudent104a = createdStudentRecords.find(s => s.username === 'stu104a');

    const sampleRoom208 = roomDocMap[208];
    const sampleStudent208a = createdStudentRecords.find(s => s.username === 'stu208a');

    const sampleRoom216 = roomDocMap[216];
    const sampleStudent216a = createdStudentRecords.find(s => s.username === 'stu216a');

    const sampleRoom112 = roomDocMap[112];
    const sampleStudent112a = createdStudentRecords.find(s => s.username === 'stu112a');

    if (sampleStudent104a && sampleRoom104) {
      await new Complaint({
        student: sampleStudent104a._id,
        room: sampleRoom104._id,
        title: 'Bathroom tap leaking slowly',
        description: 'The hot water tap in the attached bathroom has a slight drip even when tightly closed.',
        category: 'maintenance',
        priority: 'low',
        status: 'open',
        aiAnalysis: {
          severity: 'low',
          suggestedStaff: 'Plumber',
          estimatedResolutionTime: '2-4 hours',
          confidenceScore: 92
        }
      }).save();
    }

    if (sampleStudent208a && sampleRoom208) {
      await new Complaint({
        student: sampleStudent208a._id,
        room: sampleRoom208._id,
        title: 'Study desk chair wheel wobbly',
        description: 'One castor wheel of the study chair came loose, needs tightening or screw replacement.',
        category: 'maintenance',
        priority: 'medium',
        status: 'open',
        aiAnalysis: {
          severity: 'medium',
          suggestedStaff: 'Carpenter',
          estimatedResolutionTime: '1 day',
          confidenceScore: 88
        }
      }).save();
    }

    if (sampleStudent216a && sampleRoom216) {
      await new Complaint({
        student: sampleStudent216a._id,
        room: sampleRoom216._id,
        title: 'Wi-Fi router signal fluctuates in corner',
        description: 'Wi-Fi access point in 2nd floor corridor drops connectivity occasionally near desk 2.',
        category: 'utilities',
        priority: 'medium',
        status: 'open',
        aiAnalysis: {
          severity: 'medium',
          suggestedStaff: 'IT Support',
          estimatedResolutionTime: '4-6 hours',
          confidenceScore: 85
        }
      }).save();
    }

    if (sampleStudent112a && sampleRoom112) {
      await new Complaint({
        student: sampleStudent112a._id,
        room: sampleRoom112._id,
        title: 'Ceiling fan regulator stuck at maximum',
        description: 'The wall regulator cannot decrease the fan speed, currently running at full speed.',
        category: 'utilities',
        priority: 'high',
        status: 'in-progress',
        wardenResponse: 'Electrician scheduled for inspection today at 4:30 PM.',
        aiAnalysis: {
          severity: 'high',
          suggestedStaff: 'Electrician',
          estimatedResolutionTime: '2-3 hours',
          confidenceScore: 95
        }
      }).save();
    }

    // 4. Create active service poll
    if (wardenUser) {
      await new Poll({
        title: 'Plumber Visit Scheduled for Tomorrow',
        description: 'Plumber visit scheduled for tomorrow: Does your bathroom need tap or drain inspection?',
        category: 'plumber',
        options: ['Yes (Need repair / inspection)', 'No (All fittings working fine)'],
        createdBy: wardenUser._id,
        status: 'active',
        scheduledDate: new Date(Date.now() + 24 * 60 * 60 * 1000)
      }).save();
    }

    const totalRooms = await Room.countDocuments();
    const occupiedRooms = await Room.countDocuments({ status: 'occupied' });
    const vacantRooms = await Room.countDocuments({ status: 'vacant' });
    const totalStudents = await User.countDocuments({ role: 'student' });

    console.log(`✅ Populated ${totalStudents} Indian students across ${occupiedRooms} rooms!`);

    await logAuditAction({
      req,
      action: 'DB_POPULATED',
      targetType: 'System',
      details: { totalStudents, occupiedRooms }
    });

    await invalidateCacheKeys('owner:dashboard', 'rooms:all', 'polls:', 'reports:', 'ai:', 'auth:user:');
    res.json({
      success: true,
      message: 'All 39 hostel rooms have been fully populated with authentic Indian students.',
      summary: {
        totalRooms,
        occupiedRooms,
        vacantRooms,
        totalStudents,
        payments: {
          paidCount,
          pendingCount,
          totalPayments: paidCount + pendingCount,
          totalRevenuePaid: paidCount * 8500,
          totalRevenuePending: pendingCount * 8500
        },
        complaintsCount: 4,
        pollsCount: 1
      }
    });
  } catch (error) {
    return sendSafeError(res, error, 'Error populating Indian students.');
  }
});

module.exports = router;

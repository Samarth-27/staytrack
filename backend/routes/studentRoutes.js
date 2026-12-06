// backend/routes/studentRoutes.js
const express = require('express');
const rateLimit = require('express-rate-limit');
const { verifyToken, checkRole } = require('../middleware/auth');
const { validateImageDataUri, sendSafeError } = require('../middleware/security');

const paymentSubmitLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many payment submission requests. Please wait a few minutes.' }
});
const User = require('../models/User');
const Room = require('../models/Room');
const Payment = require('../models/Payment');
const Complaint = require('../models/Complaint');
const { generateMissingPayments } = require('../utils/paymentGenerator');
const { formatPaymentsForClient } = require('../utils/helpers');
const { invalidateCacheKeys } = require('../utils/cacheService');
const { logAuditAction } = require('../utils/auditLogger');
const {
  normalizeUtr,
  isPlausibleTransactionId,
  computeDataUriSha256,
  detectDuplicateProof
} = require('../utils/bankReconciler');
const { decodeUpiTxnTimestamp } = require('../utils/paymentMlModel');

const router = express.Router();

const ALLOWED_GENDERS = new Set(['Male', 'Female', 'Other', '']);
const ALLOWED_BLOOD_GROUPS = new Set(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', '']);
const ALLOWED_STUDY_STATUSES = new Set([
  'Pursuing Degree',
  'Internship / Job',
  'Preparing for Competitive Exams',
  'Distance / Online Learning',
  'Completed / Other',
  ''
]);
const ALLOWED_FOOD_PREFS = new Set(['Veg', 'Non-Veg', 'Jain', 'Eggetarian', '']);
const ALLOWED_COMPLAINT_CATEGORIES = new Set(['maintenance', 'cleanliness', 'utilities', 'other']);
const ALLOWED_COMPLAINT_PRIORITIES = new Set(['low', 'medium', 'high']);
const ALLOWED_PAYMENT_MODES = new Set(['online', 'cash', '']);
const ALLOWED_PAYMENT_PLANS = new Set(['custom', 'full_online', 'full_cash', 'half_split', 'half_fee', 'mess_only', 'rent_only']);
const ALLOWED_HALF_MODES = new Set(['online', 'cash', 'split']);

const cleanText = (val, maxLen = 150) => {
  if (val === undefined || val === null) return undefined;
  return String(val).trim().slice(0, maxLen);
};

/**
 * UPDATE PRESENCE STATUS
 */
router.put('/presence', verifyToken, checkRole(['student']), async (req, res) => {
  try {
    const { presenceStatus } = req.body;
    if (!['in_hostel', 'on_leave'].includes(presenceStatus)) {
      return res.status(400).json({ message: 'Invalid presence status' });
    }

    const student = await User.findByIdAndUpdate(
      req.user.userId,
      { presenceStatus },
      { new: true }
    );
    if (!student) return res.status(404).json({ message: 'Student not found' });

    await invalidateCacheKeys('owner:dashboard', 'rooms:all');
    res.json({ message: 'Presence status updated', presenceStatus: student.presenceStatus });
  } catch (error) {
    return sendSafeError(res, error, 'Error updating presence status.');
  }
});

/**
 * GET STUDENT PROFILE
 */
router.get('/profile', verifyToken, checkRole(['student']), async (req, res) => {
  try {
    const student = await User.findById(req.user.userId).select('-password');
    if (!student) return res.status(404).json({ message: 'Student not found' });

    if (student.profileCompletionPercentage === undefined || student.profileCompletionPercentage === 0) {
      student.calculateProfileCompletion();
      await student.save();
    }

    let room = null;
    if (student.roomNumber) {
      room = await Room.findOne({ roomNumber: student.roomNumber }).populate('students', 'name phone email username');
    }
    res.json({ student, room });
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching profile.');
  }
});

/**
 * UPDATE STUDENT PROFILE (KYC, STUDY STATUS & ACADEMICS)
 */
router.put('/profile', verifyToken, checkRole(['student']), async (req, res) => {
  try {
    const student = await User.findById(req.user.userId);
    if (!student) {
      return res.status(404).json({
        message: 'Student account not found.'
      });
    }

    const {
      name, phone, email, aadharNumber, dob, gender, bloodGroup,
      studyStatus, collegeName, course, branch, currentYear, enrollmentNumber,
      fatherName, fatherPhone, motherName, motherPhone,
      guardianName, guardianRelation, guardianPhone, guardianEmail,
      emergencyContactName, emergencyContactRelation, emergencyContactPhone,
      permanentAddress, city, state, pincode,
      foodPreference, vehicleNumber, medicalConditions
    } = req.body;

    // Validate 12-digit Aadhaar
    if (aadharNumber !== undefined && aadharNumber !== null && String(aadharNumber).trim() !== '') {
      const cleanAadhar = String(aadharNumber).replace(/[\s-]/g, '');
      if (!/^\d{12}$/.test(cleanAadhar)) {
        return res.status(400).json({ message: 'Aadhaar number must be a valid 12-digit number.' });
      }
      student.aadharNumber = cleanAadhar;
    }

    // Validate 10-digit phone numbers
    const phoneChecks = [
      ['phone', phone, 'Phone number'],
      ['guardianPhone', guardianPhone, 'Guardian phone number'],
      ['emergencyContactPhone', emergencyContactPhone, 'Emergency contact phone number'],
      ['fatherPhone', fatherPhone, 'Father phone number'],
      ['motherPhone', motherPhone, 'Mother phone number']
    ];
    for (const [field, rawVal, label] of phoneChecks) {
      if (rawVal !== undefined && rawVal !== null && String(rawVal).trim() !== '') {
        const cleaned = String(rawVal).replace(/[\s-]/g, '');
        if (!/^\d{10}$/.test(cleaned)) {
          return res.status(400).json({ message: `${label} must be a valid 10-digit number.` });
        }
        student[field] = cleaned;
      }
    }

    // Validate 6-digit pincode
    if (pincode !== undefined && pincode !== null && String(pincode).trim() !== '') {
      const cleanPin = String(pincode).replace(/\s/g, '');
      if (!/^\d{6}$/.test(cleanPin)) {
        return res.status(400).json({ message: 'PIN code must be a valid 6-digit number.' });
      }
      student.pincode = cleanPin;
    }

    // Validate emails
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (email !== undefined && String(email).trim() !== '') {
      const cleanEmail = String(email).trim().slice(0, 120);
      if (!emailRegex.test(cleanEmail)) {
        return res.status(400).json({ message: 'Invalid email address.' });
      }
      student.email = cleanEmail;
    }
    if (guardianEmail !== undefined && String(guardianEmail).trim() !== '') {
      const cleanGEmail = String(guardianEmail).trim().slice(0, 120);
      if (!emailRegex.test(cleanGEmail)) {
        return res.status(400).json({ message: 'Invalid guardian email address.' });
      }
      student.guardianEmail = cleanGEmail;
    }

    // Validate enums
    if (gender !== undefined) {
      if (!ALLOWED_GENDERS.has(gender)) return res.status(400).json({ message: 'Invalid gender value.' });
      student.gender = gender;
    }
    if (bloodGroup !== undefined) {
      if (!ALLOWED_BLOOD_GROUPS.has(bloodGroup)) return res.status(400).json({ message: 'Invalid blood group.' });
      student.bloodGroup = bloodGroup;
    }
    if (studyStatus !== undefined) {
      if (!ALLOWED_STUDY_STATUSES.has(studyStatus)) return res.status(400).json({ message: 'Invalid study status.' });
      student.studyStatus = studyStatus;
    }
    if (foodPreference !== undefined) {
      if (!ALLOWED_FOOD_PREFS.has(foodPreference)) return res.status(400).json({ message: 'Invalid food preference.' });
      student.foodPreference = foodPreference;
    }

    if (name && String(name).trim()) student.name = cleanText(name, 80);
    if (dob !== undefined) student.dob = cleanText(dob, 30);
    if (collegeName !== undefined) student.collegeName = cleanText(collegeName, 150);
    if (course !== undefined) student.course = cleanText(course, 80);
    if (branch !== undefined) student.branch = cleanText(branch, 80);
    if (currentYear !== undefined) student.currentYear = cleanText(currentYear, 40);
    if (enrollmentNumber !== undefined) student.enrollmentNumber = cleanText(enrollmentNumber, 60);

    if (fatherName !== undefined) student.fatherName = cleanText(fatherName, 80);
    if (motherName !== undefined) student.motherName = cleanText(motherName, 80);
    if (guardianName !== undefined) student.guardianName = cleanText(guardianName, 80);
    if (guardianRelation !== undefined) student.guardianRelation = cleanText(guardianRelation, 50);

    if (emergencyContactName !== undefined) student.emergencyContactName = cleanText(emergencyContactName, 80);
    if (emergencyContactRelation !== undefined) student.emergencyContactRelation = cleanText(emergencyContactRelation, 50);

    if (permanentAddress !== undefined) student.permanentAddress = cleanText(permanentAddress, 300);
    if (city !== undefined) student.city = cleanText(city, 80);
    if (state !== undefined) student.state = cleanText(state, 80);
    if (vehicleNumber !== undefined) student.vehicleNumber = cleanText(vehicleNumber, 30);
    if (medicalConditions !== undefined) student.medicalConditions = cleanText(medicalConditions, 300);

    student.calculateProfileCompletion();
    student.profileUpdatedAt = new Date();

    await student.save();

    const updatedProfile = await User.findById(student._id).select('-password');
    let room = null;
    if (updatedProfile.roomNumber) {
      room = await Room.findOne({ roomNumber: updatedProfile.roomNumber }).populate('students', 'name phone email username');
    }

    res.json({
      message: 'Student profile updated successfully',
      student: updatedProfile,
      room
    });
  } catch (error) {
    return sendSafeError(res, error, 'Error updating student profile.');
  }
});

/**
 * SUBMIT COMPLAINT
 */
router.post('/complaint', verifyToken, checkRole(['student']), async (req, res) => {
  try {
    const { title, description, category, priority } = req.body;
    if (!title || !description || !category) {
      return res.status(400).json({ message: 'Title, description, and category are required.' });
    }

    if (!ALLOWED_COMPLAINT_CATEGORIES.has(category)) {
      return res.status(400).json({ message: 'Invalid complaint category.' });
    }

    const safePriority = ALLOWED_COMPLAINT_PRIORITIES.has(priority) ? priority : 'medium';

    const student = await User.findById(req.user.userId);
    if (!student) {
      return res.status(404).json({ message: 'Student account not found.' });
    }

    let room = null;
    if (student.roomNumber) {
      room = await Room.findOne({ roomNumber: student.roomNumber });
    }

    if (!room) {
      return res.status(400).json({
        message: 'No valid room assigned. Please contact the warden to allocate your room.'
      });
    }

    const cleanTitle = cleanText(title, 150);
    const cleanDescription = cleanText(description, 2000);
    if (!cleanTitle || !cleanDescription) {
      return res.status(400).json({ message: 'Complaint title and description cannot be empty.' });
    }

    const complaint = new Complaint({
      student: req.user.userId,
      room: room._id,
      title: cleanTitle,
      description: cleanDescription,
      category,
      priority: safePriority
    });

    await complaint.save();

    await invalidateCacheKeys('owner:dashboard', 'reports:complaints', 'ai:predictions');
    const analyzeComplaint = require('../utils/aiComplaintAnalyzer');
    analyzeComplaint(complaint._id, cleanTitle, cleanDescription).catch(err => console.error('AI Analysis trigger error:', err));

    res.status(201).json({ message: 'Complaint submitted', complaint });
  } catch (error) {
    return sendSafeError(res, error, 'Error submitting complaint.');
  }
});

/**
 * GET MY COMPLAINTS
 */
router.get('/complaints', verifyToken, checkRole(['student']), async (req, res) => {
  try {
    const complaints = await Complaint.find({ student: req.user.userId })
      .populate('room', 'roomNumber')
      .sort({ createdAt: -1 });
    res.json(complaints);
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching complaints.');
  }
});

/**
 * MAKE PAYMENT
 * Strictly validates payment modes, uploaded proof images (MIME + binary magic bytes + size),
 * and computes totals on the backend (never trusting client-submitted amounts).
 */
router.post('/payment', verifyToken, checkRole(['student']), paymentSubmitLimiter, async (req, res) => {
  try {
    const {
      month,
      paymentPlan = 'custom',
      halfMode = 'online',
      messMode = '',
      rentMode = '',
      messTransactionId,
      messScreenshotUrl,
      rentTransactionId,
      rentScreenshotUrl,
      paymentDateTime,
      messProofDHash,
      rentProofDHash
    } = req.body;

    const monthRegex = /^\d{4}-(0[1-9]|1[0-2])$/;
    if (!month || !monthRegex.test(month)) {
      return res.status(400).json({ message: 'Invalid month format. Use YYYY-MM (01-12).' });
    }

    const currentMonthStr = new Date().toISOString().slice(0, 7);
    if (month > currentMonthStr) {
      return res.status(400).json({ message: 'Cannot submit payments for future months.' });
    }

    if (!ALLOWED_PAYMENT_PLANS.has(paymentPlan)) {
      return res.status(400).json({ message: 'Invalid payment plan specified.' });
    }
    if (!ALLOWED_PAYMENT_MODES.has(messMode) || !ALLOWED_PAYMENT_MODES.has(rentMode)) {
      return res.status(400).json({ message: 'Invalid payment mode specified.' });
    }
    if (paymentPlan === 'half_fee' && !ALLOWED_HALF_MODES.has(halfMode)) {
      return res.status(400).json({ message: 'Invalid half-fee payment mode specified.' });
    }

    if (messScreenshotUrl) {
      const checkMessImg = validateImageDataUri(messScreenshotUrl);
      if (!checkMessImg.valid) {
        return res.status(400).json({ message: `Mess proof upload rejected: ${checkMessImg.reason}` });
      }
    }

    if (rentScreenshotUrl) {
      const checkRentImg = validateImageDataUri(rentScreenshotUrl);
      if (!checkRentImg.valid) {
        return res.status(400).json({ message: `Rent proof upload rejected: ${checkRentImg.reason}` });
      }
    }

    const student = await User.findById(req.user.userId);
    let room = null;
    if (student.roomNumber) {
      room = await Room.findOne({ roomNumber: student.roomNumber });
    }
    const roomId = room ? room._id : null;

    let payment = await Payment.findOne({ student: req.user.userId, month });
    if (payment && payment.status === 'paid') {
      return res.status(400).json({ message: 'Payment for this month has already been verified and paid.' });
    }

    const penalty = payment ? (Number(payment.penaltyAmount) || 0) : 0;
    const messFee = 5000;
    const baseRentFee = room?.rentAmount || 3500;
    const fullBillBase = messFee + baseRentFee;
    const fullBillTotal = fullBillBase + penalty;

    const prevOnline = payment ? (Number(payment.onlineAmount) || 0) : 0;
    const prevCash = payment ? (Number(payment.cashAmount) || 0) : 0;
    const prevTotal = prevOnline + prevCash;
    const remainingDue = Math.max(0, fullBillTotal - prevTotal);

    let addOnline = 0;
    let addCash = 0;
    let requiresOnlineProof = false;

    if (paymentPlan === 'full_online') {
      addOnline = remainingDue;
      requiresOnlineProof = true;
    } else if (paymentPlan === 'full_cash') {
      addCash = remainingDue;
    } else if (paymentPlan === 'half_split') {
      addOnline = Math.ceil(remainingDue / 2);
      addCash = remainingDue - addOnline;
      requiresOnlineProof = addOnline > 0;
    } else if (paymentPlan === 'half_fee') {
      const targetHalf = Math.min(remainingDue, Math.ceil(fullBillTotal / 2));
      if (halfMode === 'online') {
        addOnline = targetHalf;
        requiresOnlineProof = true;
      } else if (halfMode === 'cash') {
        addCash = targetHalf;
      } else {
        addOnline = Math.ceil(targetHalf / 2);
        addCash = targetHalf - addOnline;
        requiresOnlineProof = addOnline > 0;
      }
    } else if (paymentPlan === 'mess_only') {
      const amt = Math.min(remainingDue, messFee);
      if (messMode === 'cash') addCash = amt;
      else {
        addOnline = amt;
        requiresOnlineProof = true;
      }
    } else if (paymentPlan === 'rent_only') {
      const amt = Math.min(remainingDue, baseRentFee + penalty);
      if (rentMode === 'cash') addCash = amt;
      else {
        addOnline = amt;
        requiresOnlineProof = true;
      }
    } else {
      if (!messMode && !rentMode) {
        return res.status(400).json({ message: 'Please select payment mode for mess or rent.' });
      }
      const rentWithPenalty = baseRentFee + penalty;
      const rawOnline = (messMode === 'online' ? messFee : 0) + (rentMode === 'online' ? rentWithPenalty : 0);
      const rawCash = (messMode === 'cash' ? messFee : 0) + (rentMode === 'cash' ? rentWithPenalty : 0);
      if (rawOnline + rawCash > remainingDue && remainingDue > 0) {
        addOnline = Math.min(rawOnline, remainingDue);
        addCash = Math.min(rawCash, Math.max(0, remainingDue - addOnline));
      } else {
        addOnline = rawOnline;
        addCash = rawCash;
      }
      if (messMode === 'online' && !messTransactionId && !messScreenshotUrl) {
        return res.status(400).json({ message: 'Transaction ID or screenshot is required for online mess payment.' });
      }
      if (rentMode === 'online' && !rentTransactionId && !rentScreenshotUrl) {
        return res.status(400).json({ message: 'Transaction ID or screenshot is required for online rent payment.' });
      }
    }

    if (requiresOnlineProof && !messTransactionId && !messScreenshotUrl && !rentTransactionId && !rentScreenshotUrl) {
      return res.status(400).json({ message: 'Transaction ID or screenshot proof is required for online payments.' });
    }

    if (addOnline + addCash <= 0) {
      return res.status(400).json({ message: 'No remaining fee balance to pay for this month.' });
    }

    const nextOnline = prevOnline + addOnline;
    const nextCash = prevCash + addCash;
    const cleanMessTx = cleanText(messTransactionId, 80);
    const cleanRentTx = cleanText(rentTransactionId, 80);
    if (cleanMessTx) {
      const utrCheck = isPlausibleTransactionId(cleanMessTx);
      if (!utrCheck.valid) {
        return res.status(400).json({ message: utrCheck.reason });
      }
    }
    if (cleanRentTx) {
      const utrCheck = isPlausibleTransactionId(cleanRentTx);
      if (!utrCheck.valid) {
        return res.status(400).json({ message: `Rent ${utrCheck.reason}` });
      }
    }
    const nextMessShot = messScreenshotUrl || payment?.messScreenshotUrl || undefined;
    const nextRentShot = rentScreenshotUrl || payment?.rentScreenshotUrl || undefined;
    const hasScreenshot = Boolean(nextMessShot || nextRentShot || payment?.screenshotUrl);

    // Parse exact student-supplied payment timestamp (from UPI / Bank app)
    let parsedPaymentDateTime = payment?.paymentDateTime || null;
    if (paymentDateTime) {
      const candidateDt = new Date(paymentDateTime);
      if (isNaN(candidateDt.getTime())) {
        return res.status(400).json({ message: 'Invalid payment date/time provided.' });
      }
      if (candidateDt.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
        return res.status(400).json({ message: 'Payment date/time cannot be in the future.' });
      }
      parsedPaymentDateTime = candidateDt;
    } else {
      // Auto-decode timestamp from PhonePe TYYMMDDHHMMSS... IDs when manual datetime is omitted
      parsedPaymentDateTime = decodeUpiTxnTimestamp(cleanMessTx) || decodeUpiTxnTimestamp(cleanRentTx) || parsedPaymentDateTime;
    }

    // Compute normalized UTRs and proof digests for duplicate / friend-receipt detection
    const nextMessSha = messScreenshotUrl ? computeDataUriSha256(messScreenshotUrl) : payment?.messProofSha256;
    const nextRentSha = rentScreenshotUrl ? computeDataUriSha256(rentScreenshotUrl) : payment?.rentProofSha256;
    const cleanMessDHash = messProofDHash && /^[0-9a-fA-F]{16}$/.test(String(messProofDHash))
      ? String(messProofDHash).toLowerCase()
      : payment?.messProofDHash;
    const cleanRentDHash = rentProofDHash && /^[0-9a-fA-F]{16}$/.test(String(rentProofDHash))
      ? String(rentProofDHash).toLowerCase()
      : payment?.rentProofDHash;

    const mergedUtrs = [...new Set([
      ...(payment?.normalizedUtrs || []),
      normalizeUtr(cleanMessTx),
      normalizeUtr(cleanRentTx)
    ].filter((u) => u.length >= 6))];

    const duplicateResult = await detectDuplicateProof({
      PaymentModel: Payment,
      studentId: req.user.userId,
      excludePaymentId: payment?._id || null,
      candidateUtrs: [cleanMessTx, cleanRentTx].filter(Boolean),
      candidateSha256s: [
        messScreenshotUrl ? nextMessSha : '',
        rentScreenshotUrl ? nextRentSha : ''
      ].filter(Boolean),
      candidateDHashes: [
        messScreenshotUrl ? cleanMessDHash : '',
        rentScreenshotUrl ? cleanRentDHash : ''
      ].filter(Boolean)
    });

    if (payment) {
      payment.status = 'pending_verification';
      if (cleanMessTx) payment.messTransactionId = cleanMessTx;
      if (messScreenshotUrl) payment.messScreenshotUrl = messScreenshotUrl;
      if (cleanRentTx) payment.rentTransactionId = cleanRentTx;
      if (rentScreenshotUrl) payment.rentScreenshotUrl = rentScreenshotUrl;
      payment.onlineAmount = nextOnline;
      payment.cashAmount = nextCash;
      payment.amount = fullBillBase;
      payment.hasScreenshot = hasScreenshot;
      if (parsedPaymentDateTime) payment.paymentDateTime = parsedPaymentDateTime;
      payment.submittedAt = new Date();
      payment.normalizedUtrs = mergedUtrs;
      if (nextMessSha) payment.messProofSha256 = nextMessSha;
      if (nextRentSha) payment.rentProofSha256 = nextRentSha;
      if (cleanMessDHash) payment.messProofDHash = cleanMessDHash;
      if (cleanRentDHash) payment.rentProofDHash = cleanRentDHash;
      if (duplicateResult.isDuplicate) {
        payment.duplicateAlert = duplicateResult;
      }
      await payment.save();
    } else {
      payment = new Payment({
        student: req.user.userId,
        room: roomId,
        month,
        status: 'pending_verification',
        messTransactionId: cleanMessTx,
        messScreenshotUrl: nextMessShot,
        rentTransactionId: cleanRentTx,
        rentScreenshotUrl: nextRentShot,
        onlineAmount: nextOnline,
        cashAmount: nextCash,
        amount: fullBillBase,
        hasScreenshot,
        paymentDateTime: parsedPaymentDateTime,
        submittedAt: new Date(),
        normalizedUtrs: mergedUtrs,
        messProofSha256: nextMessSha,
        rentProofSha256: nextRentSha,
        messProofDHash: cleanMessDHash,
        rentProofDHash: cleanRentDHash,
        duplicateAlert: duplicateResult.isDuplicate ? duplicateResult : { isDuplicate: false, severity: 'none', reasons: [] }
      });
      await payment.save();
    }

    if (duplicateResult.isDuplicate) {
      await logAuditAction({
        req,
        action: 'DUPLICATE_RECEIPT_FLAGGED',
        targetType: 'Payment',
        targetId: payment._id,
        details: {
          month,
          reasons: duplicateResult.reasons,
          matchedStudentName: duplicateResult.matchedStudentName
        }
      });
    }

    if (messScreenshotUrl || rentScreenshotUrl) {
      const processReceiptOCR = require('../utils/aiOcrService');
      if (messScreenshotUrl) {
        processReceiptOCR(payment._id, 'mess', messScreenshotUrl).catch(err => console.error('AI OCR (mess) trigger error:', err));
      }
      if (rentScreenshotUrl) {
        processReceiptOCR(payment._id, 'rent', rentScreenshotUrl).catch(err => console.error('AI OCR (rent) trigger error:', err));
      }
    }

    await invalidateCacheKeys('owner:dashboard', 'reports:payments', 'reports:revenue', 'ai:predictions');
    res.json({
      message: duplicateResult.isDuplicate
        ? 'Payment submitted, but flagged for duplicate receipt/UTR review.'
        : 'Payment recorded',
      duplicateWarning: duplicateResult.isDuplicate ? duplicateResult : null,
      payment: formatPaymentsForClient([payment])[0]
    });
  } catch (error) {
    return sendSafeError(res, error, 'Error processing payment.');
  }
});

/**
 * GET MY PAYMENT HISTORY
 */
router.get('/payments', verifyToken, checkRole(['student']), async (req, res) => {
  try {
    await generateMissingPayments();

    const payments = await Payment.find({ student: req.user.userId })
      .populate('student', 'name email roomNumber phone enrollmentNumber collegeName')
      .populate('room', 'roomNumber block floor')
      .sort({ createdAt: -1 })
      .lean();

    res.json(formatPaymentsForClient(payments));
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching payments.');
  }
});

module.exports = router;

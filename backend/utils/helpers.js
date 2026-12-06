// backend/utils/helpers.js
const crypto = require('crypto');
const nodemailer = require('nodemailer');

exports.generateSecurePassword = () => {
  const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const numbers = '0123456789';
  const symbols = '!@#$%^&*';
  const allChars = letters + numbers + symbols;

  const chars = [
    letters[crypto.randomInt(0, letters.length)],
    numbers[crypto.randomInt(0, numbers.length)],
    symbols[crypto.randomInt(0, symbols.length)]
  ];

  for (let i = 3; i < 14; i++) {
    chars.push(allChars[crypto.randomInt(0, allChars.length)]);
  }

  // Fisher-Yates shuffle using CSPRNG
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return chars.join('');
};

exports.sendEmail = async (to, subject, text, html) => {
  try {
    if (!process.env.EMAIL_USER || !process.env.EMAIL_PASSWORD) {
      console.log('Email not configured. Skipping email send.');
      return false;
    }
    
    const transporter = nodemailer.createTransport({
      service: process.env.EMAIL_SERVICE || 'gmail',
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASSWORD
      }
    });
    
    await transporter.sendMail({
      from: process.env.EMAIL_FROM || 'noreply@staytrack.com',
      to,
      subject,
      text,
      html
    });
    return true;
  } catch (error) {
    console.error('Email error:', error);
    return false;
  }
};

exports.sendCredentialsEmail = async (user, password) => {
  const subject = 'Your StayTrack Credentials';
  const text = `Hello ${user.name},\n\nYour account has been created/updated.\nUsername: ${user.username}\nPassword: ${password}\n\nPlease change your password after logging in.`;
  return await exports.sendEmail(user.email, subject, text);
};

exports.sendPasswordResetEmail = async (user, password) => {
  const subject = 'StayTrack Password Reset';
  const text = `Hello ${user.name},\n\nYour password has been reset.\nNew Password: ${password}\n\nPlease login and change it immediately.`;
  return await exports.sendEmail(user.email, subject, text);
};

exports.formatCurrency = (amount) => {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR'
  }).format(amount);
};

exports.formatDate = (date) => {
  return new Date(date).toLocaleDateString('en-IN');
};

exports.generatePaymentReport = (payments) => {
  return payments.map(p => ({
    studentId: p.student?._id,
    studentName: p.student?.name,
    amount: p.amount,
    month: p.month,
    status: p.status,
    date: p.paidDate ? exports.formatDate(p.paidDate) : 'N/A'
  }));
};

exports.generateStudentRoster = (students) => {
  return students.map(s => ({
    id: s._id,
    name: s.name,
    username: s.username,
    room: s.roomNumber ? `Room ${s.roomNumber}` : 'Unassigned',
    studyStatus: s.studyStatus || 'Not Specified',
    college: s.collegeName || 'Not Specified',
    course: s.course ? `${s.course} ${s.currentYear || ''}`.trim() : 'N/A',
    aadharNumber: s.aadharNumber ? `XXXX-XXXX-${s.aadharNumber.slice(-4)}` : 'Pending',
    phone: s.phone || 'N/A',
    guardianPhone: s.guardianPhone || s.fatherPhone || 'N/A',
    kycStatus: s.profileCompleted ? 'Complete (100%)' : `${s.profileCompletionPercentage || 0}%`,
    joined: exports.formatDate(s.createdAt)
  }));
};

exports.generateComplaintReport = (complaints) => {
  return complaints.map(c => ({
    id: c._id,
    student: c.student?.name,
    room: c.room?.roomNumber || c.student?.roomNumber,
    category: c.category,
    status: c.status,
    created: exports.formatDate(c.createdAt),
    description: c.description
  }));
};

/**
 * Strips raw base64/URL proof fields from payment list responses and exposes safe boolean flags.
 * Actual proof images are served exclusively through the authenticated screenshot endpoint.
 */
exports.formatPaymentsForClient = (payments) => {
  return (payments || []).map((p) => {
    const obj = typeof p.toObject === 'function' ? p.toObject() : { ...p };
    const hasMessScreenshot = Boolean(obj.messScreenshotUrl);
    const hasRentScreenshot = Boolean(obj.rentScreenshotUrl);
    const hasLegacyScreenshot = Boolean(obj.screenshotUrl);
    delete obj.messScreenshotUrl;
    delete obj.rentScreenshotUrl;
    delete obj.screenshotUrl;
    delete obj.messProofSha256;
    delete obj.rentProofSha256;
    delete obj.messProofDHash;
    delete obj.rentProofDHash;
    return {
      ...obj,
      hasMessScreenshot,
      hasRentScreenshot,
      hasLegacyScreenshot,
      hasScreenshot: Boolean(obj.hasScreenshot || hasMessScreenshot || hasRentScreenshot || hasLegacyScreenshot)
    };
  });
};

/**
 * Computes authoritative room occupancy and vacancy counts directly from active student assignments
 * so partially filled rooms (e.g., 1/2 seats) always count toward available vacancy.
 */
exports.buildLiveRoomsSnapshot = (rooms = [], activeStudents = []) => {
  const byRoom = new Map();
  for (const s of activeStudents) {
    if (s.roomNumber == null) continue;
    const key = Number(s.roomNumber);
    if (!byRoom.has(key)) byRoom.set(key, []);
    byRoom.get(key).push(s);
  }

  let occupiedRooms = 0;
  let vacantRooms = 0;
  let totalCapacity = 0;
  let occupiedSeats = 0;
  let emptySeats = 0;

  const enrichedRooms = rooms.map((r) => {
    const cap = Number(r.capacity) || 2;
    const occupants = byRoom.get(Number(r.roomNumber)) || [];
    const filled = occupants.length;
    const free = Math.max(0, cap - filled);
    const isFull = filled >= cap;

    totalCapacity += cap;
    occupiedSeats += filled;
    emptySeats += free;
    if (isFull) occupiedRooms += 1;
    else vacantRooms += 1;

    return {
      ...r,
      capacity: cap,
      students: occupants,
      occupiedBeds: filled,
      emptyBeds: free,
      status: isFull ? 'occupied' : 'vacant'
    };
  });

  return {
    rooms: enrichedRooms,
    totalRooms: rooms.length,
    occupiedRooms,
    vacantRooms,
    totalCapacity,
    occupiedSeats,
    emptySeats
  };
};

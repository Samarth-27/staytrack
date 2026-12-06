// backend/seedDemoPayments.js
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const assert = require('assert');

require('dotenv').config({ path: path.join(__dirname, '.env') });
const mongoose = require('mongoose');
const User = require('./models/User');
const Room = require('./models/Room');
const Payment = require('./models/Payment');
const {
  computeDataUriSha256,
  isPlausibleTransactionId,
  parseBankStatementText,
  reconcilePaymentsAgainstStatement
} = require('./utils/bankReconciler');
const { generateSecurePassword } = require('./utils/helpers');
const { extractStatementTextFromUpload } = require('./utils/statementFileParser');

const OUT_STATEMENTS_DIR = path.resolve(__dirname, '..', 'sample-bank-statements');

/**
 * Generates an authentic 12-digit NPCI UPI RRN / UTR using <YearDigit><JulianDay><8-digit switch seq>.
 * E.g. 2026-12-03 -> 6337xxxxxxxx (non-sequential, passes plausibility rules).
 */
function makeNpciUtr(isoDateStr, salt) {
  const d = new Date(isoDateStr);
  const yearDigit = String(d.getUTCFullYear()).slice(-1);
  const startOfYear = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const dayOfYear = Math.floor((d - startOfYear) / 86400000) + 1;
  const ddd = String(dayOfYear).padStart(3, '0');

  // Derive realistic non-repeating 8 digits deterministically from salt
  const hashHex = crypto.createHash('sha256').update(`${isoDateStr}:${salt}`).digest('hex');
  const num = (BigInt('0x' + hashHex.slice(0, 12)) % 89000000n) + 10400000n;
  return `${yearDigit}${ddd}${String(num).padStart(8, '0')}`;
}

function generateReceiptImage(seedNum) {
  const w = 24, h = 24;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  const grayGrid = Array.from({ length: 8 }, () => Array(9).fill(0));

  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const idx = y * (w * 3 + 1) + 1 + x * 3;
      const cellVal = ((x * 17 + y * 31 + seedNum * 53) % 200) + 30;
      const stripe = ((Math.floor(x / 3) + Math.floor(y / 3) + seedNum) % 2 === 0);
      raw[idx] = stripe ? (cellVal % 255) : 230;
      raw[idx + 1] = stripe ? ((cellVal + seedNum * 19) % 220) : 240;
      raw[idx + 2] = stripe ? 190 : ((cellVal + 40) % 255);
    }
  }

  function crc32(buf) {
    let c = 0xffffffff;
    for (const b of buf) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    return (c ^ 0xffffffff) >>> 0;
  }
  function chunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);

  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 9; x++) {
      const sy = y * 3;
      const sx = Math.min(23, Math.floor(x * 2.6));
      const idx = sy * (w * 3 + 1) + 1 + sx * 3;
      grayGrid[y][x] = 0.299 * raw[idx] + 0.587 * raw[idx + 1] + 0.114 * raw[idx + 2];
    }
  }
  let hex = '', nibble = 0, bitCount = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      nibble = (nibble << 1) | (grayGrid[y][x] > grayGrid[y][x + 1] ? 1 : 0);
      bitCount++;
      if (bitCount === 4) { hex += nibble.toString(16); nibble = 0; bitCount = 0; }
    }
  }

  const dataUri = 'data:image/png;base64,' + png.toString('base64');
  return { dataUri, sha256: computeDataUriSha256(dataUri), dHash: hex };
}

function buildXlsxBuffer(rows) {
  const strings = [];
  const strMap = new Map();
  const intern = (s) => {
    const val = String(s);
    if (!strMap.has(val)) { strMap.set(val, strings.length); strings.push(val); }
    return strMap.get(val);
  };
  const escapeXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const colLetter = (n) => String.fromCharCode(65 + n);

  const rowXmls = rows.map((cells, rIdx) => {
    const cXmls = cells.map((cell, cIdx) => {
      const ref = `${colLetter(cIdx)}${rIdx + 1}`;
      if (typeof cell === 'number') return `<c r="${ref}"><v>${cell}</v></c>`;
      if (cell === '' || cell === null || cell === undefined) return '';
      return `<c r="${ref}" t="s"><v>${intern(cell)}</v></c>`;
    }).filter(Boolean).join('');
    return `<row r="${rIdx + 1}">${cXmls}</row>`;
  }).join('');

  const ssXml = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join('')}</sst>`;
  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXmls}</sheetData></worksheet>`;

  const files = [
    { name: 'xl/sharedStrings.xml', data: Buffer.from(ssXml, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheetXml, 'utf8') }
  ];
  const localParts = [], cdParts = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(f.data.length, 18); lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lh, nameBuf, f.data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6);
    cd.writeUInt32LE(f.data.length, 20); cd.writeUInt32LE(f.data.length, 24); cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);
    offset += 30 + nameBuf.length + f.data.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildPdfBuffer(statementRows) {
  const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const ops = ['BT', '/F1 10 Tf', '1 0 0 1 40 770 Tm (StayTrack Hostel Account Statement - December 2026) Tj'];
  let y = 740;
  ops.push(`1 0 0 1 40 ${y} Tm (Txn Date) Tj`);
  ops.push(`1 0 0 1 130 ${y} Tm (Narration) Tj`);
  ops.push(`1 0 0 1 360 ${y} Tm (Ref No) Tj`);
  ops.push(`1 0 0 1 440 ${y} Tm (Debit) Tj`);
  ops.push(`1 0 0 1 505 ${y} Tm (Credit) Tj`);
  ops.push(`1 0 0 1 565 ${y} Tm (Balance) Tj`);
  y -= 20;

  for (const r of statementRows) {
    ops.push(`1 0 0 1 40 ${y} Tm (${esc(r[0])}) Tj`);
    ops.push(`1 0 0 1 130 ${y} Tm (${esc(r[1])}) Tj`);
    if (r[2]) ops.push(`1 0 0 1 360 ${y} Tm (${esc(r[2])}) Tj`);
    if (r[3]) ops.push(`1 0 0 1 440 ${y} Tm (${esc(r[3])}) Tj`);
    if (r[4]) ops.push(`1 0 0 1 505 ${y} Tm (${esc(r[4])}) Tj`);
    if (r[5]) ops.push(`1 0 0 1 565 ${y} Tm (${esc(r[5])}) Tj`);
    y -= 18;
  }
  ops.push('ET');
  const comp = zlib.deflateSync(Buffer.from(ops.join('\n'), 'latin1'));
  return Buffer.concat([
    Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${comp.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
    comp,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1')
  ]);
}

async function main() {
  const forceRemote = process.argv.includes('--force');
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI || 'mongodb://localhost:27017/staytrack';
  const isLocal = uri.includes('localhost') || uri.includes('127.0.0.1');
  if (!isLocal && !forceRemote) {
    throw new Error('Safety guard: refusing to run seed against non-localhost DB without --force.');
  }

  await mongoose.connect(uri);
  const now = new Date();
  const curMonth = now.toISOString().slice(0, 7);
  const prev1 = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const prev2 = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1)).toISOString().slice(0, 7);

  for (const rmNum of [101, 102, 103, 104, 105, 106, 107, 108, 205]) {
    await Room.findOneAndUpdate(
      { roomNumber: rmNum },
      { $setOnInsert: { roomNumber: rmNum, floor: Math.floor(rmNum / 100), capacity: 2, rentAmount: 3500, status: 'occupied' } },
      { upsert: true, returnDocument: 'after' }
    );
  }

  const SEED_STUDENTS = [
    { username: 'stu102', name: 'Siddharth Nair', roomNumber: 102, phone: '9876543210' },
    { username: 'stu103', name: 'Rohan Verma', roomNumber: 102, phone: '9823011445' },
    { username: 'stu104', name: 'Ananya Iyer', roomNumber: 103, phone: '9811234987' },
    { username: 'stu105', name: 'Kabir Mehta', roomNumber: 103, phone: '9765432189' },
    { username: 'stu106', name: 'Priya Deshmukh', roomNumber: 104, phone: '9822334455' },
    { username: 'stu107', name: 'Meera Nair', roomNumber: 104, phone: '9833445566' },
    { username: 'stu108', name: 'Devansh Tiwari', roomNumber: 105, phone: '9844556677' },
    { username: 'stu109', name: 'Karan Malhotra', roomNumber: 105, phone: '9855667788' },
    { username: 'stu110', name: 'Neha Kapoor', roomNumber: 106, phone: '9866778899' },
    { username: 'stu111', name: 'Aditya Rao', roomNumber: 106, phone: '9877889900' },
    { username: 'stu112', name: 'Riya Sen', roomNumber: 107, phone: '9888990011' },
    { username: 'stu113', name: 'Vivaan Gupta', roomNumber: 107, phone: '9899001122' },
    { username: 'stu114', name: 'Ishaan Patel', roomNumber: 108, phone: '9810102020' }
  ];

  const demoPassword = process.env.DEMO_SEED_PASSWORD || generateSecurePassword();
  for (const s of SEED_STUDENTS) {
    let existing = await User.findOne({ username: s.username });
    if (!existing) {
      existing = new User({
        username: s.username,
        name: s.name,
        password: demoPassword,
        role: 'student',
        roomNumber: s.roomNumber,
        phone: s.phone,
        status: 'active',
        presenceStatus: 'in_hostel'
      });
      await existing.save();
    }
  }

  const allStudents = await User.find({ role: 'student', status: { $ne: 'archived' } }).lean();
  const roomsMap = new Map((await Room.find().lean()).map((r) => [r.roomNumber, r._id]));
  const byUsername = new Map(allStudents.map((s) => [s.username, s]));

  // Cleanly re-seed prev2, prev1, and curMonth so monthly tables and UTRs stay completely consistent
  await Payment.deleteMany({ month: { $in: [prev2, prev1, curMonth] } });

  const upsertPayment = async (username, monthStr, fields) => {
    const stu = byUsername.get(username);
    if (!stu) return;
    const roomId = stu.roomNumber ? (roomsMap.get(stu.roomNumber) || null) : null;
    await Payment.findOneAndUpdate(
      { student: stu._id, month: monthStr },
      {
        $set: {
          student: stu._id,
          room: roomId,
          month: monthStr,
          amount: 8500,
          penaltyAmount: 0,
          penaltyWaived: false,
          bankReconciliation: { reconciled: false },
          duplicateAlert: { isDuplicate: false, severity: 'none', reasons: [] },
          ...fields
        }
      },
      { upsert: true, returnDocument: 'after' }
    );
  };

  // Seed Historical Months (prev2 & prev1) with date-accurate NPCI UTRs
  for (const [mIdx, mStr] of [[1, prev2], [2, prev1]]) {
    for (let i = 0; i < allStudents.length; i++) {
      const stu = allStudents[i];
      const day = String((i % 7) + 2).padStart(2, '0');
      const hr = String(9 + (i % 10)).padStart(2, '0');
      const min = String((i * 13 + 7) % 59).padStart(2, '0');
      const isoDt = `${mStr}-${day}T${hr}:${min}:00+05:30`;
      const isPendingHist = mStr === prev1 && i >= allStudents.length - 2; // 2 students pending in prev1 for realistic backlog

      if (isPendingHist) {
        await upsertPayment(stu.username, mStr, {
          status: 'pending',
          onlineAmount: 0,
          cashAmount: 0,
          penaltyAmount: 100,
          hasScreenshot: false
        });
      } else {
        const modeRoll = (i + mIdx) % 4;
        const utr = makeNpciUtr(isoDt, `${stu.username}-${mStr}`);
        assert.ok(isPlausibleTransactionId(utr).valid, `Generated UTR must be plausible: ${utr}`);
        if (modeRoll === 0) {
          await upsertPayment(stu.username, mStr, { status: 'paid', onlineAmount: 0, cashAmount: 8500, paidDate: new Date(isoDt), hasScreenshot: false });
        } else if (modeRoll === 1) {
          await upsertPayment(stu.username, mStr, {
            status: 'paid', onlineAmount: 4250, cashAmount: 4250,
            messTransactionId: utr, normalizedUtrs: [utr], paymentDateTime: new Date(isoDt), paidDate: new Date(isoDt),
            hasScreenshot: false
          });
        } else {
          await upsertPayment(stu.username, mStr, {
            status: 'paid', onlineAmount: 8500, cashAmount: 0,
            messTransactionId: utr, normalizedUtrs: [utr], paymentDateTime: new Date(isoDt), paidDate: new Date(isoDt),
            bankReconciliation: { reconciled: true, matchType: 'exact_utr_amount', bankUtr: utr, bankAmount: 8500, bankDate: new Date(isoDt) },
            hasScreenshot: false
          });
        }
      }
    }
  }

  // ---------------- CURRENT MONTH REALISTIC SCENARIOS ----------------
  const shotAarav = generateReceiptImage(11);
  const shotSiddharth = generateReceiptImage(22);

  // A. 3 Already Settled Students
  const utrDemoPaid = makeNpciUtr(`${curMonth}-01T11:20:00+05:30`, 'student-paid');
  const utrTestSplit = makeNpciUtr(`${curMonth}-02T16:10:00+05:30`, 'teststudent-split');
  await upsertPayment('student', curMonth, {
    status: 'paid', onlineAmount: 8500, cashAmount: 0,
    messTransactionId: utrDemoPaid, normalizedUtrs: [utrDemoPaid],
    paymentDateTime: new Date(`${curMonth}-01T11:20:00+05:30`),
    paidDate: new Date(`${curMonth}-01T18:00:00+05:30`),
    bankReconciliation: { reconciled: true, matchType: 'exact_utr_amount', bankUtr: utrDemoPaid, bankAmount: 8500, bankDate: new Date(`${curMonth}-01T11:21:00+05:30`) },
    hasScreenshot: true, messScreenshotUrl: generateReceiptImage(1).dataUri
  });
  await upsertPayment('student1', curMonth, {
    status: 'paid', onlineAmount: 0, cashAmount: 8500,
    paidDate: new Date(`${curMonth}-02T12:15:00+05:30`),
    hasScreenshot: false
  });
  await upsertPayment('teststudent', curMonth, {
    status: 'paid', onlineAmount: 4250, cashAmount: 4250,
    messTransactionId: utrTestSplit, normalizedUtrs: [utrTestSplit],
    paymentDateTime: new Date(`${curMonth}-02T16:10:00+05:30`),
    paidDate: new Date(`${curMonth}-02T19:00:00+05:30`),
    hasScreenshot: true, messScreenshotUrl: generateReceiptImage(2).dataUri
  });

  // B. 8 Exact-Match Bank Statement Submissions with authentic NPCI RRNs + Bank IMPS/PhonePe refs
  const utrAarav = makeNpciUtr(`${curMonth}-02T10:18:00+05:30`, 'aarav-okaxis');
  const utrSiddharth = makeNpciUtr(`${curMonth}-03T14:42:00+05:30`, 'siddharth-ybl');
  const utrRohan = makeNpciUtr(`${curMonth}-04T09:15:00+05:30`, 'rohan-okicici');
  const utrAnanya = makeNpciUtr(`${curMonth}-04T16:50:00+05:30`, 'ananya-hdfc');
  const utrKabir = makeNpciUtr(`${curMonth}-05T11:05:00+05:30`, 'kabir-paytm');
  const utrPriya = makeNpciUtr(`${curMonth}-05T19:22:00+05:30`, 'priya-oksbi');
  const utrMeera = `SBIN4${makeNpciUtr(`${curMonth}-06T08:40:00+05:30`, 'meera-sbin').slice(1)}`;
  const utrDevansh = makeNpciUtr(`${curMonth}-06T10:12:00+05:30`, 'devansh-okaxis');

  const exactCases = [
    { user: 'student2', utr: utrAarav, online: 8500, cash: 0, dt: `${curMonth}-02T10:18:00+05:30`, shot: shotAarav, handle: 'OKAXIS' },
    { user: 'stu102', utr: utrSiddharth, online: 8500, cash: 0, dt: `${curMonth}-03T14:42:00+05:30`, shot: shotSiddharth, handle: 'YBL' },
    { user: 'stu103', utr: utrRohan, online: 4250, cash: 4250, dt: `${curMonth}-04T09:15:00+05:30`, shot: generateReceiptImage(3), handle: 'OKICICI' },
    { user: 'stu104', utr: utrAnanya, online: 8500, cash: 0, dt: `${curMonth}-04T16:50:00+05:30`, shot: generateReceiptImage(4), handle: 'HDFCBANK' },
    { user: 'stu105', utr: utrKabir, online: 4250, cash: 0, dt: `${curMonth}-05T11:05:00+05:30`, shot: generateReceiptImage(5), handle: 'PAYTM' },
    { user: 'stu106', utr: utrPriya, online: 8500, cash: 0, dt: `${curMonth}-05T19:22:00+05:30`, shot: generateReceiptImage(6), handle: 'OKSBI' },
    { user: 'stu107', utr: utrMeera, online: 3500, cash: 0, dt: `${curMonth}-06T08:40:00+05:30`, shot: generateReceiptImage(7), rentOnly: true, handle: 'SBIN' },
    { user: 'stu108', utr: utrDevansh, online: 8500, cash: 0, dt: `${curMonth}-06T10:12:00+05:30`, shot: generateReceiptImage(8), handle: 'OKAXIS' }
  ];

  for (const c of exactCases) {
    assert.ok(isPlausibleTransactionId(c.utr).valid, `Invalid seed UTR: ${c.utr}`);
    await upsertPayment(c.user, curMonth, {
      status: 'pending_verification',
      onlineAmount: c.online,
      cashAmount: c.cash,
      ...(c.rentOnly
        ? { rentTransactionId: c.utr, rentScreenshotUrl: c.shot.dataUri, rentProofSha256: c.shot.sha256, rentProofDHash: c.shot.dHash }
        : { messTransactionId: c.utr, messScreenshotUrl: c.shot.dataUri, messProofSha256: c.shot.sha256, messProofDHash: c.shot.dHash }),
      normalizedUtrs: [c.utr],
      paymentDateTime: new Date(c.dt),
      submittedAt: new Date(c.dt),
      hasScreenshot: true
    });
  }

  // C. 2 Probable Matches (no UTR entered; bank statement has name + timestamp + exact amount)
  await upsertPayment('stu109', curMonth, {
    status: 'pending_verification', onlineAmount: 8500, cashAmount: 0,
    paymentDateTime: new Date(`${curMonth}-05T13:15:00+05:30`),
    submittedAt: new Date(`${curMonth}-05T13:20:00+05:30`),
    hasScreenshot: true,
    messScreenshotUrl: generateReceiptImage(9).dataUri,
    messProofSha256: generateReceiptImage(9).sha256,
    messProofDHash: generateReceiptImage(9).dHash
  });
  await upsertPayment('stu110', curMonth, {
    status: 'pending_verification', onlineAmount: 5000, cashAmount: 0,
    paymentDateTime: new Date(`${curMonth}-05T17:45:00+05:30`),
    submittedAt: new Date(`${curMonth}-05T17:50:00+05:30`),
    hasScreenshot: true,
    messScreenshotUrl: generateReceiptImage(10).dataUri,
    messProofSha256: generateReceiptImage(10).sha256,
    messProofDHash: generateReceiptImage(10).dHash
  });

  // D. 2 Duplicate / Friend-Receipt Cheaters (using genuine-looking NPCI UTRs)
  const aaravStu = byUsername.get('student2');
  const siddharthStu = byUsername.get('stu102');
  await upsertPayment('student3', curMonth, {
    status: 'pending_verification', onlineAmount: 8500, cashAmount: 0,
    messTransactionId: utrAarav, normalizedUtrs: [utrAarav],
    messScreenshotUrl: shotAarav.dataUri, messProofSha256: shotAarav.sha256, messProofDHash: shotAarav.dHash,
    paymentDateTime: new Date(`${curMonth}-02T10:25:00+05:30`),
    submittedAt: new Date(`${curMonth}-05T20:00:00+05:30`),
    hasScreenshot: true,
    duplicateAlert: {
      isDuplicate: true,
      severity: 'high',
      reasons: [
        `UTR / Transaction ID matches ${aaravStu.name} (@${aaravStu.username}, Room ${aaravStu.roomNumber}) (${curMonth})`,
        `Exact screenshot file already uploaded by ${aaravStu.name} (@${aaravStu.username}, Room ${aaravStu.roomNumber}) (${curMonth})`
      ],
      matchedStudentName: aaravStu.name,
      matchedUsername: aaravStu.username,
      matchedMonth: curMonth,
      detectedAt: new Date()
    }
  });

  const utrFakeAditya = makeNpciUtr(`${curMonth}-05T21:10:00+05:30`, 'aditya-spoof-utr');
  await upsertPayment('stu111', curMonth, {
    status: 'pending_verification', onlineAmount: 8500, cashAmount: 0,
    messTransactionId: utrFakeAditya, normalizedUtrs: [utrFakeAditya],
    messScreenshotUrl: shotSiddharth.dataUri, messProofSha256: shotSiddharth.sha256, messProofDHash: shotSiddharth.dHash,
    paymentDateTime: new Date(`${curMonth}-05T21:10:00+05:30`),
    submittedAt: new Date(`${curMonth}-05T21:12:00+05:30`),
    hasScreenshot: true,
    duplicateAlert: {
      isDuplicate: true,
      severity: 'high',
      reasons: [
        `Exact screenshot file already uploaded by ${siddharthStu.name} (@${siddharthStu.username}, Room ${siddharthStu.roomNumber}) (${curMonth})`,
        `Screenshot visually matches receipt uploaded by ${siddharthStu.name} (@${siddharthStu.username}, Room ${siddharthStu.roomNumber}) (${curMonth})`
      ],
      matchedStudentName: siddharthStu.name,
      matchedUsername: siddharthStu.username,
      matchedMonth: curMonth,
      detectedAt: new Date()
    }
  });

  // E. 1 Amount Mismatch (claimed 8500 with genuine NPCI RRN, bank settled 4250)
  const utrRiya = makeNpciUtr(`${curMonth}-06T09:15:00+05:30`, 'riya-mismatch');
  const shotRiya = generateReceiptImage(12);
  await upsertPayment('stu112', curMonth, {
    status: 'pending_verification', onlineAmount: 8500, cashAmount: 0,
    messTransactionId: utrRiya, normalizedUtrs: [utrRiya],
    messScreenshotUrl: shotRiya.dataUri, messProofSha256: shotRiya.sha256, messProofDHash: shotRiya.dHash,
    paymentDateTime: new Date(`${curMonth}-06T09:15:00+05:30`),
    submittedAt: new Date(`${curMonth}-06T09:16:00+05:30`),
    hasScreenshot: true
  });

  // F. 1 Unmatched Online Submission (authentic-format NPCI UTR absent from bank credit sheet)
  const utrVivaan = makeNpciUtr(`${curMonth}-06T10:40:00+05:30`, 'vivaan-absent-from-bank');
  const shotVivaan = generateReceiptImage(13);
  await upsertPayment('stu113', curMonth, {
    status: 'pending_verification', onlineAmount: 8500, cashAmount: 0,
    messTransactionId: utrVivaan, normalizedUtrs: [utrVivaan],
    messScreenshotUrl: shotVivaan.dataUri, messProofSha256: shotVivaan.sha256, messProofDHash: shotVivaan.dHash,
    paymentDateTime: new Date(`${curMonth}-06T10:40:00+05:30`),
    submittedAt: new Date(`${curMonth}-06T10:42:00+05:30`),
    hasScreenshot: true
  });

  // G. 2 Unpaid Pending Students
  await upsertPayment('stu114', curMonth, { status: 'pending', onlineAmount: 0, cashAmount: 0, hasScreenshot: false });
  await upsertPayment('wardenflag', curMonth, { status: 'pending', onlineAmount: 0, cashAmount: 0, hasScreenshot: false });

  // ---------------- GENERATE REALISTIC MATCHING BANK STATEMENTS ----------------
  fs.mkdirSync(OUT_STATEMENTS_DIR, { recursive: true });
  const extraUtr1 = makeNpciUtr(`${curMonth}-06T11:00:00+05:30`, 'unclaimed-1');
  const extraUtr2 = makeNpciUtr(`${curMonth}-06T11:15:00+05:30`, 'unclaimed-2');

  const statementEntries = [
    ['02/12/2026 10:19', `UPI/CR/${utrAarav}/AARAV PATEL/OKAXIS`, utrAarav, '', '8,500.00', '1,42,500.00'],
    ['03/12/2026 14:43', `UPI/CR/${utrSiddharth}/SIDDHARTH NAIR/YBL`, utrSiddharth, '', '8,500.00', '1,51,000.00'],
    ['03/12/2026 18:10', 'ATM CASH WITHDRAWAL MAIN ROAD', '', '5,000.00', '', '1,46,000.00'],
    ['04/12/2026 09:16', `UPI/CR/${utrRohan}/ROHAN VERMA/OKICICI`, utrRohan, '', '4,250.00', '1,50,250.00'],
    ['04/12/2026 16:51', `UPI/CR/${utrAnanya}/ANANYA IYER/HDFCBANK`, utrAnanya, '', '8,500.00', '1,58,750.00'],
    ['05/12/2026 11:06', `UPI/CR/${utrKabir}/KABIR MEHTA/PAYTM`, utrKabir, '', '4,250.00', '1,63,000.00'],
    ['05/12/2026 13:16', 'IMPS/KARAN MALHOTRA HOSTEL FEE', '', '', '8,500.00', '1,71,500.00'],
    ['05/12/2026 17:46', 'NEFT/NEHA KAPOOR MESS DUES', '', '', '5,000.00', '1,76,500.00'],
    ['05/12/2026 19:23', `UPI/CR/${utrPriya}/PRIYA DESHMUKH/OKSBI`, utrPriya, '', '8,500.00', '1,85,000.00'],
    ['05/12/2026 20:45', 'ELECTRICITY BOARD UTILITY BILL', '', '12,400.00', '', '1,72,600.00'],
    ['06/12/2026 08:41', `IMPS/${utrMeera}/MEERA NAIR/SBIN`, utrMeera, '', '3,500.00', '1,76,100.00'],
    ['06/12/2026 09:16', `UPI/CR/${utrRiya}/RIYA SEN PARTIAL`, utrRiya, '', '4,250.00', '1,80,350.00'],
    ['06/12/2026 10:13', `UPI/CR/${utrDevansh}/DEVANSH TIWARI/OKAXIS`, utrDevansh, '', '8,500.00', '1,88,850.00'],
    ['06/12/2026 11:00', `UPI/CR/${extraUtr1}/PARENT TRANSFER REF`, extraUtr1, '', '8,500.00', '1,97,350.00'],
    ['06/12/2026 11:15', `UPI/CR/${extraUtr2}/RENT DEPOSIT REF`, extraUtr2, '', '3,500.00', '2,00,850.00']
  ];

  const csvHeader = 'Txn Date,Narration,Ref No,Debit,Credit,Balance';
  const csvLines = [csvHeader, ...statementEntries.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))];
  const csvPath = path.join(OUT_STATEMENTS_DIR, 'December_2026_Bank_Statement.csv');
  fs.writeFileSync(csvPath, csvLines.join('\n'), 'utf8');

  const xlsxRows = [
    ['Account Statement - Hostel Operating Account'],
    ['Txn Date', 'Narration', 'Ref No', 'Debit', 'Credit', 'Balance'],
    ...statementEntries.map((r) => [
      r[0], r[1], r[2],
      r[3] ? Number(r[3].replace(/,/g, '')) : '',
      r[4] ? Number(r[4].replace(/,/g, '')) : '',
      Number(r[5].replace(/,/g, ''))
    ])
  ];
  const xlsxPath = path.join(OUT_STATEMENTS_DIR, 'December_2026_Bank_Statement.xlsx');
  fs.writeFileSync(xlsxPath, buildXlsxBuffer(xlsxRows));

  const pdfPath = path.join(OUT_STATEMENTS_DIR, 'December_2026_Bank_Statement.pdf');
  fs.writeFileSync(pdfPath, buildPdfBuffer(statementEntries));

  const dbPending = await Payment.find({ month: curMonth, status: { $in: ['pending', 'pending_verification', 'overdue'] } })
    .populate('student', 'name username roomNumber')
    .populate('room', 'roomNumber')
    .lean();

  for (const filePath of [csvPath, xlsxPath, pdfPath]) {
    const extRes = extractStatementTextFromUpload({
      fileBase64: fs.readFileSync(filePath).toString('base64'),
      fileName: path.basename(filePath)
    });
    const parsed = parseBankStatementText(extRes.text);
    const rep = reconcilePaymentsAgainstStatement(dbPending, parsed.transactions);
    assert.strictEqual(rep.summary.verifiedCount, 8);
    assert.strictEqual(rep.summary.probableCount, 2);
    assert.strictEqual(rep.summary.duplicateCount, 2);
    assert.strictEqual(rep.summary.mismatchCount, 1);
    assert.strictEqual(rep.summary.unmatchedPendingCount, 1);
    assert.strictEqual(rep.summary.unclaimedCreditsCount, 3);
    console.log(`SEED VERIFIED ${path.basename(filePath)}:`, JSON.stringify(rep.summary));
  }

  console.log('Realistic seed complete! Months seeded:', prev2, prev1, curMonth, 'Students:', allStudents.length);
  console.log('Sample genuine UTRs:', { utrAarav, utrSiddharth, utrMeera, utrVivaan });
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

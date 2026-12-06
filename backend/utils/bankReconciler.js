// backend/utils/bankReconciler.js
const crypto = require('crypto');
const {
  decodeUpiTxnTimestamp,
  scoreUtrPlausibility,
  getBaselineModelSync,
  scorePaymentWithMl
} = require('./paymentMlModel');

const MONTH_ABBR = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
};

/**
 * Normalize a UTR / Transaction ID into uppercase alphanumeric characters for reliable matching.
 */
function normalizeUtr(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Validate that a user-submitted Transaction / UTR ID looks like a plausible banking reference
 * (>= 8 chars, >= 4 digits, not all repeated identical characters, not trivial ascending/descending runs).
 */
function isPlausibleTransactionId(raw) {
  const norm = normalizeUtr(raw);
  if (norm.length < 6 || norm.length > 35) {
    return { valid: false, reason: 'UTR No. must be 6 to 35 letters/digits (standard UPI UTR is 12 digits).' };
  }
  if (/^T\d{18,}$/.test(norm)) {
    return {
      valid: false,
      reason: 'That looks like a PhonePe Transaction ID (T...). Please enter the 12-digit UTR No. printed below "Debited from" (e.g. 129847314443).'
    };
  }
  if (/^(.)\1+$/.test(norm)) {
    return { valid: false, reason: 'UTR No. cannot consist of repeated identical characters.' };
  }
  const digits = norm.replace(/[^0-9]/g, '');
  if (digits.length < 4) {
    return { valid: false, reason: 'UTR No. must include at least 4 numeric digits from your receipt.' };
  }
  if (digits.length >= 8) {
    if ('01234567890123456789'.includes(digits) || '98765432109876543210'.includes(digits)) {
      return { valid: false, reason: 'Please enter the genuine 12-digit UTR No. shown on your UPI or bank receipt.' };
    }
  }
  return { valid: true, normalized: norm };
}

/**
 * Extract likely UTR / Reference tokens (full normalized + 10-18 digit numbers) from a freeform string.
 */
function extractUtrTokens(text) {
  if (!text || typeof text !== 'string') return [];
  const tokens = new Set();
  const upper = text.toUpperCase();

  // Extract explicit UPI/IMPS/NEFT/RTGS slash or dash separated segments
  const slashMatches = upper.matchAll(/(?:UPI|IMPS|NEFT|RTGS|UTR|REF|TXN)[\/:\-\s]+([A-Z0-9]{8,24})/g);
  for (const m of slashMatches) {
    tokens.add(m[1]);
  }

  // Extract standalone 10-to-22 character digit UTRs (standard Indian UPI UTRs are 12 digits)
  const digitMatches = upper.matchAll(/\b(\d{10,22})\b/g);
  for (const m of digitMatches) {
    tokens.add(m[1]);
  }

  // Extract alphanumeric ref IDs (>= 8 chars with at least 4 digits)
  const alnumMatches = upper.matchAll(/\b([A-Z0-9]{8,24})\b/g);
  for (const m of alnumMatches) {
    const candidate = m[1];
    const digitCount = (candidate.match(/\d/g) || []).length;
    if (digitCount >= 4) tokens.add(candidate);
  }

  return Array.from(tokens);
}

/**
 * Compute SHA-256 hex digest of a base64 data:image URI's raw bytes.
 */
function computeDataUriSha256(dataUri) {
  if (!dataUri || typeof dataUri !== 'string') return '';
  const idx = dataUri.indexOf(',');
  const base64Part = idx >= 0 ? dataUri.slice(idx + 1) : dataUri;
  if (!base64Part) return '';
  try {
    const buf = Buffer.from(base64Part, 'base64');
    if (buf.length === 0) return '';
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch (_) {
    return '';
  }
}

/**
 * Hamming distance between two 64-bit hex dHash strings (16 hex chars).
 */
function hammingDistanceHex(hexA, hexB) {
  if (!hexA || !hexB || typeof hexA !== 'string' || typeof hexB !== 'string') return 999;
  const a = hexA.trim().toLowerCase();
  const b = hexB.trim().toLowerCase();
  if (a.length !== 16 || b.length !== 16 || !/^[0-9a-f]{16}$/.test(a) || !/^[0-9a-f]{16}$/.test(b)) {
    return 999;
  }
  let dist = 0;
  for (let i = 0; i < 16; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x > 0) {
      dist += x & 1;
      x >>= 1;
    }
  }
  return dist;
}

/**
 * Checks candidate UTRs, SHA-256 digests, and visual dHashes against existing Payment records
 * to catch students submitting a friend's receipt or reusing past receipts.
 */
async function detectDuplicateProof({
  PaymentModel,
  studentId,
  excludePaymentId = null,
  candidateUtrs = [],
  candidateSha256s = [],
  candidateDHashes = []
}) {
  const cleanUtrs = [...new Set(candidateUtrs.map(normalizeUtr).filter((u) => u.length >= 6))];
  const cleanShas = [...new Set(candidateSha256s.filter(Boolean))];
  const cleanDHashes = [...new Set(candidateDHashes.filter((h) => /^[0-9a-fA-F]{16}$/.test(String(h))))];

  if (cleanUtrs.length === 0 && cleanShas.length === 0 && cleanDHashes.length === 0) {
    return { isDuplicate: false, severity: 'none', reasons: [] };
  }

  const baseFilter = excludePaymentId ? { _id: { $ne: excludePaymentId } } : {};

  // Candidate query: load rows that either match UTR/SHA directly OR have dHashes to compare
  const orConds = [];
  if (cleanUtrs.length > 0) {
    orConds.push({ normalizedUtrs: { $in: cleanUtrs } });
    orConds.push({ messTransactionId: { $in: candidateUtrs.filter(Boolean) } });
    orConds.push({ rentTransactionId: { $in: candidateUtrs.filter(Boolean) } });
  }
  if (cleanShas.length > 0) {
    orConds.push({ messProofSha256: { $in: cleanShas } });
    orConds.push({ rentProofSha256: { $in: cleanShas } });
  }
  if (cleanDHashes.length > 0) {
    orConds.push({ messProofDHash: { $exists: true, $ne: null } });
    orConds.push({ rentProofDHash: { $exists: true, $ne: null } });
  }

  if (orConds.length === 0) {
    return { isDuplicate: false, severity: 'none', reasons: [] };
  }

  const candidates = await PaymentModel.find({
    ...baseFilter,
    $or: orConds
  })
    .select('student month normalizedUtrs messTransactionId rentTransactionId transactionId messProofSha256 rentProofSha256 messProofDHash rentProofDHash status')
    .populate('student', 'name username roomNumber')
    .sort({ createdAt: -1 })
    .limit(500)
    .lean();

  const reasons = [];
  let matchedRow = null;
  let crossStudent = false;

  for (const row of candidates) {
    const otherStudentId = row.student?._id ? String(row.student._id) : String(row.student || '');
    const isOtherStudent = otherStudentId !== String(studentId);
    const ownerLabel = row.student?.name
      ? `${row.student.name}${row.student.username ? ` (@${row.student.username})` : ''}${row.student.roomNumber ? `, Room ${row.student.roomNumber}` : ''}`
      : 'another student';

    const rowUtrs = new Set(
      [
        ...(row.normalizedUtrs || []),
        normalizeUtr(row.messTransactionId),
        normalizeUtr(row.rentTransactionId),
        normalizeUtr(row.transactionId)
      ].filter((u) => u.length >= 6)
    );

    const rowShas = new Set([row.messProofSha256, row.rentProofSha256].filter(Boolean));
    const rowDHashes = [row.messProofDHash, row.rentProofDHash].filter(Boolean);

    let matchedOnRow = false;

    for (const u of cleanUtrs) {
      if (rowUtrs.has(u)) {
        reasons.push(
          isOtherStudent
            ? `UTR / Transaction ID matches ${ownerLabel} (${row.month})`
            : `Transaction ID already used on your ${row.month} payment`
        );
        matchedOnRow = true;
      }
    }

    for (const sha of cleanShas) {
      if (rowShas.has(sha)) {
        reasons.push(
          isOtherStudent
            ? `Exact screenshot file already uploaded by ${ownerLabel} (${row.month})`
            : `Same screenshot file already uploaded for ${row.month}`
        );
        matchedOnRow = true;
      }
    }

    if (!matchedOnRow) {
      for (const dh of cleanDHashes) {
        for (const rdh of rowDHashes) {
          const dist = hammingDistanceHex(dh, rdh);
          if (dist <= 6) {
            reasons.push(
              isOtherStudent
                ? `Screenshot visually matches receipt uploaded by ${ownerLabel} (${row.month}, similarity ${Math.round(((64 - dist) / 64) * 100)}%)`
                : `Screenshot visually matches your earlier ${row.month} upload`
            );
            matchedOnRow = true;
            break;
          }
        }
        if (matchedOnRow) break;
      }
    }

    if (matchedOnRow) {
      if (isOtherStudent) crossStudent = true;
      if (!matchedRow || isOtherStudent) matchedRow = row;
    }
  }

  if (reasons.length === 0) {
    return { isDuplicate: false, severity: 'none', reasons: [] };
  }

  return {
    isDuplicate: true,
    severity: crossStudent ? 'high' : 'warning',
    reasons: [...new Set(reasons)].slice(0, 5),
    matchedPaymentId: matchedRow?._id || null,
    matchedStudentName: matchedRow?.student?.name || 'Existing Student',
    matchedUsername: matchedRow?.student?.username || '',
    matchedMonth: matchedRow?.month || '',
    detectedAt: new Date()
  };
}

/**
 * Parse delimited rows (CSV or TSV) handling quotes and BOM cleanly.
 */
function parseDelimitedText(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = clean.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];

  // Detect delimiter: prefer tab if first 5 lines contain tabs, else comma or semicolon or pipe
  const sample = lines.slice(0, 5).join('\n');
  const delimiter = sample.includes('\t')
    ? '\t'
    : (sample.split(';').length > sample.split(',').length ? ';' : ',');

  return lines.map((line) => {
    const cells = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        cells.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  });
}

function parseIndianAmount(raw) {
  if (raw === undefined || raw === null) return 0;
  const cleaned = String(raw).replace(/[₹RsINR,\s]/gi, '').replace(/^\((.+)\)$/, '-$1');
  if (!cleaned || cleaned === '-' || cleaned === '--') return 0;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function parseStatementDate(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;

  // ISO or YYYY-MM-DD[THH:mm:ss]
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(s)) {
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }

  // DD/MM/YYYY [HH:mm[:ss]] or DD-MM-YYYY or DD-MMM-YYYY
  const m = s.match(/^(\d{1,2})[\/\-\s](\d{1,2}|[A-Za-z]{3,})[\/\-\s](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i);
  if (m) {
    const day = parseInt(m[1], 10);
    let monthIdx = parseInt(m[2], 10) - 1;
    if (isNaN(monthIdx)) {
      monthIdx = MONTH_ABBR[m[2].slice(0, 3).toLowerCase()];
    }
    let year = parseInt(m[3], 10);
    if (year < 100) year += 2000;
    let hour = m[4] ? parseInt(m[4], 10) : 12;
    const min = m[5] ? parseInt(m[5], 10) : 0;
    const sec = m[6] ? parseInt(m[6], 10) : 0;
    if (m[7]) {
      const ampm = m[7].toUpperCase();
      if (ampm === 'PM' && hour < 12) hour += 12;
      if (ampm === 'AM' && hour === 12) hour = 0;
    }
    if (monthIdx >= 0 && monthIdx <= 11 && day >= 1 && day <= 31) {
      return new Date(year, monthIdx, day, hour, min, sec);
    }
  }

  const fallback = new Date(s);
  return isNaN(fallback.getTime()) ? null : fallback;
}

function mergeMultiLineStatementRows(rows) {
  const merged = [];
  const dateLeadRegex = /^(\d{1,2}[\/\-\s](?:\d{1,2}|[A-Za-z]{3})[\/\-\s]\d{2,4}|\d{4}-\d{1,2}-\d{1,2})/;
  const hasMoneyRegex = /\d[\d,]*\.\d{2}/;

  for (let i = 0; i < rows.length; i++) {
    const cells = rows[i];
    const first = (cells[0] || '').trim();
    const joined = cells.join(' ').trim();

    if (
      merged.length > 0 &&
      i > 1 &&
      !dateLeadRegex.test(first) &&
      !dateLeadRegex.test(joined) &&
      !hasMoneyRegex.test(joined) &&
      !/(opening balance|closing balance|statement summary|total|page \d)/i.test(joined)
    ) {
      // Continuation narration line from PDF wrap: append onto preceding transaction row's narration
      const prev = merged[merged.length - 1];
      if (dateLeadRegex.test(prev[0] || '') || dateLeadRegex.test(prev.join(' '))) {
        prev[1] = [prev[1], joined].filter(Boolean).join(' ').trim();
        continue;
      }
    }
    merged.push([...cells]);
  }
  return merged;
}

/**
 * Auto-detect Indian bank statement headers & parse credit transactions.
 * Handles standard CSV/XLSX tables as well as collapsed-column PDF tables with running balances.
 */
function parseBankStatementText(statementText) {
  const rawRows = parseDelimitedText(statementText);
  if (rawRows.length < 2) {
    return { headersDetected: false, transactions: [] };
  }
  const rows = mergeMultiLineStatementRows(rawRows);

  // Locate header row within top 30 rows
  let headerIdx = -1;
  let colMap = {};
  let headerLen = 0;

  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const lowerCells = rows[i].map((c) => c.toLowerCase().replace(/\s+/g, ' ').trim());
    const dateCol = lowerCells.findIndex((c) => /\b(txn|transaction|value|posting)?\s*date\b|^date$/.test(c));
    const descCol = lowerCells.findIndex((c) => /(narration|particulars|description|remarks|details)/.test(c));
    const creditCol = lowerCells.findIndex((c) => /(credit|deposit|\bcr\b)/.test(c) && !/debit|dr\/cr/.test(c));
    const debitCol = lowerCells.findIndex((c) => /(debit|withdrawal|\bdr\b)/.test(c) && !/dr\/cr/.test(c));
    const amountCol = lowerCells.findIndex((c) => /\bamount\b/.test(c));
    const typeCol = lowerCells.findIndex((c) => /^(type|dr\/cr|cr\/dr|txn type)$/.test(c));
    const refCol = lowerCells.findIndex((c) => /(utr|ref|chq|cheque|reference)/.test(c));
    const timeCol = lowerCells.findIndex((c) => /^(time|txn time|transaction time)$/.test(c));
    const balCol = lowerCells.findIndex((c) => /\bbalance\b/.test(c));

    if ((dateCol >= 0 || descCol >= 0) && (creditCol >= 0 || amountCol >= 0)) {
      headerIdx = i;
      headerLen = rows[i].length;
      colMap = { dateCol, timeCol, descCol, creditCol, debitCol, amountCol, typeCol, refCol, balCol };
      break;
    }
  }

  const transactions = [];

  if (headerIdx === -1) {
    // Headerless / irregular PDF text row fallback
    rows.forEach((cells, idx) => {
      if (cells.length < 2) return;
      const joined = cells.join(' ');
      if (/\b(debit|withdrawal|atm cash)\b/i.test(joined) && !/\b(credit|cr\/)\b/i.test(joined)) return;
      const dateMatch = joined.match(/\b(\d{1,2}[\/\-](?:\d{1,2}|[A-Za-z]{3})[\/\-]\d{2,4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)?|\d{4}-\d{2}-\d{2})/i);
      if (!dateMatch) return;
      const parsedDate = parseStatementDate(dateMatch[1]);
      const moneyCells = cells
        .filter((c) => /^[\s₹RsINR,\d.\-()]+$/i.test(c) && /\d/.test(c))
        .map(parseIndianAmount)
        .filter((n) => n >= 100 && n <= 20000000);

      if (moneyCells.length === 0) return;
      // When 2+ trailing money columns appear in a statement row (Transaction, Balance), ignore trailing running balance
      const amount = moneyCells.length >= 2 ? moneyCells[moneyCells.length - 2] : moneyCells[0];
      if (amount <= 0 || amount > 500000) return;

      const utrTokens = extractUtrTokens(joined);
      transactions.push({
        rowIndex: idx + 1,
        rawDate: dateMatch[1],
        date: parsedDate,
        narration: joined.slice(0, 220),
        utr: utrTokens[0] || '',
        utrTokens,
        amount: Math.round(amount)
      });
    });
    return { headersDetected: false, transactions };
  }

  let prevBalance = null;

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const cells = rows[i];
    if (cells.length < 2) continue;

    let creditAmt = 0;
    const isCollapsedPdfRow = colMap.balCol >= 0 && cells.length < headerLen && cells.length >= 3;
    let rowBalance = null;

    if (colMap.balCol >= 0) {
      const lastCell = cells[cells.length - 1];
      if (/^[\s₹RsINR,\d.\-()]+$/i.test(lastCell) && /\d/.test(lastCell)) {
        const bVal = parseIndianAmount(lastCell);
        if (bVal > 0) rowBalance = bVal;
      }
    }

    if (isCollapsedPdfRow) {
      // Blank cells (like empty Debit or Ref) collapsed in PDF text extraction: use trailing [Amount, Balance] + balance delta math
      const joined = cells.join(' ');
      const trailingNums = [];
      for (let c = cells.length - 1; c >= Math.max(1, cells.length - 3); c--) {
        if (/^[\s₹RsINR,\d.\-()]+$/i.test(cells[c]) && /\d/.test(cells[c])) {
          const val = parseIndianAmount(cells[c]);
          if (val > 0) trailingNums.unshift(val);
        }
      }
      const candidateAmt = trailingNums.length >= 2 ? trailingNums[trailingNums.length - 2] : (trailingNums[0] || 0);
      const currBal = trailingNums.length >= 2 ? trailingNums[trailingNums.length - 1] : null;
      if (currBal !== null) rowBalance = currBal;

      if (prevBalance !== null && currBal !== null && Math.abs((prevBalance - candidateAmt) - currBal) <= 2) {
        creditAmt = 0; // Running balance dropped -> proven Debit row
      } else if (prevBalance !== null && currBal !== null && Math.abs((prevBalance + candidateAmt) - currBal) <= 2) {
        creditAmt = candidateAmt; // Running balance increased -> proven Credit row
      } else if (/\b(debit|withdrawal|atm)\b/i.test(joined) && !/\b(credit|\bcr\b)\b/i.test(joined)) {
        creditAmt = 0;
      } else {
        creditAmt = candidateAmt;
      }
    } else if (colMap.creditCol >= 0) {
      creditAmt = parseIndianAmount(cells[colMap.creditCol]);
    } else if (colMap.amountCol >= 0) {
      const rawAmt = parseIndianAmount(cells[colMap.amountCol]);
      const typeVal = colMap.typeCol >= 0 ? String(cells[colMap.typeCol] || '').toLowerCase() : 'cr';
      if (typeVal.includes('dr') || typeVal.includes('debit') || rawAmt < 0) {
        creditAmt = 0;
      } else {
        creditAmt = rawAmt;
      }
    }

    if (rowBalance !== null) {
      prevBalance = rowBalance;
    }

    // Ignore non-credit rows (debits, summaries, opening balances)
    if (!creditAmt || creditAmt <= 0) continue;

    const rawDateCell = colMap.dateCol >= 0 ? (cells[colMap.dateCol] || '') : '';
    const rawTimeCell = colMap.timeCol >= 0 ? (cells[colMap.timeCol] || '') : '';
    const combinedDateStr = rawTimeCell && !rawDateCell.includes(':')
      ? `${rawDateCell} ${rawTimeCell}`.trim()
      : rawDateCell;

    const parsedDate = parseStatementDate(combinedDateStr);
    const narration = colMap.descCol >= 0 ? String(cells[colMap.descCol] || '').trim() : cells.join(' ');
    const explicitRef = !isCollapsedPdfRow && colMap.refCol >= 0 ? String(cells[colMap.refCol] || '').trim() : '';

    const utrSet = new Set();
    const normExplicit = normalizeUtr(explicitRef);
    if (normExplicit.length >= 6) utrSet.add(normExplicit);
    for (const tok of extractUtrTokens(`${explicitRef} ${narration} ${cells.join(' ')}`)) {
      utrSet.add(tok);
    }
    const utrTokens = Array.from(utrSet);

    transactions.push({
      rowIndex: i + 1,
      rawDate: combinedDateStr,
      date: parsedDate,
      narration: narration.slice(0, 220),
      utr: normExplicit || utrTokens[0] || '',
      utrTokens,
      amount: Math.round(creditAmt)
    });
  }

  return { headersDetected: true, transactions };
}

function getExpectedOnlineAmount(payment) {
  const totalDue = (Number(payment.amount) || 8500) + (Number(payment.penaltyAmount) || 0);
  const recordedOnline = Number(payment.onlineAmount) || 0;
  if (recordedOnline > 0) return recordedOnline;
  return totalDue;
}

function getPaymentUtrs(payment) {
  const rawList = [
    payment.messTransactionId,
    payment.rentTransactionId,
    payment.transactionId,
    payment.ocrDetails?.utr,
    payment.ocrDetails?.messOcr?.utr,
    payment.ocrDetails?.rentOcr?.utr,
    ...(payment.normalizedUtrs || [])
  ].filter(Boolean);

  const tokens = new Set();
  for (const r of rawList) {
    const n = normalizeUtr(String(r));
    if (n.length >= 6) tokens.add(n);
    for (const t of extractUtrTokens(String(r))) {
      tokens.add(t);
    }
  }
  return Array.from(tokens);
}

function buildMlFeatures({
  utrExactMatch = 0,
  studentUtrs = [],
  expectedOnline = 8500,
  bankAmount = 0,
  timeDeltaHours = null,
  payment = {},
  splitMatchedCount = 0,
  hasDuplicate = false
}) {
  const rawUtrs = [
    payment.messTransactionId,
    payment.rentTransactionId,
    payment.transactionId,
    payment.ocrDetails?.utr,
    payment.ocrDetails?.messOcr?.utr,
    payment.ocrDetails?.rentOcr?.utr,
    ...studentUtrs
  ].filter(Boolean);

  const utrPlausibility = scoreUtrPlausibility(rawUtrs);

  const amountMatchScore = expectedOnline > 0 && bankAmount > 0
    ? Math.exp(-Math.abs(bankAmount - expectedOnline) / Math.max(expectedOnline, 1))
    : 0;

  const timeProximityScore = timeDeltaHours !== null && timeDeltaHours !== undefined
    ? Math.exp(-Math.min(Math.abs(timeDeltaHours), 168) / 24)
    : 0.5;

  // OCR UTR Corroboration: highest when OCR UTR matches student-submitted UTR
  const submittedNorms = new Set(
    [payment.messTransactionId, payment.rentTransactionId, payment.transactionId]
      .map((u) => normalizeUtr(String(u || '')))
      .filter((u) => u.length >= 6)
  );
  const ocrUtrs = [
    payment.ocrDetails?.utr,
    payment.ocrDetails?.messOcr?.utr,
    payment.ocrDetails?.rentOcr?.utr
  ]
    .map((u) => normalizeUtr(String(u || '')))
    .filter((u) => u.length >= 6);

  let ocrUtrCorroboration = 0.5;
  if (ocrUtrs.length > 0) {
    const ocrMatchesSubmitted = ocrUtrs.some((o) => submittedNorms.has(o));
    const baseConf = Math.min(1, Math.max(0.5, (Number(payment.ocrDetails?.confidenceScore) || 85) / 100));
    ocrUtrCorroboration = ocrMatchesSubmitted
      ? Math.min(1, Number((0.85 + 0.15 * baseConf).toFixed(3)))
      : Number((baseConf * 0.75).toFixed(3));
  }

  const submittedChannels = [payment.messTransactionId, payment.rentTransactionId].filter(Boolean).length || (studentUtrs.length > 0 ? 1 : 0);
  const splitUtrCoverage = submittedChannels > 0
    ? Math.min(1, Number((splitMatchedCount / submittedChannels).toFixed(3)))
    : (splitMatchedCount > 0 ? 1 : 0);

  const has12DigitUtr = rawUtrs.some((u) => /^\d{12}$/.test(normalizeUtr(String(u || ''))));
  const utrLengthValidity = has12DigitUtr ? 1.0 : (rawUtrs.length > 0 ? 0.6 : 0.0);

  return [
    utrExactMatch,
    utrPlausibility,
    Number(amountMatchScore.toFixed(4)),
    Number(timeProximityScore.toFixed(4)),
    ocrUtrCorroboration,
    splitUtrCoverage,
    hasDuplicate ? 1 : 0,
    utrLengthValidity
  ];
}

/**
 * Match pending/reviewing student payments against parsed bank credit transactions.
 * Pass 1 processes quarantined duplicates and Exact UTR matches (including split Mess+Rent transfers)
 * so probable name/date matching never steals a bank row belonging to an exact-UTR student.
 * Evaluates every candidate with the ML verification model.
 */
function reconcilePaymentsAgainstStatement(payments, bankTransactions, options = {}) {
  const mlModel = options.mlModel || getBaselineModelSync();
  const verifiedMatches = [];
  const probableMatches = [];
  const amountMismatches = [];
  const duplicateAlerts = [];
  const unmatchedPending = [];

  const usedBankRows = new Set();
  const claimedBankUtrs = new Map(); // bankRowIndex -> first student name
  const pass2Queue = [];

  for (const payment of payments) {
    const studentName = payment.student?.name || 'Unknown Student';
    const studentUsername = payment.student?.username || '';
    const roomNumber = payment.room?.roomNumber || payment.student?.roomNumber || 'N/A';
    const studentUtrs = getPaymentUtrs(payment);
    const expectedOnline = getExpectedOnlineAmount(payment);
    const decodedTxnDt = decodeUpiTxnTimestamp(payment.messTransactionId)
      || decodeUpiTxnTimestamp(payment.rentTransactionId)
      || decodeUpiTxnTimestamp(payment.transactionId)
      || decodeUpiTxnTimestamp(payment.ocrDetails?.appTransactionId);
    const submittedDt = payment.paymentDateTime || payment.ocrDetails?.date || decodedTxnDt || payment.submittedAt || null;

    // 1. Quarantine any payment already flagged as duplicate / friend receipt
    if (payment.duplicateAlert?.isDuplicate) {
      const ml = scorePaymentWithMl(mlModel, buildMlFeatures({
        utrExactMatch: 0,
        studentUtrs,
        expectedOnline,
        bankAmount: expectedOnline,
        studentName,
        payment,
        splitMatchedCount: 0,
        hasDuplicate: true
      }));
      duplicateAlerts.push({
        paymentId: String(payment._id),
        studentName,
        studentUsername,
        roomNumber,
        month: payment.month,
        expectedOnline,
        submittedUtrs: studentUtrs,
        paymentDateTime: submittedDt,
        reasons: payment.duplicateAlert.reasons || ['Duplicate transaction / screenshot detected'],
        matchedStudentName: payment.duplicateAlert.matchedStudentName || '',
        matchedMonth: payment.duplicateAlert.matchedMonth || '',
        ...ml
      });
      continue;
    }

    // Ignore untouched unpaid rows with no online submission or UTR
    const hasOnlineSubmission = payment.status === 'pending_verification' || (Number(payment.onlineAmount) || 0) > 0 || studentUtrs.length > 0;
    if (!hasOnlineSubmission) {
      continue;
    }

    // 2. Collect ALL exact UTR hits across bank credit rows (supports single OR split Mess+Rent payments)
    const matchedEntries = [];
    const matchedRowIndexes = new Set();

    if (studentUtrs.length > 0) {
      for (const tx of bankTransactions) {
        if (matchedRowIndexes.has(tx.rowIndex)) continue;
        const bankSet = new Set(tx.utrTokens || []);
        if (tx.utr) bankSet.add(normalizeUtr(tx.utr));

        const hit = studentUtrs.find((su) => {
          if (bankSet.has(su)) return true;
          for (const bu of bankSet) {
            if (su.length >= 8 && bu.length >= 8 && (bu.includes(su) || su.includes(bu))) {
              return true;
            }
          }
          return false;
        });

        if (hit) {
          matchedEntries.push({ tx, matchedUtrStr: hit });
          matchedRowIndexes.add(tx.rowIndex);
        }
      }
    }

    if (matchedEntries.length > 0) {
      const collidedEntry = matchedEntries.find((e) => usedBankRows.has(e.tx.rowIndex));
      if (collidedEntry) {
        const priorStudent = claimedBankUtrs.get(collidedEntry.tx.rowIndex);
        const ml = scorePaymentWithMl(mlModel, buildMlFeatures({
          utrExactMatch: 1.0,
          studentUtrs,
          expectedOnline,
          bankAmount: collidedEntry.tx.amount,
          studentName,
          bankNarration: collidedEntry.tx.narration,
          payment,
          splitMatchedCount: 1,
          hasDuplicate: true
        }));
        duplicateAlerts.push({
          paymentId: String(payment._id),
          studentName,
          studentUsername,
          roomNumber,
          month: payment.month,
          expectedOnline,
          submittedUtrs: studentUtrs,
          paymentDateTime: submittedDt,
          reasons: [`Multiple students submitted the same Bank UTR (${collidedEntry.tx.utr || collidedEntry.matchedUtrStr}) — already matched to ${priorStudent}`],
          matchedStudentName: priorStudent,
          matchedMonth: payment.month,
          ...ml
        });
        continue;
      }

      const bankTotalAmount = matchedEntries.reduce((sum, e) => sum + (Number(e.tx.amount) || 0), 0);
      const primaryTx = matchedEntries[0].tx;
      const combinedSubmittedUtrs = matchedEntries.map((e) => e.matchedUtrStr).join(' + ');
      const combinedBankUtrs = matchedEntries.map((e) => e.tx.utr || e.matchedUtrStr).join(' + ');
      const combinedNarrations = matchedEntries.map((e) => e.tx.narration).filter(Boolean).join(' | ');

      const amtDiff = Math.abs(bankTotalAmount - expectedOnline);
      let timeDeltaHours = null;
      if (submittedDt && primaryTx.date) {
        timeDeltaHours = Math.round(Math.abs(new Date(primaryTx.date).getTime() - new Date(submittedDt).getTime()) / 3600000);
      }

      const ml = scorePaymentWithMl(mlModel, buildMlFeatures({
        utrExactMatch: 1.0,
        studentUtrs,
        expectedOnline,
        bankAmount: bankTotalAmount,
        timeDeltaHours,
        studentName,
        bankNarration: combinedNarrations,
        payment,
        splitMatchedCount: matchedEntries.length,
        hasDuplicate: false
      }));

      if (amtDiff <= 5) {
        for (const entry of matchedEntries) {
          usedBankRows.add(entry.tx.rowIndex);
          claimedBankUtrs.set(entry.tx.rowIndex, studentName);
        }
        verifiedMatches.push({
          paymentId: String(payment._id),
          studentName,
          studentUsername,
          roomNumber,
          month: payment.month,
          status: payment.status,
          expectedOnline,
          bankAmount: bankTotalAmount,
          submittedUtr: combinedSubmittedUtrs,
          bankUtr: combinedBankUtrs,
          paymentDateTime: submittedDt,
          bankDate: primaryTx.date || primaryTx.rawDate,
          bankNarration: combinedNarrations,
          timeDeltaHours,
          confidence: timeDeltaHours !== null && timeDeltaHours <= 48 ? 100 : 95,
          matchType: matchedEntries.length > 1 ? 'split_utr_amount' : 'exact_utr_amount',
          splitCount: matchedEntries.length,
          ...ml
        });
      } else {
        const isPartialSplitLeg = Boolean(payment.messTransactionId && payment.rentTransactionId && matchedEntries.length === 1);
        amountMismatches.push({
          paymentId: String(payment._id),
          studentName,
          studentUsername,
          roomNumber,
          month: payment.month,
          expectedOnline,
          bankAmount: bankTotalAmount,
          submittedUtr: combinedSubmittedUtrs,
          bankUtr: combinedBankUtrs,
          paymentDateTime: submittedDt,
          bankDate: primaryTx.date || primaryTx.rawDate,
          bankNarration: combinedNarrations,
          note: isPartialSplitLeg ? 'Only 1 of 2 split receipts appeared in this bank statement (e.g. Mess & Rent paid to separate accounts).' : undefined,
          ...ml
        });
      }
      continue;
    }

    pass2Queue.push({
      payment,
      studentName,
      studentUsername,
      roomNumber,
      studentUtrs,
      expectedOnline,
      submittedDt
    });
  }

  // Pass 2: Probable fallback match ONLY on remaining submitted online rows
  for (const item of pass2Queue) {
    const { payment, studentName, studentUsername, roomNumber, studentUtrs, expectedOnline, submittedDt } = item;

    const nameTokens = studentName
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 4);

    let bestProbable = null;
    for (const tx of bankTransactions) {
      if (usedBankRows.has(tx.rowIndex)) continue;
      if (Math.abs(tx.amount - expectedOnline) > 5) continue;

      const lowerNarr = (tx.narration || '').toLowerCase();
      const firstNameToken = nameTokens[0] || '';
      const nameHit = nameTokens.length >= 2
        ? nameTokens.every((tok) => lowerNarr.includes(tok)) || (firstNameToken && lowerNarr.includes(firstNameToken))
        : nameTokens.some((tok) => lowerNarr.includes(tok));

      let sameDayHit = false;
      let deltaH = null;
      if (submittedDt && tx.date) {
        deltaH = Math.abs(new Date(tx.date).getTime() - new Date(submittedDt).getTime()) / 3600000;
        sameDayHit = deltaH <= 36;
      }

      // If student explicitly provided a non-matching UTR, require student's name in narration (never link blind timestamp alone)
      const allowMatch = studentUtrs.length > 0 ? nameHit : (nameHit || sameDayHit);

      if (allowMatch) {
        bestProbable = {
          tx,
          deltaH: deltaH !== null ? Math.round(deltaH) : null,
          confidence: nameHit && sameDayHit ? 88 : (nameHit ? 80 : 72),
          reason: nameHit && sameDayHit
            ? 'Exact amount + student name in narration + timestamp within 36h'
            : nameHit
              ? 'Exact amount + student name found in bank narration'
              : 'Exact amount + transfer date/time matches bank credit'
        };
        break;
      }
    }

    if (bestProbable) {
      usedBankRows.add(bestProbable.tx.rowIndex);
      claimedBankUtrs.set(bestProbable.tx.rowIndex, studentName);
      const ml = scorePaymentWithMl(mlModel, buildMlFeatures({
        utrExactMatch: 0.0,
        studentUtrs,
        expectedOnline,
        bankAmount: bestProbable.tx.amount,
        timeDeltaHours: bestProbable.deltaH,
        studentName,
        bankNarration: bestProbable.tx.narration,
        payment,
        splitMatchedCount: 1,
        hasDuplicate: false
      }));
      probableMatches.push({
        paymentId: String(payment._id),
        studentName,
        studentUsername,
        roomNumber,
        month: payment.month,
        status: payment.status,
        expectedOnline,
        bankAmount: bestProbable.tx.amount,
        submittedUtr: studentUtrs[0] || '-',
        bankUtr: bestProbable.tx.utr || '-',
        paymentDateTime: submittedDt,
        bankDate: bestProbable.tx.date || bestProbable.tx.rawDate,
        bankNarration: bestProbable.tx.narration,
        confidence: bestProbable.confidence,
        reason: bestProbable.reason,
        matchType: 'probable_date_amount',
        ...ml
      });
    } else {
      const ml = scorePaymentWithMl(mlModel, buildMlFeatures({
        utrExactMatch: 0.0,
        studentUtrs,
        expectedOnline,
        bankAmount: 0,
        studentName,
        payment,
        splitMatchedCount: 0,
        hasDuplicate: false
      }));
      unmatchedPending.push({
        paymentId: String(payment._id),
        studentName,
        studentUsername,
        roomNumber,
        month: payment.month,
        expectedOnline,
        submittedUtrs: studentUtrs,
        paymentDateTime: submittedDt,
        status: payment.status,
        ...ml
      });
    }
  }

  const unclaimedCredits = bankTransactions
    .filter((tx) => !usedBankRows.has(tx.rowIndex))
    .slice(0, 60);

  return {
    summary: {
      totalBankCredits: bankTransactions.length,
      verifiedCount: verifiedMatches.length,
      probableCount: probableMatches.length,
      duplicateCount: duplicateAlerts.length,
      mismatchCount: amountMismatches.length,
      unmatchedPendingCount: unmatchedPending.length,
      unclaimedCreditsCount: unclaimedCredits.length
    },
    verifiedMatches,
    probableMatches,
    duplicateAlerts,
    amountMismatches,
    unmatchedPending,
    unclaimedCredits
  };
}

module.exports = {
  normalizeUtr,
  isPlausibleTransactionId,
  extractUtrTokens,
  computeDataUriSha256,
  hammingDistanceHex,
  detectDuplicateProof,
  parseBankStatementText,
  reconcilePaymentsAgainstStatement
};

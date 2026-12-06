// backend/utils/aiOcrService.js
const aiClient = require('./groqClient');
const Payment = require('../models/Payment');
const { normalizeUtr, detectDuplicateProof } = require('./bankReconciler');
const { decodeUpiTxnTimestamp } = require('./paymentMlModel');

/**
 * Parse natural UPI receipt timestamps (e.g. "10:07 am on 05 Dec 2026" or ISO strings)
 * into a Date object in IST (+05:30).
 */
function parseReceiptDateString(rawDate, fallbackTxnId = '') {
  if (rawDate && typeof rawDate === 'string') {
    const trimmed = rawDate.trim();
    // Direct ISO string with or without timezone
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
      const isoWithTz = /[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed)
        ? trimmed
        : `${trimmed.replace(' ', 'T')}+05:30`;
      const d = new Date(isoWithTz);
      if (!isNaN(d.getTime())) return d;
    }

    // PhonePe format: "10:07 am on 05 Dec 2026"
    const ppMatch = trimmed.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?\s*(?:on|,)?\s*(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})/i);
    if (ppMatch) {
      let hr = Number(ppMatch[1]);
      const min = Number(ppMatch[2]);
      const sec = Number(ppMatch[3] || 0);
      const ampm = (ppMatch[4] || '').toLowerCase();
      const day = Number(ppMatch[5]);
      const monMap = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
      const mon = monMap[ppMatch[6].slice(0, 3).toLowerCase()];
      const year = Number(ppMatch[7]);
      if (mon) {
        if (ampm === 'pm' && hr < 12) hr += 12;
        if (ampm === 'am' && hr === 12) hr = 0;
        const iso = `${year}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hr).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}+05:30`;
        const d = new Date(iso);
        if (!isNaN(d.getTime())) return d;
      }
    }

    const fallback = new Date(trimmed);
    if (!isNaN(fallback.getTime())) return fallback;
  }

  return decodeUpiTxnTimestamp(fallbackTxnId);
}

/**
 * Perform OCR on a payment receipt using Groq Vision capabilities.
 * Supports dual signatures:
 *   processReceiptOCR(paymentId, screenshotUrl)
 *   processReceiptOCR(paymentId, 'mess' | 'rent', screenshotUrl)
 */
const processReceiptOCR = async (paymentId, channelOrUrl, maybeUrl) => {
  const channel = maybeUrl ? String(channelOrUrl || 'mess') : 'mess';
  const screenshotUrl = maybeUrl || channelOrUrl;
  if (!aiClient || !screenshotUrl) return;

  try {
    let inlineData = null;

    if (screenshotUrl.startsWith('data:image')) {
      const matches = screenshotUrl.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
      if (matches && matches.length === 3) {
        inlineData = {
          mimeType: matches[1],
          data: matches[2]
        };
      }
    }

    if (!inlineData) {
      console.log(`⚠️ OCR skipped for payment ${paymentId}: Unsupported image format.`);
      return;
    }

    const prompt = `
      Analyze this UPI / PhonePe / GPay / Paytm / Bank payment receipt screenshot carefully.
      Return STRICTLY valid JSON (no markdown, no explanation) with these keys:
      - utr: string, the 12-digit NPCI UTR / Ref No shown (for example beside "UTR:" or "UPI Ref No", e.g. "129847314443")
      - appTransactionId: string or null, the app-specific Transaction ID (for example "PhonePe Transaction ID" like "T2612051007435004893394" or Google Pay ID)
      - extractedAmount: number, numeric rupee amount transferred (without commas/symbols, e.g. 3500 or 5500)
      - bankName: string, payment app and bank shown (e.g. "PhonePe / Axis Bank UPI", "GPay", "SBI")
      - paidTo: string or null, merchant or receiver display name shown under "Paid to"
      - bankingName: string or null, verified banking name shown (e.g. "Ravi Dewan")
      - upiId: string or null, recipient VPA / UPI ID if shown (e.g. "9829066611m@pnb")
      - debitedFrom: string or null, masked debit account if shown (e.g. "XXXXXX1863")
      - date: string, exact date and time in IST ISO 8601 format (e.g. "2026-12-05T10:07:00+05:30") or raw receipt timestamp string
      - confidenceScore: number, 0-100 confidence
    `;

    const response = await aiClient.models.generateContent({
      model: 'llama-3.2-11b-vision-preview',
      contents: [
        { role: 'user', parts: [{ text: prompt }, { inlineData }] }
      ],
      config: {
        responseMimeType: 'application/json'
      }
    });

    const cleanedText = response.text ? response.text.replace(/```json/g, '').replace(/```/g, '').trim() : '{}';
    const ocrData = JSON.parse(cleanedText);

    const cleanOcrUtr = ocrData.utr ? String(ocrData.utr).trim().slice(0, 80) : null;
    const cleanAppTxnId = ocrData.appTransactionId ? String(ocrData.appTransactionId).trim().slice(0, 80) : null;
    const parsedDate = parseReceiptDateString(ocrData.date, cleanAppTxnId || cleanOcrUtr);

    const confidence = Number(ocrData.confidenceScore) || 0;
    const amount = Number(ocrData.extractedAmount) || 0;
    const verifiedByAI = confidence > 80 && amount > 0;

    const payment = await Payment.findById(paymentId);
    if (!payment) return;

    const existingOcr = payment.ocrDetails && typeof payment.ocrDetails.toObject === 'function'
      ? payment.ocrDetails.toObject()
      : (payment.ocrDetails || {});

    const channelSnapshot = {
      utr: cleanOcrUtr,
      appTransactionId: cleanAppTxnId,
      extractedAmount: amount,
      paidTo: ocrData.paidTo ? String(ocrData.paidTo).trim().slice(0, 140) : null,
      bankingName: ocrData.bankingName ? String(ocrData.bankingName).trim().slice(0, 120) : null,
      date: parsedDate,
      confidenceScore: confidence
    };

    const nextMessOcr = channel === 'mess' ? channelSnapshot : (existingOcr.messOcr || null);
    const nextRentOcr = channel === 'rent' ? channelSnapshot : (existingOcr.rentOcr || null);
    const combinedOcrAmount = (Number(nextMessOcr?.extractedAmount) || 0) + (Number(nextRentOcr?.extractedAmount) || 0);

    const updateDoc = {
      ocrDetails: {
        ...existingOcr,
        utr: cleanOcrUtr || existingOcr.utr || null,
        appTransactionId: cleanAppTxnId || existingOcr.appTransactionId || null,
        extractedAmount: combinedOcrAmount > 0 ? combinedOcrAmount : amount,
        bankName: ocrData.bankName || existingOcr.bankName || null,
        paidTo: channelSnapshot.paidTo || existingOcr.paidTo || null,
        bankingName: channelSnapshot.bankingName || existingOcr.bankingName || null,
        upiId: ocrData.upiId ? String(ocrData.upiId).trim().slice(0, 100) : (existingOcr.upiId || null),
        debitedFrom: ocrData.debitedFrom ? String(ocrData.debitedFrom).trim().slice(0, 40) : (existingOcr.debitedFrom || null),
        date: parsedDate || existingOcr.date || null,
        confidenceScore: Math.max(confidence, Number(existingOcr.confidenceScore) || 0),
        verifiedByAI: Boolean(verifiedByAI || existingOcr.verifiedByAI),
        messOcr: nextMessOcr || undefined,
        rentOcr: nextRentOcr || undefined
      }
    };

    if (!payment.paymentDateTime && parsedDate) {
      updateDoc.paymentDateTime = parsedDate;
    }

    const candidateRawIds = [cleanOcrUtr, cleanAppTxnId].filter(Boolean);
    const normTokens = candidateRawIds.map(normalizeUtr).filter((u) => u.length >= 6);
    if (normTokens.length > 0) {
      const mergedUtrs = new Set([...(payment.normalizedUtrs || []), ...normTokens]);
      updateDoc.normalizedUtrs = Array.from(mergedUtrs);

      // Re-run duplicate detection if AI Vision uncovered a UTR or PhonePe Txn ID inside the screenshot
      if (!payment.duplicateAlert?.isDuplicate) {
        const dupCheck = await detectDuplicateProof({
          PaymentModel: Payment,
          studentId: payment.student,
          excludePaymentId: payment._id,
          candidateUtrs: candidateRawIds
        });
        if (dupCheck.isDuplicate) {
          updateDoc.duplicateAlert = {
            ...dupCheck,
            reasons: dupCheck.reasons.map((r) => `[AI OCR] ${r}`)
          };
        }
      }
    }

    await Payment.findByIdAndUpdate(paymentId, updateDoc);
    console.log(`✅ AI OCR completed on payment ${paymentId} (${channel})`);
  } catch (error) {
    console.error('❌ AI OCR processing failed:', error.message || error);
  }
};

module.exports = processReceiptOCR;
module.exports.parseReceiptDateString = parseReceiptDateString;

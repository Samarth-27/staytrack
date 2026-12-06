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

function extractCanonicalUtr(rawVal) {
  if (!rawVal) return null;
  const str = String(rawVal).trim();
  const twelve = str.match(/\b(\d{12})\b/);
  if (twelve) return twelve[1];
  const digits = str.match(/\b(\d{10,22})\b/);
  if (digits) return digits[1];
  return str.slice(0, 80);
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
      Analyze this UPI payment receipt screenshot (PhonePe, GPay, Paytm, or Bank UPI).
      Your PRIMARY task is to extract the exact 12-digit NPCI UTR Number.
      CRITICAL RULE: Do NOT confuse "PhonePe Transaction ID" (which starts with "T26..." or "T25...") with the "UTR" number. Always extract the 12-digit number printed beside "UTR:" / "UPI Ref No:" / "UTR No:" (for example "129847314443" or "862872974601").

      Return STRICTLY valid JSON (no markdown) with these keys:
      - utr: string, the exact 12-digit UTR Number (e.g. "129847314443")
      - extractedAmount: number, numeric rupee amount paid (e.g. 3500 or 5500)
      - bankName: string, payment app/bank shown (e.g. "PhonePe", "GPay", "Paytm", "SBI")
      - date: string, exact receipt date & time in IST ISO 8601 format (e.g. "2026-12-05T10:07:00+05:30") or receipt timestamp text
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

    const cleanOcrUtr = extractCanonicalUtr(ocrData.utr);
    const parsedDate = parseReceiptDateString(ocrData.date);

    const confidence = Number(ocrData.confidenceScore) || 0;
    const amount = Number(ocrData.extractedAmount) || 0;
    const verifiedByAI = confidence > 80 && amount > 0 && Boolean(cleanOcrUtr);

    const payment = await Payment.findById(paymentId);
    if (!payment) return;

    const existingOcr = payment.ocrDetails && typeof payment.ocrDetails.toObject === 'function'
      ? payment.ocrDetails.toObject()
      : (payment.ocrDetails || {});

    const channelSnapshot = {
      utr: cleanOcrUtr,
      extractedAmount: amount,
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
        extractedAmount: combinedOcrAmount > 0 ? combinedOcrAmount : amount,
        bankName: ocrData.bankName || existingOcr.bankName || null,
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

    const normOcrUtr = cleanOcrUtr ? normalizeUtr(cleanOcrUtr) : '';
    if (normOcrUtr.length >= 6) {
      const mergedUtrs = new Set([...(payment.normalizedUtrs || []), normOcrUtr]);
      updateDoc.normalizedUtrs = Array.from(mergedUtrs);

      // Re-run duplicate detection if AI Vision uncovered a UTR inside the screenshot
      if (!payment.duplicateAlert?.isDuplicate) {
        const dupCheck = await detectDuplicateProof({
          PaymentModel: Payment,
          studentId: payment.student,
          excludePaymentId: payment._id,
          candidateUtrs: [cleanOcrUtr]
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
module.exports.extractCanonicalUtr = extractCanonicalUtr;

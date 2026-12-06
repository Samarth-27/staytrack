// backend/utils/aiOcrService.js
const aiClient = require('./groqClient');
const Payment = require('../models/Payment');
const { normalizeUtr, detectDuplicateProof } = require('./bankReconciler');

/**
 * Perform OCR on a payment receipt using Groq Vision capabilities.
 * Extracts UTR, amount, bank/UPI app, and exact payment date + time, and
 * cross-checks extracted UTRs against existing payments for duplicate fraud.
 */
const processReceiptOCR = async (paymentId, screenshotUrl) => {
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
      Analyze this UPI / bank payment receipt screenshot. Extract the following fields and return STRICTLY valid JSON with no markdown:
      - utr (string, exact 12-digit UPI UTR or bank Transaction/Reference ID)
      - extractedAmount (number, numeric rupee amount paid)
      - bankName (string, payment app or bank name like GPay, PhonePe, Paytm, SBI, HDFC, etc.)
      - date (string, exact payment date and time in ISO 8601 format e.g. 2026-12-05T14:32:00 if visible)
      - confidenceScore (number, 0-100 confidence)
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

    let parsedDate = null;
    if (ocrData.date) {
      const d = new Date(ocrData.date);
      if (!isNaN(d.getTime())) {
        parsedDate = d;
      }
    }

    const confidence = Number(ocrData.confidenceScore) || 0;
    const amount = Number(ocrData.extractedAmount) || 0;
    const verifiedByAI = confidence > 80 && amount > 0;
    const cleanOcrUtr = ocrData.utr ? String(ocrData.utr).trim().slice(0, 80) : null;
    const normOcrUtr = cleanOcrUtr ? normalizeUtr(cleanOcrUtr) : '';

    const payment = await Payment.findById(paymentId);
    if (!payment) return;

    const updateDoc = {
      ocrDetails: {
        utr: cleanOcrUtr,
        extractedAmount: amount,
        bankName: ocrData.bankName || null,
        date: parsedDate,
        confidenceScore: confidence,
        verifiedByAI
      }
    };

    if (!payment.paymentDateTime && parsedDate) {
      updateDoc.paymentDateTime = parsedDate;
    }

    if (normOcrUtr.length >= 6) {
      const mergedUtrs = new Set([...(payment.normalizedUtrs || []), normOcrUtr]);
      updateDoc.normalizedUtrs = Array.from(mergedUtrs);

      // Re-run duplicate detection if AI Vision uncovered a UTR inside the screenshot
      if (!payment.duplicateAlert?.isDuplicate) {
        const dupCheck = await detectDuplicateProof({
          PaymentModel: Payment,
          studentId: payment.student,
          excludePaymentId: payment._id,
          candidateUtrs: [normOcrUtr]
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
    console.log(`✅ AI successfully performed OCR on payment ${paymentId}`);
  } catch (error) {
    console.error('❌ AI OCR processing failed:', error.message || error);
  }
};

module.exports = processReceiptOCR;

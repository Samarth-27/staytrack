// backend/routes/publicRoutes.js
const express = require('express');
const rateLimit = require('express-rate-limit');
const ContactInquiry = require('../models/ContactInquiry');
const { verifyCaptchaChallenge } = require('../utils/captchaService');
const { sendSafeError } = require('../middleware/security');
const { logAuditAction } = require('../utils/auditLogger');

const router = express.Router();

const contactLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many inquiry submissions. Please wait 15 minutes before trying again.' }
});

const ALLOWED_INQUIRY_TYPES = new Set(['room_admission', 'parent_visit', 'fee_query', 'support', 'other']);

/**
 * POST /api/public/contact
 * Protected by Cloudflare Turnstile (when configured) or HMAC SVG CAPTCHA challenge
 */
router.post('/contact', contactLimiter, async (req, res) => {
  try {
    const { name, email, phone, inquiryType, message, turnstileToken, captchaToken, captchaAnswer } = req.body;

    const captchaResult = await verifyCaptchaChallenge({
      captchaToken,
      captchaAnswer,
      turnstileToken,
      remoteIp: req.ip
    });

    if (!captchaResult.valid) {
      await logAuditAction({
        req,
        action: 'CONTACT_CAPTCHA_FAILED',
        status: 'blocked'
      });
      return res.status(400).json({ message: captchaResult.reason });
    }

    if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 80) {
      return res.status(400).json({ message: 'Please enter a valid full name (2-80 characters).' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (typeof email !== 'string' || !emailRegex.test(email.trim()) || email.trim().length > 120) {
      return res.status(400).json({ message: 'Please enter a valid email address.' });
    }

    let cleanPhone = '';
    if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
      cleanPhone = String(phone).replace(/[\s-]/g, '');
      if (!/^\d{10}$/.test(cleanPhone)) {
        return res.status(400).json({ message: 'Phone number must be 10 digits.' });
      }
    }

    if (typeof message !== 'string' || message.trim().length < 10 || message.trim().length > 1500) {
      return res.status(400).json({ message: 'Inquiry message must be between 10 and 1500 characters.' });
    }

    const safeType = ALLOWED_INQUIRY_TYPES.has(inquiryType) ? inquiryType : 'room_admission';

    const inquiry = await ContactInquiry.create({
      name: name.trim(),
      email: email.trim().toLowerCase(),
      phone: cleanPhone,
      inquiryType: safeType,
      message: message.trim(),
      ip: req.ip || ''
    });

    await logAuditAction({
      req,
      action: 'CONTACT_INQUIRY_SUBMITTED',
      targetType: 'ContactInquiry',
      targetId: inquiry._id,
      details: { inquiryType: safeType }
    });

    res.status(201).json({
      success: true,
      message: 'Your inquiry has been submitted successfully.',
      referenceId: inquiry._id
    });
  } catch (error) {
    return sendSafeError(res, error, 'Unable to submit inquiry right now.');
  }
});

module.exports = router;

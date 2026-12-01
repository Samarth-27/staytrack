// backend/middleware/security.js
const mongoose = require('mongoose');
const sanitizeHtml = require('sanitize-html');

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SANITIZE_DEPTH = 8;

/**
 * Recursively strips MongoDB operators ($-prefixed), dotted keys,
 * prototype-pollution keys, and null bytes from user-supplied payloads.
 */
const sanitizeValue = (value, depth = 0) => {
  if (depth > MAX_SANITIZE_DEPTH) {
    return undefined;
  }

  if (typeof value === 'string') {
    return value.replace(/\0/g, '');
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (Array.isArray(value)) {
    return value
      .map((item) => sanitizeValue(item, depth + 1))
      .filter((item) => item !== undefined);
  }

  const sanitized = {};
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key) || key.startsWith('$') || key.includes('.')) {
      continue;
    }
    const cleanVal = sanitizeValue(value[key], depth + 1);
    if (cleanVal !== undefined) {
      sanitized[key] = cleanVal;
    }
  }
  return sanitized;
};

/**
 * Express 5-compatible request sanitization middleware.
 * Note: Express 5 defines `req.query` as a prototype getter, so we override
 * `req.query` via Object.defineProperty rather than plain assignment.
 */
const sanitizeRequest = (req, res, next) => {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeValue(req.body);
  }

  if (req.params && typeof req.params === 'object') {
    req.params = sanitizeValue(req.params);
  }

  const rawQuery = req.query;
  if (rawQuery && typeof rawQuery === 'object') {
    const cleanQuery = sanitizeValue(rawQuery);
    Object.defineProperty(req, 'query', {
      value: cleanQuery,
      writable: true,
      enumerable: true,
      configurable: true
    });
  }

  next();
};

/**
 * Escapes regex metacharacters and caps length to neutralize ReDoS / regex injection.
 */
const escapeRegex = (input, maxLength = 80) => {
  const safeStr = String(input || '').replace(/\0/g, '').trim().slice(0, maxLength);
  return safeStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

/**
 * Strict 24-hex MongoDB ObjectId check.
 */
const isValidObjectId = (id) => {
  if (typeof id !== 'string' && !(id instanceof mongoose.Types.ObjectId)) {
    return false;
  }
  const str = String(id).trim();
  return mongoose.Types.ObjectId.isValid(str) && String(new mongoose.Types.ObjectId(str)) === str;
};

/**
 * Express middleware rejecting malformed ObjectId route params early with 400.
 */
const validateObjectIdParam = (paramName = 'id') => {
  return (req, res, next) => {
    const value = req.params[paramName];
    if (!isValidObjectId(value)) {
      return res.status(400).json({ message: `Invalid ${paramName} identifier.` });
    }
    next();
  };
};

/**
 * Escapes HTML entities to prevent XSS when interpolating values into HTML.
 */
const escapeHtml = (str) => {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

/**
 * Parser-based allowlist HTML sanitizer for AI-generated operational reports.
 * Eliminates slash/unquoted/entity-encoded XSS bypasses completely.
 */
const sanitizeHtmlReport = (html) => {
  if (!html || typeof html !== 'string') return '';
  return sanitizeHtml(html, {
    allowedTags: ['h1', 'h2', 'h3', 'h4', 'p', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i', 'br', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
    allowedAttributes: {},
    allowedSchemes: ['http', 'https']
  });
};

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB decoded image limit

/**
 * Checks binary magic bytes so spoofed MIME headers (e.g. HTML/SVG disguised as JPEG) are rejected.
 */
const hasValidImageMagicBytes = (mime, buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  if (mime === 'image/jpeg' || mime === 'image/jpg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mime === 'image/png') {
    return (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  if (mime === 'image/webp') {
    return (
      buf.slice(0, 4).toString('ascii') === 'RIFF' &&
      buf.slice(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
};

/**
 * Strictly validates base64 image uploads: allowlisted MIME types, valid base64,
 * binary magic-byte verification, and decoded size cap.
 */
const validateImageDataUri = (dataUri, maxBytes = MAX_IMAGE_BYTES) => {
  if (typeof dataUri !== 'string' || !dataUri.startsWith('data:image/')) {
    return { valid: false, reason: 'Only JPEG, PNG, or WebP image uploads are permitted.' };
  }

  const match = dataUri.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\r\n]+)$/);
  if (!match) {
    return { valid: false, reason: 'Malformed image upload payload.' };
  }

  const mime = match[1].toLowerCase();
  if (!ALLOWED_IMAGE_MIMES.has(mime)) {
    return { valid: false, reason: `Unsupported image type (${mime}). Only JPEG, PNG, and WebP are allowed.` };
  }

  const b64 = match[2].replace(/\s+/g, '');
  const estimatedBytes = Math.floor((b64.length * 3) / 4);
  if (estimatedBytes > maxBytes) {
    return { valid: false, reason: `Image exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).` };
  }

  const buffer = Buffer.from(b64, 'base64');
  if (buffer.length === 0 || buffer.length > maxBytes) {
    return { valid: false, reason: 'Invalid or oversized image file.' };
  }

  if (!hasValidImageMagicBytes(mime, buffer)) {
    return { valid: false, reason: 'Image file signature does not match declared MIME type.' };
  }

  return {
    valid: true,
    mime: mime === 'image/jpg' ? 'image/jpeg' : mime,
    buffer
  };
};

/**
 * Prevents internal stack traces or raw DB error strings from leaking in production.
 */
const sendSafeError = (res, err, publicMessage = 'Request could not be processed.') => {
  console.error(publicMessage, err);
  if (process.env.NODE_ENV === 'production') {
    return res.status(500).json({ message: publicMessage });
  }
  return res.status(500).json({ message: publicMessage, error: err?.message });
};

module.exports = {
  sanitizeValue,
  sanitizeRequest,
  escapeRegex,
  isValidObjectId,
  validateObjectIdParam,
  escapeHtml,
  sanitizeHtmlReport,
  validateImageDataUri,
  sendSafeError
};

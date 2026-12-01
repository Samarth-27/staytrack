// backend/middleware/webhookSignature.js
const crypto = require('crypto');

const MAX_SIGNATURE_AGE_SECONDS = 300; // 5-minute replay window

/**
 * Verifies HMAC-SHA256 webhook signatures using constant-time comparison,
 * mandatory timestamp replay-window validation, and unparsed rawBody bytes.
 */
const verifyWebhookSignature = (secretEnvKey = 'WEBHOOK_SECRET') => {
  return (req, res, next) => {
    const secret = process.env[secretEnvKey];
    if (!secret) {
      return res.status(503).json({ message: 'Webhook endpoint is not configured.' });
    }

    const signatureHeader = req.headers['x-webhook-signature'] || req.headers['x-hub-signature-256'];
    const timestampHeader = req.headers['x-webhook-timestamp'];

    if (!signatureHeader || typeof signatureHeader !== 'string') {
      return res.status(401).json({ message: 'Missing webhook signature header.' });
    }

    if (!timestampHeader || typeof timestampHeader !== 'string') {
      return res.status(401).json({ message: 'Missing webhook timestamp header.' });
    }

    const ts = Number(timestampHeader);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > MAX_SIGNATURE_AGE_SECONDS) {
      return res.status(401).json({ message: 'Webhook timestamp is invalid or expired.' });
    }

    if (!Buffer.isBuffer(req.rawBody)) {
      return res.status(400).json({ message: 'Raw JSON webhook payload is required.' });
    }

    const signedPayload = Buffer.concat([Buffer.from(`${timestampHeader}.`), req.rawBody]);
    const expectedHex = crypto
      .createHmac('sha256', secret)
      .update(signedPayload)
      .digest('hex');

    const providedHex = signatureHeader.replace(/^sha256=/i, '').trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(providedHex)) {
      return res.status(401).json({ message: 'Invalid webhook signature format.' });
    }

    const expectedBuf = Buffer.from(expectedHex, 'hex');
    const providedBuf = Buffer.from(providedHex, 'hex');

    if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      return res.status(401).json({ message: 'Invalid webhook signature.' });
    }

    next();
  };
};

module.exports = { verifyWebhookSignature };

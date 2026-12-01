// backend/routes/webhookRoutes.js
const express = require('express');
const { verifyWebhookSignature } = require('../middleware/webhookSignature');
const { logAuditAction } = require('../utils/auditLogger');

const router = express.Router();

/**
 * POST /api/webhooks/payment
 * Receives signed payment gateway webhook notifications after strict HMAC-SHA256 verification.
 */
router.post('/payment', verifyWebhookSignature('WEBHOOK_SECRET'), async (req, res) => {
  const { event, transactionId } = req.body || {};

  await logAuditAction({
    req,
    action: 'WEBHOOK_PAYMENT_RECEIVED',
    targetType: 'Webhook',
    targetId: transactionId || '',
    details: { event: String(event || 'unknown') }
  });

  res.json({ received: true });
});

module.exports = router;

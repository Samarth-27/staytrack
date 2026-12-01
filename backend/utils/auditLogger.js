// backend/utils/auditLogger.js
const AuditLog = require('../models/AuditLog');

const REDACTED_KEYS = new Set([
  'password',
  'currentPassword',
  'newPassword',
  'token',
  'secret',
  'authorization',
  'screenshotUrl',
  'messScreenshotUrl',
  'rentScreenshotUrl'
]);

const redactSensitive = (obj, depth = 0) => {
  if (depth > 4 || obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) return obj.slice(0, 20).map(item => redactSensitive(item, depth + 1));
  if (typeof obj !== 'object') return obj;

  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    if (REDACTED_KEYS.has(k)) {
      clean[k] = '[REDACTED]';
    } else {
      clean[k] = redactSensitive(v, depth + 1);
    }
  }
  return clean;
};

/**
 * Records sensitive administrative, security, and auth events without throwing
 * on telemetry errors so primary workflows stay resilient.
 */
const logAuditAction = async ({
  req = null,
  actor = null,
  action,
  targetType = '',
  targetId = '',
  status = 'success',
  details = {}
}) => {
  try {
    const resolvedActor = actor || (req && req.user) || null;
    const actorId = resolvedActor ? (resolvedActor.userId || resolvedActor._id || null) : null;
    const actorUsername = resolvedActor?.username || 'anonymous';
    const actorRole = resolvedActor?.role || 'public';

    const ip = req
      ? (req.ip || req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '')
      : '';
    const userAgent = req ? String(req.headers['user-agent'] || '').slice(0, 250) : '';

    await AuditLog.create({
      actorId,
      actorUsername,
      actorRole,
      action,
      targetType,
      targetId: targetId ? String(targetId) : '',
      status,
      ip,
      userAgent,
      details: redactSensitive(details)
    });
  } catch (err) {
    console.error('AuditLog write error:', err.message);
  }
};

module.exports = { logAuditAction };

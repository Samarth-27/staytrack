// backend/utils/captchaService.js
const crypto = require('crypto');
const { getJwtSecret } = require('../middleware/auth');
const { setIfNotExists } = require('./cacheService');

const CAPTCHA_TTL_MS = 5 * 60 * 1000; // 5 minutes

const getCaptchaSecret = () => {
  return process.env.CAPTCHA_SECRET || `${getJwtSecret()}:captcha`;
};

const signPayload = (payloadB64) => {
  return crypto
    .createHmac('sha256', getCaptchaSecret())
    .update(payloadB64)
    .digest('base64url');
};

/**
 * Generates an SVG visual arithmetic CAPTCHA challenge and an HMAC-signed
 * single-use token so public forms do not rely on server session storage.
 */
const createCaptchaChallenge = () => {
  const a = crypto.randomInt(2, 19);
  const b = crypto.randomInt(1, 15);
  const useSubtraction = crypto.randomInt(0, 2) === 1 && a > b;
  const questionText = useSubtraction ? `${a} - ${b} = ?` : `${a} + ${b} = ?`;
  const answer = String(useSubtraction ? a - b : a + b);

  const challengeId = crypto.randomBytes(12).toString('hex');
  const exp = Date.now() + CAPTCHA_TTL_MS;
  const answerHash = crypto
    .createHmac('sha256', getCaptchaSecret())
    .update(`${challengeId}:${answer}`)
    .digest('hex');

  const payloadB64 = Buffer.from(JSON.stringify({ id: challengeId, h: answerHash, exp })).toString('base64url');
  const sig = signPayload(payloadB64);

  // Build SVG with slight rotation & decoy lines to deter trivial scraping
  const chars = questionText.split('').map((ch, idx) => {
    const x = 14 + idx * 17;
    const y = 26 + crypto.randomInt(-3, 4);
    const rot = crypto.randomInt(-10, 11);
    return `<text x="${x}" y="${y}" transform="rotate(${rot} ${x} ${y})" font-family="monospace" font-size="18" font-weight="bold" fill="#1e293b">${ch}</text>`;
  }).join('');

  const line1Y = crypto.randomInt(8, 34);
  const line2Y = crypto.randomInt(8, 34);

  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="175" height="42" viewBox="0 0 175 42">',
    '<rect width="175" height="42" rx="6" fill="#f1f5f9"/>',
    `<line x1="6" y1="${line1Y}" x2="168" y2="${42 - line1Y}" stroke="#94a3b8" stroke-width="1.2" stroke-dasharray="3,2"/>`,
    `<line x1="12" y1="${line2Y}" x2="162" y2="${line2Y}" stroke="#cbd5e1" stroke-width="1"/>`,
    chars,
    '</svg>'
  ].join('');

  return {
    captchaToken: `${payloadB64}.${sig}`,
    svgDataUri: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
    expiresInSeconds: Math.floor(CAPTCHA_TTL_MS / 1000)
  };
};

/**
 * Verifies either Cloudflare Turnstile (if configured) or the built-in
 * HMAC-signed single-use CAPTCHA challenge.
 */
const verifyCaptchaChallenge = async ({ captchaToken, captchaAnswer, turnstileToken, remoteIp }) => {
  if (process.env.TURNSTILE_SECRET_KEY && turnstileToken) {
    try {
      const form = new URLSearchParams();
      form.append('secret', process.env.TURNSTILE_SECRET_KEY);
      form.append('response', String(turnstileToken));
      if (remoteIp) form.append('remoteip', remoteIp);

      const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        body: form
      });
      const result = await resp.json();
      if (result && result.success) {
        return { valid: true };
      }
      return { valid: false, reason: 'CAPTCHA verification failed. Please try again.' };
    } catch (_) {
      return { valid: false, reason: 'CAPTCHA verification service error.' };
    }
  }

  if (!captchaToken || typeof captchaToken !== 'string' || !captchaAnswer) {
    return { valid: false, reason: 'Please complete the security CAPTCHA check.' };
  }

  const parts = captchaToken.split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'Invalid CAPTCHA challenge token.' };
  }

  const [payloadB64, providedSig] = parts;
  const expectedSig = signPayload(payloadB64);

  const aBuf = Buffer.from(expectedSig);
  const bBuf = Buffer.from(providedSig);
  if (aBuf.length !== bBuf.length || !crypto.timingSafeEqual(aBuf, bBuf)) {
    return { valid: false, reason: 'Invalid CAPTCHA signature.' };
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch (_) {
    return { valid: false, reason: 'Malformed CAPTCHA payload.' };
  }

  if (!parsed || !parsed.id || !parsed.h || !parsed.exp || Date.now() > parsed.exp) {
    return { valid: false, reason: 'CAPTCHA expired. Please refresh and try again.' };
  }

  const expectedAnswerHash = crypto
    .createHmac('sha256', getCaptchaSecret())
    .update(`${parsed.id}:${String(captchaAnswer).trim()}`)
    .digest('hex');

  const hA = Buffer.from(parsed.h, 'hex');
  const hB = Buffer.from(expectedAnswerHash, 'hex');
  if (hA.length !== hB.length || !crypto.timingSafeEqual(hA, hB)) {
    return { valid: false, reason: 'Incorrect CAPTCHA answer. Please try again.' };
  }

  // Atomic single-use replay guard (Redis SET NX EX with memory fallback)
  const remainingTtlSec = Math.max(1, Math.ceil((parsed.exp - Date.now()) / 1000));
  const acquired = await setIfNotExists(`captcha:used:${parsed.id}`, '1', remainingTtlSec);
  if (!acquired) {
    return { valid: false, reason: 'CAPTCHA already used. Please refresh for a new code.' };
  }

  return { valid: true };
};

module.exports = {
  createCaptchaChallenge,
  verifyCaptchaChallenge
};

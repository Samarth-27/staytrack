// backend/server.js
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
require('dotenv').config();

// Import Models & Security Helpers
const User = require('./models/User');
const Payment = require('./models/Payment');
const { sanitizeRequest } = require('./middleware/security');
const { migrateLegacyUtrs } = require('./utils/utrMigrator');

// Import Routes
const authRoutes = require('./routes/authRoutes');
const ownerRoutes = require('./routes/ownerRoutes');
const wardenRoutes = require('./routes/wardenRoutes');
const studentRoutes = require('./routes/studentRoutes');
const wardenExtendedRoutes = require('./routes/wardenExtendedRoutes');
const aiRoutes = require('./routes/aiRoutes');
const pollRoutes = require('./routes/pollRoutes');
const securityDepositRoutes = require('./routes/securityDepositRoutes');
const webhookRoutes = require('./routes/webhookRoutes');
const publicRoutes = require('./routes/publicRoutes');
const reconcileRoutes = require('./routes/reconcileRoutes');

const app = express();
const isProd = process.env.NODE_ENV === 'production';

// Trust reverse proxy (Render / Vercel / Nginx) for accurate client IP & HTTPS detection
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Global Mongoose protections: enforce strictQuery & disable debug logging in production
// Note: User input NoSQL operators are sanitized by `sanitizeRequest` before reaching routes;
// global `sanitizeFilter: true` breaks server-authored `$ne`, `$in`, `$exists`, and `$text` filters.
mongoose.set('strictQuery', true);
if (isProd) {
  mongoose.set('debug', false);
}

// Enforce HTTPS in production (use validated host allowlist to prevent Host header injection)
const ALLOWED_BACKEND_HOSTS = new Set([
  'staytrack-backend-ijng.onrender.com',
  ...(process.env.CANONICAL_HOST ? [process.env.CANONICAL_HOST.trim()] : [])
]);

app.use((req, res, next) => {
  if (isProd) {
    const proto = req.headers['x-forwarded-proto'];
    if (proto && proto !== 'https' && req.hostname !== 'localhost' && req.hostname !== '127.0.0.1') {
      const targetHost = ALLOWED_BACKEND_HOSTS.has(req.headers.host)
        ? req.headers.host
        : (process.env.CANONICAL_HOST || 'staytrack-backend-ijng.onrender.com');
      return res.redirect(301, `https://${targetHost}${req.originalUrl}`);
    }
  }
  next();
});

// HTTP Security Headers via Helmet
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
      objectSrc: ["'none'"]
    }
  },
  hsts: isProd ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
  frameguard: { action: 'deny' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
}));

// Locked-down CORS Allowlist
const buildAllowedOrigins = () => {
  const origins = new Set(['https://staytrack-nine.vercel.app']);
  if (process.env.FRONTEND_URL) {
    origins.add(process.env.FRONTEND_URL.trim().replace(/\/+$/, ''));
  }
  if (process.env.CORS_ORIGINS) {
    process.env.CORS_ORIGINS.split(',')
      .map(o => o.trim().replace(/\/+$/, ''))
      .filter(Boolean)
      .forEach(o => origins.add(o));
  }
  if (!isProd) {
    origins.add('http://localhost:3000');
    origins.add('http://127.0.0.1:3000');
    origins.add('http://localhost:5000');
    origins.add('capacitor://localhost');
    origins.add('http://localhost');
  }
  return origins;
};

const allowedOrigins = buildAllowedOrigins();

app.use(cors({
  origin: (origin, callback) => {
    // Allow non-browser / same-origin requests with no Origin header (or Capacitor mobile if configured)
    if (!origin) {
      return callback(null, true);
    }
    const normalized = origin.trim().replace(/\/+$/, '');
    if (allowedOrigins.has(normalized)) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS policy'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Webhook-Signature', 'X-Webhook-Timestamp']
}));

// Global API Rate Limiter
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.API_RATE_LIMIT_MAX) || 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many requests from this IP. Please try again later.' }
});
app.use('/api', apiLimiter);

// Body parsers (capture rawBody buffer for HMAC webhook signature verification)
app.use(express.json({
  limit: '6mb',
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
}));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Global Input Sanitization (NoSQL injection, prototype pollution, null bytes)
app.use(sanitizeRequest);

// Health Check (minimal non-sensitive response)
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString()
  });
});

// ============ ROUTE MOUNTING ============
app.use('/api/auth', authRoutes);
app.use('/api/owner', ownerRoutes);
app.use('/api/warden', wardenRoutes);
app.use('/api/student', studentRoutes);
app.use('/api', wardenExtendedRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/polls', pollRoutes);
app.use('/api/security-deposits', securityDepositRoutes);
app.use('/api/webhooks', webhookRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/reconcile', reconcileRoutes);

// 404 Handler
app.use((req, res) => {
  res.status(404).json({ message: 'Endpoint not found.' });
});

// ============ ERROR HANDLING ============
app.use((err, req, res, next) => {
  if (err && err.message === 'Not allowed by CORS policy') {
    return res.status(403).json({ message: 'Origin blocked by CORS policy.' });
  }

  console.error('Server Error:', err);
  const statusCode = err.status || 500;
  if (isProd && statusCode >= 500) {
    return res.status(statusCode).json({
      message: 'An unexpected internal error occurred. Please try again later.'
    });
  }

  const detail = err.message || 'Internal server error';
  res.status(statusCode).json({
    message: `You have encountered an error: ${detail}`,
    ...(isProd ? {} : { error: detail })
  });
});

// ============ AUTO SEED FUNCTION ============
async function autoSeedUsers() {
  try {
    const seedData = [
      { username: 'owner', role: 'owner', name: 'StayTrack Owner', password: process.env.DEFAULT_OWNER_PASSWORD || 'owner@123' },
      { username: 'warden', role: 'warden', name: 'StayTrack Warden', password: process.env.DEFAULT_WARDEN_PASSWORD || 'warden@123' }
    ];

    for (const data of seedData) {
      const exists = await User.findOne({ username: data.username });
      if (!exists) {
        const user = new User(data);
        await user.save();
        console.log(`🌱 Auto-seeded default account: ${data.username} (${data.role})`);
      }
    }
  } catch (err) {
    console.error('⚠️ Warning: Auto-seed encountered an issue:', err.message);
  }
}

// ============ SERVER START ============
if (require.main === module) {
  const PORT = process.env.PORT || 5000;
  const MONGO_URI = process.env.MONGO_URI || process.env.MONGODB_URI || 'mongodb://localhost:27017/staytrack';

  mongoose.connect(MONGO_URI)
    .then(async () => {
      console.log('✅ Database connected successfully');
      await autoSeedUsers();

      // One-time idempotent migration: convert any legacy placeholder UTRs (UPI-RNT-...) to 12-digit NPCI UTRs
      try {
        const utrMig = await migrateLegacyUtrs(Payment, { dryRun: false });
        if (utrMig.modifiedCount > 0) {
          console.log(`✅ Migrated ${utrMig.modifiedCount} legacy payment UTR record(s) to 12-digit NPCI format.`);
        }
      } catch (migErr) {
        console.error('⚠️ Startup legacy UTR migration skipped:', migErr.message);
      }

      app.listen(PORT, () => {
        console.log(`🏢 StayTrack Backend running securely on port ${PORT} (${isProd ? 'production' : 'development'})`);
      });
    })
    .catch(err => {
      console.error('❌ Database connection error:', err);
    });
}

module.exports = app;

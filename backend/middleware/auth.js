// backend/middleware/auth.js
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { getOrSetCache, invalidateCacheKeys } = require('../utils/cacheService');

const getJwtSecret = () => {
  if (process.env.JWT_SECRET) {
    return process.env.JWT_SECRET;
  }
  if (process.env.NODE_ENV === 'production') {
    console.warn('⚠️ SECURITY WARNING: JWT_SECRET is not set in production environment!');
  }
  return 'staytrack-secret-2024';
};

/**
 * VERIFY TOKEN MIDDLEWARE
 * Verifies JWT signature, ensures active DB account, and binds fresh role/status
 * from the database so client claims cannot outlive account revocation.
 */
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Authentication required.' });
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({ message: 'Authentication required.' });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] });
  } catch (err) {
    return res.status(401).json({ message: 'Invalid or expired token.' });
  }

  try {
    const userId = String(decoded.userId || decoded.id || decoded._id);
    const dbUser = await getOrSetCache(`auth:user:${userId}`, 10, async () => {
      return await User.findById(userId).select('_id username name role status isActive roomNumber').lean();
    });

    if (!dbUser || dbUser.status === 'archived') {
      await invalidateCacheKeys(`auth:user:${userId}`);
      return res.status(401).json({ message: 'Account is inactive or no longer exists.' });
    }

    req.user = {
      userId: dbUser._id.toString(),
      _id: dbUser._id.toString(),
      username: dbUser.username,
      name: dbUser.name,
      role: dbUser.role,
      status: dbUser.status,
      roomNumber: dbUser.roomNumber
    };
    next();
  } catch (err) {
    return res.status(401).json({ message: 'Authentication check failed.' });
  }
};

/**
 * CHECK ROLE MIDDLEWARE
 * Ensures authenticated user holds an authorized role.
 */
const checkRole = (roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ message: 'Unauthorized access.' });
    }
    next();
  };
};

module.exports = { verifyToken, checkRole, getJwtSecret };

import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { User } from '../models/User';

export interface AuthRequest extends Request {
  user?: {
    id: string;
    role: string;
  };
}

export const getJwtSecret = (): string => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('FATAL: JWT_SECRET environment variable must be set in production.');
    }
    return 'dev-only-staytrack-secret';
  }
  return secret;
};

export const protect = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  let token: string | undefined;

  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.slice(7).trim();
  }

  if (!token) {
    res.status(401).json({ status: 'error', message: 'Not authorized, no token provided' });
    return;
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] }) as { id?: string };
    if (!decoded || !decoded.id) {
      res.status(401).json({ status: 'error', message: 'Not authorized, token invalid' });
      return;
    }

    const dbUser = await User.findById(decoded.id).select('_id role isActive').lean();
    if (!dbUser || !dbUser.isActive) {
      res.status(401).json({ status: 'error', message: 'Not authorized, account inactive' });
      return;
    }

    req.user = {
      id: String(dbUser._id),
      role: String(dbUser.role)
    };
    next();
  } catch (_error) {
    res.status(401).json({ status: 'error', message: 'Not authorized, token failed' });
  }
};

export const authorize = (...roles: string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(403).json({
        status: 'error',
        message: 'User role is not authorized to access this route'
      });
      return;
    }
    next();
  };
};

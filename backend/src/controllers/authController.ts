import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { User, UserRole } from '../models/User';
import { getJwtSecret } from '../middleware/authMiddleware';

const generateToken = (id: string, role: string) => {
  return jwt.sign({ id, role }, getJwtSecret(), {
    expiresIn: '24h',
    algorithm: 'HS256'
  });
};

export const login = async (req: Request, res: Response): Promise<void> => {
  try {
    const { username, password } = req.body;
    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
      res.status(400).json({ status: 'error', message: 'Username and password are required' });
      return;
    }

    const user = await User.findOne({ username: username.trim() });
    if (!user) {
      res.status(401).json({ status: 'error', message: 'Invalid credentials' });
      return;
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      res.status(401).json({ status: 'error', message: 'Invalid credentials' });
      return;
    }

    if (!user.isActive) {
      res.status(403).json({ status: 'error', message: 'Account is deactivated' });
      return;
    }

    user.lastLogin = new Date();
    await user.save();

    res.status(200).json({
      status: 'success',
      data: {
        _id: user._id,
        username: user.username,
        role: user.role,
        isFirstLogin: user.isFirstLogin,
        token: generateToken(user._id.toString(), user.role)
      }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ status: 'error', message: 'Server error during login' });
  }
};

export const createInitialUser = async (req: Request, res: Response): Promise<void> => {
  try {
    if (process.env.NODE_ENV === 'production') {
      res.status(403).json({ status: 'error', message: 'Endpoint disabled in production' });
      return;
    }

    const existingAny = await User.exists({});
    if (existingAny) {
      res.status(403).json({ status: 'error', message: 'System already initialized' });
      return;
    }

    const { username, password } = req.body;
    if (typeof username !== 'string' || typeof password !== 'string' || password.length < 8) {
      res.status(400).json({ status: 'error', message: 'Valid username and password (>=8 chars) required' });
      return;
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    const user = await User.create({
      username: username.trim(),
      passwordHash,
      role: UserRole.STUDENT,
      isFirstLogin: false
    });

    res.status(201).json({
      status: 'success',
      message: 'User created',
      data: { _id: user._id, username: user.username, role: user.role }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ status: 'error', message: 'Server error' });
  }
};

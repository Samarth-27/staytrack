import express, { Application, Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';

dotenv.config();

import authRoutes from './routes/authRoutes';
import wardenRoutes from './routes/wardenRoutes';
import { protect, authorize } from './middleware/authMiddleware';

const app: Application = express();
const PORT = process.env.PORT || 5000;
const isProd = process.env.NODE_ENV === 'production';

app.set('trust proxy', 1);
app.disable('x-powered-by');
mongoose.set('sanitizeFilter', true);

app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_URL || 'https://staytrack-nine.vercel.app',
  credentials: true
}));
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, max: 200 }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

app.use('/api/auth', authRoutes);
app.use('/api/warden', protect, authorize('Warden', 'Owner', 'warden', 'owner'), wardenRoutes);

app.get('/api/health', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'success', message: 'StayTrack V2 AI API is running.' });
});

app.use((_req: Request, res: Response) => {
  res.status(404).json({ status: 'error', message: 'Route not found.' });
});

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err.stack);
  res.status(500).json({ status: 'error', message: isProd ? 'Internal Server Error' : err.message });
});

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/staytrack-v2';

mongoose
  .connect(MONGO_URI)
  .then(() => {
    console.log('✅ MongoDB connected successfully');
    app.listen(PORT, () => {
      console.log(`🚀 Server running on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error('❌ MongoDB connection error:', err);
  });

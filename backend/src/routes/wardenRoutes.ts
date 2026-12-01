import express from 'express';
import { getRooms, getStudents } from '../controllers/wardenController';
import { protect, authorize } from '../middleware/authMiddleware';

const router = express.Router();

router.get('/rooms', protect, authorize('warden', 'owner'), getRooms);
router.get('/students', protect, authorize('warden', 'owner'), getStudents);

export default router;

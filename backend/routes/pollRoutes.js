// backend/routes/pollRoutes.js
const express = require('express');
const router = express.Router();
const Poll = require('../models/Poll');
const User = require('../models/User');
const { verifyToken, checkRole } = require('../middleware/auth');
const { validateObjectIdParam, sendSafeError } = require('../middleware/security');
const { logAuditAction } = require('../utils/auditLogger');
const { getOrSetCache, invalidateCacheKeys } = require('../utils/cacheService');

const ALLOWED_CATEGORIES = new Set([
  'plumber',
  'electrician',
  'carpenter',
  'ac_repair',
  'cleaning',
  'payment_reminder',
  'general'
]);

/**
 * GET ACTIVE POLLS
 * Students receive aggregated option counts and ONLY their own response (no PII leak of other students).
 */
router.get('/active', verifyToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const isAdmin = req.user.role === 'warden' || req.user.role === 'owner';
    const rawPolls = await getOrSetCache('polls:active', 60, async () => {
      return await Poll.find({ status: 'active' }).sort({ createdAt: -1 }).lean();
    });

    const formattedPolls = rawPolls.map(poll => {
      const pollObj = { ...poll };
      const responses = pollObj.responses || [];
      const userResponse = responses.find(r => r.student && r.student.toString() === userId.toString());

      const totalResponses = responses.length;
      const optionCounts = {};
      (pollObj.options || []).forEach(opt => { optionCounts[opt] = 0; });
      responses.forEach(r => {
        optionCounts[r.selectedOption] = (optionCounts[r.selectedOption] || 0) + 1;
      });

      if (!isAdmin) {
        delete pollObj.responses;
      }

      return {
        ...pollObj,
        totalResponses,
        optionCounts,
        hasResponded: !!userResponse,
        myResponse: userResponse ? {
          selectedOption: userResponse.selectedOption,
          issueDetails: userResponse.issueDetails,
          respondedAt: userResponse.respondedAt
        } : null
      };
    });

    res.json(formattedPolls);
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching active polls.');
  }
});

/**
 * GET ALL POLLS (Historical & Active)
 * Warden & Owner only
 */
router.get('/all', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const formattedPolls = await getOrSetCache('polls:all', 60, async () => {
      const polls = await Poll.find().sort({ createdAt: -1 }).lean();

      return polls.map(poll => {
        const responses = poll.responses || [];
        const totalResponses = responses.length;
        const optionCounts = {};
        (poll.options || []).forEach(opt => { optionCounts[opt] = 0; });

        const roomsNeedingService = responses
          .filter(r => r.selectedOption.toLowerCase().startsWith('yes'))
          .map(r => ({
            roomNumber: r.roomNumber || 'Unassigned',
            studentName: r.studentName,
            issueDetails: r.issueDetails || 'Needs inspection',
            respondedAt: r.respondedAt
          }))
          .sort((a, b) => (Number(a.roomNumber) || 0) - (Number(b.roomNumber) || 0));

        responses.forEach(r => {
          optionCounts[r.selectedOption] = (optionCounts[r.selectedOption] || 0) + 1;
        });

        return {
          ...poll,
          totalResponses,
          optionCounts,
          roomsNeedingService
        };
      });
    });

    res.json(formattedPolls);
  } catch (error) {
    return sendSafeError(res, error, 'Error fetching all polls.');
  }
});

/**
 * CREATE A NEW POLL / SERVICE ANNOUNCEMENT
 */
router.post('/', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    const { title, category, description, scheduledDate, options } = req.body;
    const userId = req.user.userId;

    if (typeof title !== 'string' || !title.trim() || title.trim().length > 200) {
      return res.status(400).json({ message: 'Valid poll title (1-200 chars) is required.' });
    }

    const safeCategory = ALLOWED_CATEGORIES.has(category) ? category : 'general';
    const cleanOptions = Array.isArray(options) && options.length > 0
      ? options.slice(0, 10).map(o => String(o).trim().slice(0, 120)).filter(Boolean)
      : ['Yes (Need repair)', 'No (All good)'];

    if (cleanOptions.length === 0) {
      return res.status(400).json({ message: 'At least one valid poll option is required.' });
    }

    const poll = new Poll({
      title: title.trim(),
      category: safeCategory,
      description: typeof description === 'string' ? description.trim().slice(0, 1000) : '',
      scheduledDate: scheduledDate ? new Date(scheduledDate) : null,
      createdBy: userId,
      options: cleanOptions,
      status: 'active'
    });

    await poll.save();

    await logAuditAction({
      req,
      action: 'POLL_CREATED',
      targetType: 'Poll',
      targetId: poll._id,
      details: { title: poll.title, category: poll.category }
    });

    await invalidateCacheKeys('polls:active', 'polls:all');
    res.status(201).json({ message: 'Poll announcement created successfully', poll });
  } catch (error) {
    return sendSafeError(res, error, 'Error creating poll.');
  }
});

/**
 * SUBMIT VOTE / RESPONSE
 */
router.post('/:id/vote', verifyToken, checkRole(['student']), validateObjectIdParam('id'), async (req, res) => {
  try {
    const { selectedOption, issueDetails } = req.body;
    const userId = req.user.userId;

    if (typeof selectedOption !== 'string' || !selectedOption.trim()) {
      return res.status(400).json({ message: 'Please select an option' });
    }

    const poll = await Poll.findById(req.params.id);
    if (!poll) {
      return res.status(404).json({ message: 'Poll not found' });
    }

    if (poll.status === 'closed') {
      return res.status(400).json({ message: 'This poll has ended and is now closed' });
    }

    const trimmedOption = selectedOption.trim();
    if (!Array.isArray(poll.options) || !poll.options.includes(trimmedOption)) {
      return res.status(400).json({ message: 'Selected option is not valid for this poll.' });
    }

    const student = await User.findById(userId);
    if (!student) {
      return res.status(404).json({ message: 'Student account not found' });
    }

    const existingIndex = poll.responses.findIndex(
      r => r.student && r.student.toString() === userId.toString()
    );

    const responseData = {
      student: userId,
      studentName: student.name,
      roomNumber: student.roomNumber,
      selectedOption: trimmedOption,
      issueDetails: typeof issueDetails === 'string' ? issueDetails.trim().slice(0, 500) : '',
      respondedAt: new Date()
    };

    if (existingIndex > -1) {
      poll.responses[existingIndex] = responseData;
    } else {
      poll.responses.push(responseData);
    }

    await poll.save();
    await invalidateCacheKeys('polls:active', 'polls:all');
    res.json({ message: 'Your response has been recorded successfully', myResponse: responseData });
  } catch (error) {
    return sendSafeError(res, error, 'Error recording vote.');
  }
});

/**
 * CLOSE OR REOPEN A POLL
 */
router.put('/:id/status', verifyToken, checkRole(['warden', 'owner']), validateObjectIdParam('id'), async (req, res) => {
  try {
    const { status } = req.body;
    if (!['active', 'closed'].includes(status)) {
      return res.status(400).json({ message: 'Status must be active or closed' });
    }

    const poll = await Poll.findByIdAndUpdate(
      req.params.id,
      { status },
      { new: true }
    );

    if (!poll) return res.status(404).json({ message: 'Poll not found' });

    await logAuditAction({
      req,
      action: 'POLL_STATUS_UPDATED',
      targetType: 'Poll',
      targetId: poll._id,
      details: { status }
    });

    await invalidateCacheKeys('polls:active', 'polls:all');
    res.json({ message: `Poll marked as ${status}`, poll });
  } catch (error) {
    return sendSafeError(res, error, 'Error updating poll status.');
  }
});

/**
 * DELETE POLL
 */
router.delete('/:id', verifyToken, checkRole(['warden', 'owner']), validateObjectIdParam('id'), async (req, res) => {
  try {
    const poll = await Poll.findByIdAndDelete(req.params.id);
    if (!poll) return res.status(404).json({ message: 'Poll not found' });

    await logAuditAction({
      req,
      action: 'POLL_DELETED',
      targetType: 'Poll',
      targetId: req.params.id,
      details: { title: poll.title }
    });

    await invalidateCacheKeys('polls:active', 'polls:all');
    res.json({ message: 'Poll deleted successfully' });
  } catch (error) {
    return sendSafeError(res, error, 'Error deleting poll.');
  }
});

module.exports = router;

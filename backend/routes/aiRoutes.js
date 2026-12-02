// backend/routes/aiRoutes.js
const express = require('express');
const { verifyToken, checkRole } = require('../middleware/auth');
const { escapeHtml, sanitizeHtmlReport, sendSafeError } = require('../middleware/security');
const User = require('../models/User');
const { processAIRequest } = require('../utils/aiRouter');
const rateLimit = require('express-rate-limit');
const Complaint = require('../models/Complaint');
const Room = require('../models/Room');
const aiClientInstance = require('../utils/groqClient');
const { getOrSetCache } = require('../utils/cacheService');

const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many AI requests from this IP, please try again after 15 minutes.' }
});

const router = express.Router();

/**
 * GET /api/ai/models
 * Admin-only diagnostic endpoint
 */
router.get('/models', verifyToken, checkRole(['warden', 'owner']), async (req, res) => {
  try {
    if (!aiClientInstance || !aiClientInstance.raw) {
      return res.status(503).json({
        success: false,
        message: 'Groq client is not initialized.'
      });
    }

    const list = await aiClientInstance.raw.models.list();
    const models = (list?.data || []).map(m => m.id);
    return res.json({
      success: true,
      count: models.length,
      availableModels: models
    });
  } catch (err) {
    return sendSafeError(res, err, 'Error listing AI models.');
  }
});

router.use((req, res, next) => {
  if (!aiClientInstance || !aiClientInstance.raw) {
    return res.status(503).json({ message: 'AI features are currently unavailable.' });
  }
  next();
});

/**
 * POST /api/ai/chat
 */
router.post('/chat', verifyToken, aiLimiter, async (req, res) => {
  try {
    const { prompt, sessionId } = req.body;

    if (typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json({ message: 'Prompt is required' });
    }
    if (prompt.length > 2000) {
      return res.status(400).json({ message: 'Prompt exceeds maximum allowed length (2000 characters).' });
    }

    const safeSessionId = (typeof sessionId === 'string' && sessionId.trim())
      ? sessionId.trim().slice(0, 80)
      : req.user.userId;

    const user = await User.findById(req.user.userId).select('-password');
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const aiResponse = await processAIRequest(prompt.trim(), user, safeSessionId);
    res.json({ reply: aiResponse, response: aiResponse });
  } catch (error) {
    return sendSafeError(res, error, 'Unable to process AI request.');
  }
});

/**
 * GET /api/ai/memory/:sessionId
 */
router.get('/memory/:sessionId', verifyToken, async (req, res) => {
  try {
    const { getSessionMemory } = require('../utils/aiMemoryService');
    const safeSessionId = String(req.params.sessionId || '').trim().slice(0, 80);
    const memory = await getSessionMemory(req.user.userId, safeSessionId);
    res.json({ history: memory });
  } catch (error) {
    return sendSafeError(res, error, 'Error retrieving memory.');
  }
});

/**
 * DELETE /api/ai/memory/:sessionId
 */
router.delete('/memory/:sessionId', verifyToken, async (req, res) => {
  try {
    const AIMemory = require('../models/AIMemory');
    const safeSessionId = String(req.params.sessionId || '').trim().slice(0, 80);
    await AIMemory.findOneAndDelete({
      userId: req.user.userId,
      sessionId: safeSessionId
    });
    res.json({ message: 'Conversation memory cleared' });
  } catch (error) {
    return sendSafeError(res, error, 'Error clearing memory.');
  }
});

/**
 * GET /api/ai/analytics/dashboard
 */
router.get('/analytics/dashboard', verifyToken, checkRole(['owner']), aiLimiter, async (req, res) => {
  try {
    const { generateMonthlyReport } = require('../utils/aiAnalyticsService');
    const month = new Date().toISOString().slice(0, 7);
    const summary = await generateMonthlyReport(month);
    res.json(summary);
  } catch (error) {
    return sendSafeError(res, error, 'Error generating executive summary.');
  }
});

/**
 * GET /api/ai/insights
 * Endpoint consumed by OwnerAIInsights dashboard card
 */
router.get('/insights', verifyToken, checkRole(['owner', 'warden']), aiLimiter, async (req, res) => {
  try {
    const { generatePredictions } = require('../utils/aiAnalyticsService');
    const predictions = await getOrSetCache('ai:predictions', 180, async () => generatePredictions());
    res.json(predictions);
  } catch (error) {
    return sendSafeError(res, error, 'Error generating AI insights.');
  }
});

/**
 * GET /api/ai/reports/monthly
 * Generates AI-summarized monthly operational PDF report data
 */
router.get('/reports/monthly', verifyToken, checkRole(['owner', 'warden']), aiLimiter, async (req, res) => {
  try {
    const { generateMonthlyReport } = require('../utils/aiAnalyticsService');
    const requestedMonth = typeof req.query.month === 'string' ? req.query.month.trim() : new Date().toISOString().slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth)) {
      return res.status(400).json({ message: 'Invalid month format. Use YYYY-MM.' });
    }
    const report = await getOrSetCache(`ai:monthly:${requestedMonth}`, 120, async () => generateMonthlyReport(requestedMonth));
    res.json(report);
  } catch (error) {
    return sendSafeError(res, error, 'Error generating monthly AI report.');
  }
});

/**
 * POST /api/ai/notifications/remind-fees
 * Triggers AI-personalized payment reminders for students with pending dues
 */
router.post('/notifications/remind-fees', verifyToken, checkRole(['warden', 'owner']), aiLimiter, async (req, res) => {
  try {
    const { sendSmartPaymentReminders } = require('../utils/aiNotificationService');
    const { logAuditAction } = require('../utils/auditLogger');
    const result = await sendSmartPaymentReminders();
    await logAuditAction({
      req,
      action: 'AI_PAYMENT_REMINDERS_SENT',
      targetType: 'Notification',
      details: { count: result.count }
    });
    res.json({ success: true, message: `Smart AI reminders processed for ${result.count} pending fee accounts.` });
  } catch (error) {
    return sendSafeError(res, error, 'Error sending payment reminders.');
  }
});

/**
 * GET /api/ai/analytics/predictions
 */
router.get('/analytics/predictions', verifyToken, checkRole(['owner', 'warden']), aiLimiter, async (req, res) => {
  try {
    const { generatePredictions } = require('../utils/aiAnalyticsService');
    const predictions = await getOrSetCache('ai:predictions', 180, async () => generatePredictions());
    res.json(predictions);
  } catch (error) {
    return sendSafeError(res, error, 'Error generating predictions.');
  }
});

/**
 * GET /api/ai/reports/warden-summary
 */
router.get('/reports/warden-summary', verifyToken, checkRole(['warden', 'owner']), aiLimiter, async (req, res) => {
  try {
    const { buildLiveRoomsSnapshot } = require('../utils/helpers');
    const [complaints, rooms, activeStudents] = await Promise.all([
      Complaint.find().populate('student', 'name roomNumber'),
      Room.find().lean(),
      User.find({ role: 'student', status: { $ne: 'archived' }, roomNumber: { $ne: null } }).select('roomNumber').lean()
    ]);

    const openComplaints = complaints.filter(c => c.status !== 'resolved');
    const roomStats = buildLiveRoomsSnapshot(rooms, activeStudents);
    const vacantRooms = roomStats.vacantRooms;
    const highPriorityIssues = openComplaints.filter(c => c.priority === 'high');

    const dataSnapshot = `
      Active Complaints: ${openComplaints.length}
      Rooms With Vacant Beds: ${vacantRooms} (${roomStats.emptySeats} empty beds)
      High Priority Issues: ${highPriorityIssues.length}
      Total Rooms: ${rooms.length}
    `;

    const prompt = `
      You are the AI Warden Copilot for StayTrack Hostel.
      Write a beautifully formatted HTML report summarizing the current operational status.
      Use standard HTML tags like <h1>, <h2>, <ul>, <li>, <p>, <strong>.
      Include a section for Predictive Maintenance based on the complaints.
      Do not include \`\`\`html code block markers, just the raw HTML.
      Data snapshot:
      ${dataSnapshot}
    `;

    let htmlReport = '';
    try {
      const response = await aiClientInstance.models.generateContent({
        contents: prompt
      });
      if (response && response.text) {
        htmlReport = response.text.replace(/```html/g, '').replace(/```/g, '').trim();
      }
    } catch (aiErr) {
      console.warn('AI report generation fallback triggered:', aiErr.message);
    }

    if (!htmlReport) {
      htmlReport = `
        <h1>StayTrack Hostel Operational Status Report</h1>
        <p><strong>Generated for:</strong> Warden Operations Administration</p>
        <p><strong>Date:</strong> ${new Date().toLocaleDateString('en-IN', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</p>
        
        <h2>Current Operational Overview</h2>
        <ul>
          <li><strong>Active Open Complaints:</strong> ${openComplaints.length} tickets</li>
          <li><strong>High Priority Urgent Issues:</strong> ${highPriorityIssues.length} tickets</li>
          <li><strong>Available Vacant Rooms:</strong> ${vacantRooms} rooms</li>
          <li><strong>Total Rooms Managed:</strong> ${rooms.length} rooms</li>
        </ul>

        <h2>Predictive Maintenance &amp; Inspection Recommendations</h2>
        <p>${highPriorityIssues.length > 0 ? `<strong>Immediate Attention Required:</strong> ${highPriorityIssues.length} high-priority tickets are pending. Staff should prioritize inspection of affected suites.` : 'No critical emergencies detected. Routine maintenance cycles are on schedule.'}</p>
        <p>${vacantRooms > 0 ? `<strong>Occupancy Optimization:</strong> ${vacantRooms} rooms are vacant and ready for student allocation or deep cleaning.` : 'Hostel is operating near peak capacity.'}</p>

        <h2>Recent Complaint Log Summary</h2>
        <ul>
          ${openComplaints.slice(0, 5).map(c => `<li><strong>${escapeHtml(c.title)}</strong> (${escapeHtml(c.category || 'General')}) - Status: <em>${escapeHtml(c.status)}</em></li>`).join('') || '<li>All student complaints are currently resolved.</li>'}
        </ul>
      `;
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(sanitizeHtmlReport(htmlReport));
  } catch (error) {
    return sendSafeError(res, error, 'Error generating report.');
  }
});

module.exports = router;

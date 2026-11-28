/**
 * Report Routes
 * User-facing: report another account for fraud/scam, a fake job, abuse,
 * or spam. See routes/adminRoutes.js for the admin-side review endpoints.
 */

const express = require('express');
const router = express.Router();
const reportController = require('../controllers/reportController');
const { authenticate } = require('../middleware/authMiddleware');
const { isJobSeekerOrEmployer } = require('../middleware/roleMiddleware');
const { reportValidators } = require('../middleware/validateRequest');

/**
 * @route   POST /api/reports
 * @desc    Report another user's account
 * @body    { reportedUserId, reason, details?, conversationId?, jobId? }
 * @access  Private (job seekers + employers)
 */
router.post('/', authenticate, isJobSeekerOrEmployer, reportValidators.createReport, reportController.createReport);

module.exports = router;

/**
 * Admin Routes
 * Trust & safety tooling — user management and report review. Every route
 * here requires an authenticated admin (see middleware/roleMiddleware.js).
 */

const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const billingAdmin = require('../controllers/billingAdminController');
const { authenticate } = require('../middleware/authMiddleware');
const { isAdmin } = require('../middleware/roleMiddleware');
const { adminValidators } = require('../middleware/validateRequest');

router.use(authenticate, isAdmin);

/** Billing & transactions */
router.get('/billing/companies', billingAdmin.listCompanies);
router.patch('/billing/companies/:userId/tier', billingAdmin.overrideTier);
router.patch('/billing/companies/:userId/vendor', billingAdmin.setVendor);
router.get('/billing/transactions', billingAdmin.listTransactions);

/**
 * @route   GET /api/admin/users
 * @desc    List users, optionally filtered by role/search, paginated
 * @query   role=jobseeker|employer|admin, search, page, limit
 */
router.get('/users', adminController.getUsers);

/**
 * @route   GET /api/admin/users/:userId/investigate
 * @desc    Full investigation context for one account
 */
router.get('/users/:userId/investigate', adminController.investigateUser);

/**
 * @route   PATCH /api/admin/users/:userId/suspend
 * @desc    Suspend an account
 * @body    { reason }
 */
router.patch('/users/:userId/suspend', adminValidators.suspendUser, adminController.suspendUser);

/**
 * @route   PATCH /api/admin/users/:userId/reactivate
 * @desc    Reactivate a previously suspended account
 */
router.patch('/users/:userId/reactivate', adminController.reactivateUser);

/**
 * @route   GET /api/admin/reports
 * @desc    List reports, optionally filtered by status/reason, paginated
 * @query   status, reason, page, limit
 */
router.get('/reports', adminController.getReports);

/**
 * @route   GET /api/admin/reports/:reportId/conversation
 * @desc    The conversation the reporter flagged, both sides, oldest first
 */
router.get('/reports/:reportId/conversation', adminValidators.reportId, adminController.getReportConversation);

/**
 * @route   PATCH /api/admin/reports/:reportId
 * @desc    Update a report's status and/or admin notes
 * @body    { status, adminNotes? }
 */
router.patch('/reports/:reportId', adminValidators.updateReportStatus, adminController.updateReportStatus);

module.exports = router;

/**
 * Billing Routes — mounted at /api/billing
 */
const express = require('express');
const router = express.Router();
const billingController = require('../controllers/billingController');
const { authenticate } = require('../middleware/authMiddleware');
const { isEmployer } = require('../middleware/roleMiddleware');

/** @route GET /api/billing/plans — public */
router.get('/plans', billingController.getPlans);

router.use(authenticate, isEmployer);
router.get('/overview', billingController.getOverview);
router.get('/transactions', billingController.getTransactions);
router.post('/resume-unlocks', billingController.unlockResume);

module.exports = router;

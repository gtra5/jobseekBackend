/**
 * Payment Routes (employer-facing) — mounted at /api/payments
 */
const express = require('express');
const router = express.Router();
const paymentController = require('../controllers/paymentController');
const { authenticate } = require('../middleware/authMiddleware');
const { isEmployer } = require('../middleware/roleMiddleware');

router.use(authenticate, isEmployer);

/** @route POST /api/payments/initialize — start a plan purchase */
router.post('/initialize', paymentController.initializePayment);

/** @route GET /api/payments/verify/:reference — confirm a payment after the gateway redirects back */
router.get('/verify/:reference', paymentController.verifyPayment);

module.exports = router;

/**
 * Webhook Routes — mounted at /api/v1/webhooks BEFORE the JSON body parser,
 * with express.raw(), because signature checks need the exact bytes sent.
 * Deliberately no authenticate: the provider's signature is the authentication.
 */
const express = require('express');
const router = express.Router();
const webhookController = require('../controllers/webhookController');

router.post('/paystack', webhookController.paystackWebhook);
router.post('/stripe', webhookController.stripeWebhook);

module.exports = router;

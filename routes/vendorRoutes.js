/**
 * Vendor Routes — mounted at /api/vendor
 * Sign-in itself uses the normal /api/auth login (with its emailed code); the
 * vendor login page then checks the account is a vendor.
 */
const express = require('express');
const router = express.Router();
const vendorController = require('../controllers/vendorController');
const { authenticate } = require('../middleware/authMiddleware');
const { isEmployer, isVendor } = require('../middleware/roleMiddleware');

router.use(authenticate);

// A client sub-account's view of what its agency submitted.
router.get('/submissions/received', isEmployer, vendorController.listReceivedSubmissions);
router.patch('/submissions/:id/status', isEmployer, vendorController.updateSubmissionStatus);

// Vendor-only.
router.get('/clients', isVendor, vendorController.listClients);
router.post('/clients', isVendor, vendorController.createClient);
router.get('/submissions', isVendor, vendorController.listSubmissions);
router.post('/submissions', isVendor, vendorController.createSubmission);

module.exports = router;

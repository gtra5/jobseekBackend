/**
 * File routes — public images (avatars, company logos) streamed from private storage.
 * Mounted at /api/files
 */
const express = require('express');
const fileController = require('../controllers/fileController');

const router = express.Router();

router.get('/:folder/:name', fileController.serveImage);

module.exports = router;

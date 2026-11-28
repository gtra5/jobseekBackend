/**
 * File Controller
 * Serves avatars and company logos from the PRIVATE R2 bucket.
 *
 * The bucket is not public, so the browser cannot load an image straight from R2.
 * Instead <img src> points at this API (GET /api/files/avatars/<name>), which reads
 * the file from R2 and streams it back. Only the avatars/ and company-logos/ folders
 * are served here; resumes are never public (see getMyResumeLink and unlockResume).
 */

const { pipeline } = require('stream');
const { getObject, isPublicImageKey } = require('../config/storage');
const { logger } = require('../utils/logger');

const SAFE_IMAGE_TYPES = /^image\/(png|jpe?g|webp|gif)$/i;

/**
 * GET /api/files/:folder/:name
 * @access Public (images only)
 */
const serveImage = async (req, res) => {
  const key = `${req.params.folder}/${req.params.name}`;
  if (!isPublicImageKey(key)) {
    return res.status(404).json({ success: false, message: 'File not found' });
  }

  try {
    const object = await getObject(key);
    const contentType = SAFE_IMAGE_TYPES.test(object.ContentType || '') ? object.ContentType : 'application/octet-stream';

    res.set({
      'Content-Type': contentType,
      // Every upload gets a new random name, so a given address never changes: cache it hard.
      'Cache-Control': 'public, max-age=31536000, immutable',
      // helmet sets this to same-origin, which would stop the website (a different origin) from showing the image.
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      ...(object.ETag ? { ETag: object.ETag } : {}),
      ...(object.LastModified ? { 'Last-Modified': object.LastModified.toUTCString() } : {}),
    });

    if (req.fresh) {
      object.Body.destroy?.();
      return res.status(304).end();
    }

    if (object.ContentLength != null) res.set('Content-Length', String(object.ContentLength));
    return pipeline(object.Body, res, (err) => {
      if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
        logger.error(`Error streaming ${key}: ${err.message}`);
      }
    });
  } catch (err) {
    if (err.name === 'NoSuchKey' || err.$metadata?.httpStatusCode === 404) {
      return res.status(404).json({ success: false, message: 'File not found' });
    }
    logger.error(`Error reading ${key} from R2: ${err.message}`);
    return res.status(502).json({ success: false, message: 'Could not load the file' });
  }
};

module.exports = { serveImage };

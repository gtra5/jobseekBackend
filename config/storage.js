/**
 * File Storage Configuration — Cloudflare R2
 * R2 speaks the S3 API, so the AWS SDK is used with R2's endpoint.
 * Files are uploaded by this server (multer -> uploadBuffer); the browser never
 * talks to the bucket directly, so the bucket needs no CORS rules.
 */

const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
// utils/logger exports { logger, logAuthEvent, ... } — take the logger out of it.
const { logger } = require('../utils/logger');

const {
  R2_ACCOUNT_ID, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME,
} = process.env;

// https://<account-id>.r2.cloudflarestorage.com — or an explicit R2_ENDPOINT (e.g. an EU-jurisdiction bucket).
const r2Endpoint = R2_ENDPOINT || (R2_ACCOUNT_ID ? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : undefined);

if (!r2Endpoint || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME) {
  logger.warn('Cloudflare R2 is not fully configured (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME) — file uploads will fail.');
}

const s3Client = new S3Client({
  region: 'auto', // R2 has no regions; "auto" is its required value
  endpoint: r2Endpoint,
  credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
  forcePathStyle: true,
  // Newer AWS SDK versions add a CRC32 checksum to every upload by default, which R2 rejects.
  // Only send checksums when an operation requires one.
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
});

const BUCKET_NAME = R2_BUCKET_NAME;

/**
 * The bucket stays PRIVATE. Nothing links to R2 directly:
 *  - avatars and company logos are served by this API at /api/files/<folder>/<name>
 *    (see controllers/fileController.js), so they load in <img> tags without any public bucket;
 *  - resumes are never public. The API checks who is asking, then hands out a short-lived
 *    signed link (generatePresignedAccessUrl below).
 *
 * API_PUBLIC_URL is this server's own public address (e.g. https://api.yourapp.com).
 * If it is not set, the address of the incoming request is used.
 */
const IMAGE_KEY = /^(avatars|company-logos)\/[A-Za-z0-9._-]{1,200}$/;
const RESUME_KEY = /^resumes\/[A-Za-z0-9._-]{1,200}$/;
const isPublicImageKey = (key) => typeof key === 'string' && IMAGE_KEY.test(key);
const isResumeKey = (key) => typeof key === 'string' && RESUME_KEY.test(key);

const fileUrl = (key, req) => {
  const base = process.env.API_PUBLIC_URL
    || (req ? `${req.protocol}://${req.get('host')}` : `http://localhost:${process.env.PORT || 5000}`);
  return `${base.replace(/\/+$/, '')}/api/files/${key}`;
};
// Older code called this name.
const publicUrlFor = (key) => fileUrl(key);

/**
 * Recover a storage key from an address saved by an older version of the app,
 * e.g. https://pub-xxxx.r2.dev/avatars/123-abc-me.png  ->  avatars/123-abc-me.png
 */
const KEY_FOLDERS = ['avatars/', 'company-logos/', 'resumes/'];
const keyFromUrl = (url) => {
  if (!url || typeof url !== 'string') return null;
  let path;
  try { path = decodeURIComponent(new URL(url).pathname).replace(/^\/+/, ''); } catch { return null; }
  const hits = KEY_FOLDERS.map((f) => path.indexOf(f)).filter((i) => i >= 0).sort((a, b) => a - b);
  return hits.length ? path.slice(hits[0]) : null;
};

/** Content-Disposition for a stored file: "inline" opens it in the browser, "attachment" downloads it. */
const dispositionFor = (filename, download) => {
  const raw = String(filename || 'resume');
  const safe = raw.replace(/[^\w. -]/g, '_').slice(0, 120) || 'resume';
  return `${download ? 'attachment' : 'inline'}; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(raw.slice(0, 120))}`;
};

/**
 * Upload a file buffer directly to R2 (server-side).
 * Use this when the file already arrived at this server via multer (memory
 * storage) — there is no reason to also hand the client a presigned upload
 * URL in that case, since the bytes are already here.
 * @param {Buffer} buffer - File contents already in memory
 * @param {string} key - File key/path in bucket
 * @param {string} contentType - MIME type of the file
 * @returns {Promise<{key: string, url: string}>}
 */
const uploadBuffer = async (buffer, key, contentType) => {
  try {
    const command = new PutObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
      Body: buffer,
      ContentType: contentType,
    });

    await s3Client.send(command);
    logger.info(`File uploaded successfully: ${key}`);

    return {
      key,
      url: fileUrl(key),
    };
  } catch (error) {
    logger.error(`Error uploading file to R2: ${error.message}`);
    throw new Error('Failed to upload file to storage');
  }
};

/**
 * Generate presigned URL for file upload
 * @param {string} key - File key/path in bucket
 * @param {string} contentType - MIME type of the file
 * @param {number} expiresIn - URL expiration time in seconds (default: 3600)
 * @returns {Promise<string>} Presigned upload URL
 */
const generatePresignedUploadUrl = async (key, contentType, expiresIn = 3600) => {
  try {
    const command = new PutObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
      ContentType: contentType,
    });

    const url = await getSignedUrl(s3Client, command, { expiresIn });
    logger.info(`Generated presigned upload URL for: ${key}`);
    return url;
  } catch (error) {
    logger.error(`Error generating presigned upload URL: ${error.message}`);
    throw new Error('Failed to generate upload URL');
  }
};

/**
 * Generate a short-lived signed link for a private file.
 * @param {string} key - File key in bucket
 * @param {number} expiresIn - Seconds the link stays valid (default: 3600)
 * @param {{filename?: string, download?: boolean}} [options] - name shown to the user, and whether it downloads or opens
 * @returns {Promise<string>} Presigned access URL
 */
const generatePresignedAccessUrl = async (key, expiresIn = 3600, options = {}) => {
  try {
    const { filename, download } = options;
    const command = new GetObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
      ...(filename || download ? { ResponseContentDisposition: dispositionFor(filename, download) } : {}),
    });

    return await getSignedUrl(s3Client, command, { expiresIn });
  } catch (error) {
    logger.error(`Error generating presigned access URL: ${error.message}`);
    throw new Error('Failed to generate access URL');
  }
};

/** Open a stored file for streaming. Throws the raw SDK error (NoSuchKey when it is missing). */
const getObject = (key) => s3Client.send(new GetObjectCommand({ Bucket: BUCKET_NAME, Key: key }));

/**
 * Delete file from R2
 * @param {string} key - File key in bucket
 * @returns {Promise<void>}
 */
const deleteFile = async (key) => {
  try {
    const command = new DeleteObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
    });

    await s3Client.send(command);
    logger.info(`File deleted successfully: ${key}`);
  } catch (error) {
    logger.error(`Error deleting file from R2: ${error.message}`);
    throw new Error('Failed to delete file');
  }
};

/**
 * Check if file exists in R2
 * @param {string} key - File key in bucket
 * @returns {Promise<boolean>}
 */
const fileExists = async (key) => {
  try {
    await s3Client.send(new HeadObjectCommand({ Bucket: BUCKET_NAME, Key: key }));
    return true;
  } catch (error) {
    if (error.name === 'NoSuchKey' || error.name === 'NotFound' || error.$metadata?.httpStatusCode === 404) {
      return false;
    }
    logger.error(`Error checking file existence: ${error.message}`);
    throw new Error('Failed to check file existence');
  }
};

module.exports = {
  s3Client,
  BUCKET_NAME,
  r2Endpoint,
  publicUrlFor,
  fileUrl,
  keyFromUrl,
  isPublicImageKey,
  isResumeKey,
  getObject,
  uploadBuffer,
  generatePresignedUploadUrl,
  generatePresignedAccessUrl,
  deleteFile,
  fileExists,
};

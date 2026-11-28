/**
 * Upload Service
 * Handles file uploads to Cloudflare R2
 */

const { generatePresignedUploadUrl, generatePresignedAccessUrl, deleteFile, uploadBuffer, publicUrlFor, fileUrl } = require('../config/storage');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const getPublicUrl = publicUrlFor;

/**
 * Generate unique file key
 * @param {string} originalName - Original file name
 * @param {string} folder - Folder name (resumes, logos, avatars)
 * @returns {string} Unique file key
 */
const generateFileKey = (originalName, folder) => {
  const timestamp = Date.now();
  const randomString = crypto.randomBytes(8).toString('hex');
  const sanitizedName = originalName.replace(/[^a-zA-Z0-9.-]/g, '_');
  return `${folder}/${timestamp}-${randomString}-${sanitizedName}`;
};

/**
 * Upload a file already received in memory (multer) directly to R2.
 * This is the actual upload step that was missing: generateUploadUrl below
 * only ever produced a presigned URL — nothing sent the file's bytes
 * anywhere. Use this whenever your route already has req.file.buffer.
 * @param {Buffer} buffer - File contents from multer memory storage
 * @param {string} originalName - Original file name
 * @param {string} contentType - MIME type
 * @param {string} folder - Folder name (resumes, logos, avatars)
 * @param {object} [req] - The request, used to build this server's own file address
 * @returns {Promise<{fileKey: string, publicUrl: string}>}
 */
const uploadFileBuffer = async (buffer, originalName, contentType, folder = 'uploads', req) => {
  const fileKey = generateFileKey(originalName, folder);
  const { key } = await uploadBuffer(buffer, fileKey, contentType);
  return { fileKey: key, publicUrl: fileUrl(key, req) };
};

/**
 * Generate presigned upload URL for a file
 * @param {string} originalName - Original file name
 * @param {string} contentType - MIME type
 * @param {string} folder - Folder name (resumes, logos, avatars)
 * @returns {Promise<{uploadUrl: string, fileKey: string}>}
 */
const generateUploadUrl = async (originalName, contentType, folder = 'uploads') => {
  const fileKey = generateFileKey(originalName, folder);
  const uploadUrl = await generatePresignedUploadUrl(fileKey, contentType);

  return {
    uploadUrl,
    fileKey,
    publicUrl: getPublicUrl(fileKey)
  };
};

/**
 * Generate presigned access URL for a file
 * @param {string} fileKey - File key in bucket
 * @param {number} expiresIn - URL expiration time in seconds (default: 3600)
 * @returns {Promise<string>} Presigned access URL
 */
const generateAccessUrl = async (fileKey, expiresIn = 3600, options = {}) => {
  return await generatePresignedAccessUrl(fileKey, expiresIn, options);
};

/**
 * Delete file from R2
 * @param {string} fileKey - File key in bucket
 * @returns {Promise<void>}
 */
const deleteFileByKey = async (fileKey) => {
  return await deleteFile(fileKey);
};

/**
 * Clean up local file after upload
 * @param {string} filePath - Local file path
 */
const cleanupLocalFile = (filePath) => {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      console.log('Local file deleted:', filePath);
    }
  } catch (error) {
    console.error('Error deleting local file:', error.message);
  }
};

/**
 * Upload file using presigned URL (for direct browser uploads)
 * @param {string} originalName - Original file name
 * @param {string} contentType - MIME type
 * @param {string} folder - Folder name (resumes, logos, avatars)
 * @returns {Promise<{uploadUrl: string, fileKey: string, publicUrl: string}>}
 */
const uploadAndCleanup = async (originalName, contentType, folder = 'uploads') => {
  try {
    const result = await generateUploadUrl(originalName, contentType, folder);
    return result;
  } catch (error) {
    throw error;
  }
};

module.exports = {
  uploadFileBuffer,
  generateUploadUrl,
  generateAccessUrl,
  deleteFileByKey,
  cleanupLocalFile,
  uploadAndCleanup,
};

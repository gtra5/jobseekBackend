/**
 * Message content encryption-at-rest (AES-256-GCM).
 *
 * This protects chat content sitting in the database: a DB breach, a leaked
 * backup, or anyone with raw DB access sees ciphertext, not the
 * conversation. It is NOT end-to-end encryption — the server still
 * decrypts content whenever it legitimately needs to (sending a message
 * back to its own participants, or investigating an abuse report), which
 * is deliberate for a platform connecting strangers for hiring purposes.
 * See the chat with the team about chat encryption for the fuller
 * trade-off discussion if this ever needs to become stronger.
 *
 * AES-GCM is "authenticated" encryption: decryption also verifies the
 * ciphertext hasn't been altered, so row-level tampering in the database
 * is detected (caught below) rather than silently producing garbled text.
 *
 * Requires MESSAGE_ENCRYPTION_KEY in .env — a 32-byte key, as a
 * 64-character hex string. Generate one with:
 *   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
 * Treat it like any other secret: never commit it, and losing it means
 * every message encrypted with it becomes permanently unreadable — back
 * it up the same way you'd back up a database credential.
 */
const crypto = require("crypto");

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12; // 96-bit nonce — the recommended size for GCM
// Lets decryptMessage tell "our ciphertext" apart from plain old message
// text that was already in the database before this feature shipped.
const FORMAT_PREFIX = "v1:";

// The real, user-facing limit on how long a message can be TYPED. This is
// enforced before encryption (in chatController.js and chatSocket.js) —
// the database column itself no longer has a maxlength, because what gets
// stored is ciphertext, which is meaningfully longer than the plaintext
// once base64-encoded (see models/Message.js for the full explanation).
const MAX_PLAINTEXT_LENGTH = 5000;

let cachedKey = null;
const getKey = () => {
  if (cachedKey) return cachedKey;
  const hex = process.env.MESSAGE_ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) {
    throw new Error(
      "MESSAGE_ENCRYPTION_KEY must be set to a 64-character hex string (32 bytes). " +
        "Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"",
    );
  }
  cachedKey = Buffer.from(hex, "hex");
  return cachedKey;
};

/**
 * Encrypt a plaintext message for storage.
 * @param {string} plaintext
 * @returns {string} "v1:<ivBase64>:<authTagBase64>:<ciphertextBase64>"
 */
const encryptMessage = (plaintext) => {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${FORMAT_PREFIX}${iv.toString("base64")}:${authTag.toString("base64")}:${ciphertext.toString("base64")}`;
};

/**
 * Decrypt stored message content. Messages created before this feature
 * shipped are still plain, unprefixed text in the database — those (and
 * any null/undefined value) are returned unchanged rather than treated as
 * an error, so existing chat history keeps working with no migration
 * required.
 * @param {string} stored
 * @returns {string}
 */
const decryptMessage = (stored) => {
  if (typeof stored !== "string" || !stored.startsWith(FORMAT_PREFIX)) {
    return stored; // legacy plaintext, or null/undefined — pass through
  }
  try {
    const [, ivB64, authTagB64, ciphertextB64] = stored.split(":");
    const iv = Buffer.from(ivB64, "base64");
    const authTag = Buffer.from(authTagB64, "base64");
    const ciphertext = Buffer.from(ciphertextB64, "base64");
    const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), iv);
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plaintext.toString("utf8");
  } catch (err) {
    // Wrong key, corrupted row, or a tampered ciphertext (GCM's auth tag
    // check fails) all land here. Fail safe and visible rather than
    // crashing the request or showing silently-garbled text.
    console.error("Failed to decrypt message content:", err.message);
    return "[Message could not be decrypted]";
  }
};

module.exports = { encryptMessage, decryptMessage, MAX_PLAINTEXT_LENGTH };

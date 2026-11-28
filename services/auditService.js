/**
 * Audit Service
 * The one place audit entries are written (models/AuditLog.js). Used first
 * for admin trust & safety actions; the wallet/payment phases will extend
 * it with session support so a financial change and its audit entry can
 * commit together.
 *
 * Never pass secrets in `metadata` (passwords, tokens, provider keys, OTPs).
 */
const AuditLog = require('../models/AuditLog');

/**
 * Records an audit entry. A failed audit write is logged but never thrown:
 * for admin actions, losing the log line must not undo or block a
 * suspension that already happened. (Money movements will need the
 * stricter "fail the whole operation" behaviour — that's the session
 * support planned above.)
 */
const record = async ({ actor, actorType = 'user', action, resource, reason = null, transactionReference = null, req = null, metadata = {} }) => {
  try {
    return await AuditLog.create({
      actor,
      actorType,
      action,
      resource,
      reason,
      transactionReference,
      ipAddress: req?.ip || null,
      userAgent: req?.headers?.['user-agent'] || null,
      metadata,
    });
  } catch (err) {
    console.error(`Audit log write failed (${action}):`, err.message);
    return null;
  }
};

module.exports = { record };

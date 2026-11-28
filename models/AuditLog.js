/**
 * AuditLog Model
 * An immutable record of sensitive financial actions — see services/
 * auditService.js (next phase), the only intended writer. Entries are
 * never edited or deleted; a correction is itself a new entry.
 *
 * NEVER written here, by policy enforced in auditService, not this
 * schema: passwords, JWT secrets, Paystack secret keys, OTPs, CVVs, or
 * any other payment credential. `metadata` is free-form operational
 * context only — the same rule applies to it as to Transaction.metadata.
 */

const mongoose = require('mongoose');

const AUDIT_ACTIONS = [
  'wallet_created',
  'deposit_initiated',
  'deposit_completed',
  'deposit_failed',
  'withdrawal_initiated',
  'withdrawal_completed',
  'withdrawal_failed',
  'bank_account_added',
  'bank_account_removed',
  'wallet_frozen',
  'wallet_unfrozen',
  'manual_adjustment',
  'subscription_activated',
  'tier_override',
  'payment_initiated',
  'payment_completed',
  'payment_failed',
  'vendor_status_changed',
  'vendor_client_created',
  // Admin trust & safety actions — reading someone's private messages or
  // suspending an account is powerful, so it leaves a record of who did it.
  'admin_investigated_user',
  'admin_viewed_conversation',
  'report_status_changed',
  'user_suspended',
  'user_reactivated',
];

const auditLogSchema = new mongoose.Schema(
  {
    // Who performed/triggered the action. A webhook- or system-triggered
    // entry still names a traceable actor (the affected user, typically)
    // — actorType says which kind of actor it actually was.
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    actorType: { type: String, enum: ['user', 'admin', 'system', 'webhook'], default: 'user' },
    action: { type: String, enum: AUDIT_ACTIONS, required: true },
    // Free-text identifier ("Wallet:<id>", "Subscription:<id>") rather than a
    // ref, so the audit trail stays readable even if the referenced
    // document is ever deleted.
    resource: { type: String, required: true },
    transactionReference: { type: String, default: null },
    // In practice required for manual_adjustment — enforced in
    // auditService.js, not the schema, so the schema stays reusable for
    // every action type without conditional-required logic.
    reason: { type: String, trim: true, maxlength: 1000, default: null },
    ipAddress: { type: String, default: null },
    userAgent: { type: String, default: null },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true },
);

auditLogSchema.index({ actor: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ transactionReference: 1 });

module.exports = mongoose.model('AuditLog', auditLogSchema);
module.exports.ACTIONS = AUDIT_ACTIONS;

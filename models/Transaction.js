/**
 * Transaction Model
 *
 * THE LEDGER RULE: a wallet's balance is not its own source of truth.
 * Every movement of money — deposit, withdrawal, payment,
 * subscription (an employer plan), refund, fee, manual adjustment — must have a corresponding Transaction
 * document that explains how the current balance was produced. Never
 * mutate a wallet balance without creating one of these in the same
 * atomic operation (see services/walletService.js, next phase).
 *
 * Completed transactions are never deleted and never silently edited.
 * A correction is itself a new transaction (refund / reversed status /
 * adjustment), never an in-place edit of a completed one.
 */

const mongoose = require('mongoose');

const TRANSACTION_TYPES = [
  'deposit', 'withdrawal', 'payment', 'subscription', 'refund', 'fee', 'adjustment',
];
const TRANSACTION_DIRECTIONS = ['credit', 'debit'];
const TRANSACTION_STATUSES = ['pending', 'processing', 'completed', 'failed', 'reversed'];
const TRANSACTION_PROVIDERS = ['paystack', 'stripe', 'internal', 'mock'];

const transactionSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // Plan payments have no wallet; kept optional for the original wallet ledger.
    wallet: { type: mongoose.Schema.Types.ObjectId, ref: 'Wallet', default: null },
    type: { type: String, enum: TRANSACTION_TYPES, required: true },
    direction: { type: String, enum: TRANSACTION_DIRECTIONS, required: true },
    // Integer MINOR units — kobo for NGN, cents for CAD (see utils/money.js), always positive — `direction`
    // carries the sign, so it is never encoded in this field.
    amount: {
      type: Number,
      required: true,
      min: [1, 'Transaction amount must be a positive integer'],
      validate: { validator: Number.isInteger, message: 'amount must be an integer (minor units)' },
    },
    currency: { type: String, enum: ['NGN', 'CAD'], default: 'NGN' },
    status: { type: String, enum: TRANSACTION_STATUSES, default: 'pending' },
    // Voraq's own reference — see utils/transactionReference.js.
    reference: { type: String, required: true, unique: true },
    // Client-supplied (preferred) or server-generated idempotency key.
    // Unique so the DATABASE itself refuses a second insert for the same
    // key, not just application-level logic — see the idempotency
    // middleware (next phase) and spec §7: "the database must enforce
    // uniqueness."
    idempotencyKey: { type: String, required: true, unique: true },
    provider: { type: String, enum: TRANSACTION_PROVIDERS, default: 'internal' },
    // The PROVIDER's own reference/id for this operation (a Paystack
    // reference or a Stripe checkout-session / payment-intent id) — distinct from
    // `reference` above, which is Voraq's own.
    providerReference: { type: String, default: null },
    job: { type: mongoose.Schema.Types.ObjectId, ref: 'Job', default: null },
    description: { type: String, trim: true, maxlength: 500 },
    // Provider payload / operational context. Never put secrets here —
    // this can be surfaced to admins (see models/AuditLog.js's same
    // rule): no Paystack secret key, no raw webhook signing material.
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

transactionSchema.index({ user: 1, createdAt: -1 });
transactionSchema.index({ wallet: 1, createdAt: -1 });
transactionSchema.index({ providerReference: 1 });

module.exports = mongoose.model('Transaction', transactionSchema);
module.exports.TYPES = TRANSACTION_TYPES;
module.exports.DIRECTIONS = TRANSACTION_DIRECTIONS;
module.exports.STATUSES = TRANSACTION_STATUSES;
module.exports.PROVIDERS = TRANSACTION_PROVIDERS;

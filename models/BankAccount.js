/**
 * BankAccount Model
 * A jobseeker's (or employer's, for refund purposes) withdrawal account.
 *
 * Deliberately stores ONLY what's needed and never sensitive: a NUBAN
 * account number is not a secret (it's what you'd read aloud to receive a
 * transfer) and an account name is provider-verified, not self-reported.
 * Never store a card PIN, CVV, banking password, OTP, or full card
 * credentials here — Voraq never collects those at all, since Paystack
 * handles verification via bank code + account number and returns a
 * recipient token Voraq reuses for every withdrawal.
 *
 * Soft-delete only (isDeleted) — a completed withdrawal's Transaction may
 * still reference this account, so it must never be hard-deleted.
 */

const mongoose = require('mongoose');

const bankAccountSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    bankName: { type: String, required: true, trim: true },
    bankCode: { type: String, required: true, trim: true }, // Paystack's bank code
    accountNumber: { type: String, required: true, trim: true }, // NUBAN — not secret
    accountName: { type: String, required: true, trim: true }, // as returned by Paystack's resolve call, never self-reported
    // Paystack's own Transfer Recipient code — created once on
    // verification, reused for every withdrawal to this account so raw
    // account details are never re-submitted per withdrawal.
    paystackRecipientCode: { type: String, default: null },
    isVerified: { type: Boolean, default: false },
    isDefault: { type: Boolean, default: false },
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true },
);

bankAccountSchema.index({ user: 1, isDeleted: 1 });
// Stop the same account being added twice by the same user (while active)
// without blocking re-adding one after its original entry was removed.
bankAccountSchema.index(
  { user: 1, accountNumber: 1, bankCode: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);

module.exports = mongoose.model('BankAccount', bankAccountSchema);

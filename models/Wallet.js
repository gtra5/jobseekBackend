/**
 * Wallet Model
 * One wallet per user (jobseeker or employer). Balances are integer KOBO
 * — see utils/money.js. Never written to directly from a controller: every
 * balance change goes through services/walletService.js , which performs an atomic, session-wrapped update alongside the
 * Transaction record that explains WHY the balance changed — see the
 * ledger rule in the Transaction model's header comment. A request body
 * is never trusted for a balance value; wallet ownership is always
 * resolved from the authenticated req.user, never from a client-supplied
 * user/wallet id.
 */

const mongoose = require('mongoose');

const WALLET_STATUSES = ['active', 'frozen', 'suspended'];

const walletSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    currency: {
      type: String,
      enum: ['NGN'],
      default: 'NGN',
    },
    availableBalance: {
      type: Number,
      default: 0,
      min: [0, 'Available balance cannot be negative'],
      validate: { validator: Number.isInteger, message: 'availableBalance must be an integer (kobo)' },
    },
    // Funds that exist (e.g. a deposit still awaiting provider
    // confirmation) but are not yet spendable/withdrawable by this wallet's owner.
    pendingBalance: {
      type: Number,
      default: 0,
      min: [0, 'Pending balance cannot be negative'],
      validate: { validator: Number.isInteger, message: 'pendingBalance must be an integer (kobo)' },
    },
    status: {
      type: String,
      enum: WALLET_STATUSES,
      default: 'active',
    },
  },
  { timestamps: true },
);

module.exports = mongoose.model('Wallet', walletSchema);
module.exports.STATUSES = WALLET_STATUSES;

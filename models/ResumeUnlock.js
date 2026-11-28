/**
 * ResumeUnlock Model
 * One document per (billing account, application) the first time a resume is
 * unlocked. The unique index is what makes unlocking idempotent: opening the
 * same resume twice never uses up a second allowance. Counting a month's documents is also how the resumeView allowance
 * is measured (see services/billingService.getUsage).
 */
const mongoose = require('mongoose');

const resumeUnlockSchema = new mongoose.Schema(
  {
    // The account whose plan covers it — the parent for a vendor's client sub-accounts.
    billingOwner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // Who actually clicked unlock.
    unlockedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    application: { type: mongoose.Schema.Types.ObjectId, ref: 'Application', required: true },
  },
  { timestamps: true },
);

resumeUnlockSchema.index({ billingOwner: 1, application: 1 }, { unique: true });
resumeUnlockSchema.index({ billingOwner: 1, createdAt: -1 });

module.exports = mongoose.model('ResumeUnlock', resumeUnlockSchema);

/**
 * Report Model
 * A user-submitted report against another user — fraud/scam, a fake job
 * posting, harassment, spam, or other abuse. This is the primary signal
 * for trust & safety: admins review these (see controllers/adminController.js)
 * rather than anything being auto-actioned off a report alone.
 */

const mongoose = require('mongoose');

const REPORT_REASONS = [
  'fraud_scam',
  'fake_job',
  'harassment',
  'spam',
  'inappropriate_content',
  'other',
];

const REPORT_STATUSES = ['open', 'investigating', 'resolved', 'dismissed'];

const reportSchema = new mongoose.Schema(
  {
    reporter: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    reportedUser: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    reason: {
      type: String,
      enum: REPORT_REASONS,
      required: [true, 'A reason is required'],
    },
    details: {
      type: String,
      trim: true,
      maxlength: [2000, 'Details cannot exceed 2000 characters'],
      default: '',
    },
    // Optional context the reporter was looking at when they reported —
    // lets the admin jump straight to the relevant conversation/listing
    // instead of searching for it.
    relatedConversation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      default: null,
    },
    relatedJob: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      default: null,
    },
    status: {
      type: String,
      enum: REPORT_STATUSES,
      default: 'open',
      index: true,
    },
    adminNotes: {
      type: String,
      trim: true,
      maxlength: [2000, 'Admin notes cannot exceed 2000 characters'],
      default: '',
    },
    resolvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    resolvedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true },
);

reportSchema.index({ reportedUser: 1, status: 1 });
// One open report per (reporter, reportedUser, reason) at a time — lets a
// reporter re-report after a prior report was resolved/dismissed, but
// stops accidental double-submits (e.g. a slow network causing a retry)
// from creating duplicate open reports.
reportSchema.index(
  { reporter: 1, reportedUser: 1, reason: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['open', 'investigating'] } } },
);

const Report = mongoose.model('Report', reportSchema);

module.exports = Report;
module.exports.REPORT_REASONS = REPORT_REASONS;
module.exports.REPORT_STATUSES = REPORT_STATUSES;

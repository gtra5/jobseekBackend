/**
 * Report Controller
 * User-facing: report another account for fraud/scam, a fake job posting,
 * harassment, spam, or other abuse. Reports are reviewed by admins (see
 * controllers/adminController.js) — nothing here takes action on an
 * account by itself.
 */

const asyncHandler = require('../utils/asyncHandler');
const ApiResponse = require('../utils/apiResponse');
const Report = require('../models/Report');
const User = require('../models/User');
const Conversation = require('../models/Conversation');
const Job = require('../models/Job');

/**
 * POST /api/reports
 * Body: { reportedUserId, reason, details?, conversationId?, jobId? }
 * @access Private (any authenticated role)
 */
const createReport = asyncHandler(async (req, res) => {
  const reporterId = req.userId;
  const { reportedUserId, reason, details, conversationId, jobId } = req.body;

  if (reportedUserId === reporterId) {
    return ApiResponse.badRequest(res, 'You cannot report your own account');
  }

  const reportedUser = await User.findById(reportedUserId);
  if (!reportedUser || reportedUser.isDeleted) {
    return ApiResponse.notFound(res, 'User not found');
  }

  // Optional context is only attached if the reporter is actually part of
  // it — otherwise it's silently dropped rather than rejecting the whole
  // report, so a stale/mistaken id in the request doesn't block someone
  // from reporting a genuine problem.
  let relatedConversation = null;
  if (conversationId) {
    const conv = await Conversation.findOne({ _id: conversationId, participants: reporterId });
    if (conv) relatedConversation = conv._id;
  }
  let relatedJob = null;
  if (jobId) {
    const job = await Job.findById(jobId);
    if (job) relatedJob = job._id;
  }

  try {
    const report = await Report.create({
      reporter: reporterId,
      reportedUser: reportedUserId,
      reason,
      details: details?.trim() || '',
      relatedConversation,
      relatedJob,
    });

    return ApiResponse.created(res, 'Report submitted', {
      report: {
        id: report._id,
        reportedUser: report.reportedUser,
        reason: report.reason,
        status: report.status,
        createdAt: report.createdAt,
      },
    });
  } catch (err) {
    // Duplicate-open-report guard on the model (see models/Report.js) —
    // surface this as a clear message rather than a raw Mongo error.
    if (err.code === 11000) {
      return ApiResponse.badRequest(res, 'You already have an open report against this user for this reason');
    }
    throw err;
  }
});

module.exports = { createReport };

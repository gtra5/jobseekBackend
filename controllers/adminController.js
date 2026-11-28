/**
 * Admin Controller
 * Trust & safety tooling: list/search users (job seekers and employers
 * kept queryable separately), review reports filed against accounts,
 * investigate a reported user with full context, and suspend/reactivate
 * accounts. Every destructive action here requires isAdmin (see
 * middleware/roleMiddleware.js) and is attributed to the acting admin.
 */

const asyncHandler = require('../utils/asyncHandler');
const ApiResponse = require('../utils/apiResponse');
const User = require('../models/User');
const Report = require('../models/Report');
const Job = require('../models/Job');
const Application = require('../models/Application');
const Message = require('../models/Message');
const Conversation = require('../models/Conversation');
const RefreshToken = require('../models/RefreshToken');
const auditService = require('../services/auditService');
const { decryptMessage } = require('../utils/messageEncryption');
const { computeRiskSignals } = require('../utils/fraudSignals');

const RECENT_MESSAGE_PREVIEW_LIMIT = 50;
const CONVERSATION_VIEW_LIMIT = 300;

// Search text is typed by a person, so treat it as plain text, not as a
// regular expression (a stray "(" or "*" would otherwise throw, and a nasty
// pattern could make the database work very hard).
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * GET /api/admin/users?role=jobseeker|employer&search=&page=&limit=
 * @access Private (admin)
 */
const getUsers = asyncHandler(async (req, res) => {
  const { role, search, page = 1, limit = 25 } = req.query;

  const query = { isDeleted: false };
  if (role === 'jobseeker' || role === 'employer' || role === 'admin') query.role = role;
  if (typeof search === 'string' && search.trim()) {
    const re = new RegExp(escapeRegex(search.trim()), 'i');
    // `company` is a top-level field on User (not under `profile`).
    query.$or = [{ firstName: re }, { lastName: re }, { email: re }, { 'company.name': re }];
  }

  const pageNum = Math.max(parseInt(page, 10) || 1, 1);
  const limitNum = Math.min(parseInt(limit, 10) || 25, 100);

  const [users, total, reportCounts] = await Promise.all([
    User.find(query)
      .select('firstName lastName email role avatar isActive isVerified suspensionReason suspendedAt createdAt')
      .sort({ createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum),
    User.countDocuments(query),
    // Open/investigating report count per user, so the list can surface
    // "this account has 3 open reports" without a separate request per row.
    Report.aggregate([
      { $match: { status: { $in: ['open', 'investigating'] } } },
      { $group: { _id: '$reportedUser', count: { $sum: 1 } } },
    ]),
  ]);

  const reportCountByUser = {};
  reportCounts.forEach((r) => { reportCountByUser[r._id.toString()] = r.count; });

  const result = users.map((u) => ({
    id: u._id,
    firstName: u.firstName,
    lastName: u.lastName,
    email: u.email,
    role: u.role,
    avatar: u.avatar,
    isActive: u.isActive,
    isVerified: u.isVerified,
    suspensionReason: u.suspensionReason,
    suspendedAt: u.suspendedAt,
    createdAt: u.createdAt,
    openReportCount: reportCountByUser[u._id.toString()] || 0,
  }));

  return ApiResponse.success(res, 200, 'Users retrieved', {
    users: result,
    pagination: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) },
  });
});

/**
 * GET /api/admin/reports?status=&reason=&page=&limit=
 * @access Private (admin)
 */
const getReports = asyncHandler(async (req, res) => {
  const { status, reason, page = 1, limit = 25 } = req.query;

  const query = {};
  if (status) query.status = status;
  if (reason) query.reason = reason;

  const pageNum = Math.max(parseInt(page, 10) || 1, 1);
  const limitNum = Math.min(parseInt(limit, 10) || 25, 100);

  const [reports, total] = await Promise.all([
    Report.find(query)
      .populate('reporter', 'firstName lastName email role')
      .populate('reportedUser', 'firstName lastName email role isActive')
      .sort({ createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum),
    Report.countDocuments(query),
  ]);

  return ApiResponse.success(res, 200, 'Reports retrieved', {
    reports,
    pagination: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) },
  });
});

/**
 * GET /api/admin/users/:userId/investigate
 * Full context on one account: profile, suspension history, every report
 * filed against them AND every report they've filed against others,
 * employer job postings or job-seeker application counts, a recent
 * message preview (decrypted — see utils/messageEncryption.js), and
 * advisory risk signals (see utils/fraudSignals.js).
 * @access Private (admin)
 */
const investigateUser = asyncHandler(async (req, res) => {
  const { userId } = req.params;

  const user = await User.findById(userId).select('-password');
  if (!user || user.isDeleted) {
    return ApiResponse.notFound(res, 'User not found');
  }

  // Opening this page shows decrypted private messages, so it leaves a record.
  await auditService.record({
    actor: req.userId, actorType: 'admin', action: 'admin_investigated_user',
    resource: `User:${userId}`, req,
  });

  const [reportsAgainst, reportsFiled, riskSignals] = await Promise.all([
    Report.find({ reportedUser: userId })
      .populate('reporter', 'firstName lastName email role')
      .sort({ createdAt: -1 }),
    Report.find({ reporter: userId })
      .populate('reportedUser', 'firstName lastName email role')
      .sort({ createdAt: -1 }),
    computeRiskSignals(userId, user.createdAt),
  ]);

  // Role-specific activity context.
  let jobs = [];
  let applicationStats = null;
  if (user.role === 'employer') {
    jobs = await Job.find({ employer: userId })
      .select('title isActive isDeleted createdAt')
      .sort({ createdAt: -1 })
      .limit(50);
  } else if (user.role === 'jobseeker') {
    const statusCounts = await Application.aggregate([
      { $match: { jobSeeker: user._id } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]);
    applicationStats = {};
    statusCounts.forEach((s) => { applicationStats[s._id] = s.count; });
  }

  // Recent messages, decrypted, for an admin reading actual conversation
  // content as evidence — see utils/messageEncryption.js: this is exactly
  // the "legitimately needs to decrypt" case that design anticipated.
  const recentMessages = await Message.find({ sender: userId })
    .sort({ createdAt: -1 })
    .limit(RECENT_MESSAGE_PREVIEW_LIMIT)
    .select('content conversation createdAt');
  const messagePreview = recentMessages.map((m) => ({
    conversation: m.conversation,
    content: decryptMessage(m.content),
    createdAt: m.createdAt,
  }));

  return ApiResponse.success(res, 200, 'Investigation data retrieved', {
    user,
    reportsAgainst,
    reportsFiled,
    riskSignals,
    jobs,
    applicationStats,
    messagePreview,
  });
});

/**
 * PATCH /api/admin/reports/:reportId
 * Body: { status, adminNotes? }
 * @access Private (admin)
 */
const updateReportStatus = asyncHandler(async (req, res) => {
  const { reportId } = req.params;
  const { status, adminNotes } = req.body;

  const report = await Report.findById(reportId);
  if (!report) {
    return ApiResponse.notFound(res, 'Report not found');
  }

  const previousStatus = report.status;
  report.status = status;
  if (adminNotes !== undefined) report.adminNotes = adminNotes.trim();
  if (status === 'resolved' || status === 'dismissed') {
    report.resolvedBy = req.userId;
    report.resolvedAt = new Date();
  }
  await report.save();

  await auditService.record({
    actor: req.userId, actorType: 'admin', action: 'report_status_changed',
    resource: `Report:${reportId}`, req, metadata: { from: previousStatus, to: status },
  });

  return ApiResponse.success(res, 200, 'Report updated', { report });
});

/**
 * PATCH /api/admin/users/:userId/suspend
 * Body: { reason }
 * @access Private (admin)
 */
const suspendUser = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const { reason } = req.body;

  if (userId === req.userId) {
    return ApiResponse.badRequest(res, 'You cannot suspend your own account');
  }

  const user = await User.findById(userId);
  if (!user || user.isDeleted) {
    return ApiResponse.notFound(res, 'User not found');
  }
  if (user.role === 'admin') {
    return ApiResponse.forbidden(res, 'Cannot suspend another admin account');
  }

  user.isActive = false;
  user.suspensionReason = reason.trim();
  user.suspendedAt = new Date();
  user.suspendedBy = req.userId;
  await user.save();

  // From here on the account can no longer make requests (every request
  // re-checks isActive). The steps below make the suspension complete
  // right away. The suspension itself already succeeded, so a failure in
  // one of them is reported back as a warning instead of an error.
  const warnings = [];
  let closedJobs = 0;

  const [sessions, jobs] = await Promise.allSettled([
    // Saved logins can't be used to get back in.
    RefreshToken.updateMany({ userId: user._id, revoked: false }, { revoked: true, revokedAt: new Date() }),
    // A scam employer's job posts must stop showing to job seekers.
    user.role === 'employer'
      ? Job.updateMany(
        { employer: user._id, isActive: true, isDeleted: false },
        { isActive: false, closedBySuspension: true },
      )
      : Promise.resolve(null),
  ]);
  if (sessions.status === 'rejected') warnings.push('Could not end this account\'s saved logins.');
  if (jobs.status === 'rejected') warnings.push('Could not close this employer\'s job posts — close them manually.');
  else if (jobs.value) closedJobs = jobs.value.modifiedCount ?? 0;

  // Someone already chatting would otherwise stay connected: the live chat
  // connection only checks the account when it first connects.
  try {
    req.app?.get('io')?.in(`user:${user._id}`).disconnectSockets(true);
  } catch (err) {
    warnings.push('Could not disconnect the live chat connection.');
  }

  await auditService.record({
    actor: req.userId, actorType: 'admin', action: 'user_suspended',
    resource: `User:${userId}`, reason: user.suspensionReason, req,
    metadata: { role: user.role, closedJobs, warnings },
  });

  return ApiResponse.success(res, 200, 'User suspended', {
    user: { id: user._id, isActive: user.isActive, suspensionReason: user.suspensionReason, suspendedAt: user.suspendedAt },
    closedJobs,
    warnings,
  });
});

/**
 * PATCH /api/admin/users/:userId/reactivate
 * @access Private (admin)
 */
const reactivateUser = asyncHandler(async (req, res) => {
  const { userId } = req.params;

  const user = await User.findById(userId);
  if (!user || user.isDeleted) {
    return ApiResponse.notFound(res, 'User not found');
  }

  user.isActive = true;
  // Deliberately leaves suspensionReason/suspendedAt/suspendedBy in place
  // as history (see models/User.js) rather than clearing them.
  await user.save();

  // Reopen the posts the suspension closed — and only those, never one
  // the employer had closed themselves.
  const warnings = [];
  let reopenedJobs = 0;
  if (user.role === 'employer') {
    try {
      const result = await Job.updateMany(
        { employer: user._id, closedBySuspension: true, isDeleted: false },
        { isActive: true, closedBySuspension: false },
      );
      reopenedJobs = result.modifiedCount ?? 0;
    } catch (err) {
      warnings.push('Could not reopen this employer\'s job posts.');
    }
  }

  await auditService.record({
    actor: req.userId, actorType: 'admin', action: 'user_reactivated',
    resource: `User:${userId}`, req, metadata: { reopenedJobs, warnings },
  });

  return ApiResponse.success(res, 200, 'User reactivated', {
    user: { id: user._id, isActive: user.isActive },
    reopenedJobs,
    warnings,
  });
});

/**
 * GET /api/admin/reports/:reportId/conversation
 * The exact conversation the reporter flagged, both sides, oldest first —
 * the evidence an admin needs to judge a scam or harassment report. Only
 * available when the reporter attached a conversation (the reporter must
 * have been part of it: see reportController.createReport). Reading it is
 * recorded in the audit log.
 * @access Private (admin)
 */
const getReportConversation = asyncHandler(async (req, res) => {
  const { reportId } = req.params;

  const report = await Report.findById(reportId);
  if (!report) {
    return ApiResponse.notFound(res, 'Report not found');
  }
  if (!report.relatedConversation) {
    return ApiResponse.notFound(res, 'The reporter did not attach a conversation to this report');
  }

  const conversation = await Conversation.findById(report.relatedConversation)
    .populate('participants', 'firstName lastName role')
    .populate('job', 'title');
  if (!conversation) {
    return ApiResponse.notFound(res, 'This conversation no longer exists');
  }

  // Newest-first with one extra row, so we can tell if older messages were cut off.
  const rows = await Message.find({ conversation: conversation._id })
    .sort({ createdAt: -1 })
    .limit(CONVERSATION_VIEW_LIMIT + 1)
    .populate('sender', 'firstName lastName role');
  const truncated = rows.length > CONVERSATION_VIEW_LIMIT;
  const messages = rows
    .slice(0, CONVERSATION_VIEW_LIMIT)
    .reverse()
    .map((m) => ({
      id: m._id,
      sender: m.sender
        ? { id: m.sender._id, name: [m.sender.firstName, m.sender.lastName].filter(Boolean).join(' ') || 'Unknown', role: m.sender.role }
        : null,
      content: decryptMessage(m.content),
      createdAt: m.createdAt,
    }));

  await auditService.record({
    actor: req.userId, actorType: 'admin', action: 'admin_viewed_conversation',
    resource: `Conversation:${conversation._id}`, req, metadata: { reportId, messageCount: messages.length },
  });

  return ApiResponse.success(res, 200, 'Conversation retrieved', {
    conversation: {
      id: conversation._id,
      job: conversation.job ? { id: conversation.job._id, title: conversation.job.title } : null,
      participants: conversation.participants.map((p) => ({
        id: p._id, name: [p.firstName, p.lastName].filter(Boolean).join(' ') || 'Unknown', role: p.role,
      })),
    },
    messages,
    truncated,
  });
});

module.exports = {
  getReportConversation,
  getUsers,
  getReports,
  investigateUser,
  updateReportStatus,
  suspendUser,
  reactivateUser,
};

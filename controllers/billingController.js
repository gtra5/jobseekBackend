/**
 * Billing Controller (employer-facing): plans, the account overview, the
 * transaction history, and unlocking a candidate's resume.
 */
const asyncHandler = require('../utils/asyncHandler');
const ApiResponse = require('../utils/apiResponse');
const Application = require('../models/Application');
const ResumeUnlock = require('../models/ResumeUnlock');
const Transaction = require('../models/Transaction');
const { TIERS, TIER_ORDER, INTERVALS } = require('../config/pricing');
const billingService = require('../services/billingService');
const { sendDenial } = require('../middleware/tierLimits');
const { keyFromUrl, isResumeKey } = require('../config/storage');
const { generateAccessUrl } = require('../services/uploadService');

/** GET /api/billing/plans — public tier table so the pricing page never hard-codes numbers. */
const getPlans = asyncHandler(async (req, res) => {
  const plans = TIER_ORDER.map((key) => ({ key, ...TIERS[key] }));
  return ApiResponse.success(res, 200, 'Plans retrieved', { plans, intervals: INTERVALS });
});

/** GET /api/billing/overview */
const getOverview = asyncHandler(async (req, res) => {
  const overview = await billingService.getOverview(req.user);
  return ApiResponse.success(res, 200, 'Billing overview retrieved', overview);
});

/** GET /api/billing/transactions?page&limit */
const getTransactions = asyncHandler(async (req, res) => {
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
  const owner = await billingService.resolveBillingOwner(req.user);
  const filter = { user: owner._id };

  const [transactions, total] = await Promise.all([
    Transaction.find(filter)
      .sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit)
      .select('reference type direction amount currency status provider description createdAt completedAt')
      .lean(),
    Transaction.countDocuments(filter),
  ]);
  return ApiResponse.success(res, 200, 'Transactions retrieved', {
    transactions, pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});

/**
 * A short-lived signed link to an applicant's resume (the bucket is private).
 * The applicant's CURRENT resume is preferred, because replacing a resume deletes the old file;
 * the copy saved on the application is the fallback. Returns null when there is no resume.
 */
const resumeLinkFor = async (application, download) => {
  await application.populate('jobSeeker', 'firstName lastName profile.resume');
  const current = application.jobSeeker?.profile?.resume || {};
  const saved = application.resumeSnapshot || {};
  const key = [current.fileKey, keyFromUrl(current.url), saved.fileKey, keyFromUrl(saved.url)].find(isResumeKey);
  if (!key) return null;

  const ext = (key.match(/\.[A-Za-z0-9]{2,5}$/) || [''])[0];
  const who = [application.jobSeeker?.firstName, application.jobSeeker?.lastName].filter(Boolean).join('-') || 'applicant';
  const filename = current.fileName || saved.fileName || `${who}-resume${ext}`;
  return generateAccessUrl(key, 300, { filename, download });
};

/**
 * POST /api/billing/resume-unlocks  { applicationId, download? }
 * Uses one of the plan's monthly resume allowances and returns a short-lived link to the resume
 * (opens in the browser, or downloads when download is true). Unlocking the same resume again is free.
 */
const unlockResume = asyncHandler(async (req, res) => {
  const application = await Application.findById(req.body.applicationId);
  if (!application) return ApiResponse.notFound(res, 'Application not found');

  const owner = await billingService.resolveBillingOwner(req.user);
  const family = (await billingService.getFamilyIds(owner)).map(String);
  const isTheEmployer = String(application.employer) === String(req.user._id);
  const isOwnerOfEmployer = String(owner._id) === String(req.user._id) && family.includes(String(application.employer));
  if (!isTheEmployer && !isOwnerOfEmployer) {
    return ApiResponse.forbidden(res, 'You can only unlock resumes for your own applications.');
  }

  const download = req.body.download === true || req.body.download === 'true';
  // Check there is a resume BEFORE charging an unlock for it.
  const resumeUrl = await resumeLinkFor(application, download);
  if (!resumeUrl) return ApiResponse.notFound(res, 'This applicant has not uploaded a resume.');

  const already = await ResumeUnlock.findOne({ billingOwner: owner._id, application: application._id });
  if (already) return ApiResponse.success(res, 200, 'Resume already unlocked', { resumeUrl, charged: false });

  const result = await billingService.authorizeAction(req.user, 'resumeView');
  if (!result.allowed) return sendDenial(res, result);

  try {
    await ResumeUnlock.create({
      billingOwner: owner._id, unlockedBy: req.user._id, application: application._id,
    });
  } catch (err) {
    if (err.code === 11000) return ApiResponse.success(res, 200, 'Resume already unlocked', { resumeUrl, charged: false });
    throw err;
  }
  return ApiResponse.success(res, 201, 'Resume unlocked', { resumeUrl, charged: false });
});

module.exports = { getPlans, getOverview, getTransactions, unlockResume };

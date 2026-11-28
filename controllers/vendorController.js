/**
 * Vendor Controller — recruiter agencies: client sub-accounts and candidate
 * submissions. A vendor's plan covers everything their
 * sub-accounts do (see billingService.resolveBillingOwner).
 */
const asyncHandler = require('../utils/asyncHandler');
const ApiResponse = require('../utils/apiResponse');
const User = require('../models/User');
const Job = require('../models/Job');
const CandidateSubmission = require('../models/CandidateSubmission');
const billingService = require('../services/billingService');
const auditService = require('../services/auditService');
const { sendDenial } = require('../middleware/tierLimits');

const clean = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** GET /api/vendor/clients */
const listClients = asyncHandler(async (req, res) => {
  const clients = await User.find({ parentCompany: req.user._id, isDeleted: { $ne: true } })
    .select('email firstName lastName company.name isActive createdAt').sort({ createdAt: -1 }).lean();
  return ApiResponse.success(res, 200, 'Clients retrieved', { clients });
});

/**
 * POST /api/vendor/clients  { email, password, firstName, lastName, companyName }
 * Creates a client employer account under this vendor. The client signs in with
 * the normal flow, which emails them a one-time code — so they prove they own the address.
 */
const createClient = asyncHandler(async (req, res) => {
  const email = clean(req.body.email, 254).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const companyName = clean(req.body.companyName, 120);

  if (!/^\S+@\S+\.\S+$/.test(email)) return ApiResponse.badRequest(res, 'A valid client email is required');
  if (password.length < 8) return ApiResponse.badRequest(res, 'Temporary password must be at least 8 characters');
  if (!companyName) return ApiResponse.badRequest(res, 'Client company name is required');
  if (await User.findOne({ email })) return ApiResponse.conflict(res, 'A user with this email already exists');

  const check = await billingService.authorizeAction(req.user, 'subAccount');
  if (!check.allowed) return sendDenial(res, check);

  const client = await User.create({
    email, password, role: 'employer', isVerified: true, isEmailVerified: true,
    firstName: clean(req.body.firstName, 80) || companyName, lastName: clean(req.body.lastName, 80) || '-',
    company: { name: companyName }, parentCompany: req.user._id,
  });

  await auditService.record({
    actor: req.user._id, action: 'vendor_client_created', resource: `SubAccount:${client._id}`, req,
    metadata: { parent: String(req.user._id) },
  });
  return ApiResponse.created(res, 'Client account created', {
    client: { _id: client._id, email: client.email, company: client.company },
  });
});

/**
 * POST /api/vendor/submissions
 * @body { clientId, jobId?, candidate: { firstName, lastName, email, phone?, headline?, resumeUrl? }, notes? }
 */
const createSubmission = asyncHandler(async (req, res) => {
  const { clientId, jobId, candidate = {}, notes } = req.body;

  const client = await User.findOne({ _id: clientId, parentCompany: req.user._id, isDeleted: { $ne: true } });
  if (!client) return ApiResponse.notFound(res, 'Client not found under your agency');

  if (jobId) {
    const job = await Job.findOne({ _id: jobId, employer: client._id });
    if (!job) return ApiResponse.notFound(res, "That job doesn't belong to this client");
  }
  const resumeUrl = clean(candidate.resumeUrl, 500);
  if (resumeUrl && !/^https?:\/\//i.test(resumeUrl)) return ApiResponse.badRequest(res, 'Resume link must start with http:// or https://');

  const check = await billingService.authorizeAction(req.user, 'candidateSubmission');
  if (!check.allowed) return sendDenial(res, check);

  try {
    const submission = await CandidateSubmission.create({
      vendor: req.user._id, client: client._id, job: jobId || null,
      candidate: {
        firstName: clean(candidate.firstName, 80), lastName: clean(candidate.lastName, 80),
        email: clean(candidate.email, 254), phone: clean(candidate.phone, 30),
        headline: clean(candidate.headline, 140), resumeUrl,
      },
      notes: clean(notes, 1000),
    });
    return ApiResponse.created(res, 'Candidate submitted', { submission });
  } catch (err) {
    if (err.name === 'ValidationError') return ApiResponse.badRequest(res, Object.values(err.errors)[0].message);
    throw err;
  }
});

/** GET /api/vendor/submissions?clientId&status */
const listSubmissions = asyncHandler(async (req, res) => {
  const filter = { vendor: req.user._id };
  if (req.query.clientId) filter.client = req.query.clientId;
  if (req.query.status) filter.status = req.query.status;
  const submissions = await CandidateSubmission.find(filter)
    .populate('client', 'company.name email').populate('job', 'title')
    .sort({ createdAt: -1 }).limit(200).lean();
  return ApiResponse.success(res, 200, 'Submissions retrieved', { submissions });
});

/** GET /api/vendor/submissions/received — a client sub-account sees what its agency sent. */
const listReceivedSubmissions = asyncHandler(async (req, res) => {
  const submissions = await CandidateSubmission.find({ client: req.user._id })
    .populate('job', 'title').sort({ createdAt: -1 }).limit(200).lean();
  return ApiResponse.success(res, 200, 'Submissions retrieved', { submissions });
});

/** PATCH /api/vendor/submissions/:id/status  { status } — the client shortlists or rejects. */
const updateSubmissionStatus = asyncHandler(async (req, res) => {
  if (!CandidateSubmission.STATUSES.includes(req.body.status)) return ApiResponse.badRequest(res, 'Invalid status');
  const submission = await CandidateSubmission.findOneAndUpdate(
    { _id: req.params.id, client: req.user._id }, { $set: { status: req.body.status } }, { new: true },
  );
  if (!submission) return ApiResponse.notFound(res, 'Submission not found');
  return ApiResponse.success(res, 200, 'Status updated', { submission });
});

module.exports = { listClients, createClient, createSubmission, listSubmissions, listReceivedSubmissions, updateSubmissionStatus };

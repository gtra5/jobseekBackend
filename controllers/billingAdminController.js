/**
 * Billing Admin Controller — support tooling: see every employer's plan,
 * override a plan, grant vendor access, and audit
 * raw transactions. Every change writes an AuditLog entry with a mandatory reason.
 */
const asyncHandler = require("../utils/asyncHandler");
const ApiResponse = require("../utils/apiResponse");
const User = require("../models/User");
const Transaction = require("../models/Transaction");
const auditService = require("../services/auditService");
const billingService = require("../services/billingService");
const { isTier, PAID_TIERS, INTERVALS } = require("../config/pricing");

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pageOf = (req) => {
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
  return { page, limit, skip: (page - 1) * limit };
};
const needReason = (reason) =>
  typeof reason === "string" && reason.trim().length >= 5
    ? reason.trim().slice(0, 1000)
    : null;

/** GET /api/admin/billing/companies?search&tier&page&limit */
const listCompanies = asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageOf(req);
  const filter = { role: "employer", isDeleted: { $ne: true } };
  if (req.query.tier && isTier(req.query.tier))
    filter["subscription.tier"] = req.query.tier;
  if (req.query.search) {
    const rx = new RegExp(
      escapeRegex(String(req.query.search).slice(0, 80)),
      "i",
    );
    filter.$or = [
      { email: rx },
      { "company.name": rx },
      { firstName: rx },
      { lastName: rx },
    ];
  }

  const [users, total] = await Promise.all([
    User.find(filter)
      .select(
        "email firstName lastName company.name subscription isVendor parentCompany isActive createdAt",
      )
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    User.countDocuments(filter),
  ]);
  const companies = users.map((u) => {
    return {
      _id: u._id,
      email: u.email,
      name:
        u.company?.name || `${u.firstName || ""} ${u.lastName || ""}`.trim(),
      tier: u.subscription?.tier || "free",
      effectiveTier: billingServiceTier(u),
      subscriptionStatus: u.subscription?.status || "active",
      interval: u.subscription?.interval || null,
      expiresAt: u.subscription?.expiresAt || null,
      isVendor: !!u.isVendor,
      isSubAccount: !!u.parentCompany,
      isActive: u.isActive,
    };
  });
  return ApiResponse.success(res, 200, "Companies retrieved", {
    companies,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});
const billingServiceTier = (u) => billingService.getEffectiveTier(u);

/** PATCH /api/admin/billing/companies/:userId/tier  { tier, days?, reason } */
const overrideTier = asyncHandler(async (req, res) => {
  const { tier, days, reason } = req.body;
  if (!isTier(tier)) return ApiResponse.badRequest(res, "Unknown tier");
  const why = needReason(reason);
  if (!why)
    return ApiResponse.badRequest(
      res,
      "A reason (at least 5 characters) is required",
    );

  const user = await User.findOne({ _id: req.params.userId, role: "employer" });
  if (!user) return ApiResponse.notFound(res, "Employer not found");

  const before = {
    tier: user.subscription?.tier,
    expiresAt: user.subscription?.expiresAt,
  };
  const grantDays = PAID_TIERS.includes(tier)
    ? Math.min(Math.max(parseInt(days, 10) || INTERVALS.monthly.days, 1), 3650)
    : null;
  user.subscription = {
    tier,
    status: "active",
    interval: null,
    expiresAt: grantDays
      ? new Date(Date.now() + grantDays * 24 * 60 * 60 * 1000)
      : null,
    gatewaySubscriptionId: `admin:${req.userId}`,
  };
  await user.save();

  await auditService.record({
    actor: req.user._id,
    actorType: "admin",
    action: "tier_override",
    resource: `Subscription:${user._id}`,
    reason: why,
    req,
    metadata: { before, after: { tier, days: grantDays } },
  });
  return ApiResponse.success(res, 200, "Tier updated", {
    subscription: user.subscription,
  });
});

/** PATCH /api/admin/billing/companies/:userId/vendor  { isVendor, reason } */
const setVendor = asyncHandler(async (req, res) => {
  const why = needReason(req.body.reason);
  if (!why)
    return ApiResponse.badRequest(
      res,
      "A reason (at least 5 characters) is required",
    );
  if (typeof req.body.isVendor !== "boolean")
    return ApiResponse.badRequest(res, "isVendor must be true or false");

  const user = await User.findOne({
    _id: req.params.userId,
    role: "employer",
    parentCompany: null,
  });
  if (!user)
    return ApiResponse.notFound(
      res,
      "Employer not found (client sub-accounts cannot be vendors)",
    );

  user.isVendor = req.body.isVendor;
  await user.save();
  await auditService.record({
    actor: req.user._id,
    actorType: "admin",
    action: "vendor_status_changed",
    resource: `User:${user._id}`,
    reason: why,
    req,
    metadata: { isVendor: user.isVendor },
  });
  return ApiResponse.success(res, 200, "Vendor access updated", {
    isVendor: user.isVendor,
  });
});

/** GET /api/admin/billing/transactions?gateway&status&type&from&to&search&page&limit */
const listTransactions = asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageOf(req);
  const { gateway, status, type, from, to, search } = req.query;
  const filter = {};
  if (gateway && Transaction.PROVIDERS.includes(gateway))
    filter.provider = gateway;
  if (status && Transaction.STATUSES.includes(status)) filter.status = status;
  if (type && Transaction.TYPES.includes(type)) filter.type = type;
  if (from || to) {
    filter.createdAt = {};
    if (from && !Number.isNaN(Date.parse(from)))
      filter.createdAt.$gte = new Date(from);
    if (to && !Number.isNaN(Date.parse(to))) {
      const end = new Date(to);
      end.setUTCHours(23, 59, 59, 999);
      filter.createdAt.$lte = end;
    }
    if (!Object.keys(filter.createdAt).length) delete filter.createdAt;
  }
  if (search)
    filter.reference = new RegExp(
      escapeRegex(String(search).slice(0, 80)),
      "i",
    );

  const [transactions, total] = await Promise.all([
    Transaction.find(filter)
      .populate("user", "email company.name")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .select("-idempotencyKey -metadata.checkoutUrl")
      .lean(),
    Transaction.countDocuments(filter),
  ]);
  return ApiResponse.success(res, 200, "Transactions retrieved", {
    transactions,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});

module.exports = { listCompanies, overrideTier, setVendor, listTransactions };

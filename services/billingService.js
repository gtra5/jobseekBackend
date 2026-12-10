/**
 * Billing Service — plans, usage, and turning a confirmed payment into
 * an active subscription.
 */
const User = require('../models/User');
const Job = require('../models/Job');
const Transaction = require('../models/Transaction');
const ResumeUnlock = require('../models/ResumeUnlock');
const CandidateSubmission = require('../models/CandidateSubmission');
const auditService = require('./auditService');
const runAtomic = require('../utils/runAtomic');
const { TIERS, INTERVALS, MONTHLY_FEATURES, PAID_TIERS } = require('../config/pricing');

const DAY_MS = 24 * 60 * 60 * 1000;

/** The tier an account actually gets right now: a lapsed (or unknown) plan falls back to free. */
const getEffectiveTier = (user) => {
  const sub = user?.subscription || {};
  const tier = sub.tier || 'free';
  if (!PAID_TIERS.includes(tier)) return 'free'; // also catches any old 'free_2' values already stored
  if (sub.status === 'canceled') return 'free';
  if (sub.expiresAt && new Date(sub.expiresAt).getTime() < Date.now()) return 'free';
  return tier;
};

/** A vendor's client sub-account is billed to its parent; everyone else pays for themselves. */
const resolveBillingOwner = async (user) => {
  if (!user?.parentCompany) return user;
  const parent = await User.findOne({ _id: user.parentCompany, isActive: true, isDeleted: { $ne: true } });
  return parent || user;
};

const monthStart = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
};

/** The owner's own id plus every client sub-account's id. */
const getFamilyIds = async (owner) => {
  const subs = await User.find({ parentCompany: owner._id }).select('_id').lean();
  return [owner._id, ...subs.map((s) => s._id)];
};

const getUsage = async (owner, featureKey, tier = getEffectiveTier(owner)) => {
  switch (featureKey) {
    case 'jobPost': {
      const ids = await getFamilyIds(owner);
      // Free tiers: every job ever posted counts (closing or deleting one doesn't free a slot).
      // Paid tiers: only jobs that are live right now.
      if (TIERS[tier].jobPostScope === 'lifetime') return Job.countDocuments({ employer: { $in: ids } });
      return Job.countDocuments({ employer: { $in: ids }, isActive: true, isDeleted: { $ne: true } });
    }
    case 'resumeView':
      return ResumeUnlock.countDocuments({ billingOwner: owner._id, createdAt: { $gte: monthStart() } });
    case 'candidateSubmission':
      return CandidateSubmission.countDocuments({ vendor: owner._id, createdAt: { $gte: monthStart() } });
    case 'subAccount':
      return User.countDocuments({ parentCompany: owner._id, isDeleted: { $ne: true } });
    default:
      throw new Error(`Unknown feature key: ${featureKey}`);
  }
};

/**
 * Decides whether `user` may perform `featureKey` under their plan.
 * Returns { allowed, ... }; a plain "no" is a result, not an exception.
 */
const authorizeAction = async (user, featureKey) => {
  const owner = await resolveBillingOwner(user);
  const tier = getEffectiveTier(owner);
  const limit = TIERS[tier].limits[featureKey];
  const used = await getUsage(owner, featureKey, tier);
  const base = { owner, tier, limit, used, featureKey };

  if (limit === -1 || used < limit) return { ...base, allowed: true };
  return { ...base, allowed: false, reason: 'LIMIT_REACHED' };
};

/** Everything the employer plan screen needs in one object. */
const getOverview = async (user) => {
  const owner = await resolveBillingOwner(user);
  const tier = getEffectiveTier(owner);
  const usage = {};
  for (const key of Object.keys(TIERS[tier].limits)) {
    usage[key] = {
      used: await getUsage(owner, key, tier),
      limit: TIERS[tier].limits[key],
      resets: MONTHLY_FEATURES.includes(key) ? 'monthly' : null,
      scope: key === 'jobPost' ? TIERS[tier].jobPostScope : null,
    };
  }
  return {
    managedByParent: String(owner._id) !== String(user._id),
    tier,
    subscription: {
      tier: owner.subscription?.tier || 'free',
      status: owner.subscription?.status || 'active',
      interval: owner.subscription?.interval || null,
      expiresAt: owner.subscription?.expiresAt || null,
    },
    usage,
  };
};

/**
 * Applies a confirmed plan payment, exactly once.
 * Safe to call repeatedly and concurrently (webhook retries, the verify
 * endpoint racing a webhook): only the call that flips the transaction from
 * pending to completed activates the plan.
 * `provider` = what the gateway reports ({ amount, currency, providerReference }) — it must
 * match what we recorded, or the plan is not activated.
 */
const fulfillTransaction = async (reference, provider = {}) => {
  const outcome = await runAtomic(async (session) => {
    const tx = await Transaction.findOne({ reference }).session(session);
    if (!tx) return { status: 'not_found' };
    if (tx.status === 'completed') return { status: 'already_completed', transaction: tx };
    if (!['pending', 'processing'].includes(tx.status)) return { status: 'ignored', transaction: tx };

    // The gateway must state what was paid, and it must equal what we recorded. A missing amount is NOT a pass.
    if (provider.amount !== tx.amount || provider.currency !== tx.currency) {
      await Transaction.updateOne(
        { _id: tx._id, status: { $in: ['pending', 'processing'] } },
        { $set: { status: 'failed', metadata: { ...tx.metadata, mismatch: { expected: [tx.amount, tx.currency], got: [provider.amount, provider.currency] } } } },
        { session },
      );
      return { status: 'amount_mismatch', transaction: tx };
    }

    const done = await Transaction.findOneAndUpdate(
      { _id: tx._id, status: { $in: ['pending', 'processing'] } },
      { $set: { status: 'completed', completedAt: new Date(), ...(provider.providerReference && { providerReference: provider.providerReference }) } },
      { new: true, session },
    );
    if (!done) return { status: 'already_completed', transaction: tx };

    if (done.type !== 'subscription') return { status: 'fulfilled', transaction: done };

    const tier = done.metadata?.tier;
    if (!PAID_TIERS.includes(tier)) throw new Error(`Subscription ${reference} has no valid tier`);
    const user = await User.findById(done.user).session(session);
    const sub = user?.subscription || {};
    const stillRunning = sub.tier === tier && sub.expiresAt && new Date(sub.expiresAt) > new Date();
    const base = stillRunning ? new Date(sub.expiresAt).getTime() : Date.now(); // renewing early never wastes days
    const interval = INTERVALS[done.metadata?.interval] ? done.metadata.interval : 'monthly';
    const expiresAt = new Date(base + INTERVALS[interval].days * DAY_MS);
    await User.updateOne(
      { _id: done.user },
      { $set: {
        'subscription.tier': tier, 'subscription.status': 'active', 'subscription.interval': interval, 'subscription.expiresAt': expiresAt,
        'subscription.gatewaySubscriptionId': done.providerReference || done.reference,
      } },
      { session },
    );
    return { status: 'fulfilled', transaction: done, tier, interval, expiresAt };
  });

  if (outcome.status === 'fulfilled') {
    const tx = outcome.transaction;
    await auditService.record({
      actor: tx.user, actorType: 'webhook', transactionReference: tx.reference,
      action: 'subscription_activated', resource: `Subscription:${tx.user}`,
      metadata: { provider: tx.provider, amount: tx.amount, currency: tx.currency, tier: outcome.tier, interval: outcome.interval },
    });
  } else if (outcome.status === 'amount_mismatch') {
    await auditService.record({
      actor: outcome.transaction.user, actorType: 'webhook', action: 'payment_failed',
      resource: `Transaction:${reference}`, transactionReference: reference,
      reason: 'Gateway amount/currency did not match the recorded transaction',
    });
  }
  return outcome;
};

/** Marks a still-pending transaction failed (abandoned / declined / expired checkout). */
const failTransaction = (reference) =>
  Transaction.updateOne({ reference, status: { $in: ['pending', 'processing'] } }, { $set: { status: 'failed' } });

module.exports = {
  getEffectiveTier, resolveBillingOwner, getFamilyIds, getUsage, authorizeAction, getOverview,
  fulfillTransaction, failTransaction,
};

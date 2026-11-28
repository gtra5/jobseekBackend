/**
 * Plan enforcement.
 *   router.post('/', authenticate, isEmployer, validators, checkTierLimits('jobPost'), handler)
 * Within the plan's allowance the request passes through; at the limit it is
 * rejected with 403 and a message telling the employer to upgrade.
 */
const billingService = require('../services/billingService');
const { FEATURE_LABELS, TIERS } = require('../config/pricing');

const sendDenial = (res, result) => {
  const label = FEATURE_LABELS[result.featureKey] || result.featureKey;
  const plan = TIERS[result.tier];
  const freeJobLimit = result.featureKey === 'jobPost' && plan.jobPostScope === 'lifetime';
  return res.status(403).json({
    success: false,
    code: result.reason,
    message: freeJobLimit
      ? `Your free plan includes ${result.limit} job post, and you've used it. Choose a monthly or yearly plan to post more jobs.`
      : `You've reached the ${plan.label} plan limit for ${label}. Upgrade your plan to continue.`,
    data: { feature: result.featureKey, tier: result.tier, limit: result.limit, used: result.used },
  });
};

const checkTierLimits = (featureKey) => async (req, res, next) => {
  try {
    const result = await billingService.authorizeAction(req.user, featureKey);
    if (!result.allowed) return sendDenial(res, result);
    req.billing = result;
    return next();
  } catch (err) {
    return next(err);
  }
};

module.exports = { checkTierLimits, sendDenial };

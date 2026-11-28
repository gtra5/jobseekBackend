/**
 * Pricing & limits — the single source of truth for plans.
 *
 * !! Every price and limit below is a PLACEHOLDER to be edited by the business.
 * Prices are INTEGER MINOR units (kobo for NGN, cents for CAD): 2500000 = ₦25,000.
 * A limit of -1 means unlimited. The client never sends a price — the server
 * looks it up here, so a tampered request can't buy Pro for ₦1.
 *
 * Job posts:
 *   - the free tier -> jobPostScope 'lifetime': the allowance is the TOTAL number of jobs
 *     ever posted, so deleting or closing a job doesn't give a free re-post.
 *   - paid tiers  -> jobPostScope 'active': the allowance is jobs live at the same time.
 */

const TIER_ORDER = ['free', 'basic', 'pro', 'enterprise'];

// Paying for a plan buys a fixed period. It does NOT renew by itself — the employer renews.
const INTERVALS = {
  monthly: { label: 'Monthly', days: 30 },
  yearly: { label: 'Yearly', days: 365 },
};
const INTERVAL_KEYS = Object.keys(INTERVALS);

// Yearly = 10 x monthly (two months free). Change the multiplier or set numbers by hand.
const YEARLY_MULTIPLIER = 10;
const prices = (monthly) => ({
  monthly,
  yearly: { NGN: monthly.NGN * YEARLY_MULTIPLIER, CAD: monthly.CAD * YEARLY_MULTIPLIER },
});
const FREE_PRICE = prices({ NGN: 0, CAD: 0 });

const TIERS = {
  free: {
    label: 'Free',
    jobPostScope: 'lifetime',
    price: FREE_PRICE,
    limits: { jobPost: 1, resumeView: 5, candidateSubmission: 0, subAccount: 0 },
  },
  basic: {
    label: 'Basic',
    jobPostScope: 'active',
    price: prices({ NGN: 2500000, CAD: 2900 }),
    limits: { jobPost: 10, resumeView: 100, candidateSubmission: 10, subAccount: 0 },
  },
  pro: {
    label: 'Pro',
    jobPostScope: 'active',
    price: prices({ NGN: 7500000, CAD: 8900 }),
    limits: { jobPost: 50, resumeView: 500, candidateSubmission: 50, subAccount: 5 },
  },
  enterprise: {
    label: 'Enterprise',
    jobPostScope: 'active',
    price: prices({ NGN: 25000000, CAD: 29900 }),
    limits: { jobPost: -1, resumeView: -1, candidateSubmission: -1, subAccount: 50 },
  },
};

const FEATURE_LABELS = {
  jobPost: 'job posts',
  resumeView: 'resume unlocks',
  candidateSubmission: 'candidate submissions',
  subAccount: 'client sub-accounts',
};

// Allowances that reset monthly (counted from the 1st, UTC).
const MONTHLY_FEATURES = ['resumeView', 'candidateSubmission'];

const PAID_TIERS = ['basic', 'pro', 'enterprise'];

const isTier = (t) => TIER_ORDER.includes(t);
const tierRank = (t) => TIER_ORDER.indexOf(t);

module.exports = {
  TIER_ORDER, TIERS, INTERVALS, INTERVAL_KEYS, FEATURE_LABELS, MONTHLY_FEATURES, PAID_TIERS, isTier, tierRank,
};

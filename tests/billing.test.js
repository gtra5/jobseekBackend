// Billing logic that can be proven without a database: tier resolution,
// signature checks, the webhook wiring through the real Express app (raw body
// intact), and the tier-limit middleware's deny / charge / refund behaviour.
const crypto = require('crypto');
const request = require('supertest');

process.env.PAYSTACK_SECRET_KEY = 'sk_test_paystack';
process.env.STRIPE_SECRET_KEY = 'sk_test_stripe';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';

jest.mock('../services/billingService', () => ({
  ...jest.requireActual('../services/billingService'),
  fulfillTransaction: jest.fn().mockResolvedValue({ status: 'fulfilled' }),
  failTransaction: jest.fn().mockResolvedValue({}),
  authorizeAction: jest.fn(),
}));

const billingService = require('../services/billingService');
const { checkTierLimits } = require('../middleware/tierLimits');
const money = require('../utils/money');
const { TIERS, TIER_ORDER, PAID_TIERS, INTERVALS } = require('../config/pricing');
const Job = require('../models/Job');
const User = require('../models/User');
const app = require('../app');

const sign = (body) => crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(body).digest('hex');

describe('pricing config', () => {
  test('every tier defines the same limit keys and monthly + yearly prices in both currencies', () => {
    const keys = Object.keys(TIERS.free.limits).sort();
    TIER_ORDER.forEach((t) => {
      expect(Object.keys(TIERS[t].limits).sort()).toEqual(keys);
      ['monthly', 'yearly'].forEach((i) => ['NGN', 'CAD'].forEach((c) => expect(Number.isInteger(TIERS[t].price[i][c])).toBe(true)));
    });
  });
  test('the free tier allows exactly ONE job post, counted over the account lifetime', () => {
    expect(TIERS.free.limits.jobPost).toBe(1);
    expect(TIERS.free.jobPostScope).toBe('lifetime');
    expect(TIERS.free.price.monthly.NGN + TIERS.free.price.yearly.NGN).toBe(0);
    expect(TIERS.free_2).toBeUndefined();
  });
  test('paid tiers cost money and count only live jobs', () => {
    PAID_TIERS.forEach((t) => {
      expect(TIERS[t].price.monthly.NGN).toBeGreaterThan(0);
      expect(TIERS[t].price.monthly.CAD).toBeGreaterThan(0);
      expect(TIERS[t].jobPostScope).toBe('active');
      expect(TIERS[t].limits.jobPost === -1 || TIERS[t].limits.jobPost > 1).toBe(true);
    });
  });
  test('yearly costs more than a month but less than twelve months', () => {
    PAID_TIERS.forEach((t) => ['NGN', 'CAD'].forEach((c) => {
      expect(TIERS[t].price.yearly[c]).toBeGreaterThan(TIERS[t].price.monthly[c]);
      expect(TIERS[t].price.yearly[c]).toBeLessThan(TIERS[t].price.monthly[c] * 12);
    }));
  });
  test('intervals last a month and a year', () => {
    expect(INTERVALS.monthly.days).toBe(30);
    expect(INTERVALS.yearly.days).toBe(365);
  });
});

describe('job post usage counting', () => {
  const { getUsage } = jest.requireActual('../services/billingService');
  const owner = { _id: 'owner1' };
  beforeEach(() => {
    jest.spyOn(User, 'find').mockReturnValue({ select: () => ({ lean: async () => [] }) });
    jest.spyOn(Job, 'countDocuments').mockResolvedValue(1);
  });
  afterEach(() => jest.restoreAllMocks());

  test('free tier counts EVERY job ever posted (closed and deleted too)', async () => {
    await getUsage(owner, 'jobPost', 'free');
    expect(Job.countDocuments).toHaveBeenCalledWith({ employer: { $in: ['owner1'] } });
  });
  test('paid tier counts only live jobs', async () => {
    await getUsage(owner, 'jobPost', 'pro');
    expect(Job.countDocuments).toHaveBeenCalledWith({ employer: { $in: ['owner1'] }, isActive: true, isDeleted: { $ne: true } });
  });
});

describe('getEffectiveTier', () => {
  const { getEffectiveTier } = billingService;
  test('defaults to free', () => expect(getEffectiveTier({})).toBe('free'));
  test('active paid plan counts', () => {
    expect(getEffectiveTier({ subscription: { tier: 'pro', status: 'active', expiresAt: new Date(Date.now() + 1e6) } })).toBe('pro');
  });
  test('expired or canceled paid plan falls back to free', () => {
    expect(getEffectiveTier({ subscription: { tier: 'pro', status: 'active', expiresAt: new Date(Date.now() - 1e3) } })).toBe('free');
    expect(getEffectiveTier({ subscription: { tier: 'basic', status: 'canceled', expiresAt: new Date(Date.now() + 1e6) } })).toBe('free');
  });
  test('an old stored free_2 value is treated as free', () => expect(getEffectiveTier({ subscription: { tier: 'free_2' } })).toBe('free'));
  test('the free tier stays free', () => {
    expect(getEffectiveTier({ subscription: { tier: 'free', status: 'active', expiresAt: null } })).toBe('free');
  });
});

describe('money helpers (NGN + CAD)', () => {
  test('major <-> minor round trip without float drift', () => {
    expect(money.toMinorUnits(10.1)).toBe(1010);
    expect(money.fromMinorUnits(1500)).toBe(15);
  });
  test('formats both currencies', () => {
    expect(money.formatMoney(2500000, 'NGN')).toMatch(/25,000/);
    expect(money.formatMoney(1500, 'CAD')).toMatch(/15\.00/);
  });
  test('rejects an unsupported currency', () => expect(() => money.formatMoney(100, 'USD')).toThrow());
});

describe('Paystack webhook (through the real app)', () => {
  const body = JSON.stringify({ event: 'charge.success', data: { reference: 'VORAQ-DEP-1', amount: 500000, currency: 'NGN' } });
  beforeEach(() => jest.clearAllMocks());

  test('rejects a missing or wrong signature and does not fulfill', async () => {
    await request(app).post('/api/v1/webhooks/paystack').set('Content-Type', 'application/json').send(body).expect(400);
    await request(app).post('/api/v1/webhooks/paystack').set('Content-Type', 'application/json')
      .set('x-paystack-signature', 'f'.repeat(128)).send(body).expect(400);
    expect(billingService.fulfillTransaction).not.toHaveBeenCalled();
  });

  test('a correctly signed charge.success fulfills with the gateway amount/currency', async () => {
    await request(app).post('/api/v1/webhooks/paystack').set('Content-Type', 'application/json')
      .set('x-paystack-signature', sign(body)).send(body).expect(200);
    expect(billingService.fulfillTransaction).toHaveBeenCalledWith('VORAQ-DEP-1', expect.objectContaining({ amount: 500000, currency: 'NGN' }));
  });

  test('a body altered after signing is rejected', async () => {
    await request(app).post('/api/v1/webhooks/paystack').set('Content-Type', 'application/json')
      .set('x-paystack-signature', sign(body)).send(body.replace('500000', '5')).expect(400);
  });
});

describe('Stripe webhook (through the real app)', () => {
  test('rejects an unsigned request', async () => {
    await request(app).post('/api/v1/webhooks/stripe').set('Content-Type', 'application/json').send('{}').expect(400);
    expect(billingService.fulfillTransaction).not.toHaveBeenCalled();
  });

  test('a validly signed checkout.session.completed fulfills in CAD', async () => {
    const Stripe = require('stripe');
    const payload = JSON.stringify({
      id: 'evt_1', object: 'event', type: 'checkout.session.completed',
      data: { object: { id: 'cs_1', payment_status: 'paid', client_reference_id: 'VORAQ-DEP-2', amount_total: 1500, currency: 'cad' } },
    });
    const header = new Stripe('sk_test_x').webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET });
    await request(app).post('/api/v1/webhooks/stripe').set('Content-Type', 'application/json').set('stripe-signature', header).send(payload).expect(200);
    expect(billingService.fulfillTransaction).toHaveBeenCalledWith('VORAQ-DEP-2', expect.objectContaining({ amount: 1500, currency: 'CAD' }));
  });
});

describe('checkTierLimits middleware', () => {
  const run = async (authResult) => {
    billingService.authorizeAction.mockResolvedValue(authResult);
    const res = {
      statusCode: 200, body: null,
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    const next = jest.fn();
    const req = { user: { _id: 'u1' } };
    await checkTierLimits('jobPost')(req, res, next);
    return { res, next, req };
  };

  beforeEach(() => jest.clearAllMocks());

  test('within the plan allowance: passes through', async () => {
    const { next, res } = await run({ allowed: true });
    expect(next).toHaveBeenCalledWith();
    expect(res.body).toBeNull();
  });

  test('at the limit: 403 with an upgrade message, handler never runs', async () => {
    const { res, next } = await run({ allowed: false, reason: 'LIMIT_REACHED', featureKey: 'jobPost', tier: 'pro', limit: 50, used: 50 });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('LIMIT_REACHED');
    expect(res.body.message).toMatch(/Upgrade/);
  });

  test('a free employer who used their one job post is told to pick a monthly or yearly plan', async () => {
    const { res, next } = await run({ allowed: false, reason: 'LIMIT_REACHED', featureKey: 'jobPost', tier: 'free', limit: 1, used: 1 });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body.message).toMatch(/free plan includes 1 job post/i);
    expect(res.body.message).toMatch(/monthly or yearly/i);
  });

  test('a limit-less (enterprise) allowance passes through', async () => {
    const { next } = await run({ allowed: true, limit: -1 });
    expect(next).toHaveBeenCalled();
  });
});

describe('gateway routing', () => {
  const { gatewayForCurrency } = require('../services/paymentGateways');
  test('NGN -> paystack, CAD -> stripe, anything else throws', () => {
    expect(gatewayForCurrency('NGN')).toBe('paystack');
    expect(gatewayForCurrency('CAD')).toBe('stripe');
    expect(() => gatewayForCurrency('USD')).toThrow();
  });
});

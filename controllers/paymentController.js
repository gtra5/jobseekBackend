/**
 * Payment Controller — starts a plan payment and confirms it afterwards.
 * A plan is only ever activated by billingService.fulfillTransaction, which both
 * the webhooks and /verify call; nothing here trusts the browser's word that
 * a payment succeeded.
 */
const crypto = require('crypto');
const asyncHandler = require('../utils/asyncHandler');
const ApiResponse = require('../utils/apiResponse');
const Transaction = require('../models/Transaction');
const { generateReference } = require('../utils/transactionReference');
const { isSupportedCurrency } = require('../utils/money');
const { TIERS, PAID_TIERS, INTERVALS, INTERVAL_KEYS, tierRank } = require('../config/pricing');
const gateways = require('../services/paymentGateways');
const billingService = require('../services/billingService');
const auditService = require('../services/auditService');

const { primaryFrontendUrl } = require('../config/origins');
const frontendUrl = () => primaryFrontendUrl();

/**
 * POST /api/payments/initialize
 * @body { currency: 'NGN' | 'CAD', tier: 'basic' | 'pro' | 'enterprise', interval: 'monthly' | 'yearly' }
 * Buys one month or one year of a plan (it does not renew by itself). The price always comes from config/pricing.js, never the client.
 * Optional `Idempotency-Key` header: retrying with the same key returns the same checkout.
 */
const initializePayment = asyncHandler(async (req, res) => {
  const { currency, tier, interval } = req.body;

  if (req.user.parentCompany) {
    return ApiResponse.forbidden(res, 'Billing for this account is managed by your agency.');
  }
  if (!isSupportedCurrency(currency)) return ApiResponse.badRequest(res, 'Currency must be NGN or CAD');
  if (!PAID_TIERS.includes(tier)) return ApiResponse.badRequest(res, 'Choose a paid plan: basic, pro or enterprise');
  if (!INTERVAL_KEYS.includes(interval)) return ApiResponse.badRequest(res, "Choose 'monthly' or 'yearly' billing");

  // Don't let someone accidentally pay for a plan below the one they already have running.
  if (tierRank(tier) < tierRank(billingService.getEffectiveTier(req.user))) {
    return ApiResponse.badRequest(res, "You're already on a higher plan.");
  }

  const amountMinor = TIERS[tier].price[interval][currency];
  const description = `Voraq ${TIERS[tier].label} plan (${INTERVALS[interval].label.toLowerCase()})`;
  const metadata = { purpose: 'subscription', tier, interval };

  // Retried request with the same idempotency key -> hand back the same checkout.
  const headerKey = req.get('idempotency-key');
  const idempotencyKey = headerKey ? `${req.userId}:${headerKey}` : crypto.randomUUID();
  if (headerKey) {
    const existing = await Transaction.findOne({ idempotencyKey });
    if (existing && existing.status === 'pending' && existing.metadata?.checkoutUrl) {
      return ApiResponse.success(res, 200, 'Checkout already created', {
        checkoutUrl: existing.metadata.checkoutUrl, reference: existing.reference, gateway: existing.provider,
      });
    }
  }

  const gateway = gateways.gatewayForCurrency(currency);
  const reference = generateReference('subscription');

  // Record the pending transaction FIRST so a very fast webhook always finds it.
  const transaction = await Transaction.create({
    user: req.user._id, type: 'subscription', direction: 'debit', amount: amountMinor, currency,
    status: 'pending', reference, idempotencyKey, provider: gateway, description, metadata,
  });

  try {
    const callback = `${frontendUrl()}/billing/callback?reference=${encodeURIComponent(reference)}`;
    const init = gateway === 'paystack'
      ? await gateways.paystackInitialize({ email: req.user.email, amount: amountMinor, reference, callbackUrl: callback, metadata: { purpose: 'subscription', tier, interval } })
      : await gateways.stripeCreateCheckout({
        email: req.user.email, amount: amountMinor, reference, description,
        successUrl: callback, cancelUrl: `${frontendUrl()}/billing/callback?reference=${encodeURIComponent(reference)}&canceled=1`,
      });

    transaction.providerReference = init.providerReference;
    transaction.metadata = { ...transaction.metadata, checkoutUrl: init.checkoutUrl };
    await transaction.save();

    await auditService.record({
      actor: req.user._id, action: 'payment_initiated', resource: `Transaction:${reference}`,
      transactionReference: reference, req, metadata: { gateway, amount: amountMinor, currency, tier, interval },
    });

    return ApiResponse.success(res, 201, 'Checkout created', { checkoutUrl: init.checkoutUrl, reference, gateway });
  } catch (err) {
    await Transaction.updateOne({ _id: transaction._id }, { $set: { status: 'failed' } });
    console.error(`[payments] ${gateway} initialize failed:`, err.message);
    return ApiResponse.error(res, 502, 'We could not start the payment. Please try again.');
  }
});

/**
 * GET /api/payments/verify/:reference
 * Called when the customer returns from the gateway. Asks the gateway itself
 * (webhooks can be a few seconds late) and fulfills if it says paid.
 */
const verifyPayment = asyncHandler(async (req, res) => {
  const tx = await Transaction.findOne({ reference: req.params.reference, user: req.user._id });
  if (!tx) return ApiResponse.notFound(res, 'Payment not found');

  if (tx.status === 'pending' || tx.status === 'processing') {
    try {
      const result = tx.provider === 'paystack'
        ? await gateways.paystackVerify(tx.reference)
        : await gateways.stripeVerifySession(tx.providerReference);

      if (result.paid) {
        await billingService.fulfillTransaction(tx.reference, result);
      } else if (result.failed) {
        await billingService.failTransaction(tx.reference);
      }
    } catch (err) {
      console.error(`[payments] verify failed for ${tx.reference}:`, err.message);
    }
  }

  const fresh = await Transaction.findById(tx._id).select('reference type status amount currency provider createdAt completedAt metadata.tier');
  return ApiResponse.success(res, 200, 'Payment status', { transaction: fresh });
});

module.exports = { initializePayment, verifyPayment };

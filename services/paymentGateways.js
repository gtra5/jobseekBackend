/**
 * Payment gateway adapters. The rest of the app talks to this file, never to
 * Paystack or Stripe directly, so choosing a gateway is one line:
 *   NGN -> Paystack, CAD -> Stripe.
 * Amounts are integer minor units both ways (kobo / cents) — exactly what
 * both providers expect, so no conversion happens here.
 */
const axios = require('axios');
const crypto = require('crypto');

const PAYSTACK_BASE = 'https://api.paystack.co';

const gatewayForCurrency = (currency) => {
  if (currency === 'NGN') return 'paystack';
  if (currency === 'CAD') return 'stripe';
  throw new Error(`No payment gateway for currency ${currency}`);
};

const requireEnv = (name) => {
  if (!process.env[name]) throw new Error(`${name} is not configured`);
  return process.env[name];
};

// ── Paystack ─────────────────────────────────────────────────────────────
const paystackHeaders = () => ({ Authorization: `Bearer ${requireEnv('PAYSTACK_SECRET_KEY')}` });

const paystackInitialize = async ({ email, amount, reference, callbackUrl, metadata }) => {
  const { data } = await axios.post(
    `${PAYSTACK_BASE}/transaction/initialize`,
    { email, amount, currency: 'NGN', reference, callback_url: callbackUrl, metadata },
    { headers: paystackHeaders(), timeout: 15000 },
  );
  if (!data?.status) throw new Error(data?.message || 'Paystack initialization failed');
  return { checkoutUrl: data.data.authorization_url, providerReference: data.data.reference };
};

const paystackVerify = async (reference) => {
  const { data } = await axios.get(`${PAYSTACK_BASE}/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: paystackHeaders(), timeout: 15000,
  });
  const t = data?.data;
  return {
    paid: data?.status === true && t?.status === 'success',
    failed: t?.status === 'failed' || t?.status === 'abandoned',
    amount: t?.amount, currency: t?.currency, providerReference: t?.reference,
  };
};

/** True only if `signature` is the HMAC-SHA512 of the RAW body under our secret key. */
const verifyPaystackSignature = (rawBody, signature) => {
  if (!signature || !Buffer.isBuffer(rawBody)) return false;
  const expected = crypto.createHmac('sha512', requireEnv('PAYSTACK_SECRET_KEY')).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// ── Stripe ───────────────────────────────────────────────────────────────
let stripeClient;
const getStripe = () => {
  if (!stripeClient) {
    const Stripe = require('stripe');
    stripeClient = new Stripe(requireEnv('STRIPE_SECRET_KEY'));
  }
  return stripeClient;
};

const stripeCreateCheckout = async ({ email, amount, reference, successUrl, cancelUrl, description }) => {
  const session = await getStripe().checkout.sessions.create({
    mode: 'payment',
    client_reference_id: reference,
    customer_email: email,
    line_items: [{
      quantity: 1,
      price_data: { currency: 'cad', unit_amount: amount, product_data: { name: description } },
    }],
    // Both the session and the payment intent carry our reference, so
    // checkout.session.completed and payment_intent.succeeded can each find the transaction.
    metadata: { reference },
    payment_intent_data: { metadata: { reference } },
    success_url: successUrl,
    cancel_url: cancelUrl,
  });
  return { checkoutUrl: session.url, providerReference: session.id };
};

const stripeVerifySession = async (sessionId) => {
  const s = await getStripe().checkout.sessions.retrieve(sessionId);
  return {
    paid: s.payment_status === 'paid',
    failed: s.status === 'expired',
    amount: s.amount_total, currency: String(s.currency || '').toUpperCase(), providerReference: s.id,
  };
};

/** Verifies Stripe's signature over the raw body and returns the parsed event (throws if invalid). */
const constructStripeEvent = (rawBody, signature) =>
  getStripe().webhooks.constructEvent(rawBody, signature, requireEnv('STRIPE_WEBHOOK_SECRET'));

module.exports = {
  gatewayForCurrency,
  paystackInitialize, paystackVerify, verifyPaystackSignature,
  stripeCreateCheckout, stripeVerifySession, constructStripeEvent,
};

/**
 * Webhook Controller — the gateways tell us a payment happened.
 * Both handlers receive the RAW body (mounted before express.json in app.js),
 * verify the provider's signature over those exact bytes, and only then act.
 * A bad signature gets 400. Once the signature is good we answer 200 even for
 * events we don't care about, so the provider doesn't retry them forever;
 * a genuine processing error answers 500 so the provider DOES retry.
 */
const gateways = require('../services/paymentGateways');
const billingService = require('../services/billingService');

const paystackWebhook = async (req, res) => {
  if (!gateways.verifyPaystackSignature(req.body, req.get('x-paystack-signature'))) {
    return res.status(400).json({ success: false, message: 'Invalid signature' });
  }

  try {
    const event = JSON.parse(req.body.toString('utf8'));
    const data = event.data || {};

    if (event.event === 'charge.success') {
      await billingService.fulfillTransaction(data.reference, {
        amount: data.amount, currency: data.currency, providerReference: data.reference,
      });
    } else if (event.event === 'charge.failed') {
      await billingService.failTransaction(data.reference);
    }
    return res.status(200).json({ received: true });
  } catch (err) {
    console.error('[webhook:paystack] processing error:', err.message);
    return res.status(500).json({ success: false });
  }
};

const stripeWebhook = async (req, res) => {
  let event;
  try {
    event = gateways.constructStripeEvent(req.body, req.get('stripe-signature'));
  } catch (err) {
    return res.status(400).json({ success: false, message: 'Invalid signature' });
  }

  try {
    const obj = event.data.object;
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        if (obj.payment_status === 'paid') {
          await billingService.fulfillTransaction(obj.client_reference_id || obj.metadata?.reference, {
            amount: obj.amount_total, currency: String(obj.currency).toUpperCase(), providerReference: obj.id,
          });
        }
        break;
      case 'payment_intent.succeeded':
        if (obj.metadata?.reference) {
          await billingService.fulfillTransaction(obj.metadata.reference, {
            amount: obj.amount_received ?? obj.amount, currency: String(obj.currency).toUpperCase(),
          });
        }
        break;
      case 'checkout.session.expired':
      case 'checkout.session.async_payment_failed':
        await billingService.failTransaction(obj.client_reference_id || obj.metadata?.reference);
        break;
      case 'payment_intent.payment_failed':
        if (obj.metadata?.reference) await billingService.failTransaction(obj.metadata.reference);
        break;
      default:
        break;
    }
    return res.status(200).json({ received: true });
  } catch (err) {
    console.error('[webhook:stripe] processing error:', err.message);
    return res.status(500).json({ success: false });
  }
};

module.exports = { paystackWebhook, stripeWebhook };

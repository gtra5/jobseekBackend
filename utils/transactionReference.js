/**
 * Generates Voraq's own transaction reference, e.g. "VORAQ-DEP-<uuid>".
 * This is distinct from a provider's reference (Transaction.providerReference)
 * — Voraq always has its own reference even for purely internal movements
 * (adjustments) that never touch Paystack at all.
 *
 * Built on crypto.randomUUID() rather than anything sequential/guessable:
 * these references are returned to clients and used to look up
 * transactions, so they must not be enumerable.
 */
const crypto = require('crypto');

const TYPE_PREFIXES = {
  deposit: 'DEP',
  withdrawal: 'WTH',
  payment: 'PAY',
  subscription: 'SUB',
  refund: 'REF',
  fee: 'FEE',
  adjustment: 'ADJ',
};

/**
 * @param {string} type - one of Transaction.TYPES; unrecognized types
 *   still get a reference (prefixed TXN) rather than throwing, so this
 *   never becomes the reason a legitimate transaction can't be created.
 * @returns {string}
 */
const generateReference = (type) => {
  const prefix = TYPE_PREFIXES[type] || 'TXN';
  return `VORAQ-${prefix}-${crypto.randomUUID()}`;
};

module.exports = { generateReference, TYPE_PREFIXES };

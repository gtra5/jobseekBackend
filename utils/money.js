/**
 * Money utilities
 *
 * Every wallet/payment amount is stored and passed around internally as an
 * INTEGER number of kobo (1 naira = 100 kobo). Floating-point naira values
 * only exist at the UI edges — a form field, a display string — and must
 * be converted to/from kobo immediately at those edges via the functions
 * below. Never add/subtract/compare naira floats directly anywhere in the
 * wallet/payment code path.
 */

// A sanity ceiling against malformed/runaway input (e.g. a client sending
// 1e20), NOT a stated regulatory or business transaction limit — those
// belong in configurable business limits (see the transaction-limits work
// in a later phase) and must be verified against current requirements
// before being treated as authoritative.
const MAX_KOBO = 100_000_000_00; // ₦100,000,000

/**
 * Validates a NAIRA amount, typically fresh from user input or a request
 * body. Returns the numeric value on success. Throws Error(message) on
 * failure — callers (controllers) should catch and respond 400 via
 * ApiResponse.badRequest, never let this reach the global error handler
 * as a 500.
 * @param {*} value
 * @param {{allowZero?: boolean}} [options]
 * @returns {number}
 */
const validateAmount = (value, { allowZero = false } = {}) => {
  const amount = typeof value === 'string' ? Number(value.trim()) : value;

  if (typeof amount !== 'number' || Number.isNaN(amount)) {
    throw new Error('Amount must be a valid number');
  }
  if (!Number.isFinite(amount)) {
    throw new Error('Amount must be finite');
  }
  if (amount < 0) {
    throw new Error('Amount cannot be negative');
  }
  if (!allowZero && amount === 0) {
    throw new Error('Amount must be greater than zero');
  }

  // At most 2 decimal places — kobo is naira's smallest unit, so a third
  // decimal place has no representation. Compare via a rounded kobo
  // round-trip rather than counting characters after a decimal point, so
  // this is robust to input shapes like "10.50" vs 10.5 vs 1.005e1.
  const kobo = amount * 100;
  if (Math.abs(Math.round(kobo) - kobo) > 1e-6) {
    throw new Error('Amount cannot have more than 2 decimal places');
  }

  if (amount > MAX_KOBO / 100) {
    throw new Error('Amount exceeds the maximum allowed value');
  }

  return amount;
};

/**
 * Converts a validated naira amount to integer kobo. Validates first, so
 * this is safe to call directly on raw user input.
 * @param {*} naira
 * @param {{allowZero?: boolean}} [options]
 * @returns {number} integer kobo
 */
const nairaToKobo = (naira, options) => {
  const amount = validateAmount(naira, options);
  // Round rather than truncate, so float drift (e.g. 10.1 * 100 ===
  // 1009.9999999999999 in IEEE 754) can't silently shave a kobo off.
  return Math.round(amount * 100);
};

/**
 * Converts integer kobo to a naira number, for display or for handing to
 * a provider API that expects naira. Throws if given a non-integer, since
 * a fractional kobo value means something upstream already broke the
 * "always integer kobo" invariant.
 * @param {number} kobo
 * @returns {number}
 */
const koboToNaira = (kobo) => {
  if (typeof kobo !== 'number' || !Number.isInteger(kobo)) {
    throw new Error('Kobo amount must be an integer');
  }
  return kobo / 100;
};

/**
 * Type/range check for a kobo amount already in hand (e.g. loaded from
 * the database, or received as a provider's reported amount) — does NOT
 * throw, returns a boolean, since callers typically want to branch
 * ("does the provider's amount match what we expect?") rather than catch.
 * @param {number} kobo
 * @param {{allowZero?: boolean}} [options]
 * @returns {boolean}
 */
const isValidKoboAmount = (kobo, { allowZero = false } = {}) => {
  if (typeof kobo !== 'number' || !Number.isInteger(kobo)) return false;
  if (kobo < 0) return false;
  if (!allowZero && kobo === 0) return false;
  if (kobo > MAX_KOBO) return false;
  return true;
};

/**
 * Formats integer kobo as a human-readable Naira string, e.g. "₦10,000.50".
 * @param {number} kobo
 * @returns {string}
 */
const formatNaira = (kobo) => {
  const naira = koboToNaira(kobo);
  return new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN' }).format(naira);
};

// ── Multi-currency (NGN kobo / CAD cents) ──────────────────────────────
// Both currencies have 2 decimal places, so the kobo helpers above are the
// same maths for cents. These aliases name the intent at call sites that
// handle either currency; amounts are always integer MINOR units internally.
const SUPPORTED_CURRENCIES = ['NGN', 'CAD'];
const CURRENCY_LOCALES = { NGN: 'en-NG', CAD: 'en-CA' };

const isSupportedCurrency = (currency) => SUPPORTED_CURRENCIES.includes(currency);

/** Major units (₦1,500.50 / CA$15.00) -> integer minor units. Validates first. */
const toMinorUnits = (amount, options) => nairaToKobo(amount, options);

/** Integer minor units -> major units number. */
const fromMinorUnits = (minor) => koboToNaira(minor);

/** Integer minor units -> "₦10,000.50" / "CA$15.00". */
const formatMoney = (minor, currency = 'NGN') => {
  if (!isSupportedCurrency(currency)) throw new Error(`Unsupported currency: ${currency}`);
  return new Intl.NumberFormat(CURRENCY_LOCALES[currency], { style: 'currency', currency }).format(fromMinorUnits(minor));
};

module.exports = {
  nairaToKobo,
  koboToNaira,
  validateAmount,
  isValidKoboAmount,
  formatNaira,
  MAX_KOBO,
  SUPPORTED_CURRENCIES,
  isSupportedCurrency,
  toMinorUnits,
  fromMinorUnits,
  formatMoney,
};

/**
 * Safe numbers from the query string (?page=2&limit=20&minSalary=50000).
 *
 * Anything from the browser can be anything: "-5", "0", "abc", "1e9", an array, a 20-digit number.
 * Used as-is, a negative page crashes the database query (HTTP 500) and a huge limit makes the server
 * load every record into memory. These helpers always return a safe whole number.
 */

const MAX_PAGE = 10000;

/**
 * @param {{page?: *, limit?: *}} query
 * @param {{defaultLimit?: number, maxLimit?: number}} [options]
 * @returns {{page: number, limit: number, skip: number}}
 *   page >= 1, 1 <= limit <= maxLimit, skip >= 0 — whatever was sent.
 */
const parsePagination = (query = {}, { defaultLimit = 20, maxLimit = 100 } = {}) => {
  const rawPage = Number.parseInt(query.page, 10);
  const rawLimit = Number.parseInt(query.limit, 10);

  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(rawPage, MAX_PAGE) : 1;
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, maxLimit) : defaultLimit;

  return { page, limit, skip: (page - 1) * limit };
};

/**
 * A whole number that is 0 or more (a salary filter, say), or null when the value is missing,
 * negative, not a number, not a plain string/number (an array or object), or absurdly large.
 */
const toNonNegativeInt = (value, max = 1_000_000_000_000) => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string' && value.trim() === '') return null; // "" would otherwise become 0
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= max ? Math.floor(n) : null;
};

module.exports = { parsePagination, toNonNegativeInt, MAX_PAGE };

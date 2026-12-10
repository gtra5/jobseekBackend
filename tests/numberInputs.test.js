// "He bought -5 shoes. Your website paid him."
// Numbers from the browser can be negative, zero, fractional, text, or enormous. These tests try exactly that.

const { parsePagination, toNonNegativeInt } = require('../utils/pagination');

describe('parsePagination: whatever the browser sends, the result is safe', () => {
  const cases = [
    ['negative page', { page: '-5', limit: '10' }],
    ['zero page', { page: '0', limit: '10' }],
    ['negative limit', { page: '1', limit: '-1' }],
    ['zero limit', { page: '1', limit: '0' }],
    ['text', { page: 'abc', limit: 'xyz' }],
    ['nothing at all', {}],
    ['huge limit', { page: '1', limit: '99999999999' }],
    ['huge page', { page: '99999999999', limit: '10' }],
    ['scientific notation', { page: '1e9', limit: '1e9' }],
    ['array values', { page: ['-3'], limit: ['-3'] }],
    ['object values', { page: { $gt: '' }, limit: { $gt: '' } }],
    ['decimals', { page: '2.9', limit: '5.9' }],
  ];

  test.each(cases)('%s', (_name, query) => {
    const { page, limit, skip } = parsePagination(query, { defaultLimit: 10, maxLimit: 50 });
    expect(Number.isInteger(page) && page >= 1).toBe(true);
    expect(Number.isInteger(limit) && limit >= 1 && limit <= 50).toBe(true);
    expect(Number.isInteger(skip) && skip >= 0).toBe(true);
  });

  test('normal values still work exactly as before', () => {
    expect(parsePagination({ page: '3', limit: '20' })).toEqual({ page: 3, limit: 20, skip: 40 });
  });

  test('a missing or invalid limit falls back to the default', () => {
    expect(parsePagination({}, { defaultLimit: 6 }).limit).toBe(6);
    expect(parsePagination({ limit: '-9' }, { defaultLimit: 6 }).limit).toBe(6);
  });

  test('a limit above the maximum is lowered to the maximum', () => {
    expect(parsePagination({ limit: '5000' }, { maxLimit: 50 }).limit).toBe(50);
  });
});

describe('toNonNegativeInt (salary filters)', () => {
  test.each([['-100', null], ['abc', null], ['', null], [undefined, null], [NaN, null], ['1e99', null], ['99999999999999999999', null], [['5'], null], [{ a: 1 }, null]])(
    'rejects %p', (input, expected) => expect(toNonNegativeInt(input)).toBe(expected),
  );
  test('accepts real amounts', () => {
    expect(toNonNegativeInt('50000')).toBe(50000);
    expect(toNonNegativeInt(0)).toBe(0);
    expect(toNonNegativeInt('75000.9')).toBe(75000);
  });
});

describe('utils/money validateAmount (for the wallet code to come)', () => {
  const { validateAmount } = require('../utils/money');
  test.each([[-5], ['-5'], [NaN], [Infinity], ['abc'], [null], [undefined], [{}], [[5]], [1e21]])(
    'rejects %p', (value) => expect(() => validateAmount(value)).toThrow(),
  );
  test('accepts a normal positive amount', () => expect(validateAmount('1500.50')).toBe(1500.5));
});

describe('billingService.fulfillTransaction: the paid amount must always match', () => {
  let billing, tx;

  beforeEach(() => {
    jest.resetModules();
    tx = { _id: 't1', reference: 'VORAQ-SUB-1', status: 'pending', amount: 1000000, currency: 'NGN', type: 'subscription', user: 'u1', metadata: { tier: 'pro', interval: 'monthly' } };
    const chain = (value) => ({ session: () => Promise.resolve(value) });
    jest.doMock('../models/Transaction', () => ({
      findOne: () => chain(tx),
      updateOne: jest.fn(async () => ({})),
      findOneAndUpdate: jest.fn(async () => ({ ...tx, status: 'completed' })),
    }));
    jest.doMock('../models/User', () => ({ findById: () => chain({ subscription: {} }), updateOne: jest.fn(async () => ({})) }));
    jest.doMock('../models/Job', () => ({}));
    jest.doMock('../models/ResumeUnlock', () => ({}));
    jest.doMock('../models/CandidateSubmission', () => ({}));
    jest.doMock('../services/auditService', () => ({ record: jest.fn(async () => ({})) }));
    jest.doMock('../utils/runAtomic', () => async (fn) => fn(null));
    billing = require('../services/billingService');
  });

  test('a gateway answer WITHOUT an amount is rejected (it used to skip the check)', async () => {
    expect((await billing.fulfillTransaction('VORAQ-SUB-1', {})).status).toBe('amount_mismatch');
  });
  test('a smaller amount is rejected', async () => {
    expect((await billing.fulfillTransaction('VORAQ-SUB-1', { amount: 100, currency: 'NGN' })).status).toBe('amount_mismatch');
  });
  test('a negative amount is rejected', async () => {
    expect((await billing.fulfillTransaction('VORAQ-SUB-1', { amount: -1000000, currency: 'NGN' })).status).toBe('amount_mismatch');
  });
  test('the wrong currency is rejected', async () => {
    expect((await billing.fulfillTransaction('VORAQ-SUB-1', { amount: 1000000, currency: 'CAD' })).status).toBe('amount_mismatch');
  });
  test('the exact recorded amount and currency activates the plan', async () => {
    const out = await billing.fulfillTransaction('VORAQ-SUB-1', { amount: 1000000, currency: 'NGN' });
    expect(out.status).toBe('fulfilled');
    expect(out.tier).toBe('pro');
  });
});

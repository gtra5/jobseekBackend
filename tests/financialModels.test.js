// These tests exercise Mongoose SCHEMA validation only, via validate()
// — deliberately no DB connection, so they run anywhere. They prove the
// schema itself actually enforces what its comments claim (integer-kobo
// amounts, required ownership fields, enum-only statuses) rather than
// just assuming a schema definition does what it looks like it does.
const mongoose = require('mongoose');
const Wallet = require('../models/Wallet');
const Transaction = require('../models/Transaction');
const BankAccount = require('../models/BankAccount');
const AuditLog = require('../models/AuditLog');

const oid = () => new mongoose.Types.ObjectId();

// Mongoose 9 deprecates validateSync() (removed in v10), so these use the
// async validate(). Resolves to undefined when valid, or the per-field
// errors object when not — same shape the sync version returned.
const errorsOf = async (doc) => {
  try {
    await doc.validate();
    return undefined;
  } catch (err) {
    return err.errors;
  }
};

describe('Wallet schema', () => {
  test('accepts a valid wallet', async () => {
    const doc = new Wallet({ user: oid(), availableBalance: 10000, pendingBalance: 0 });
    expect(await errorsOf(doc)).toBeUndefined();
  });

  test('rejects a fractional (float) balance — the exact bug class kobo-as-integer guards against', async () => {
    const doc = new Wallet({ user: oid(), availableBalance: 100.5 });
    expect((await errorsOf(doc)).availableBalance).toBeDefined();
  });

  test('rejects a negative balance', async () => {
    const doc = new Wallet({ user: oid(), availableBalance: -100 });
    expect((await errorsOf(doc)).availableBalance).toBeDefined();
  });

  test('rejects an unrecognized status', async () => {
    const doc = new Wallet({ user: oid(), status: 'deleted' });
    expect((await errorsOf(doc)).status).toBeDefined();
  });

  test('requires a user', async () => {
    const doc = new Wallet({});
    expect((await errorsOf(doc)).user).toBeDefined();
  });

  test('defaults to NGN, active, zero balances', async () => {
    const doc = new Wallet({ user: oid() });
    expect(doc.currency).toBe('NGN');
    expect(doc.status).toBe('active');
    expect(doc.availableBalance).toBe(0);
    expect(doc.pendingBalance).toBe(0);
  });
});

describe('Transaction schema', () => {
  const base = () => ({
    user: oid(), wallet: oid(), type: 'deposit', direction: 'credit',
    amount: 50000, reference: `VORAQ-DEP-${Date.now()}`, idempotencyKey: `idem-${Date.now()}-${Math.random()}`,
  });

  test('accepts a valid transaction', async () => {
    const doc = new Transaction(base());
    expect(await errorsOf(doc)).toBeUndefined();
  });

  test('rejects a zero or negative amount', async () => {
    expect((await errorsOf(new Transaction({ ...base(), amount: 0 }))).amount).toBeDefined();
    expect((await errorsOf(new Transaction({ ...base(), amount: -1 }))).amount).toBeDefined();
  });

  test('rejects a fractional amount', async () => {
    expect((await errorsOf(new Transaction({ ...base(), amount: 100.5 }))).amount).toBeDefined();
  });

  test('rejects an unrecognized type', async () => {
    expect((await errorsOf(new Transaction({ ...base(), type: 'teleport' }))).type).toBeDefined();
  });

  test('rejects an unrecognized direction', async () => {
    expect((await errorsOf(new Transaction({ ...base(), direction: 'sideways' }))).direction).toBeDefined();
  });

  test('requires a reference and an idempotencyKey', async () => {
    const { reference, ...noRef } = base();
    expect((await errorsOf(new Transaction(noRef))).reference).toBeDefined();
    const { idempotencyKey, ...noKey } = base();
    expect((await errorsOf(new Transaction(noKey))).idempotencyKey).toBeDefined();
  });

  test('defaults to pending status and internal provider', async () => {
    const doc = new Transaction(base());
    expect(doc.status).toBe('pending');
    expect(doc.provider).toBe('internal');
  });
});

describe('BankAccount schema', () => {
  test('accepts a valid bank account', async () => {
    const doc = new BankAccount({ user: oid(), bankName: 'GTBank', bankCode: '058', accountNumber: '0123456789', accountName: 'Ada Lovelace' });
    expect(await errorsOf(doc)).toBeUndefined();
  });

  test('requires bankName, bankCode, accountNumber, and accountName', async () => {
    const errs = await errorsOf(new BankAccount({ user: oid() }));
    ['bankName', 'bankCode', 'accountNumber', 'accountName'].forEach((f) => expect(errs[f]).toBeDefined());
  });

  test('defaults to unverified and not deleted', async () => {
    const doc = new BankAccount({ user: oid(), bankName: 'GTBank', bankCode: '058', accountNumber: '0123456789', accountName: 'Ada Lovelace' });
    expect(doc.isVerified).toBe(false);
    expect(doc.isDeleted).toBe(false);
  });

  test('schema has no field for PIN, CVV, password, or OTP (the forbidden fields in spec §17)', async () => {
    const paths = Object.keys(BankAccount.schema.paths).map((p) => p.toLowerCase());
    ['pin', 'cvv', 'password', 'otp', 'cardnumber'].forEach((forbidden) => {
      expect(paths.some((p) => p.includes(forbidden))).toBe(false);
    });
  });
});

describe('AuditLog schema', () => {
  test('accepts a valid entry', async () => {
    const doc = new AuditLog({ actor: oid(), action: 'deposit_completed', resource: 'Wallet:abc123' });
    expect(await errorsOf(doc)).toBeUndefined();
  });

  test('rejects an unrecognized action (a typo must not silently create an unsearchable entry)', async () => {
    const doc = new AuditLog({ actor: oid(), action: 'did_a_thing', resource: 'Wallet:abc123' });
    expect((await errorsOf(doc)).action).toBeDefined();
  });

  test('requires an actor and a resource', async () => {
    const errs = await errorsOf(new AuditLog({ action: 'deposit_completed' }));
    expect(errs.actor).toBeDefined();
    expect(errs.resource).toBeDefined();
  });

  test('defaults actorType to "user"', async () => {
    expect(new AuditLog({ actor: oid(), action: 'deposit_completed', resource: 'x' }).actorType).toBe('user');
  });
});

process.env.MESSAGE_ENCRYPTION_KEY =
  process.env.MESSAGE_ENCRYPTION_KEY ||
  require('crypto').randomBytes(32).toString('hex');

jest.mock('../models/Message');
const Message = require('../models/Message');
const { encryptMessage } = require('../utils/messageEncryption');
const { computeRiskSignals } = require('../utils/fraudSignals');

// Mongoose's real chain is Message.find(...).sort(...).limit(...).select(...)
// — mock just enough of that shape to resolve to a fixed set of docs.
const mockMessages = (docs) => {
  const chain = {};
  chain.sort = jest.fn(() => chain);
  chain.limit = jest.fn(() => chain);
  chain.select = jest.fn().mockResolvedValue(docs);
  Message.find = jest.fn(() => chain);
};

const fakeDoc = (text, conversation, createdAt) => ({
  content: encryptMessage(text),
  conversation: { toString: () => conversation },
  createdAt,
});

describe('computeRiskSignals', () => {
  test('flags known job-scam phrases', async () => {
    mockMessages([
      fakeDoc('Thanks for applying! We just need a small processing fee to get started.', 'c1', new Date()),
      fakeDoc('Totally normal message about the interview time.', 'c2', new Date()),
    ]);
    const oldAccount = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
    const { flags } = await computeRiskSignals('user1', oldAccount);
    const keywordFlag = flags.find((f) => f.type === 'scam_keywords');
    expect(keywordFlag).toBeDefined();
    expect(keywordFlag.detail).toMatch(/processing fee/);
  });

  test('flags the same message blasted to 3+ different conversations within a day', async () => {
    const now = Date.now();
    const text = 'Congratulations, you have been selected! Reply to claim your position.';
    mockMessages([
      fakeDoc(text, 'conv-a', new Date(now)),
      fakeDoc(text, 'conv-b', new Date(now + 1000)),
      fakeDoc(text, 'conv-c', new Date(now + 2000)),
    ]);
    const oldAccount = new Date(now - 365 * 24 * 60 * 60 * 1000);
    const { flags } = await computeRiskSignals('user2', oldAccount);
    const massFlag = flags.find((f) => f.type === 'mass_identical_message');
    expect(massFlag).toBeDefined();
  });

  test('does NOT flag the same message sent to only 2 conversations (below threshold)', async () => {
    const now = Date.now();
    const text = 'Hey, following up on your application — are you still interested?';
    mockMessages([
      fakeDoc(text, 'conv-a', new Date(now)),
      fakeDoc(text, 'conv-b', new Date(now + 1000)),
    ]);
    const oldAccount = new Date(now - 365 * 24 * 60 * 60 * 1000);
    const { flags } = await computeRiskSignals('user3', oldAccount);
    expect(flags.find((f) => f.type === 'mass_identical_message')).toBeUndefined();
  });

  test('flags a brand-new account with unusually high message volume', async () => {
    const docs = Array.from({ length: 25 }, (_, i) =>
      fakeDoc(`Hi, checking in #${i}`, `conv-${i}`, new Date()),
    );
    mockMessages(docs);
    const newAccount = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000); // 1 day old
    const { flags, accountAgeDays } = await computeRiskSignals('user4', newAccount);
    expect(accountAgeDays).toBe(1);
    expect(flags.find((f) => f.type === 'new_account_high_volume')).toBeDefined();
  });

  test('an ordinary, established user with normal messages gets no flags', async () => {
    mockMessages([
      fakeDoc('Sounds great, see you at 3pm!', 'c1', new Date()),
      fakeDoc('Thanks for the update.', 'c2', new Date()),
    ]);
    const oldAccount = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000);
    const { flags } = await computeRiskSignals('user5', oldAccount);
    expect(flags).toEqual([]);
  });
});

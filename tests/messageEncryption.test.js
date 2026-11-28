process.env.MESSAGE_ENCRYPTION_KEY =
  process.env.MESSAGE_ENCRYPTION_KEY ||
  require('crypto').randomBytes(32).toString('hex');

const { encryptMessage, decryptMessage, MAX_PLAINTEXT_LENGTH } = require('../utils/messageEncryption');

describe('messageEncryption', () => {
  test('round-trips plaintext through encrypt -> decrypt unchanged', () => {
    const original = 'Hi! Thanks for applying — are you free for a call Thursday?';
    const stored = encryptMessage(original);
    expect(stored).not.toBe(original);
    expect(stored.startsWith('v1:')).toBe(true);
    expect(decryptMessage(stored)).toBe(original);
  });

  test('handles emoji and multi-byte UTF-8 correctly', () => {
    const original = '🎉 Congrats — you got the job! 日本語のテスト';
    expect(decryptMessage(encryptMessage(original))).toBe(original);
  });

  test('two encryptions of the same text produce different ciphertext (random IV)', () => {
    const a = encryptMessage('same message');
    const b = encryptMessage('same message');
    expect(a).not.toBe(b);
    expect(decryptMessage(a)).toBe('same message');
    expect(decryptMessage(b)).toBe('same message');
  });

  test('passes legacy (pre-encryption) plaintext through untouched, not as an error', () => {
    // Messages that already exist in the DB from before this feature
    // shipped have no "v1:" prefix — they must keep working with no
    // migration, not get mangled or throw.
    expect(decryptMessage('an old plain-text message')).toBe('an old plain-text message');
    expect(decryptMessage(null)).toBe(null);
    expect(decryptMessage(undefined)).toBe(undefined);
  });

  test('detects a tampered ciphertext instead of returning silently-wrong text', () => {
    const stored = encryptMessage('transfer the deposit to account 1234');
    const [prefix, iv, tag, ciphertext] = stored.split(':');
    // Flip the stored ciphertext as if a row were edited directly in the DB.
    const tamperedBuf = Buffer.from(ciphertext, 'base64');
    tamperedBuf[0] ^= 0xff;
    const tampered = [prefix, iv, tag, tamperedBuf.toString('base64')].join(':');

    expect(decryptMessage(tampered)).toBe('[Message could not be decrypted]');
  });

  test('a message at the real MAX_PLAINTEXT_LENGTH, once encrypted, stays within a sane stored size', () => {
    const maxMessage = 'x'.repeat(MAX_PLAINTEXT_LENGTH);
    const stored = encryptMessage(maxMessage);
    // Sanity bound so the removal of the schema's maxlength (see
    // models/Message.js) doesn't silently let through something runaway —
    // base64 + iv/tag overhead inflates size by roughly 4/3, so this
    // should land well under double the plaintext length.
    expect(stored.length).toBeLessThan(MAX_PLAINTEXT_LENGTH * 2);
    expect(decryptMessage(stored)).toBe(maxMessage);
  });

  test('throws a clear setup error rather than a cryptic one when the key is missing', () => {
    const original = process.env.MESSAGE_ENCRYPTION_KEY;
    delete process.env.MESSAGE_ENCRYPTION_KEY;
    jest.resetModules();
    const fresh = require('../utils/messageEncryption');
    expect(() => fresh.encryptMessage('hi')).toThrow(/MESSAGE_ENCRYPTION_KEY/);
    process.env.MESSAGE_ENCRYPTION_KEY = original;
  });
});

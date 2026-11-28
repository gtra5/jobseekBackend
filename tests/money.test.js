const { nairaToKobo, koboToNaira, validateAmount, isValidKoboAmount, formatNaira, MAX_KOBO } = require('../utils/money');

describe('validateAmount', () => {
  test('accepts a plain positive number', () => {
    expect(validateAmount(100)).toBe(100);
  });

  test('accepts a numeric string (raw request body input)', () => {
    expect(validateAmount('250.50')).toBe(250.5);
  });

  test('accepts up to 2 decimal places', () => {
    expect(validateAmount(99.99)).toBe(99.99);
  });

  test.each([
    ['NaN', NaN],
    ['a non-numeric string', 'not-a-number'],
    ['Infinity', Infinity],
    ['-Infinity', -Infinity],
    ['negative', -50],
    ['more than 2 decimal places', 10.005],
    ['null', null],
    ['undefined', undefined],
    ['an object', {}],
    ['an array', [100]],
  ])('rejects %s', (_label, value) => {
    expect(() => validateAmount(value)).toThrow();
  });

  test('rejects zero by default', () => {
    expect(() => validateAmount(0)).toThrow(/greater than zero/);
  });

  test('allows zero when explicitly permitted', () => {
    expect(validateAmount(0, { allowZero: true })).toBe(0);
  });

  test('rejects an amount above the sanity ceiling', () => {
    expect(() => validateAmount(MAX_KOBO / 100 + 1)).toThrow(/maximum/);
  });

  test('accepts an amount exactly at the sanity ceiling', () => {
    expect(validateAmount(MAX_KOBO / 100)).toBe(MAX_KOBO / 100);
  });
});

describe('nairaToKobo', () => {
  test('converts a whole naira amount', () => {
    expect(nairaToKobo(100)).toBe(10000);
  });

  test('converts a fractional naira amount from the spec example (₦10,000.50)', () => {
    expect(nairaToKobo(10000.5)).toBe(1000050);
  });

  test('is immune to classic IEEE-754 float drift (e.g. 10.1 * 100)', () => {
    // 10.1 * 100 === 1009.9999999999999 in raw JS float math — this must
    // still resolve to exactly 1010, not 1009.
    expect(nairaToKobo(10.1)).toBe(1010);
    expect(Number.isInteger(nairaToKobo(10.1))).toBe(true);
  });

  test('rejects invalid input the same way validateAmount does', () => {
    expect(() => nairaToKobo(-5)).toThrow();
    expect(() => nairaToKobo(NaN)).toThrow();
  });

  test('every output is always an integer', () => {
    [1, 1.5, 99.99, 1000.01, 0.01].forEach((n) => {
      expect(Number.isInteger(nairaToKobo(n))).toBe(true);
    });
  });
});

describe('koboToNaira', () => {
  test('converts integer kobo back to naira', () => {
    expect(koboToNaira(1000050)).toBe(10000.5);
  });

  test('round-trips through nairaToKobo for a range of values', () => {
    [1, 100, 1500.25, 99999.99].forEach((naira) => {
      expect(koboToNaira(nairaToKobo(naira))).toBeCloseTo(naira, 2);
    });
  });

  test('rejects a non-integer (a fractional kobo value should never exist)', () => {
    expect(() => koboToNaira(100.5)).toThrow(/integer/);
  });

  test('rejects a non-number', () => {
    expect(() => koboToNaira('1000')).toThrow();
  });
});

describe('isValidKoboAmount', () => {
  test('accepts a valid positive integer', () => {
    expect(isValidKoboAmount(5000)).toBe(true);
  });

  test('rejects a float (the exact bug class this guards against)', () => {
    expect(isValidKoboAmount(5000.5)).toBe(false);
  });

  test('rejects zero by default, allows it when permitted', () => {
    expect(isValidKoboAmount(0)).toBe(false);
    expect(isValidKoboAmount(0, { allowZero: true })).toBe(true);
  });

  test('rejects negative amounts', () => {
    expect(isValidKoboAmount(-100)).toBe(false);
  });

  test('rejects an amount above MAX_KOBO', () => {
    expect(isValidKoboAmount(MAX_KOBO + 1)).toBe(false);
  });

  test('never throws, even on garbage input', () => {
    [null, undefined, 'x', {}, [], NaN, Infinity].forEach((v) => {
      expect(() => isValidKoboAmount(v)).not.toThrow();
      expect(isValidKoboAmount(v)).toBe(false);
    });
  });
});

describe('formatNaira', () => {
  test('formats a whole-naira kobo amount', () => {
    expect(formatNaira(1000000)).toContain('10,000');
  });

  test('formats a fractional kobo amount matching the spec example', () => {
    const formatted = formatNaira(1000050);
    expect(formatted).toContain('10,000.50');
  });
});

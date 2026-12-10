jest.mock('../models/User');
jest.mock('../models/OTP');
jest.mock('../models/RefreshToken');
jest.mock('../services/otpService');
jest.mock('../services/emailService');
jest.mock('../services/accountEmails');
jest.mock('../utils/logger', () => ({ logAuthEvent: { loginFailure: jest.fn(), loginSuccess: jest.fn() }, error: jest.fn(), info: jest.fn() }));

process.env.JWT_SECRET = 'j'.repeat(40);
process.env.JWT_REFRESH_SECRET = 'k'.repeat(40);

const User = require('../models/User');
const otpService = require('../services/otpService');
const accountEmails = require('../services/accountEmails');
const { login } = require('../controllers/authController');

const findUserWithPassword = (user) => {
  User.findOne = jest.fn(() => ({ select: jest.fn().mockResolvedValue(user) }));
};
const makeUser = (over = {}) => ({
  _id: 'u1', email: 'a@test.com', role: 'jobseeker', firstName: 'Ada', lastName: 'Obi', isActive: true, isDeleted: false,
  comparePassword: jest.fn().mockResolvedValue(true), save: jest.fn().mockResolvedValue(), getProfileCompletion: jest.fn(() => 40), ...over,
});
// asyncHandler doesn't return the handler's promise, so wait for the response.
const callLogin = (body = { email: 'a@test.com', password: 'pw' }) => new Promise((resolve) => {
  const res = {
    statusCode: null,
    body: null,
    cookies: {},
    cookie(name, value) { this.cookies[name] = value; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; resolve(this); return this; },
  };
  login({ body, ip: '1.1.1.1', headers: {} }, res, (e) => { res.error = e; resolve(res); });
});

beforeEach(() => {
  jest.clearAllMocks();
  otpService.persistAndSendOTP = jest.fn().mockResolvedValue();
});

describe('login for suspended accounts', () => {
  test('a suspended account with the WRONG password learns nothing — same message as any bad login', async () => {
    findUserWithPassword(makeUser({ isActive: false, suspendedAt: new Date(), comparePassword: jest.fn().mockResolvedValue(false) }));
    const res = await callLogin();
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe('Invalid email or password');
    expect(res.body.message).not.toMatch(/suspend/i);
  });

  test('an unknown email gets that exact same answer (so suspended vs. missing can\'t be told apart)', async () => {
    findUserWithPassword(null);
    const res = await callLogin();
    expect(res.statusCode).toBe(401);
    expect(res.body.message).toBe('Invalid email or password');
  });

  test('a suspended account with the RIGHT password is told clearly, with a 403 and no session', async () => {
    findUserWithPassword(makeUser({ isActive: false, suspendedAt: new Date() }));
    const res = await callLogin();
    expect(res.statusCode).toBe(403);
    expect(res.body.message).toMatch(/suspended/i);
    expect(res.body.message).toMatch(/contact support/i);
    expect(res.cookies).toEqual({});
    expect(otpService.persistAndSendOTP).not.toHaveBeenCalled();
  });

  test('the suspension message does not reveal the admin\'s reason', async () => {
    findUserWithPassword(makeUser({ isActive: false, suspendedAt: new Date(), suspensionReason: 'matched scam keyword rules' }));
    const res = await callLogin();
    expect(res.body.message).not.toMatch(/keyword|scam/i);
  });

  test('a deleted account with the right password is refused', async () => {
    findUserWithPassword(makeUser({ isDeleted: true }));
    const res = await callLogin();
    expect(res.statusCode).toBe(403);
    expect(res.cookies).toEqual({});
    expect(otpService.persistAndSendOTP).not.toHaveBeenCalled();
  });

  test('a normal active account signs in straight away: a session is issued and NO code is emailed', async () => {
    findUserWithPassword(makeUser());
    const res = await callLogin();
    expect(res.statusCode).toBe(200);
    expect(res.body.data.accessToken).toEqual(expect.any(String));
    expect(res.body.data.user).toMatchObject({ email: 'a@test.com', role: 'jobseeker' });
    expect(res.body.data.requiresOtp).toBeUndefined();
    expect(Object.keys(res.cookies).sort()).toEqual(['accessToken', 'refreshToken']);
    expect(otpService.persistAndSendOTP).not.toHaveBeenCalled();
    // The owner is told about this sign-in, exactly once.
    expect(accountEmails.sendSignInAlert).toHaveBeenCalledTimes(1);
    expect(accountEmails.sendSignInAlert.mock.calls[0][0]).toMatchObject({ email: 'a@test.com' });
  });

  test('a wrong password never gets a session', async () => {
    findUserWithPassword(makeUser({ comparePassword: jest.fn().mockResolvedValue(false) }));
    const res = await callLogin();
    expect(res.statusCode).toBe(401);
    expect(res.cookies).toEqual({});
    expect(res.body.data).toBeUndefined();
    expect(accountEmails.sendSignInAlert).not.toHaveBeenCalled(); // no sign-in happened, so no alert
  });
});

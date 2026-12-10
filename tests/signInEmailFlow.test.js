// The REAL sign-up and sign-in controllers with the REAL email code. Only the database and the mail server are
// faked, so this proves the right email reaches the right person, and that mail trouble never breaks the response.

jest.mock('nodemailer');
const nodemailer = require('nodemailer');
const sentMails = [];
const mockTransport = { sendMail: jest.fn((o) => { sentMails.push(o); return Promise.resolve({ messageId: 'id' }); }) };
nodemailer.createTransport = jest.fn(() => mockTransport);

jest.mock('../models/OTP', () => ({ deleteOne: jest.fn().mockResolvedValue() }));
jest.mock('../models/RefreshToken', () => ({ create: jest.fn().mockResolvedValue() }));
jest.mock('../services/otpService', () => ({ verifyOTP: jest.fn() }));
jest.mock('../utils/logger', () => ({
  logAuthEvent: { loginFailure: jest.fn(), loginSuccess: jest.fn() },
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));
// A User that remembers what it was created with, like the real model.
jest.mock('../models/User', () => {
  const User = jest.fn(function (data) { Object.assign(this, data, { _id: 'new-user', save: jest.fn().mockResolvedValue(), $locals: {} }); });
  User.findOne = jest.fn();
  return User;
});

process.env.JWT_SECRET = 'j'.repeat(40);
process.env.JWT_REFRESH_SECRET = 'k'.repeat(40);

const User = require('../models/User');
const otpService = require('../services/otpService');
const { login, register } = require('../controllers/authController');

const call = (handler, req) => new Promise((resolve) => {
  const res = {
    statusCode: null, body: null,
    cookie() { return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; resolve(this); return this; },
  };
  handler(req, res, () => {});
});
// The email is sent in the background, so give it a moment to be handed over.
const settle = () => new Promise((r) => setTimeout(r, 20));

const CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const activeUser = (over = {}) => ({
  _id: `u-${Math.random()}`, email: 'ada@test.com', role: 'jobseeker', firstName: 'Ada', lastName: 'Obi', isActive: true, isDeleted: false,
  comparePassword: jest.fn().mockResolvedValue(true), save: jest.fn().mockResolvedValue(), getProfileCompletion: () => 40, ...over,
});
const signIn = (user, over = {}) => {
  User.findOne = jest.fn(() => ({ select: jest.fn().mockResolvedValue(user) }));
  return call(login, { body: { email: 'ada@test.com', password: 'pw' }, ip: '::ffff:197.210.5.5', headers: { 'user-agent': CHROME_WIN }, ...over });
};

beforeEach(() => { sentMails.length = 0; mockTransport.sendMail.mockClear(); mockTransport.sendMail.mockImplementation((o) => { sentMails.push(o); return Promise.resolve({ messageId: 'id' }); }); });

describe('signing in', () => {
  test('a successful sign-in emails the OWNER of the account with the device and IP', async () => {
    const res = await signIn(activeUser());
    await settle();
    expect(res.statusCode).toBe(200);
    expect(sentMails).toHaveLength(1);
    expect(sentMails[0].to).toBe('ada@test.com');
    expect(sentMails[0].subject).toMatch(/New sign-in/);
    expect(sentMails[0].html).toContain('Chrome on Windows');
    expect(sentMails[0].html).toContain('197.210.5.5');
    expect(sentMails[0].html).toContain('/auth/forgot-password');
  });

  test('a WRONG password sends no email at all (nobody is told about a failed attempt)', async () => {
    const res = await signIn(activeUser({ comparePassword: jest.fn().mockResolvedValue(false) }));
    await settle();
    expect(res.statusCode).toBe(401);
    expect(sentMails).toHaveLength(0);
  });

  test('a suspended account sends no email', async () => {
    const res = await signIn(activeUser({ isActive: false, suspendedAt: new Date() }));
    await settle();
    expect(res.statusCode).toBe(403);
    expect(sentMails).toHaveLength(0);
  });

  test('if the mail server is down, signing in STILL works', async () => {
    mockTransport.sendMail.mockImplementation(() => Promise.reject(new Error('SMTP down')));
    const res = await signIn(activeUser());
    await settle();
    expect(res.statusCode).toBe(200);
    expect(res.body.data.accessToken).toEqual(expect.any(String));
  });

  test('the response does not wait for the email', async () => {
    let release; mockTransport.sendMail.mockImplementation(() => new Promise((r) => { release = r; })); // never finishes
    const started = Date.now();
    const res = await signIn(activeUser());
    expect(res.statusCode).toBe(200);
    expect(Date.now() - started).toBeLessThan(1000);
    release({ messageId: 'late' });
  });
});

describe('creating an account', () => {
  const pending = { email: 'chidi@test.com', password: 'hashed', role: 'employer', firstName: 'Chidi', lastName: 'Eze' };
  const signUp = () => {
    User.findOne = jest.fn().mockResolvedValue(null);
    otpService.verifyOTP.mockResolvedValue({ _id: 'otp1', pendingData: pending });
    return call(register, { body: { email: 'chidi@test.com', otp: '123456' }, ip: '1.2.3.4', headers: {} });
  };

  test('a new account gets a welcome email that matches its role', async () => {
    const res = await signUp();
    await settle();
    expect(res.statusCode).toBe(201);
    expect(sentMails).toHaveLength(1);
    expect(sentMails[0].to).toBe('chidi@test.com');
    expect(sentMails[0].html).toContain('Welcome to voraq, Chidi!');
    expect(sentMails[0].html).toContain('/jobs/post');       // employer steps
  });

  test('if the mail server is down, the account is STILL created', async () => {
    mockTransport.sendMail.mockImplementation(() => Promise.reject(new Error('SMTP down')));
    const res = await signUp();
    await settle();
    expect(res.statusCode).toBe(201);
    expect(res.body.data.accessToken).toEqual(expect.any(String));
  });

  test('creating an account does not ALSO send a sign-in alert (the welcome is enough)', async () => {
    await signUp();
    await settle();
    expect(sentMails.every((m) => !/New sign-in/.test(m.subject))).toBe(true);
  });
});

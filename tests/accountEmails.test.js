// The welcome email (sign-up) and the "New sign-in" security alert (sign-in).

jest.mock('nodemailer');
const nodemailer = require('nodemailer');

const sentMails = [];
const mockTransport = { sendMail: jest.fn((opts) => { sentMails.push(opts); return Promise.resolve({ messageId: 'test-id' }); }) };
nodemailer.createTransport = jest.fn(() => mockTransport);

jest.mock('../utils/logger', () => ({ logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));

const emailService = require('../services/emailService');
const accountEmails = require('../services/accountEmails');
const { logger } = require('../utils/logger');

beforeEach(() => {
  sentMails.length = 0;
  mockTransport.sendMail.mockClear();
  mockTransport.sendMail.mockImplementation((opts) => { sentMails.push(opts); return Promise.resolve({ messageId: 'test-id' }); });
  logger.warn.mockClear();
});

describe('welcome email', () => {
  test('a job seeker is pointed at profile, résumé and jobs, and lands on their own dashboard', async () => {
    await emailService.sendWelcomeEmail('ada@test.com', 'Ada', 'jobseeker');
    const mail = sentMails[0];
    expect(mail.to).toBe('ada@test.com');
    expect(mail.subject).toBe('Welcome to voraq');
    expect(mail.html).toContain('Welcome to voraq, Ada!');
    expect(mail.html).toMatch(/résumé/);
    expect(mail.html).toContain('/jobs"');
    expect(mail.html).toContain('/dashboard"');
    expect(mail.html).not.toContain('/jobs/post');
  });

  test('an employer is pointed at posting a job, and lands on the employer dashboard', async () => {
    await emailService.sendWelcomeEmail('co@test.com', 'Chidi', 'employer');
    const mail = sentMails[0];
    expect(mail.html).toContain('/jobs/post');
    expect(mail.html).toContain('/dashboard/employer');
    expect(mail.html).not.toMatch(/Upload a résumé/);
  });

  test('still works with no role (older callers)', async () => {
    await emailService.sendWelcomeEmail('a@test.com', 'Ada');
    expect(sentMails[0].html).toContain('Welcome to voraq, Ada!');
  });

  test('a name containing HTML cannot inject markup', async () => {
    await emailService.sendWelcomeEmail('a@test.com', '<img src=x onerror=alert(1)>', 'jobseeker');
    expect(sentMails[0].html).not.toContain('<img src=x');
    expect(sentMails[0].html).toContain('&lt;img');
  });

  test('has a plain-text version that keeps its line breaks', async () => {
    await emailService.sendWelcomeEmail('a@test.com', 'Ada', 'jobseeker');
    expect(sentMails[0].text).toMatch(/Welcome to voraq, Ada!\n/);
    expect(sentMails[0].text.split('\n').length).toBeGreaterThan(5);
  });
});

describe('"New sign-in" security alert', () => {
  const details = { when: new Date('2026-12-05T14:32:00Z'), ip: '197.210.1.2', device: 'Chrome on Windows' };

  test('shows when, which device and which IP, so the owner can recognise it', async () => {
    await emailService.sendLoginAlertEmail('ada@test.com', 'Ada', details);
    const mail = sentMails[0];
    expect(mail.to).toBe('ada@test.com');
    expect(mail.subject).toMatch(/New sign-in/);
    expect(mail.html).toContain('Chrome on Windows');
    expect(mail.html).toContain('197.210.1.2');
    expect(mail.html).toMatch(/2026/);
    expect(mail.html).toMatch(/14:32 UTC/);       // the time zone is always stated
  });

  test('offers a one-click way to secure the account: the password reset page', async () => {
    await emailService.sendLoginAlertEmail('ada@test.com', 'Ada', details);
    expect(sentMails[0].html).toContain('/auth/forgot-password');
    expect(sentMails[0].html).toMatch(/This wasn't me/);
    expect(sentMails[0].text).toContain('/auth/forgot-password');
  });

  test('contains nothing secret: no password, token or code', async () => {
    await emailService.sendLoginAlertEmail('ada@test.com', 'Ada', details);
    // Check what the reader sees (the stylesheet has a CSS class called "otp-code" that is not content).
    const visible = sentMails[0].html.replace(/<style[\s\S]*?<\/style>/g, '');
    expect(visible).not.toMatch(/token|otp|bearer|password:/i);
    expect(sentMails[0].text).not.toMatch(/token|otp|bearer|password:/i);
  });

  test('hostile device or IP text cannot inject markup', async () => {
    await emailService.sendLoginAlertEmail('a@test.com', '<b>x</b>', { ...details, device: '<script>alert(1)</script>', ip: '"><svg onload=1>' });
    expect(sentMails[0].html).not.toContain('<script>alert');
    expect(sentMails[0].html).not.toContain('<svg onload');
    expect(sentMails[0].html).not.toContain('<b>x</b>');
  });

  test('copes with missing details', async () => {
    await emailService.sendLoginAlertEmail('a@test.com', undefined, {});
    expect(sentMails[0].html).toContain('unknown');
    expect(sentMails[0].html).not.toMatch(/undefined|Invalid Date/);
  });
});

describe('accountEmails (the safe sender used by sign-up and sign-in)', () => {
  const req = (ip = '::ffff:41.58.1.1', ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36') =>
    ({ ip, headers: { 'user-agent': ua } });
  let n = 0;
  const newUser = (over = {}) => ({ _id: `user-${++n}`, email: 'ada@test.com', firstName: 'Ada', role: 'jobseeker', ...over });

  test('sign-in alert reads the real IP and browser from the request', async () => {
    expect(await accountEmails.sendSignInAlert(newUser(), req())).toBe(true);
    expect(sentMails[0].html).toContain('Chrome on Windows');
    expect(sentMails[0].html).toContain('41.58.1.1');
    expect(sentMails[0].html).not.toContain('::ffff:');
  });

  test('two sign-ins within a minute send ONE alert (stops an email flood)', async () => {
    const user = newUser();
    expect(await accountEmails.sendSignInAlert(user, req())).toBe(true);
    expect(await accountEmails.sendSignInAlert(user, req())).toBe(false);
    expect(sentMails).toHaveLength(1);
  });

  test('a later sign-in, after the minute, alerts again', async () => {
    const user = newUser();
    const realNow = Date.now;
    try {
      await accountEmails.sendSignInAlert(user, req());
      Date.now = () => realNow() + accountEmails.SIGN_IN_ALERT_MIN_INTERVAL_MS + 1000;
      expect(await accountEmails.sendSignInAlert(user, req())).toBe(true);
    } finally { Date.now = realNow; }
    expect(sentMails).toHaveLength(2);
  });

  test('a different account is never held back by someone else\'s alert', async () => {
    await accountEmails.sendSignInAlert(newUser(), req());
    expect(await accountEmails.sendSignInAlert(newUser({ email: 'bola@test.com' }), req())).toBe(true);
  });

  test('a mail server failure never throws: signing in must not break', async () => {
    mockTransport.sendMail.mockImplementation(() => Promise.reject(new Error('SMTP down')));
    await expect(accountEmails.sendSignInAlert(newUser(), req())).resolves.toBe(false);
    await expect(accountEmails.sendWelcome(newUser())).resolves.toBe(false);
    expect(logger.warn).toHaveBeenCalled();
  });

  test('the log never contains the email address', async () => {
    mockTransport.sendMail.mockImplementation(() => Promise.reject(new Error('SMTP down')));
    await accountEmails.sendWelcome(newUser({ email: 'private@test.com' }));
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('private@test.com');
  });

  test('a user with no email address is skipped quietly', async () => {
    await expect(accountEmails.sendSignInAlert({ _id: 'x' }, req())).resolves.toBe(false);
    await expect(accountEmails.sendWelcome({ _id: 'x' })).resolves.toBe(false);
  });

  test('welcome passes the role through', async () => {
    expect(await accountEmails.sendWelcome(newUser({ role: 'employer' }))).toBe(true);
    expect(sentMails[0].html).toContain('/jobs/post');
  });
});

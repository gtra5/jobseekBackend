jest.mock('nodemailer');
const nodemailer = require('nodemailer');

const sentMails = [];
const mockTransport = {
  sendMail: jest.fn((opts) => {
    sentMails.push(opts);
    return Promise.resolve({ messageId: 'test-id' });
  }),
};
nodemailer.createTransport = jest.fn(() => mockTransport);

const emailService = require('../services/emailService');

beforeEach(() => {
  sentMails.length = 0;
  mockTransport.sendMail.mockClear();
});

describe('emailService branding and structure', () => {
  test('every template is branded "voraq", not the old "Jobseek" name', async () => {
    await emailService.sendWelcomeEmail('a@test.com', 'Ada');
    await emailService.sendApplicationStatusEmail('a@test.com', 'Ada', 'Engineer', 'shortlisted');
    await emailService.sendJobAlertEmail('a@test.com', 'Ada', { _id: '1', title: 'Engineer', profession: 'Software Engineering' });

    sentMails.forEach((mail) => {
      expect(mail.html).toContain('voraq');
      expect(mail.html).not.toMatch(/Jobseek/i);
    });
  });

  test('the shared layout has no malformed CSS (the old "body." bug)', async () => {
    await emailService.sendApplicationStatusEmail('a@test.com', 'Ada', 'Engineer', 'rejected');
    expect(sentMails[0].html).not.toMatch(/body\.\s*\n/);
    expect(sentMails[0].html).toMatch(/body\s*\{/);
  });
});

describe('sendApplicationStatusEmail', () => {
  const statuses = ['reviewed', 'shortlisted', 'interview', 'offered', 'hired', 'rejected'];

  test.each(statuses)('sends distinct, non-generic content for status "%s"', async (status) => {
    await emailService.sendApplicationStatusEmail('a@test.com', 'Ada', 'Backend Engineer', status);
    const mail = sentMails[0];
    expect(mail.subject.toLowerCase()).not.toContain('undefined');
    expect(mail.html).not.toMatch(/Your application status has been updated\.$/m); // old generic fallback text
    expect(mail.html).toContain('Backend Engineer');
  });

  test('"hired" gets its own congratulatory message, not the generic fallback', async () => {
    await emailService.sendApplicationStatusEmail('a@test.com', 'Ada', 'Backend Engineer', 'hired');
    expect(sentMails[0].html).toMatch(/hired|congratulations/i);
  });

  test('"rejected" is empathetic, not cold boilerplate', async () => {
    await emailService.sendApplicationStatusEmail('a@test.com', 'Ada', 'Backend Engineer', 'rejected');
    const html = sentMails[0].html;
    expect(html).toMatch(/thank you/i);
    expect(html).not.toMatch(/not successful/i); // the old blunt phrasing
  });

  test('an unrecognized status still sends something sensible instead of crashing', async () => {
    await expect(
      emailService.sendApplicationStatusEmail('a@test.com', 'Ada', 'Backend Engineer', 'some_future_status'),
    ).resolves.not.toThrow();
    expect(sentMails[0].html).toContain('some_future_status');
  });

  test('a malicious job title cannot inject markup into the email', async () => {
    await emailService.sendApplicationStatusEmail('a@test.com', 'Ada', '<img src=x onerror=alert(1)>', 'reviewed');
    expect(sentMails[0].html).not.toContain('<img src=x onerror=alert(1)>');
    expect(sentMails[0].html).toContain('&lt;img');
  });
});

describe('sendNewApplicationEmail', () => {
  test('addresses the employer, not the applicant, and names the applicant', async () => {
    await emailService.sendNewApplicationEmail('employer@test.com', 'Priya', 'Backend Engineer', 'Ada Lovelace');
    const mail = sentMails[0];
    expect(mail.to).toBe('employer@test.com');
    expect(mail.html).toContain('Priya');
    expect(mail.html).toContain('Ada Lovelace');
    expect(mail.html).not.toContain('new_application');
  });
});

describe('sendJobAlertEmail', () => {
  test('formats a min-max salary range', async () => {
    await emailService.sendJobAlertEmail('a@test.com', 'Ada', {
      _id: '1', title: 'Engineer', profession: 'Software Engineering',
      salary: { min: 80000, max: 100000, currency: 'USD' },
    });
    expect(sentMails[0].html).toContain('USD 80,000 – 100,000');
  });

  test('formats a min-only salary as "X+"', async () => {
    await emailService.sendJobAlertEmail('a@test.com', 'Ada', {
      _id: '1', title: 'Engineer', profession: 'Software Engineering',
      salary: { min: 60000, currency: 'USD' },
    });
    expect(sentMails[0].html).toContain('USD 60,000+');
  });

  test('omits the salary row entirely when no salary is given', async () => {
    await emailService.sendJobAlertEmail('a@test.com', 'Ada', { _id: '1', title: 'Engineer', profession: 'Design' });
    expect(sentMails[0].html).not.toContain('label">Salary');
  });

  test('includes the job link', async () => {
    await emailService.sendJobAlertEmail('a@test.com', 'Ada', { _id: 'abc123', title: 'Engineer', profession: 'Design' });
    expect(sentMails[0].html).toContain('/jobs/abc123');
  });
});

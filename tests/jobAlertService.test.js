jest.mock('../models/User');
jest.mock('../models/Notification');
jest.mock('../services/emailService');

const User = require('../models/User');
const Notification = require('../models/Notification');
const emailService = require('../services/emailService');
const { notifyMatchingJobSeekers } = require('../services/jobAlertService');

const mockUserFind = (users) => {
  User.find = jest.fn(() => ({
    select: jest.fn().mockReturnThis(),
    limit: jest.fn().mockResolvedValue(users),
  }));
};

const makeUser = (overrides = {}) => ({
  _id: `user-${Math.random().toString(36).slice(2)}`,
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@test.com',
  notificationSettings: { push: { jobAlerts: true }, email: { jobAlerts: true } },
  ...overrides,
});

const job = { _id: 'job1', title: 'Backend Engineer', profession: 'Software Engineering', companyName: 'Acme' };

beforeEach(() => {
  jest.clearAllMocks();
  Notification.insertMany = jest.fn().mockResolvedValue([]);
  emailService.sendJobAlertEmail = jest.fn().mockResolvedValue();
});

describe('notifyMatchingJobSeekers', () => {
  test('does nothing (no crash, no calls) when no one matches', async () => {
    mockUserFind([]);
    const result = await notifyMatchingJobSeekers(job);
    expect(result).toEqual({ notified: 0, emailed: 0, emailFailures: 0 });
    expect(Notification.insertMany).not.toHaveBeenCalled();
    expect(emailService.sendJobAlertEmail).not.toHaveBeenCalled();
  });

  test('queries only active jobseekers matching the job\'s profession', async () => {
    mockUserFind([makeUser()]);
    await notifyMatchingJobSeekers(job);
    expect(User.find).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'jobseeker', isActive: true, isDeleted: false, professions: job.profession }),
    );
  });

  test('notifies in-app and emails a matching user by default', async () => {
    mockUserFind([makeUser({ _id: 'u1', email: 'ada@test.com' })]);
    const result = await notifyMatchingJobSeekers(job);
    expect(Notification.insertMany).toHaveBeenCalledTimes(1);
    expect(Notification.insertMany.mock.calls[0][0]).toHaveLength(1);
    expect(Notification.insertMany.mock.calls[0][0][0]).toMatchObject({ recipient: 'u1', type: 'job_alert' });
    expect(emailService.sendJobAlertEmail).toHaveBeenCalledWith('ada@test.com', 'Ada Lovelace', job);
    expect(result).toEqual({ notified: 1, emailed: 1, emailFailures: 0 });
  });

  test('skips the in-app notification for a user who disabled push job alerts', async () => {
    mockUserFind([makeUser({ notificationSettings: { push: { jobAlerts: false }, email: { jobAlerts: true } } })]);
    await notifyMatchingJobSeekers(job);
    expect(Notification.insertMany).not.toHaveBeenCalled();
    expect(emailService.sendJobAlertEmail).toHaveBeenCalledTimes(1);
  });

  test('skips the email for a user who disabled email job alerts', async () => {
    mockUserFind([makeUser({ notificationSettings: { push: { jobAlerts: true }, email: { jobAlerts: false } } })]);
    await notifyMatchingJobSeekers(job);
    expect(Notification.insertMany).toHaveBeenCalledTimes(1);
    expect(emailService.sendJobAlertEmail).not.toHaveBeenCalled();
  });

  test('one failed email does not stop the others from sending', async () => {
    const users = [makeUser({ _id: 'u1', email: 'a@test.com' }), makeUser({ _id: 'u2', email: 'b@test.com' })];
    mockUserFind(users);
    emailService.sendJobAlertEmail = jest.fn()
      .mockRejectedValueOnce(new Error('SMTP down'))
      .mockResolvedValueOnce();

    const result = await notifyMatchingJobSeekers(job);
    expect(emailService.sendJobAlertEmail).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ notified: 2, emailed: 1, emailFailures: 1 });
  });

  test('never throws even if the User query itself fails', async () => {
    User.find = jest.fn(() => { throw new Error('DB down'); });
    await expect(notifyMatchingJobSeekers(job)).resolves.toEqual({ notified: 0, emailed: 0, emailFailures: 0 });
  });
});

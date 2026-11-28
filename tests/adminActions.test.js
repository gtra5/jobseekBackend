process.env.MESSAGE_ENCRYPTION_KEY =
  process.env.MESSAGE_ENCRYPTION_KEY || require('crypto').randomBytes(32).toString('hex');

jest.mock('../models/User');
jest.mock('../models/Report');
jest.mock('../models/Job');
jest.mock('../models/Application');
jest.mock('../models/Message');
jest.mock('../models/Conversation');
jest.mock('../models/RefreshToken');
jest.mock('../services/auditService');
jest.mock('../utils/fraudSignals');

const User = require('../models/User');
const Report = require('../models/Report');
const Job = require('../models/Job');
const Message = require('../models/Message');
const Conversation = require('../models/Conversation');
const RefreshToken = require('../models/RefreshToken');
const auditService = require('../services/auditService');
const { computeRiskSignals } = require('../utils/fraudSignals');
const { encryptMessage } = require('../utils/messageEncryption');
const admin = require('../controllers/adminController');

// A Mongoose query stand-in: every chained method returns itself, and
// awaiting it yields `result`.
const chain = (result) => {
  const c = { then: (ok, fail) => Promise.resolve(result).then(ok, fail) };
  ['select', 'sort', 'limit', 'skip', 'populate'].forEach((m) => { c[m] = jest.fn(() => c); });
  return c;
};

// The project's asyncHandler doesn't hand back the handler's promise, so
// we can't just `await handler(...)` — wait for the response (or an error
// passed to next) instead.
const run = (handler, { params = {}, body = {}, query = {}, userId = 'admin1', io } = {}) => new Promise((resolve) => {
  const res = {
    statusCode: null,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; resolve(this); return this; },
  };
  const req = { params, body, query, userId, ip: '9.9.9.9', headers: { 'user-agent': 'jest' }, app: { get: () => io } };
  handler(req, res, (err) => { res.error = err; resolve(res); });
});

const makeUser = (over = {}) => ({
  _id: 'u1', role: 'employer', isActive: true, isDeleted: false, save: jest.fn().mockResolvedValue(), ...over,
});
const makeIo = () => {
  const disconnectSockets = jest.fn();
  const inRoom = jest.fn(() => ({ disconnectSockets }));
  return { io: { in: inRoom }, inRoom, disconnectSockets };
};

beforeEach(() => {
  jest.clearAllMocks();
  auditService.record = jest.fn().mockResolvedValue(null);
  RefreshToken.updateMany = jest.fn().mockResolvedValue({ modifiedCount: 2 });
  Job.updateMany = jest.fn().mockResolvedValue({ modifiedCount: 3 });
});

describe('suspendUser — takes effect everywhere, right away', () => {
  test('an employer: account locked, saved logins revoked, job posts closed, live chat dropped, action logged', async () => {
    const user = makeUser();
    User.findById = jest.fn().mockResolvedValue(user);
    const { io, inRoom, disconnectSockets } = makeIo();

    const res = await run(admin.suspendUser, { params: { userId: 'u1' }, body: { reason: '  Asked applicants for fees  ' }, io });

    expect(res.statusCode).toBe(200);
    expect(user.isActive).toBe(false);
    expect(user.suspensionReason).toBe('Asked applicants for fees');
    expect(user.suspendedBy).toBe('admin1');
    expect(user.save).toHaveBeenCalled();

    expect(RefreshToken.updateMany).toHaveBeenCalledWith({ userId: 'u1', revoked: false }, expect.objectContaining({ revoked: true }));
    expect(Job.updateMany).toHaveBeenCalledWith(
      { employer: 'u1', isActive: true, isDeleted: false },
      { isActive: false, closedBySuspension: true },
    );
    expect(inRoom).toHaveBeenCalledWith('user:u1');
    expect(disconnectSockets).toHaveBeenCalledWith(true);

    expect(res.body.data.closedJobs).toBe(3);
    expect(res.body.data.warnings).toEqual([]);
    expect(auditService.record).toHaveBeenCalledWith(expect.objectContaining({
      actor: 'admin1', actorType: 'admin', action: 'user_suspended', resource: 'User:u1', reason: 'Asked applicants for fees',
    }));
  });

  test('a job seeker: no job posts are touched', async () => {
    User.findById = jest.fn().mockResolvedValue(makeUser({ role: 'jobseeker' }));
    const res = await run(admin.suspendUser, { params: { userId: 'u1' }, body: { reason: 'harassment' }, io: makeIo().io });
    expect(res.statusCode).toBe(200);
    expect(Job.updateMany).not.toHaveBeenCalled();
    expect(res.body.data.closedJobs).toBe(0);
  });

  test('an admin cannot suspend themselves or another admin', async () => {
    const self = await run(admin.suspendUser, { params: { userId: 'admin1' }, body: { reason: 'x' } });
    expect(self.statusCode).toBe(400);

    User.findById = jest.fn().mockResolvedValue(makeUser({ role: 'admin' }));
    const other = await run(admin.suspendUser, { params: { userId: 'u1' }, body: { reason: 'x' } });
    expect(other.statusCode).toBe(403);
    expect(RefreshToken.updateMany).not.toHaveBeenCalled();
  });

  test('if closing the job posts fails, the suspension still stands and the admin is warned', async () => {
    const user = makeUser();
    User.findById = jest.fn().mockResolvedValue(user);
    Job.updateMany = jest.fn().mockRejectedValue(new Error('db hiccup'));

    const res = await run(admin.suspendUser, { params: { userId: 'u1' }, body: { reason: 'scam' }, io: makeIo().io });

    expect(res.statusCode).toBe(200);
    expect(user.isActive).toBe(false);
    expect(res.body.data.warnings.join(' ')).toMatch(/job posts/i);
  });

  test('works with no live chat server attached (e.g. a script or test)', async () => {
    User.findById = jest.fn().mockResolvedValue(makeUser());
    const res = await run(admin.suspendUser, { params: { userId: 'u1' }, body: { reason: 'scam' }, io: undefined });
    expect(res.statusCode).toBe(200);
  });

  test('an unknown user is a 404 and nothing is changed', async () => {
    User.findById = jest.fn().mockResolvedValue(null);
    const res = await run(admin.suspendUser, { params: { userId: 'nope' }, body: { reason: 'x' } });
    expect(res.statusCode).toBe(404);
    expect(Job.updateMany).not.toHaveBeenCalled();
  });
});

describe('reactivateUser', () => {
  test('reopens only the posts the suspension closed, and logs it', async () => {
    const user = makeUser({ isActive: false });
    User.findById = jest.fn().mockResolvedValue(user);

    const res = await run(admin.reactivateUser, { params: { userId: 'u1' } });

    expect(user.isActive).toBe(true);
    expect(Job.updateMany).toHaveBeenCalledWith(
      { employer: 'u1', closedBySuspension: true, isDeleted: false },
      { isActive: true, closedBySuspension: false },
    );
    expect(res.body.data.reopenedJobs).toBe(3);
    expect(auditService.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'user_reactivated', resource: 'User:u1' }));
  });
});

describe('getReportConversation — read exactly what was reported', () => {
  const report = { relatedConversation: 'conv1' };
  const conv = {
    _id: 'conv1',
    job: { _id: 'j1', title: 'Welder' },
    participants: [
      { _id: 'a', firstName: 'Ada', lastName: 'L', role: 'jobseeker' },
      { _id: 'b', firstName: 'Bob', lastName: 'B', role: 'employer' },
    ],
  };
  const msg = (id, who, text, minute) => ({
    _id: id,
    sender: { _id: who, firstName: who === 'a' ? 'Ada' : 'Bob', lastName: '', role: who === 'a' ? 'jobseeker' : 'employer' },
    content: encryptMessage(text),
    createdAt: new Date(2026, 0, 1, 10, minute),
  });

  test('returns both sides, decrypted, oldest first — and logs the access', async () => {
    Report.findById = jest.fn().mockResolvedValue(report);
    Conversation.findById = jest.fn(() => chain(conv));
    // The database returns newest first; the endpoint must flip it.
    Message.find = jest.fn(() => chain([msg('m3', 'b', 'Send the fee to this account', 3), msg('m2', 'a', 'Is there a fee?', 2), msg('m1', 'b', 'You got the job!', 1)]));

    const res = await run(admin.getReportConversation, { params: { reportId: 'r1' } });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.messages.map((m) => m.content)).toEqual(['You got the job!', 'Is there a fee?', 'Send the fee to this account']);
    expect(res.body.data.messages[0].sender).toMatchObject({ name: 'Bob', role: 'employer' });
    expect(res.body.data.conversation.participants).toHaveLength(2);
    expect(res.body.data.conversation.job.title).toBe('Welder');
    expect(res.body.data.truncated).toBe(false);
    expect(auditService.record).toHaveBeenCalledWith(expect.objectContaining({
      actor: 'admin1', action: 'admin_viewed_conversation', resource: 'Conversation:conv1',
    }));
  });

  test('says so when older messages were cut off', async () => {
    Report.findById = jest.fn().mockResolvedValue(report);
    Conversation.findById = jest.fn(() => chain(conv));
    Message.find = jest.fn(() => chain(Array.from({ length: 301 }, (_, i) => msg(`m${i}`, 'a', `hi ${i}`, 0))));
    const res = await run(admin.getReportConversation, { params: { reportId: 'r1' } });
    expect(res.body.data.messages).toHaveLength(300);
    expect(res.body.data.truncated).toBe(true);
  });

  test('a report with no conversation attached is a clear 404, and nothing is read', async () => {
    Report.findById = jest.fn().mockResolvedValue({ relatedConversation: null });
    const res = await run(admin.getReportConversation, { params: { reportId: 'r1' } });
    expect(res.statusCode).toBe(404);
    expect(res.body.message).toMatch(/did not attach a conversation/i);
    expect(Message.find).not.toHaveBeenCalled();
    expect(auditService.record).not.toHaveBeenCalled();
  });

  test('an unknown report is a 404', async () => {
    Report.findById = jest.fn().mockResolvedValue(null);
    const res = await run(admin.getReportConversation, { params: { reportId: 'nope' } });
    expect(res.statusCode).toBe(404);
  });
});

describe('getUsers search', () => {
  const setup = () => {
    User.find = jest.fn(() => chain([]));
    User.countDocuments = jest.fn().mockResolvedValue(0);
    Report.aggregate = jest.fn().mockResolvedValue([]);
  };

  test('searches the real company-name field (company.name, not profile.company.name)', async () => {
    setup();
    await run(admin.getUsers, { query: { search: 'acme' } });
    const filter = User.find.mock.calls[0][0];
    const paths = filter.$or.map((c) => Object.keys(c)[0]);
    expect(paths).toContain('company.name');
    expect(paths).not.toContain('profile.company.name');
  });

  test.each(['(unclosed', 'c++', 'a|b', '[bracket', '.*'])('treats %j as plain text and does not crash', async (text) => {
    setup();
    const res = await run(admin.getUsers, { query: { search: text } });
    expect(res.statusCode).toBe(200);
    const re = User.find.mock.calls[0][0].$or[0].firstName;
    expect(re.test(text)).toBe(true); // matches the literal text
    expect(re.test('zzz')).toBe(false); // ".*" must not mean "match everything"
  });

  test('a non-text search value (e.g. ?search[]=x) is ignored instead of crashing', async () => {
    setup();
    const res = await run(admin.getUsers, { query: { search: ['x'] } });
    expect(res.statusCode).toBe(200);
    expect(User.find.mock.calls[0][0].$or).toBeUndefined();
  });
});

describe('audit trail for other admin actions', () => {
  test('changing a report\'s status records the before and after', async () => {
    const report = { status: 'open', adminNotes: '', save: jest.fn().mockResolvedValue() };
    Report.findById = jest.fn().mockResolvedValue(report);
    await run(admin.updateReportStatus, { params: { reportId: 'r1' }, body: { status: 'resolved', adminNotes: 'confirmed scam' } });
    expect(auditService.record).toHaveBeenCalledWith(expect.objectContaining({
      action: 'report_status_changed', resource: 'Report:r1', metadata: { from: 'open', to: 'resolved' },
    }));
    expect(report.resolvedBy).toBe('admin1');
  });

  test('opening an account\'s investigation page is recorded', async () => {
    User.findById = jest.fn(() => chain({ _id: 'u1', role: 'jobseeker', isDeleted: false, createdAt: new Date() }));
    Report.find = jest.fn(() => chain([]));
    computeRiskSignals.mockResolvedValue({ flags: [], messagesScanned: 0, accountAgeDays: 1 });
    Message.find = jest.fn(() => chain([]));
    require('../models/Application').aggregate = jest.fn().mockResolvedValue([]);

    const res = await run(admin.investigateUser, { params: { userId: 'u1' } });
    expect(res.statusCode).toBe(200);
    expect(auditService.record).toHaveBeenCalledWith(expect.objectContaining({
      actor: 'admin1', actorType: 'admin', action: 'admin_investigated_user', resource: 'User:u1',
    }));
  });
});

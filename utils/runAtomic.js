/**
 * Runs `work(session)` inside a MongoDB transaction so several writes succeed
 * or fail together. On a standalone dev database (no replica set) it runs
 * `work(null)` un-wrapped, which is fine for development — production (Atlas)
 * always supports transactions.
 */
const mongoose = require('mongoose');

const noTransactionSupport = (err) =>
  err?.code === 20 || /replica set|Transaction numbers are only allowed/i.test(err?.message || '');

const runAtomic = async (work) => {
  let session;
  try {
    session = await mongoose.startSession();
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (err) {
    if (noTransactionSupport(err)) {
      if (process.env.NODE_ENV === 'production') {
        console.error('[billing] MongoDB transactions unavailable in production — use a replica set.');
      }
      return work(null);
    }
    throw err;
  } finally {
    if (session) session.endSession();
  }
};

module.exports = runAtomic;

jest.mock('axios');

// Both axios and the service must be re-required together AFTER
// resetModules() in beforeEach — otherwise the `axios` reference captured
// at file-load time goes stale relative to the fresh mock instance the
// freshly-required jobSourcingService actually calls internally.
let axios;
let jobSourcingService;
beforeEach(() => {
  jest.resetModules();
  axios = require('axios');
  jobSourcingService = require('../services/jobSourcingService');
});

describe('aggregateJobs concurrency protection', () => {
  test('dedupes simultaneous identical searches into ONE upstream round', async () => {
    axios.get.mockResolvedValue({ data: { data: [] } }); // arbeitnow-shaped empty response

    const params = { keywords: 'engineer', days: 30 };
    const calls = Array.from({ length: 20 }, () =>
      jobSourcingService.aggregateJobs(params, ['arbeitnow']),
    );
    await Promise.all(calls);

    // 20 concurrent identical requests should still only hit the upstream
    // API once — everything else should have shared the in-flight promise.
    expect(axios.get).toHaveBeenCalledTimes(1);
  });

  test('caps calls to a source once its per-minute ceiling is hit', async () => {
    process.env.ARBEITNOW_RATE_LIMIT_PER_MIN = '3';
    jest.resetModules();
    axios = require('axios');
    jobSourcingService = require('../services/jobSourcingService');
    axios.get.mockResolvedValue({ data: { data: [] } });

    // 5 DIFFERENT (so non-cached, non-deduped) searches against a source
    // limited to 3 calls/min.
    for (let i = 0; i < 5; i++) {
      await jobSourcingService.aggregateJobs({ keywords: `role-${i}` }, ['arbeitnow']);
    }

    expect(axios.get).toHaveBeenCalledTimes(3);
    delete process.env.ARBEITNOW_RATE_LIMIT_PER_MIN;
  });
});

describe('aggregateJobs stale-while-revalidate (latency)', () => {
  test('once a search has a stale copy, a later caller is served instantly — even while a slow background refresh is still running', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    axios = require('axios');
    jobSourcingService = require('../services/jobSourcingService');

    // 1. Prime both caches with one real, matching result. No keywords, so
    // nothing gets keyword-filtered out inside fetchArbeitnowJobs.
    axios.get.mockResolvedValueOnce({
      data: { data: [{ title: 'Real Job', company_name: 'Acme', created_at: new Date().toISOString() }] },
    });
    const params = { keywords: '' };
    const first = await jobSourcingService.aggregateJobs(params, ['arbeitnow']);
    expect(first.arbeitnow.length).toBe(1);
    axios.get.mockClear(); // only count calls from the stale-serve phase below

    // 2. Expire ONLY the 5-minute fresh cache, not the 24h stale cache.
    jest.advanceTimersByTime(6 * 60 * 1000);

    // 3. The next background refresh will hang forever (deliberately, so
    // this test can prove the caller never waits on it).
    axios.get.mockImplementation(() => new Promise(() => {}));

    // 4. Two callers ask for the same now-stale-but-not-fresh search back
    // to back, with no await between them, so they overlap.
    const a = jobSourcingService.aggregateJobs(params, ['arbeitnow']);
    const b = jobSourcingService.aggregateJobs(params, ['arbeitnow']);
    const [resultA, resultB] = await Promise.all([a, b]);

    // Both returned instantly with the stale data, not stuck on the
    // never-resolving background fetch...
    expect(resultA.arbeitnow[0].title).toBe('Real Job');
    expect(resultB.arbeitnow[0].title).toBe('Real Job');
    // ...and that background refresh was only started ONCE, shared by
    // both callers, not once each.
    expect(axios.get).toHaveBeenCalledTimes(1);

    jest.useRealTimers();
  });
});

/**
 * Job Alert Service
 * Notifies job seekers — in-app notification AND email — when a new job
 * matching one of their followed professions (User.professions) is
 * posted on voraq.
 *
 * Scope note: this only fires for jobs created internally on voraq (see
 * controllers/jobController.js's createJob). It deliberately does NOT
 * cover externally-sourced listings (Adzuna/Remotive/Arbeitnow/RemoteOK —
 * see jobSourcingService.js). Those are re-fetched on a cache cycle, and
 * the same listing can reappear across fetches with no reliable "this is
 * genuinely new" signal without tracking every external job id ever seen
 * — a reasonable future addition, but out of scope here, since getting it
 * wrong means re-alerting users about jobs that have existed for weeks.
 */

const User = require('../models/User');
const Notification = require('../models/Notification');
const emailService = require('./emailService');

// Safety valve, not a limit on legitimate reach: caps how many recipients
// one job posting processes in a single run, so a platform that grows far
// beyond its current scale can't have one posting silently try to email
// thousands of people synchronously. If you outgrow this, the real fix is
// moving this onto the (currently unwired) queue in services/queueService.js
// rather than raising the number indefinitely.
const MAX_RECIPIENTS_PER_RUN = 500;

/**
 * @param {import('mongoose').Document} job - a saved Job document
 * @returns {Promise<{notified: number, emailed: number, emailFailures: number}>}
 */
const notifyMatchingJobSeekers = async (job) => {
  const result = { notified: 0, emailed: 0, emailFailures: 0 };
  try {
    const matches = await User.find({
      role: 'jobseeker',
      isActive: true,
      isDeleted: false,
      professions: job.profession,
    })
      .select('firstName lastName email notificationSettings company')
      .limit(MAX_RECIPIENTS_PER_RUN);

    if (matches.length === 0) return result;

    const title = 'New job matching your interests';
    const message = `${job.title} — a new ${job.profession} role was just posted.`;
    const actionUrl = `/jobs/${job._id}`;

    // In-app: one bulk insert rather than N sequential creates. Each
    // document still needs its own `recipient`, so this can't be a
    // single shared object — but it's one round trip to the database
    // either way.
    const inAppRecipients = matches.filter((u) => u.notificationSettings?.push?.jobAlerts !== false);
    if (inAppRecipients.length > 0) {
      try {
        await Notification.insertMany(
          inAppRecipients.map((u) => ({
            recipient: u._id,
            type: 'job_alert',
            title,
            message,
            relatedEntity: { type: 'job', id: job._id },
            actionUrl,
          })),
          { ordered: false }, // one bad doc shouldn't stop the rest from being inserted
        );
        result.notified = inAppRecipients.length;
      } catch (err) {
        console.error('Job alert: bulk notification insert failed:', err.message);
      }
    }

    // Email: respects the same per-user preference. Sent in parallel,
    // but one bad address or SMTP hiccup must never stop the rest.
    const emailRecipients = matches.filter((u) => u.notificationSettings?.email?.jobAlerts !== false && u.email);
    if (emailRecipients.length > 0) {
      const settled = await Promise.allSettled(
        emailRecipients.map((u) =>
          emailService.sendJobAlertEmail(u.email, `${u.firstName || ''} ${u.lastName || ''}`.trim(), job),
        ),
      );
      result.emailed = settled.filter((r) => r.status === 'fulfilled').length;
      result.emailFailures = settled.filter((r) => r.status === 'rejected').length;
      if (result.emailFailures > 0) {
        console.error(`Job alert: ${result.emailFailures}/${emailRecipients.length} alert emails failed to send`);
      }
    }

    return result;
  } catch (err) {
    console.error('Job alert: failed to notify matching job seekers:', err.message);
    return result;
  }
};

module.exports = { notifyMatchingJobSeekers, MAX_RECIPIENTS_PER_RUN };

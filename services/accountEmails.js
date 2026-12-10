/**
 * The emails tied to an account's life: the welcome email (sign-up) and the security alert (sign-in).
 *
 * Rules every function here follows:
 *  - It NEVER throws and never makes the caller wait. A mail server that is down, slow, or not set up
 *    must not stop anyone from creating an account or signing in. Failures are logged, nothing more.
 *  - Callers do not need `await`: `accountEmails.sendWelcome(user)` is enough.
 */
const emailService = require('./emailService');
const { describeDevice, cleanIp } = require('../utils/userAgent');
const { logger } = require('../utils/logger');

// If the same account signs in again within this time, no second alert is sent (the first one is still in
// the owner's inbox). It stops someone with the password from flooding the owner with emails.
const SIGN_IN_ALERT_MIN_INTERVAL_MS = 60 * 1000;
const lastSignInAlert = new Map(); // userId -> time of the last alert

const remember = (userId, now) => {
  lastSignInAlert.set(userId, now);
  if (lastSignInAlert.size > 10000) {
    for (const [id, time] of lastSignInAlert) {
      if (now - time > SIGN_IN_ALERT_MIN_INTERVAL_MS) lastSignInAlert.delete(id);
    }
  }
};

/** Welcome email for a brand-new account. @returns {Promise<boolean>} true if it was handed to the mail server */
const sendWelcome = async (user) => {
  try {
    if (!user?.email) return false;
    await emailService.sendWelcomeEmail(user.email, user.firstName, user.role);
    return true;
  } catch (error) {
    logger.warn('[email] Could not send the welcome email', { userId: String(user?._id), message: error.message });
    return false;
  }
};

/**
 * "New sign-in to your account" alert. Call it only AFTER the password was verified and the session started.
 * @param {object} user - the signed-in user
 * @param {object} req - the sign-in request (for the IP address and browser)
 * @returns {Promise<boolean>} true if an alert was handed to the mail server
 */
const sendSignInAlert = async (user, req) => {
  try {
    if (!user?.email) return false;

    const key = String(user._id);
    const now = Date.now();
    if (now - (lastSignInAlert.get(key) || 0) < SIGN_IN_ALERT_MIN_INTERVAL_MS) return false;
    remember(key, now);

    await emailService.sendLoginAlertEmail(user.email, user.firstName, {
      when: new Date(now),
      ip: cleanIp(req?.ip),
      device: describeDevice(req?.headers?.['user-agent']),
    });
    return true;
  } catch (error) {
    logger.warn('[email] Could not send the sign-in alert', { userId: String(user?._id), message: error.message });
    return false;
  }
};

module.exports = { sendWelcome, sendSignInAlert, SIGN_IN_ALERT_MIN_INTERVAL_MS };

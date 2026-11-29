/**
 * Checks the environment when the server STARTS, so a missing setting stops the deploy
 * with a clear message instead of failing later in the middle of a user's action
 * (a chat message, a payment, an upload...).
 *
 *  - REQUIRED  -> the server refuses to start (production only; development stays relaxed).
 *  - RECOMMENDED -> the server starts, but logs a loud warning naming what will not work.
 */
const PLACEHOLDER = /replace_with|your_|changeme|change_me|example/i;

const isProd = () => process.env.NODE_ENV === "production";

const collect = (env = process.env) => {
  const errors = [];
  const warnings = [];
  const missing = (k) => !env[k] || !String(env[k]).trim();

  // Always required (also checked again by config/db.js).
  ["MONGODB_URI", "JWT_SECRET", "JWT_REFRESH_SECRET"].forEach((k) => {
    if (missing(k)) errors.push(`${k} is not set`);
  });

  // Secrets must be real, and the two must differ, otherwise a refresh token could pass as an access token.
  ["JWT_SECRET", "JWT_REFRESH_SECRET"].forEach((k) => {
    if (
      !missing(k) &&
      (String(env[k]).length < 32 || PLACEHOLDER.test(env[k]))
    ) {
      errors.push(
        `${k} is too short or still a placeholder (use 32+ random characters)`,
      );
    }
  });
  if (!missing("JWT_SECRET") && env.JWT_SECRET === env.JWT_REFRESH_SECRET) {
    errors.push("JWT_SECRET and JWT_REFRESH_SECRET must be different values");
  }

  // Chat messages are encrypted; without a valid key EVERY message fails to send.
  if (!/^[0-9a-fA-F]{64}$/.test(env.MESSAGE_ENCRYPTION_KEY || "")) {
    errors.push(
      "MESSAGE_ENCRYPTION_KEY must be a 64-character hex string (chat messages cannot be sent without it)",
    );
  }

  // Without it the browser blocks every request from the website (CORS).
  if (missing("FRONTEND_URL"))
    errors.push(
      "FRONTEND_URL is not set (the browser will block every request from your website)",
    );

  // File storage.
  ["R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME"].forEach(
    (k) => {
      if (missing(k))
        errors.push(
          `${k} is not set (avatar, logo and résumé uploads will fail)`,
        );
    },
  );
  if (missing("R2_ACCOUNT_ID") && missing("R2_ENDPOINT"))
    errors.push("R2_ACCOUNT_ID (or R2_ENDPOINT) is not set");
  if (missing("API_PUBLIC_URL"))
    errors.push(
      "API_PUBLIC_URL is not set (saved avatar/logo links would point at the wrong address)",
    );

  // Email: signing in needs an emailed code.
  if (missing("EMAIL_USER") || missing("EMAIL_PASS")) {
    warnings.push(
      "EMAIL_USER / EMAIL_PASS are not set: sign-up and login codes will not be delivered, so nobody can get in",
    );
  }

  // Payments: only needed if the paid plans are switched on.
  if (missing("PAYSTACK_SECRET_KEY"))
    warnings.push("PAYSTACK_SECRET_KEY is not set: Naira payments will fail");
  if (missing("STRIPE_SECRET_KEY") || missing("STRIPE_WEBHOOK_SECRET"))
    warnings.push(
      "STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET are not set: card payments will fail",
    );

  return { errors, warnings };
};

/**
 * @returns {{errors: string[], warnings: string[]}}
 * Production: throws on any error. Development: the same problems come back as warnings.
 */
const validateEnv = (env = process.env) => {
  const { errors, warnings } = collect(env);
  if (errors.length && isProd()) {
    throw new Error(
      `Server cannot start. Fix these environment settings:\n  - ${errors.join("\n  - ")}`,
    );
  }
  return { errors: [], warnings: [...(isProd() ? [] : errors), ...warnings] };
};

module.exports = { validateEnv, collect };

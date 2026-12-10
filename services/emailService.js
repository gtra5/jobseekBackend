/**
 * Email Service
 * Every transactional email voraq sends — welcome, job-match alerts, and
 * application status updates — shares one branded layout (wrapEmail)
 * below, so a user's inbox looks like it's all coming from the same
 * product instead of each template inventing its own colors and copy.
 *
 * Note: OTP emails are NOT sent from here in production — the live path
 * is services/otpService.js's own sendOTP method (it has its own
 * transporter and template). sendOTPEmail below exists for the queue
 * path in services/queueService.js, which is currently not wired up to
 * the server. Both templates are kept on-brand regardless.
 */

const nodemailer = require('nodemailer');

const BRAND_NAME = 'voraq';
const BRAND_COLOR = '#8332c4'; // matches --brand in the frontend's src/index.css
const NAVY = '#12203b'; // matches --navy, used for the header band
const { primaryFrontendUrl } = require('../config/origins');
const FRONTEND_URL = primaryFrontendUrl();

/**
 * Create email transporter
 */
const createTransporter = () => {
  return nodemailer.createTransport({
    host: process.env.EMAIL_HOST || 'smtp.gmail.com',
    port: process.env.EMAIL_PORT || 587,
    secure: process.env.EMAIL_SECURE === 'true',
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
    // Give up quickly if the mail server doesn't answer, instead of waiting minutes (nodemailer's default).
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });
};

// Strips newlines from anything that ends up in an email header (subject,
// etc.) so user-supplied text (a job title, a name) can't inject extra
// SMTP headers.
const sanitizeHeader = (str) => {
  if (typeof str !== 'string') return str;
  return str.replace(/[\r\n]/g, ' ').trim();
};

// Escapes text that gets interpolated into the HTML body itself (as
// opposed to a header) — job titles, names, etc. are user-supplied and
// must not be able to inject markup into an email we send on a user's
// behalf.
const escapeHtml = (str) => {
  if (typeof str !== 'string') return str;
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

/**
 * Send email
 * @param {Object} options - Email options
 * @returns {Promise} Email send result
 */
const sendEmail = async (options) => {
  try {
    const transporter = createTransporter();

    const mailOptions = {
      from: process.env.EMAIL_FROM || `"${BRAND_NAME}" <${process.env.EMAIL_USER}>`,
      to: options.to,
      subject: sanitizeHeader(options.subject),
      html: options.html,
      text: typeof options.text === 'string' ? options.text : undefined, // a body, so line breaks stay
    };

    const info = await transporter.sendMail(mailOptions);
    console.log('Email sent:', info.messageId);
    return info;
  } catch (error) {
    console.error('Error sending email:', error.message);
    throw error;
  }
};

/**
 * Shared HTML shell every email below is built on. Keeping this in one
 * place means a brand tweak (color, footer wording) happens once instead
 * of being copy-pasted (and drifting) across every template — which is
 * exactly how the previous version of this file ended up with a broken
 * <style> block in one template and a different brand name ("Jobseek")
 * than the rest of the product ("voraq").
 * @param {Object} params
 * @param {string} params.title - <title> and fallback heading context
 * @param {string} [params.preheader] - hidden preview text in inbox lists
 * @param {string} params.bodyHtml - inner content, already trusted/escaped HTML
 */
const wrapEmail = ({ title, preheader = '', bodyHtml }) => `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapeHtml(title)}</title>
    <style>
      body {
        margin: 0;
        padding: 0;
        background-color: #f4f2f8;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
        color: #1f1430;
      }
      .wrapper { width: 100%; padding: 32px 16px; }
      .card {
        max-width: 560px;
        margin: 0 auto;
        background: #ffffff;
        border-radius: 16px;
        overflow: hidden;
        border: 1px solid #e9e3f3;
      }
      .header { background-color: ${NAVY}; padding: 22px 32px; }
      .header .logo {
        color: #ffffff;
        font-size: 19px;
        font-weight: 700;
        letter-spacing: -0.02em;
        text-decoration: none;
      }
      .content { padding: 32px; }
      .content h1 { font-size: 20px; line-height: 1.3; margin: 0 0 16px; color: #1f1430; }
      .content p { font-size: 15px; line-height: 1.6; margin: 0 0 16px; color: #433a52; }
      .otp-code {
        font-size: 32px;
        font-weight: 700;
        letter-spacing: 8px;
        color: ${BRAND_COLOR};
        text-align: center;
        background: #f6f1fb;
        border-radius: 12px;
        padding: 20px;
        margin: 24px 0;
      }
      .button {
        display: inline-block;
        padding: 12px 28px;
        background-color: ${BRAND_COLOR};
        color: #ffffff !important;
        text-decoration: none;
        border-radius: 999px;
        font-weight: 600;
        font-size: 14px;
      }
      .status-badge {
        display: inline-block;
        padding: 6px 16px;
        border-radius: 999px;
        font-size: 13px;
        font-weight: 600;
        margin-bottom: 18px;
      }
      .details-card {
        background: #f9f8fb;
        border: 1px solid #ece7f4;
        border-radius: 12px;
        padding: 18px 20px;
        margin: 20px 0;
      }
      .details-card p { margin: 0 0 12px; font-size: 14px; color: #1f1430; }
      .details-card p:last-child { margin-bottom: 0; }
      .details-card .label {
        display: block;
        color: #7a7189;
        font-weight: 600;
        font-size: 11px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        margin-bottom: 2px;
      }
      .steps { margin: 0 0 20px; padding-left: 20px; }
      .steps li { font-size: 15px; line-height: 1.6; color: #433a52; margin-bottom: 8px; }
      .steps a { color: ${BRAND_COLOR}; font-weight: 600; text-decoration: none; }
      .notice {
        background: #fff7ed;
        border: 1px solid #fed7aa;
        border-radius: 12px;
        padding: 14px 18px;
        margin: 20px 0;
        font-size: 14px;
        line-height: 1.6;
        color: #7c2d12;
      }
      .muted { font-size: 13px; color: #8b8399; }
      .footer { padding: 24px 32px; text-align: center; }
      .footer p { font-size: 12px; color: #8b8399; margin: 4px 0; }
    </style>
  </head>
  <body>
    <span style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</span>
    <div class="wrapper">
      <div class="card">
        <div class="header"><span class="logo">${BRAND_NAME}</span></div>
        <div class="content">
          ${bodyHtml}
        </div>
      </div>
      <div class="footer">
        <p>&copy; ${new Date().getFullYear()} ${BRAND_NAME}. All rights reserved.</p>
      </div>
    </div>
  </body>
  </html>
`;

const OTP_SUBJECTS = {
  registration: 'Verify your email',
  login: 'Your sign-in code',
  password_reset: 'Reset your password',
  email_verification: 'Verify your email',
};

/**
 * Send OTP email. NOT the live path for real OTP delivery — see the file
 * header note. Kept correct and on-brand for when/if the queue path is
 * wired up.
 * @param {string} email - Recipient email
 * @param {string} otp - OTP code
 * @param {string} type - registration | login | password_reset | email_verification
 */
const sendOTPEmail = async (email, otp, type) => {
  const subject = OTP_SUBJECTS[type] || 'Your verification code';
  const bodyHtml = `
    <h1>${escapeHtml(subject)}</h1>
    <p>Use the code below to continue. It expires in <strong>10 minutes</strong>.</p>
    <div class="otp-code">${escapeHtml(otp)}</div>
    <p>If you didn't request this, you can safely ignore this email — no changes have been made to your account.</p>
  `;
  await sendEmail({
    to: email,
    subject: `${BRAND_NAME} — ${subject}`,
    html: wrapEmail({ title: subject, preheader: `Your code is ${otp}`, bodyHtml }),
  });
};

/**
 * Welcome email, sent once when an account is created.
 * @param {string} email - Recipient email
 * @param {string} name - Recipient first name
 * @param {string} [role] - 'jobseeker' | 'employer' (decides which first steps are suggested)
 */
const sendWelcomeEmail = async (email, name, role) => {
  const safeName = escapeHtml(name || 'there');
  const isEmployer = role === 'employer';

  const steps = isEmployer
    ? [
        { text: 'Add your company details', path: '/profile/settings', link: 'Open profile settings' },
        { text: 'Post your first job', path: '/jobs/post', link: 'Post a job' },
        { text: 'Review applicants and message the ones you like', path: '/dashboard/employer', link: 'Open your dashboard' },
      ]
    : [
        { text: 'Add your headline and skills, so we can match you to the right roles', path: '/profile/settings', link: 'Complete your profile' },
        { text: 'Upload your résumé, so employers can see it when you apply', path: '/profile/settings', link: 'Upload a résumé' },
        { text: 'Browse jobs and apply', path: '/jobs', link: 'Browse jobs' },
      ];

  const dashboardUrl = `${FRONTEND_URL}${isEmployer ? '/dashboard/employer' : '/dashboard'}`;
  const intro = isEmployer
    ? 'Your employer account is ready. voraq helps you reach the right candidates, review applications in one place, and message people directly.'
    : 'Your account is ready. voraq helps you discover roles that match what you are actually looking for, track every application in one place, and message employers directly.';

  const bodyHtml = `
    <h1>Welcome to voraq, ${safeName}!</h1>
    <p>${intro}</p>
    <p><strong>Here is a good way to start:</strong></p>
    <ol class="steps">
      ${steps.map((step) => `<li>${escapeHtml(step.text)} &mdash; <a href="${FRONTEND_URL}${step.path}">${escapeHtml(step.link)}</a></li>`).join('\n      ')}
    </ol>
    <p style="text-align:center; margin-top: 24px;">
      <a href="${dashboardUrl}" class="button">Go to your dashboard</a>
    </p>
    <p class="muted">Questions? Read our <a href="${FRONTEND_URL}/faq" style="color:${BRAND_COLOR};">FAQ</a> or <a href="${FRONTEND_URL}/contact" style="color:${BRAND_COLOR};">contact us</a>. We are happy to help.</p>
  `;

  const text = [
    `Welcome to voraq, ${name || 'there'}!`,
    '',
    intro,
    '',
    'Here is a good way to start:',
    ...steps.map((step, i) => `${i + 1}. ${step.text}: ${FRONTEND_URL}${step.path}`),
    '',
    `Go to your dashboard: ${dashboardUrl}`,
    '',
    `Questions? ${FRONTEND_URL}/faq`,
  ].join('\n');

  await sendEmail({
    to: email,
    subject: `Welcome to ${BRAND_NAME}`,
    html: wrapEmail({ title: 'Welcome to voraq', preheader: 'Your account is ready. Here is how to get started.', bodyHtml }),
    text,
  });
};

// "Sat 5 Dec 2026, 14:32 UTC". The time zone is always stated, so nobody has to guess.
const formatWhen = (value) => {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return 'just now';
  return `${date.toLocaleString('en-GB', {
    timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  })} UTC`;
};

/**
 * Security alert, sent after a successful sign-in so the owner can spot a sign-in that was not them.
 * Nothing secret goes in here (no tokens, no password), only what is needed to recognise the sign-in.
 * @param {string} email - The account's email
 * @param {string} name - First name
 * @param {{when?: Date, ip?: string, device?: string}} details
 */
const sendLoginAlertEmail = async (email, name, { when, ip, device } = {}) => {
  const safeName = escapeHtml(name || 'there');
  const whenText = formatWhen(when);
  const deviceText = device || 'an unknown device';
  const ipText = ip || 'unknown';
  const resetUrl = `${FRONTEND_URL}/auth/forgot-password`;

  const bodyHtml = `
    <h1>New sign-in to your account</h1>
    <p>Hi ${safeName}, someone just signed in to your voraq account. Here are the details:</p>
    <div class="details-card">
      <p><span class="label">When</span>${escapeHtml(whenText)}</p>
      <p><span class="label">Device</span>${escapeHtml(deviceText)}</p>
      <p><span class="label">IP address</span>${escapeHtml(ipText)}</p>
    </div>
    <p><strong>Was this you?</strong> Then you do not need to do anything.</p>
    <div class="notice">
      <strong>Not you?</strong> Someone else may know your password. Reset it right away. This signs out every device that is signed in to your account.
    </div>
    <p style="text-align:center; margin-top: 24px;">
      <a href="${resetUrl}" class="button">This wasn't me &mdash; reset my password</a>
    </p>
    <p class="muted">We email you every time your account is signed in to, to help keep it safe. voraq will never ask for your password by email.</p>
  `;

  const text = [
    'New sign-in to your voraq account',
    '',
    `Hi ${name || 'there'}, someone just signed in to your account.`,
    '',
    `When: ${whenText}`,
    `Device: ${deviceText}`,
    `IP address: ${ipText}`,
    '',
    'Was this you? Then you do not need to do anything.',
    '',
    `Not you? Reset your password right away: ${resetUrl}`,
    'This signs out every device that is signed in to your account.',
    '',
    'voraq will never ask for your password by email.',
  ].join('\n');

  await sendEmail({
    to: email,
    subject: `${BRAND_NAME} — New sign-in to your account`,
    html: wrapEmail({ title: 'New sign-in to your account', preheader: `Signed in from ${deviceText}. Was this you?`, bodyHtml }),
    text,
  });
};

const formatSalary = (salary) => {
  if (!salary || (salary.min == null && salary.max == null)) return null;
  const currency = salary.currency || 'USD';
  const fmt = (n) => new Intl.NumberFormat('en-US').format(n);
  if (salary.min != null && salary.max != null) return `${currency} ${fmt(salary.min)} – ${fmt(salary.max)}`;
  return `${currency} ${fmt(salary.min ?? salary.max)}+`;
};

/**
 * Send a "new job matching your interests" alert.
 * @param {string} email - Recipient email
 * @param {string} name - Recipient name
 * @param {Object} job - { _id, title, profession, location, jobType, salary, companyName? }
 */
const sendJobAlertEmail = async (email, name, job) => {
  const safeName = escapeHtml(name || 'there');
  const title = escapeHtml(job.title);
  const profession = escapeHtml(job.profession);
  const companyLine = job.companyName ? ` at ${escapeHtml(job.companyName)}` : '';
  const salary = formatSalary(job.salary);

  const bodyHtml = `
    <h1>A new ${profession} role just posted${companyLine}</h1>
    <p>Hi ${safeName}, this matches a profession you follow on voraq.</p>
    <div class="details-card">
      <p><span class="label">Job title</span>${title}${companyLine}</p>
      ${job.location ? `<p><span class="label">Location</span>${escapeHtml(job.location)}</p>` : ''}
      ${job.jobType ? `<p><span class="label">Type</span>${escapeHtml(job.jobType)}</p>` : ''}
      ${salary ? `<p><span class="label">Salary</span>${escapeHtml(salary)}</p>` : ''}
    </div>
    <p style="text-align:center; margin-top: 24px;">
      <a href="${FRONTEND_URL}/jobs/${job._id}" class="button">View job &amp; apply</a>
    </p>
    <p style="font-size:13px; color:#8b8399; margin-top: 24px;">
      You're getting this because <strong>${profession}</strong> is one of your followed professions. You can change this anytime in your profile settings.
    </p>
  `;
  await sendEmail({
    to: email,
    subject: `New ${job.profession} job: ${job.title}`,
    html: wrapEmail({ title: 'New job match', preheader: `${job.title} — a new match on voraq`, bodyHtml }),
  });
};

/**
 * Notify an employer that a new candidate has applied to their job.
 * (Previously this reused sendApplicationStatusEmail with a fake status of
 * "new_application" — a different event entirely, addressed to a
 * different person, which fell through to the generic fallback and read
 * as nonsense: "Your application for X now has a status of
 * new_application" sent to an employer who hadn't applied to anything.)
 * @param {string} email - Employer's email
 * @param {string} employerName - Employer's name
 * @param {string} jobTitle - The job applied to
 * @param {string} applicantName - The applicant's name
 */
const sendNewApplicationEmail = async (email, employerName, jobTitle, applicantName) => {
  const safeEmployer = escapeHtml(employerName || 'there');
  const safeTitle = escapeHtml(jobTitle);
  const safeApplicant = escapeHtml(applicantName || 'A candidate');

  const bodyHtml = `
    <h1>New application received</h1>
    <p>Hi ${safeEmployer},</p>
    <p><strong>${safeApplicant}</strong> just applied to your posting for <strong>${safeTitle}</strong>.</p>
    <p style="text-align:center; margin-top: 24px;">
      <a href="${FRONTEND_URL}/dashboard/employer/jobs" class="button">Review application</a>
    </p>
  `;
  await sendEmail({
    to: email,
    subject: `New application: ${jobTitle}`,
    html: wrapEmail({ title: 'New application', preheader: `${applicantName} applied to ${jobTitle}`, bodyHtml }),
  });
};

// One entry per status an employer can actually set via
// PUT /api/applications/:id/status (see controllers/applicationController.js
// validStatuses) — 'pending' and 'withdrawn' are deliberately excluded:
// pending is the default a user never transitions INTO via this endpoint
// in practice, and withdrawn is jobseeker-initiated, not something to
// notify the jobseeker about.
const STATUS_CONTENT = {
  reviewed: {
    subject: 'Your application has been reviewed',
    badge: { label: 'Under review', bg: '#eef0fc', color: '#2a3ba8' },
    heading: 'Your application is under review',
    body: (jobTitle) =>
      `Thanks for applying. Your application for <strong>${jobTitle}</strong> has been reviewed and is being considered.`,
  },
  shortlisted: {
    subject: "You've been shortlisted",
    badge: { label: 'Shortlisted', bg: '#eafaf0', color: '#1f7a4d' },
    heading: "Great news — you've been shortlisted",
    body: (jobTitle) =>
      `Your application for <strong>${jobTitle}</strong> stood out, and you've been shortlisted for the next stage. The employer will follow up soon with next steps.`,
  },
  interview: {
    subject: 'Interview stage — next steps',
    badge: { label: 'Interview stage', bg: '#fdf1dc', color: '#955800' },
    heading: "You've moved to the interview stage",
    body: (jobTitle) =>
      `Your application for <strong>${jobTitle}</strong> has progressed to the interview stage. The employer will be in touch with scheduling details shortly.`,
  },
  offered: {
    subject: "You've received a job offer",
    badge: { label: 'Offer extended', bg: '#eafaf0', color: '#1f7a4d' },
    heading: 'Congratulations — you have an offer',
    body: (jobTitle) =>
      `This is exciting news: you've received an offer for <strong>${jobTitle}</strong>. Sign in to voraq to view the details and respond.`,
  },
  hired: {
    subject: 'Welcome aboard',
    badge: { label: 'Hired', bg: '#eafaf0', color: '#1f7a4d' },
    heading: "You're hired — congratulations!",
    body: (jobTitle) =>
      `Congratulations! You've been hired for <strong>${jobTitle}</strong>. We're thrilled for you, and we hope it's the start of something great.`,
  },
  rejected: {
    subject: 'An update on your application',
    badge: { label: 'Not selected', bg: '#f4f2f8', color: '#5c5470' },
    heading: 'An update on your application',
    body: (jobTitle) =>
      `Thank you for your interest in <strong>${jobTitle}</strong> and for the time you put into your application. After careful consideration, the employer has decided to move forward with other candidates on this occasion. This isn't a reflection of your abilities — we'd encourage you to keep exploring roles that match your skills on voraq.`,
  },
};

/**
 * Send application status update email
 * @param {string} email - Recipient email
 * @param {string} name - Recipient name
 * @param {string} jobTitle - Job title
 * @param {string} status - Application status
 */
const sendApplicationStatusEmail = async (email, name, jobTitle, status) => {
  const safeName = escapeHtml(name || 'there');
  const safeTitle = escapeHtml(jobTitle);
  const content = STATUS_CONTENT[status];

  if (!content) {
    // Unknown/unlisted status — still send something sensible rather than
    // silently failing, but without inventing false specifics we don't
    // actually know.
    const bodyHtml = `
      <h1>Your application has been updated</h1>
      <p>Hi ${safeName},</p>
      <p>Your application for <strong>${safeTitle}</strong> now has a status of <strong>${escapeHtml(status)}</strong>.</p>
      <p style="text-align:center; margin-top: 24px;"><a href="${FRONTEND_URL}/dashboard/applications" class="button">View application</a></p>
    `;
    await sendEmail({
      to: email,
      subject: `Application update: ${jobTitle}`,
      html: wrapEmail({ title: 'Application update', bodyHtml }),
    });
    return;
  }

  const bodyHtml = `
    <span class="status-badge" style="background:${content.badge.bg};color:${content.badge.color};">${content.badge.label}</span>
    <h1>${content.heading}</h1>
    <p>Hi ${safeName},</p>
    <p>${content.body(safeTitle)}</p>
    <p style="text-align:center; margin-top: 24px;">
      <a href="${FRONTEND_URL}/dashboard/applications" class="button">View your applications</a>
    </p>
  `;
  await sendEmail({
    to: email,
    subject: `${content.subject} — ${jobTitle}`,
    html: wrapEmail({ title: content.subject, preheader: content.heading, bodyHtml }),
  });
};

/**
 * Send interview scheduled email
 * @param {string} email - Recipient email
 * @param {string} name - Recipient name
 * @param {string} jobTitle - Job title
 * @param {Date} interviewDate - Interview date
 * @param {string} interviewType - Interview type
 */
const sendInterviewEmail = async (email, name, jobTitle, interviewDate, interviewType) => {
  const safeName = escapeHtml(name || 'there');
  const safeTitle = escapeHtml(jobTitle);
  const formattedDate = new Date(interviewDate).toLocaleString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });

  const bodyHtml = `
    <span class="status-badge" style="background:#fdf1dc;color:#955800;">Interview scheduled</span>
    <h1>Your interview is scheduled</h1>
    <p>Hi ${safeName},</p>
    <p>You have an interview scheduled for <strong>${safeTitle}</strong>.</p>
    <div class="details-card">
      <p><span class="label">Date &amp; time</span>${escapeHtml(formattedDate)}</p>
      <p><span class="label">Format</span>${escapeHtml(interviewType)}</p>
    </div>
    <p>Make sure you're prepared and available a few minutes before the scheduled time.</p>
    <p style="text-align:center; margin-top: 24px;">
      <a href="${FRONTEND_URL}/dashboard/applications" class="button">View interview details</a>
    </p>
  `;
  await sendEmail({
    to: email,
    subject: `Interview scheduled — ${jobTitle}`,
    html: wrapEmail({ title: 'Interview scheduled', preheader: `${formattedDate}`, bodyHtml }),
  });
};

module.exports = {
  sendEmail,
  sendOTPEmail,
  sendWelcomeEmail,
  sendLoginAlertEmail,
  sendJobAlertEmail,
  sendNewApplicationEmail,
  sendApplicationStatusEmail,
  sendInterviewEmail,
};

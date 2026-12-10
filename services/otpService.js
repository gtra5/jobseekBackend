const otpGenerator = require('otp-generator');
const nodemailer = require('nodemailer');
const OTP = require('../models/OTP');
const { logAuthEvent } = require('../utils/logger');

class OTPService {
  constructor() {
    this._transporter = null;
  }

  get transporter() {
    if (!this._transporter) {
      const user = process.env.EMAIL_USER;
      // Gmail app passwords are often copied with spaces — strip them
      const pass = (process.env.EMAIL_PASS || '').replace(/\s+/g, '');

      if (!user || !pass) {
        // Return null instead of throwing so callers can handle gracefully
        return null;
      }

      this._transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: { user, pass },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 10000,
      });
    }
    return this._transporter;
  }

  /**
   * Generate a secure 6-digit numeric OTP
   * @returns {string}
   */
  generateOTP() {
    return otpGenerator.generate(6, {
      lowerCaseAlphabets: false,
      upperCaseAlphabets: false,
      specialChars: false,
      digits: true,
    });
  }

  /**
   * Send OTP via email
   * @param {string} email - Recipient email address
   * @param {string} otp  - The OTP to send
   * @param {string} purpose - Purpose of OTP
   * @returns {Promise<boolean>}
   */
  async sendOTP(email, otp, purpose) {
    try {
      // If email credentials aren't set, this is a real failure — not a
      // soft no-op. Silently returning true here would tell callers (and
      // ultimately the user) that an OTP was sent when nothing happened,
      // which is exactly the kind of silent failure that's impossible to
      // debug from the frontend. Throw so it surfaces properly.
      const transporter = this.transporter;
      if (!transporter) {
        console.error(
          '[OTP] EMAIL_USER / EMAIL_PASS not configured — cannot deliver OTP. ' +
          'Set EMAIL_USER and EMAIL_PASS in your environment (remember: on ' +
          'Render this must be set in the dashboard — a local .env file is not deployed).'
        );
        throw new Error(
          'Email is not configured on the server, so the code could not be sent. ' +
          'Please try again later or contact support.'
        );
      }

      const subjects = {
        registration:       'voraq – Your Registration Code',
        login:              'voraq – Your Sign-In Code',
        password_reset:     'voraq – Your Password Reset Code',
        email_verification: 'voraq – Verify Your Email',
      };

      const subject = subjects[purpose] || 'voraq – Your Verification Code';

      // Same brand color (#8332c4) and navy header band as every other
      // email in services/emailService.js, so this — the one email every
      // user actually receives most often — doesn't look like it came
      // from a different, unrelated product.
      const html = `
        <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:480px;margin:0 auto;
                    background:#ffffff;border-radius:16px;border:1px solid #e9e3f3;overflow:hidden;">
          <div style="background:#12203b;padding:20px 28px;">
            <span style="color:#fff;font-size:18px;font-weight:700;letter-spacing:-0.02em;">voraq</span>
          </div>
          <div style="padding:28px;">
            <p style="color:#433a52;font-size:15px;line-height:1.6;margin:0 0 20px;">
              Use the code below to complete your ${purpose.replace(/_/g, ' ')}.
              It expires in <strong>10 minutes</strong>.
            </p>
            <div style="background:#f6f1fb;border-radius:12px;padding:20px;text-align:center;margin-bottom:20px;">
              <span style="font-size:32px;font-weight:700;letter-spacing:8px;color:#8332c4;">${otp}</span>
            </div>
            <p style="color:#8b8399;font-size:12px;margin:0;">
              If you didn't request this, you can safely ignore this email.
              Never share this code with anyone.
            </p>
          </div>
        </div>
      `;

      const info = await transporter.sendMail({
        from: process.env.EMAIL_FROM || `"voraq" <${process.env.EMAIL_USER}>`,
        to: email,           // ← always the user's own email, never hardcoded
        subject,
        html,
      });

      console.log(`[OTP] Email sent to ${email} (${purpose}). MessageId: ${info.messageId}`);
      return true;
    } catch (error) {
      console.error('[OTP] Failed to send email:', {
        to: email,
        purpose,
        code: error.code,
        message: error.message,
        smtpResponse: error.response,
      });

      if (error.code === 'EAUTH') {
        throw new Error(
          'Email authentication failed. Check EMAIL_USER and EMAIL_PASS — ' +
          'for Gmail use an App Password, not your regular password.'
        );
      }

      throw new Error(error.message || 'Failed to send OTP email. Please try again.');
    }
  }

  /**
   * Create and store OTP in database
   * @param {string} email   - Recipient email address
   * @param {string} purpose - Purpose of OTP
   * @param {Object} [pendingData] - Optional payload to store alongside the OTP
   *                                 (used for registration to hold pre-verified user data)
   * @returns {Promise<string>} The plain-text OTP (before hashing)
   */
  async createOTP(email, purpose, pendingData = null) {
    try {
      const otp = this.generateOTP();

      // Remove any existing unverified OTPs for this email + purpose
      await OTP.deleteMany({ email, purpose, isVerified: false });

      const otpRecord = new OTP({ email, otp, purpose, pendingData });
      await otpRecord.save();

      return otp;
    } catch (error) {
      console.error('Error creating OTP:', error);
      throw new Error('Failed to generate OTP. Please try again.');
    }
  }

  /**
   * Verify OTP
   * @param {string} email   - Email address
   * @param {string} otp     - OTP to verify
   * @param {string} purpose - Purpose of OTP
   * @returns {Promise<OTPDocument>} The verified OTP document (contains pendingData if present)
   */
  async verifyOTP(email, otp, purpose) {
    try {
      const otpRecord = await OTP.findOne({
        email,
        purpose,
        isVerified: false,
      }).sort({ createdAt: -1 });

      if (!otpRecord) {
        throw new Error('OTP not found or expired. Please request a new one.');
      }

      if (otpRecord.isExpired()) {
        throw new Error('OTP has expired. Please request a new one.');
      }

      if (otpRecord.maxAttemptsReached()) {
        throw new Error('Maximum verification attempts exceeded. Please request a new OTP.');
      }

      otpRecord.attempts += 1;

      const isMatch = await otpRecord.compareOTP(otp);
      if (!isMatch) {
        await otpRecord.save();
        logAuthEvent.otpFailed(email, purpose, 'Unknown', 'Invalid OTP');
        throw new Error('Invalid OTP. Please try again.');
      }

      otpRecord.isVerified = true;
      await otpRecord.save();

      logAuthEvent.otpVerified(email, purpose, 'Unknown');

      // Return the full record so callers can access pendingData
      return otpRecord;
    } catch (error) {
      console.error('Error verifying OTP:', error);
      throw error;
    }
  }

  /**
   * Generate and send OTP
   * @param {string} userId      - User ID (may be null for pre-registration)
   * @param {string} email       - Recipient email address
   * @param {string} purpose     - OTP purpose
   * @param {string} [ip]        - Request IP address
   * @param {Object} [pendingData] - Optional data to store in the OTP record
   * @returns {Promise<string>} The plain-text OTP
   */
  async generateAndSendOTP(userId, email, purpose, ip, pendingData = null) {
    try {
      const otp = await this.createOTP(email, purpose, pendingData);
      await this.sendOTP(email, otp, purpose);

      logAuthEvent.otpRequested(email, purpose, ip);

      return otp;
    } catch (error) {
      console.error('Error generating and sending OTP:', error);
      throw error;
    }
  }

  /**
   * Persist a new OTP and detach its delivery.
   * The durable part — deleting any older unverified OTP for this email/purpose
   * and inserting the new record — is awaited, so a response built on this
   * promise can only be sent once the newest verification record is safely in
   * the DB. Registration/resend paths use this so a later /resend-otp always
   * finds and replaces a real, persisted record and can never invalidate an
   * OTP that registration is still mid-write.
   *
   * SMTP delivery is detached: a slow or failing mail server no longer holds
   * the HTTP response hostage, and a delivery attempt can never race the next
   * createOTP's deleteMany + insert. Delivery errors are logged here.
   *
   * @param {string} email       - Recipient email address
   * @param {string} purpose     - OTP purpose
   * @param {string} [ip]        - Request IP address (for audit logging)
   * @param {Object} [pendingData] - Data to persist alongside the OTP
   * @returns {Promise<string>} The plain-text OTP (already persisted)
   */
  async persistAndSendOTP(email, purpose, ip, pendingData = null) {
    const otp = await this.createOTP(email, purpose, pendingData);

    this.sendOTP(email, otp, purpose).catch((error) => {
      console.error(`[OTP] Failed to deliver ${purpose} code to ${email}:`, error.message);
    });

    logAuthEvent.otpRequested(email, purpose, ip);

    return otp;
  }

  /**
   * Clean up expired OTPs (call periodically if needed)
   */
  async cleanupExpiredOTPs() {
    try {
      const result = await OTP.deleteMany({ expiresAt: { $lt: new Date() } });
      console.log(`Cleaned up ${result.deletedCount} expired OTPs`);
    } catch (error) {
      console.error('Error cleaning up expired OTPs:', error);
    }
  }
}

module.exports = new OTPService();
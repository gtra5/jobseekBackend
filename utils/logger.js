/**
 * Centralized Logger
 * Uses Winston for structured JSON logging with log levels (info, warn, error)
 */

const winston = require('winston');
const path = require('path');
const fs = require('fs');

// Ensure logs directory exists. Many hosts have a read-only or throw-away disk, so if the folder
// cannot be created we skip the log FILES instead of crashing the whole server at startup.
const logsDir = path.join(__dirname, '../logs');
let canWriteLogFiles = true;
try {
  if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
  }
} catch (err) {
  canWriteLogFiles = false;
  console.warn(`[logger] Cannot create ${logsDir} (${err.message}); logging to the console only.`);
}

// Define log format
const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.errors({ stack: true }),
  winston.format.json()
);

// Create Winston logger
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: logFormat,
  transports: canWriteLogFiles ? [
    // Write all logs to combined.log
    new winston.transports.File({
      filename: path.join(logsDir, 'combined.log'),
      maxsize: 5242880, // 5MB
      maxFiles: 5,
    }),
    // Write error logs to error.log
    new winston.transports.File({
      filename: path.join(logsDir, 'error.log'),
      level: 'error',
      maxsize: 5242880, // 5MB
      maxFiles: 5,
    }),
  ] : [],
});

// Console logging is ALWAYS on. On a host the log files cannot be opened and disappear on every redeploy,
// so the console is the only place errors (a failed upload, a socket error...) can be seen.
logger.add(
  new winston.transports.Console({
    format: process.env.NODE_ENV === 'production'
      ? winston.format.json() // one JSON line per event, which log viewers understand
      : winston.format.combine(winston.format.colorize(), winston.format.simple()),
  })
);

/**
 * Security Logger
 * Logs authentication events, admin actions, and security-relevant events
 * Never logs sensitive data like passwords, tokens, or full PII
 */

const logFile = path.join(logsDir, 'security.log');

/**
 * Sanitize data to remove sensitive information before logging
 * @param {Object} data - Data to sanitize
 * @returns {Object} Sanitized data
 */
const sanitizeForLog = (data) => {
  const sensitiveKeys = ['password', 'token', 'accessToken', 'refreshToken', 'otp', 'secret', 'apiKey', 'apiSecret'];
  const sanitized = { ...data };
  
  Object.keys(sanitized).forEach(key => {
    if (sensitiveKeys.some(sensitive => key.toLowerCase().includes(sensitive.toLowerCase()))) {
      sanitized[key] = '[REDACTED]';
    }
  });
  
  return sanitized;
};

/**
 * Write log entry to file
 * @param {string} level - Log level (INFO, WARN, ERROR)
 * @param {string} event - Event type
 * @param {Object} details - Event details
 */
const writeLog = (level, event, details = {}) => {
  const timestamp = new Date().toISOString();
  const sanitizedDetails = sanitizeForLog(details);
  const logEntry = {
    timestamp,
    level,
    event,
    ...sanitizedDetails,
  };
  
  const logLine = JSON.stringify(logEntry) + '\n';
  // A full or read-only disk must never make a login fail, so a file error is swallowed here.
  if (canWriteLogFiles) {
    try {
      fs.appendFileSync(logFile, logLine, 'utf8');
    } catch (err) {
      console.warn(`[logger] Could not write security log: ${err.message}`);
    }
  }

  // Security events also go to the console, so they are visible in the host's log viewer.
  if (process.env.NODE_ENV === 'production') {
    console.log(logLine.trim());
  } else {
    console.log(`[${level}] ${event}:`, sanitizedDetails);
  }
};

/**
 * Log authentication events
 */
const logAuthEvent = {
  loginSuccess: (userId, email, ip, userAgent) => {
    writeLog('INFO', 'AUTH_LOGIN_SUCCESS', { userId, email, ip, userAgent });
  },
  
  loginFailure: (email, ip, userAgent, reason) => {
    writeLog('WARN', 'AUTH_LOGIN_FAILURE', { email, ip, userAgent, reason });
  },
  
  logout: (userId, ip, userAgent) => {
    writeLog('INFO', 'AUTH_LOGOUT', { userId, ip, userAgent });
  },
  
  passwordResetRequested: (email, ip) => {
    writeLog('INFO', 'AUTH_PASSWORD_RESET_REQUESTED', { email, ip });
  },
  
  passwordResetSuccess: (userId, email, ip) => {
    writeLog('INFO', 'AUTH_PASSWORD_RESET_SUCCESS', { userId, email, ip });
  },
  
  otpRequested: (email, purpose, ip) => {
    writeLog('INFO', 'AUTH_OTP_REQUESTED', { email, purpose, ip });
  },
  
  otpVerified: (email, purpose, ip) => {
    writeLog('INFO', 'AUTH_OTP_VERIFIED', { email, purpose, ip });
  },
  
  otpFailed: (email, purpose, ip, reason) => {
    writeLog('WARN', 'AUTH_OTP_FAILED', { email, purpose, ip, reason });
  },
  
  tokenRefresh: (userId, ip) => {
    writeLog('INFO', 'AUTH_TOKEN_REFRESH', { userId, ip });
  },
  
  suspiciousActivity: (type, details) => {
    writeLog('ERROR', 'SECURITY_SUSPICIOUS_ACTIVITY', { type, ...details });
  },
};

/**
 * Log admin actions for accountability
 */
const logAdminAction = {
  userModified: (adminId, targetUserId, action, ip) => {
    writeLog('INFO', 'ADMIN_USER_MODIFIED', { adminId, targetUserId, action, ip });
  },
  
  jobDeleted: (adminId, jobId, ip) => {
    writeLog('INFO', 'ADMIN_JOB_DELETED', { adminId, jobId, ip });
  },
  
  settingsChanged: (adminId, setting, ip) => {
    writeLog('INFO', 'ADMIN_SETTINGS_CHANGED', { adminId, setting, ip });
  },
  
  dataExported: (adminId, dataType, ip) => {
    writeLog('INFO', 'ADMIN_DATA_EXPORTED', { adminId, dataType, ip });
  },
};

module.exports = {
  logger,
  logAuthEvent,
  logAdminAction,
  writeLog,
};

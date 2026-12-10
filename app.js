/**
 * Express App Configuration
 * Main application file that configures middleware and routes
 */

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const compression = require("compression");
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");
const { allowedOrigins } = require("./config/origins");
const cookieParser = require("cookie-parser");
const { errorHandler, notFound } = require("./middleware/errorHandler");

// Import routes
const authRoutes = require("./routes/authRoutes");
const userRoutes = require("./routes/userRoutes");
const fileRoutes = require("./routes/fileRoutes");
const jobRoutes = require("./routes/jobs");
const applicationRoutes = require("./routes/applicationRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const externalJobRoutes = require("./routes/externalJobRoutes");
const professionRoutes = require("./routes/professionRoutes");
const skillsRoutes = require("./routes/skillsRoutes");
const assessmentRoutes = require("./routes/assessmentRoutes");
const chatRoutes = require("./routes/chatRoutes");
const reportRoutes = require("./routes/reportRoutes");
const adminRoutes = require("./routes/adminRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const billingRoutes = require("./routes/billingRoutes");
const vendorRoutes = require("./routes/vendorRoutes");
const webhookRoutes = require("./routes/webhookRoutes");

const app = express();

// Trust the first proxy hop (required on Render/Heroku/etc.)
// Must be set BEFORE express-rate-limit, which reads req.ip
// How many proxies sit between the internet and this app (host = 1; a CDN such as Cloudflare in front of it = 2).
// Too low and every visitor looks like the same IP, so they all share one rate-limit bucket.
app.set("trust proxy", Number(process.env.TRUST_PROXY) || 1);

// Security middleware
app.use(helmet());

// Compress API responses (job lists are large JSON). Text shrinks about 5x, which matters on mobile data.
// Images and other already-compressed files are skipped automatically.
app.use(compression());

// CORS configuration
// Cross-origin credentials (cookies) require:
//   - credentials: true on the server
//   - withCredentials: true on the client
//   - an explicit origin (not a wildcard) in the response
const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (mobile apps, curl, Render health checks)
    if (!origin) return callback(null, true);

    const allowed = allowedOrigins(); // FRONTEND_URL (one or several, trailing slash ignored) + local dev ports

    if (allowed.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error(`CORS: origin '${origin}' is not allowed`));
    }
  },
  credentials: true, // required for cross-origin cookie transmission
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "idempotency-key"],
};
app.use(cors(corsOptions));

// Payment webhooks need the RAW request body to verify the provider's
// signature, so they are mounted before the JSON parser and the sanitizer
// below (either would alter the bytes). Responses never reach the rate limiter.
app.use(
  "/api/v1/webhooks",
  express.raw({ type: "*/*", limit: "1mb" }),
  webhookRoutes,
);

// Body parsing middleware
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// Cookie parser for httpOnly cookies
app.use(cookieParser());

// NoSQL injection protection
// Manual sanitization for Express 5.x compatibility
app.use((req, res, next) => {
  const sanitize = (obj) => {
    if (!obj || typeof obj !== "object") return obj;

    const sanitized = Array.isArray(obj) ? [] : {};
    // Object.keys() works regardless of prototype (including the
    // null-prototype objects Node's querystring parser returns for
    // req.query in Express 5), unlike obj.hasOwnProperty(key).
    for (const key of Object.keys(obj)) {
      // Replace MongoDB operators with safe characters
      const sanitizedKey = key.replace(/^\$/, "_");
      sanitized[sanitizedKey] =
        typeof obj[key] === "object" ? sanitize(obj[key]) : obj[key];
    }
    return sanitized;
  };

  if (req.body) req.body = sanitize(req.body);
  if (req.params) req.params = sanitize(req.params);

  // req.query is a getter-only property in Express 5 — assigning to it
  // (req.query = ...) throws. Sanitize in place instead of replacing it.
  if (req.query && typeof req.query === "object") {
    const sanitizedQuery = sanitize(req.query);
    for (const key of Object.keys(req.query)) delete req.query[key];
    Object.assign(req.query, sanitizedQuery);
  }

  next();
});

// Rate limiting
// Chat and notifications get their own, more generous budget (realtimeLimiter,
// below) since they're normal-use, higher-frequency routes. Skip them here so
// the stricter general cap doesn't ALSO apply on top of that higher limit —
// without this, every request to those routes counts against both limiters
// at once, and the lower cap (this one) always wins regardless of how high
// realtimeLimiter is set.
const skipRealtimeRoutes = (req) =>
  req.originalUrl.startsWith("/api/chat") ||
  req.originalUrl.startsWith("/api/notifications");

// Avatars and logos: one page can show dozens, so they get their own generous budget
// and are mounted before the general limiter (which would otherwise count every image).
const filesLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === "development" ? 10000 : 3000,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use("/api/files", filesLimiter, fileRoutes);

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  // One page of this app makes several API calls, and many people can share one IP (phone networks, campuses),
  // so 100 per 15 minutes locked real users out. 600 still stops scripts hammering the API.
  max: process.env.NODE_ENV === "development" ? 2000 : 600,
  message: { success: false, message: "Too many requests from this IP, please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipRealtimeRoutes,
});
app.use("/api/", limiter);

// Rate limiting for auth routes.
// Only FAILED logins count, and they are counted per account AND per IP. That way a typo on one account
// (or a hundred people behind the same phone-network IP signing in correctly) never locks anyone else out,
// while guessing passwords is still blocked: 5 wrong tries per account, 50 per IP, every 15 minutes.
const isDev = process.env.NODE_ENV === "development";
const tooManyLogins = { success: false, message: "Too many failed sign-in attempts. Please try again in 15 minutes." };
const loginPerAccountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: tooManyLogins,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  skip: () => isDev,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip || "127.0.0.1")}|${String(req.body?.email || "").toLowerCase().trim()}`,
});
const loginPerIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  message: tooManyLogins,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  skip: () => isDev,
  keyGenerator: (req) => ipKeyGenerator(req.ip || "127.0.0.1"),
});
app.use("/api/auth/login", loginPerIpLimiter, loginPerAccountLimiter);

// Sign-up and password-reset send emails, so every request counts (the per-email OTP limits sit on top of this).
const accountActionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { success: false, message: "Too many attempts from this network. Please try again in 15 minutes." },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isDev,
  keyGenerator: (req) => ipKeyGenerator(req.ip || "127.0.0.1"),
});
app.use("/api/auth/register", accountActionLimiter);
app.use("/api/auth/forgot-password", accountActionLimiter);
app.use("/api/auth/reset-password", accountActionLimiter);

// Stricter rate limiting for external job sourcing.
// Every request fans out to third-party APIs (Adzuna, Findwork, Remotive,
// Arbeitnow), so it's far more expensive than a normal DB lookup.
const externalJobsLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === "development" ? 200 : 30,
  message: "Too many external job requests, please try again later.",
  standardHeaders: true,
  legacyHeaders: false,
});
app.use("/api/external-jobs", externalJobsLimiter);

// Looser rate limiting for chat and notifications.
// Now that messages are pushed over Socket.io rather than polled, this
// mainly needs headroom for normal page interaction — but it keeps these
// routes on their own budget so they can never starve, or be starved by,
// unrelated endpoints sharing the global limiter.
const realtimeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === "development" ? 500 : 300,
  message: "Too many requests, please slow down.",
  standardHeaders: true,
  legacyHeaders: false,
});
app.use("/api/chat", realtimeLimiter);
app.use("/api/notifications", realtimeLimiter);

// Reports are cheap to file, and the obvious abuse is mass-reporting an
// account to get it flagged. A few reports an hour covers any legitimate
// use; the duplicate-open-report index in models/Report.js separately
// stops the same reporter re-filing the same complaint. JSON-shaped
// message so the frontend can show it (the limiters above return plain
// text, which an axios error handler can't read as `.message`).
const reportLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: process.env.NODE_ENV === "development" ? 200 : 10,
  message: {
    success: false,
    message:
      "You have submitted several reports recently. Please try again later.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use("/api/reports", reportLimiter);

// API Routes
app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/jobs", jobRoutes);
app.use("/api/applications", applicationRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/external-jobs", externalJobRoutes);
app.use("/api/professions", professionRoutes);
app.use("/api/skills", skillsRoutes);
app.use("/api/assessments", assessmentRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/reports", reportRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/billing", billingRoutes);
app.use("/api/vendor", vendorRoutes);

// Health check endpoint
app.get("/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Server is running",
    timestamp: new Date().toISOString(),
  });
});

// Root endpoint
app.get("/", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Jobseek API",
    version: "1.0.0",
    endpoints: {
      auth: "/api/auth",
      users: "/api/users",
      jobs: "/api/jobs",
      applications: "/api/applications",
      notifications: "/api/notifications",
      externalJobs: "/api/external-jobs",
      assessments: "/api/assessments",
    },
  });
});

// 404 handler
app.use(notFound);

// Global error handler
app.use(errorHandler);

module.exports = app;

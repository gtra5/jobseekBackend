require('dotenv').config();

// Check the settings BEFORE anything else loads, so a missing one stops the deploy with a clear message.
const { validateEnv } = require('./config/env');
try {
  const { warnings } = validateEnv();
  warnings.forEach((w) => console.warn(`[config] WARNING: ${w}`));
} catch (err) {
  console.error(`[config] ${err.message}`);
  process.exit(1);
}

const http = require('http');
const mongoose = require('mongoose');
const { connectDB } = require('./config/db');
const app = require('./app');
const { seedAssessments } = require('./models');
const { startAccountSweep } = require('./services/cleanupService');
const { initializeSocket } = require('./sockets/chatSocket');

// Create HTTP server
const PORT = process.env.PORT || 5000;
const server = http.createServer(app);

// Initialize Socket.io
const io = initializeSocket(server);
app.set('io', io); // makes io reachable from controllers via req.app.get('io')
console.log('Socket.io initialized');

// Connect to MongoDB, THEN start accepting HTTP traffic.
// Previously server.listen() ran unconditionally right after this chain
// was kicked off, not inside it — meaning the server started accepting
// requests (and any health check / load balancer could see it as "up")
// before Mongo had actually connected, or even if it never connected at
// all until the eventual process.exit(1) below. Mongoose's command
// buffering masked most of this in casual testing, but a request in that
// window could still hang for the full buffer timeout instead of failing
// fast, and a health check could pass before the app was really ready.
connectDB()
  .then(() => seedAssessments() // ensure the assessment question bank exists
    .then((r) => {
      if (r.seeded) console.log(`Seeded ${r.count} skill assessments`);
    }))
  .then(() => startAccountSweep()) // periodically purge long-soft-deleted accounts
  .then(() => {
    server.listen(PORT, () => {
      console.log(`Server running on port ${PORT} in ${process.env.NODE_ENV} mode`);
    });
  })
  .catch((err) => {
    console.error('Failed to connect to MongoDB:', err.message);
    process.exit(1);
  });

// Shut down in a way that can never hang.
// A plain server.close() waits for every open connection to end, and chat (websocket) connections never do,
// so after a crash the process used to stay alive but stop serving. io.close() disconnects the chat sockets
// first, and a timer forces the exit if anything is still stuck.
let shuttingDown = false;
const shutdown = (reason, exitCode) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.error(`[shutdown] ${reason}`);

  const force = setTimeout(() => {
    console.error('[shutdown] Took too long, forcing exit');
    process.exit(exitCode);
  }, 10000);
  force.unref?.();

  const closeDatabase = () => {
    mongoose.connection.close(false).catch(() => {}).finally(() => process.exit(exitCode));
  };

  try {
    io.close(() => closeDatabase()); // also closes the HTTP server
    server.closeAllConnections?.();  // drop idle keep-alive connections right away
  } catch (err) {
    console.error(`[shutdown] ${err.message}`);
    closeDatabase();
  }
};

// Handle unhandled promise rejections
process.on('unhandledRejection', (err) => {
  console.error('Unhandled Rejection:', err instanceof Error ? err.stack : err);
  shutdown('unhandled rejection', 1);
});

// Handle uncaught exceptions
process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err.stack || err.message);
  shutdown('uncaught exception', 1);
});

// Handle SIGTERM (sent by Render, Docker, etc. on every redeploy/restart)
// Finish up cleanly instead of dropping active requests mid-response.
process.on('SIGTERM', () => shutdown('SIGTERM received: shutting down gracefully', 0));

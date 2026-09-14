// PATCH-MARK:phase2-server:v1
'use strict';

require('dotenv').config();

const logger = require('./services/logger');
const app = require('./app');
const { pool } = require('./db/pool');
const { redis } = require('./db/redis');
const { ensureSchema } = require('./db/ensureSchema');
const { registerJobs, stopJobs } = require('./jobs/scheduler');
const { startInboxWatcher, stopInboxWatcher } = require('./jobs/inboxWatcher');

const PORT = process.env.PORT || 4500;

let httpServer = null;
let shuttingDown = false;

/**
 * Startup order (fixes the schema/watcher race):
 *   config -> logger -> verify db/schema -> start HTTP server ->
 *   register jobs -> start inbox watcher -> report ready.
 * The inbox watcher is the one thing gated on schema success: it must
 * never process a CSV against a database that hasn't been migrated yet.
 */
async function boot() {
  logger.info('application_start', { pid: process.pid, nodeEnv: process.env.NODE_ENV || 'development' });

  logger.info('schema_initialization_started');
  const schemaReady = await ensureSchema();
  app.locals.schemaReady = schemaReady;

  if (schemaReady) {
    logger.info('schema_initialization_completed');
  } else {
    logger.error('schema_initialization_failed', {
      message: 'Giving up after retries. HTTP server will still start so /health responds, ' +
        'but /ready will report not_ready and the inbox watcher will NOT start until this is resolved ' +
        '(check PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE or DATABASE_URL, then restart or run `npm run migrate`).',
    });
  }

  httpServer = app.listen(PORT, () => {
    logger.info('application_ready', { port: PORT, schemaReady });
  });

  registerJobs();

  if (schemaReady) {
    startInboxWatcher();
  } else {
    logger.warn('inbox_watcher_skipped', { reason: 'schema_not_ready' });
  }
}

/**
 * Docker/Swarm-friendly graceful shutdown: stop accepting new connections,
 * stop background work, let in-flight requests finish, then release DB/
 * Redis handles before exiting.
 */
async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('application_shutdown', { signal });

  try {
    stopJobs();
    stopInboxWatcher();

    if (httpServer) {
      await new Promise((resolve) => httpServer.close(() => resolve()));
    }

    await pool.end().catch((err) => logger.warn('pg_pool_end_failed', { err }));
    try { redis.disconnect(); } catch (_) { /* already disconnected */ }
  } catch (err) {
    logger.error('shutdown_error', { signal, err });
  } finally {
    logger.info('application_shutdown_complete', { signal });
    process.exit(exitCode);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM', 0));
process.on('SIGINT', () => shutdown('SIGINT', 0));

process.on('uncaughtException', (err) => {
  logger.error('uncaught_exception', { err });
  shutdown('uncaughtException', 1);
});

process.on('unhandledRejection', (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  logger.error('unhandled_rejection', { err });
  // Node will deprecate silent handling of this in future major versions;
  // we log loudly but don't crash the process on its own — an unhandled
  // rejection alone (e.g. a stray promise in a report job) shouldn't take
  // down a service that's otherwise healthy. If it recurs alongside real
  // instability, the process will still go down via uncaughtException.
});

boot().catch((err) => {
  logger.error('application_boot_failed', { err });
  process.exit(1);
});


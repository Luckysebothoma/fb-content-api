// PATCH-MARK:phase2-scheduler:v1
'use strict';

const cron = require('node-cron');
const axios = require('axios');
const { query } = require('../db/pool');
const analytics = require('../services/analytics');
const { buildPeriodRange } = require('../utils/dateRanges');
const logger = require('../services/logger').child({ component: 'scheduler' });

let tasks = [];
let registered = false;

/**
 * Generates the report for `period`, stores it in report_runs, and — if
 * INTERNAL_WEBHOOK_URL is configured — pushes it internally. The push step
 * is opportunistic; the storage step always happens so nothing is lost if
 * the webhook is down or unset.
 */
async function runPeriodicReport(period) {
  const startedAt = Date.now();
  const { start, end } = buildPeriodRange(period, new Date());
  logger.info('scheduled_job_started', { period, rangeStart: start, rangeEnd: end });

  try {
    const payload = await analytics.summaryForRange(start, end);
    const webhookUrl = process.env.INTERNAL_WEBHOOK_URL;

    let pushed = false;
    if (webhookUrl) {
      try {
        await axios.post(webhookUrl, { period, start, end, ...payload }, { timeout: 10000 });
        pushed = true;
      } catch (err) {
        logger.warn('internal_webhook_push_failed', { period, err });
      }
    }

    await query(
      `INSERT INTO report_runs (period, range_start, range_end, payload, pushed, push_target)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [period, start, end, payload, pushed, webhookUrl || null]
    );

    logger.info('scheduled_job_completed', { period, durationMs: Date.now() - startedAt, pushed });
  } catch (err) {
    logger.error('scheduled_job_failed', { period, durationMs: Date.now() - startedAt, err });
    // Never let a failed report crash the process — cron will try again next cycle.
  }
}

function registerJobs() {
  if (registered) {
    logger.warn('scheduler_already_registered');
    return;
  }

  if (process.env.PERIODIC_JOBS_ENABLED !== 'true') {
    logger.info('scheduler_disabled', { reason: 'PERIODIC_JOBS_ENABLED is not "true"' });
    return;
  }

  const tz = process.env.CRON_TZ || 'UTC';
  const specs = {
    daily: process.env.CRON_DAILY || '0 6 * * *',
    weekly: process.env.CRON_WEEKLY || '15 6 * * 1',
    monthly: process.env.CRON_MONTHLY || '30 6 1 * *',
  };

  for (const [period, spec] of Object.entries(specs)) {
    if (!cron.validate(spec)) {
      logger.error('scheduler_invalid_cron', { period, spec });
      continue;
    }
    const task = cron.schedule(spec, () => {
      runPeriodicReport(period).catch((err) => logger.error('scheduled_job_failed', { period, err }));
    }, { timezone: tz });
    tasks.push(task);
    logger.info('scheduler_registered', { period, spec, timezone: tz });
  }

  registered = true;
}

/** Stops all cron tasks — called on graceful shutdown so nothing fires mid-drain. */
function stopJobs() {
  for (const task of tasks) {
    try { task.stop(); } catch (_) { /* already stopped */ }
  }
  tasks = [];
  registered = false;
  logger.info('scheduler_stopped');
}

module.exports = { registerJobs, stopJobs, runPeriodicReport };


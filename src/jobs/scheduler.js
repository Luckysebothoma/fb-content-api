const cron = require('node-cron');
const axios = require('axios');
const { query } = require('../db/pool');
const analytics = require('../services/analytics');
const { buildPeriodRange } = require('../utils/dateRanges');

/**
 * Generates the report for `period`, stores it in report_runs, and — if
 * INTERNAL_WEBHOOK_URL is configured — pushes it internally. This is the
 * "pushed internally when .env variable exists for periodic [reporting]"
 * behavior from the spec: the push step is opportunistic, the storage step
 * always happens so nothing is lost if the webhook is down or unset.
 */
async function runPeriodicReport(period) {
  const { start, end } = buildPeriodRange(period, new Date());
  console.log(`[jobs] generating ${period} report for ${start}..${end}`);

  const payload = await analytics.summaryForRange(start, end);
  const webhookUrl = process.env.INTERNAL_WEBHOOK_URL;

  let pushed = false;
  if (webhookUrl) {
    try {
      await axios.post(webhookUrl, { period, start, end, ...payload }, { timeout: 10000 });
      pushed = true;
    } catch (err) {
      console.error(`[jobs] push to INTERNAL_WEBHOOK_URL failed:`, err.message);
    }
  }

  await query(
    `INSERT INTO report_runs (period, range_start, range_end, payload, pushed, push_target)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [period, start, end, payload, pushed, webhookUrl || null]
  );

  console.log(`[jobs] ${period} report stored${pushed ? ' and pushed' : ' (no push target / push failed)'}`);
}

function registerJobs() {
  if (process.env.PERIODIC_JOBS_ENABLED !== 'true') {
    console.log('[jobs] PERIODIC_JOBS_ENABLED is not "true" — periodic jobs disabled.');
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
      console.error(`[jobs] invalid cron expression for ${period}: "${spec}" — skipping.`);
      continue;
    }
    cron.schedule(spec, () => {
      runPeriodicReport(period).catch((err) => console.error(`[jobs] ${period} report failed:`, err));
    }, { timezone: tz });
    console.log(`[jobs] registered ${period} report: "${spec}" (${tz})`);
  }
}

module.exports = { registerJobs, runPeriodicReport };

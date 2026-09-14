// PATCH-MARK:phase2-system:v1
'use strict';

const express = require('express');
const { pool } = require('../db/pool');
const { redis } = require('../db/redis');

const router = express.Router();

const SERVICE_NAME = process.env.SERVICE_NAME || 'fb-content-intel-api';
const VERSION = process.env.APP_VERSION || process.env.BUILD_VERSION || process.env.GIT_COMMIT || 'unknown';

// /health = "is the process alive". Deliberately independent of Postgres/
// Redis/anything external — a dependency outage must not make Swarm think
// the container itself is unhealthy and restart it needlessly.
router.get('/health', (req, res) => {
  res.json({ status: 'ok', service: SERVICE_NAME, version: VERSION });
});

// /ready = "can this instance actually serve data requests right now".
router.get('/ready', async (req, res) => {
  const schemaReady = req.app.locals.schemaReady !== false; // undefined (not yet set) is treated as ok, not a failure
  try {
    await pool.query('SELECT 1');
    if (!schemaReady) {
      return res.status(503).json({
        status: 'not_ready', service: SERVICE_NAME, version: VERSION,
        postgres: true, schema: false,
        reason: 'schema_initialization_failed_or_pending',
      });
    }
    res.json({ status: 'ready', service: SERVICE_NAME, version: VERSION, postgres: true, schema: true });
  } catch (err) {
    res.status(503).json({
      status: 'not_ready', service: SERVICE_NAME, version: VERSION,
      postgres: false, schema: schemaReady, error: err.message,
    });
  }
});

router.get('/dependencies', async (req, res) => {
  const deps = { postgres: false, redis: false };
  try { await pool.query('SELECT 1'); deps.postgres = true; } catch (_) { /* reported below */ }
  try { deps.redis = redis.status === 'ready'; } catch (_) { /* reported below */ }
  deps.schema = req.app.locals.schemaReady !== false;
  deps.aiGateway = { url: process.env.AI_GATEWAY_URL || null, note: 'not actively pinged — checked on demand via /v1/enhance' };
  deps.periodicJobs = process.env.PERIODIC_JOBS_ENABLED === 'true';
  res.json(deps);
});

router.get('/version', (req, res) => {
  res.json({ service: SERVICE_NAME, version: VERSION, nodeEnv: process.env.NODE_ENV || 'development' });
});

router.get('/help', (req, res) => {
  res.json({
    service: SERVICE_NAME,
    version: VERSION,
    routes: [
      'POST /v1/ingest/csv (multipart file, ?force=true to bypass file dedup)',
      'POST /v1/ingest/csv-raw (raw csv body, ?force=true to bypass file dedup)',
      'GET  /v1/ingest/history',
      'GET  /v1/posts',
      'GET  /v1/posts/:postId',
      'GET  /v1/reports/summary?period=daily|weekly|monthly&date=',
      'GET  /v1/reports/summary/range?start=&end=',
      'GET  /v1/reports/top?metric=&limit=&postType=&since=',
      'GET  /v1/reports/low?metric=&limit=',
      'GET  /v1/reports/top5?metric=',
      'GET  /v1/reports/worst5?metric=',
      'GET  /v1/reports/stars?limit=',
      'GET  /v1/reports/correlation?x=&y=&since=',
      'GET  /v1/reports/posting-windows?since=',
      'GET  /v1/reports/timeseries?metric=&since=&until=',
      'POST /v1/enhance/:postId',
      'GET  /v1/enhance/:postId/history',
      'POST /v1/enhance/batch/low-performers?metric=&limit=',
      'POST /v1/chat',
      'GET  /ui | /ui/reports',
      'GET  /metrics',
      'GET  /health | /ready | /dependencies | /version',
    ],
  });
});

module.exports = router;


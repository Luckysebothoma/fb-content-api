const express = require('express');
const { pool } = require('../db/pool');
const { redis } = require('../db/redis');

const router = express.Router();

router.get('/health', (req, res) => res.json({ status: 'ok' }));

router.get('/ready', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ready', postgres: true });
  } catch (err) {
    res.status(503).json({ status: 'not_ready', postgres: false, error: err.message });
  }
});

router.get('/dependencies', async (req, res) => {
  const deps = { postgres: false, redis: false };
  try { await pool.query('SELECT 1'); deps.postgres = true; } catch (_) {}
  try { deps.redis = redis.status === 'ready'; } catch (_) {}
  deps.aiGateway = { url: process.env.AI_GATEWAY_URL || null, note: 'not actively pinged — checked on demand via /v1/enhance' };
  deps.periodicJobs = process.env.PERIODIC_JOBS_ENABLED === 'true';
  res.json(deps);
});

router.get('/help', (req, res) => {
  res.json({
    routes: [
      'POST /v1/ingest/csv (multipart file)',
      'POST /v1/ingest/csv-raw (raw csv body)',
      'GET  /v1/posts',
      'GET  /v1/posts/:postId',
      'GET  /v1/reports/summary?period=daily|weekly|monthly&date=',
      'GET  /v1/reports/summary/range?start=&end=',
      'GET  /v1/reports/top?metric=&limit=&postType=&since=',
      'GET  /v1/reports/low?metric=&limit=',
      'GET  /v1/reports/stars?limit=',
      'GET  /v1/reports/correlation?x=&y=&since=',
      'GET  /v1/reports/posting-windows?since=',
      'GET  /v1/reports/timeseries?metric=&since=&until=',
      'POST /v1/enhance/:postId',
      'GET  /v1/enhance/:postId/history',
      'POST /v1/enhance/batch/low-performers?metric=&limit=',
      'GET  /health | /ready | /dependencies',
    ],
  });
});

module.exports = router;

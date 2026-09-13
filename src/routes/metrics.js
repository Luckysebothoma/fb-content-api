const express = require('express');
const client = require('prom-client');

const router = express.Router();
const register = new client.Registry();
client.collectDefaultMetrics({ register });

const chatRequestsTotal = new client.Counter({
  name: 'fb_chat_requests_total',
  help: 'Total /v1/chat requests proxied to Stack 5',
  registers: [register],
});
const ingestRequestsTotal = new client.Counter({
  name: 'fb_ingest_requests_total',
  help: 'Total CSV ingest attempts (upload/raw/inbox)',
  labelNames: ['source', 'status'],
  registers: [register],
});
const dedupSkipsTotal = new client.Counter({
  name: 'fb_dedup_skips_total',
  help: 'Total files skipped due to sha256 duplicate match',
  registers: [register],
});

router.get('/', async (req, res) => {
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
});

module.exports = { router, chatRequestsTotal, ingestRequestsTotal, dedupSkipsTotal };

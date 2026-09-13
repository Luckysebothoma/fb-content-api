const express = require('express');
const { cached } = require('../db/redis');
const analytics = require('../services/analytics');
const { buildPeriodRange } = require('../utils/dateRanges');

const router = express.Router();

// GET /v1/reports/summary?period=daily|weekly|monthly&date=YYYY-MM-DD
router.get('/summary', async (req, res, next) => {
  try {
    const period = ['daily', 'weekly', 'monthly'].includes(req.query.period) ? req.query.period : 'weekly';
    const anchor = req.query.date ? new Date(req.query.date) : new Date();
    const { start, end } = buildPeriodRange(period, anchor);

    const cacheKey = `report:summary:${period}:${start}:${end}`;
    const data = await cached(cacheKey, () => analytics.summaryForRange(start, end), 300);
    res.json({ period, ...data });
  } catch (err) { next(err); }
});

// GET /v1/reports/summary/range?start=YYYY-MM-DD&end=YYYY-MM-DD  (ad-hoc range)
router.get('/summary/range', async (req, res, next) => {
  try {
    const { start, end } = req.query;
    if (!start || !end) {
      return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'start and end (YYYY-MM-DD) are required' } });
    }
    const cacheKey = `report:summary:adhoc:${start}:${end}`;
    const data = await cached(cacheKey, () => analytics.summaryForRange(start, end), 300);
    res.json({ period: 'adhoc', ...data });
  } catch (err) { next(err); }
});

// GET /v1/reports/top?metric=views&limit=10&postType=Photo&since=YYYY-MM-DD
router.get('/top', async (req, res, next) => {
  try {
    const metric = req.query.metric || 'views';
    const limit = Math.min(Number(req.query.limit) || 10, 100);
    const rows = await analytics.topPerformers(metric, limit, {
      postType: req.query.postType,
      since: req.query.since,
    });
    res.json({ metric, limit, posts: rows });
  } catch (err) { next(err); }
});

// GET /v1/reports/low?metric=views&limit=10  — content that needs improvement
router.get('/low', async (req, res, next) => {
  try {
    const metric = req.query.metric || 'views';
    const limit = Math.min(Number(req.query.limit) || 10, 100);
    const rows = await analytics.lowPerformers(metric, limit, {
      postType: req.query.postType,
      since: req.query.since,
    });
    res.json({ metric, limit, posts: rows });
  } catch (err) { next(err); }
});

// GET /v1/reports/stars — the "microscope" view on monetized/starred content
router.get('/stars', async (req, res, next) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 25, 200);
    const rows = await analytics.starContent({ limit });
    res.json({ limit, posts: rows });
  } catch (err) { next(err); }
});

// GET /v1/reports/correlation?x=viewers&y=views&since=YYYY-MM-DD
router.get('/correlation', async (req, res, next) => {
  try {
    const { x, y, since } = req.query;
    if (!x || !y) {
      return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Query params x and y are required metric names' } });
    }
    const result = await analytics.correlateMetrics(x, y, { since });
    res.json(result);
  } catch (err) { next(err); }
});

// GET /v1/reports/posting-windows?since=YYYY-MM-DD — best day/hour to post
router.get('/posting-windows', async (req, res, next) => {
  try {
    const data = await analytics.postingWindowAnalysis({ since: req.query.since });
    res.json(data);
  } catch (err) { next(err); }
});

// GET /v1/reports/timeseries?metric=views&since=&until=
router.get('/timeseries', async (req, res, next) => {
  try {
    const metric = req.query.metric || 'views';
    const rows = await analytics.timeSeries(metric, { since: req.query.since, until: req.query.until });
    res.json({ metric, series: rows });
  } catch (err) { next(err); }
});

module.exports = router;

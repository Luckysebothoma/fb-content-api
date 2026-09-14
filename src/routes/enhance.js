// PATCH-MARK:phase2-enhance:v1
'use strict';

const express = require('express');
const { query } = require('../db/pool');
const { requestEnhancement, enhancementHistory } = require('../services/aiGateway');
const { assertMetric } = require('../services/analytics');

const router = express.Router();

// POST /v1/enhance/:postId — run Stack 5 against one post's content + metrics
router.post('/:postId', async (req, res, next) => {
  try {
    const result = await query(`SELECT * FROM posts WHERE post_id = $1`, [req.params.postId]);
    if (!result.rows.length) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Post not found', requestId: req.requestId } });
    }
    const outcome = await requestEnhancement(result.rows[0]);
    if (!outcome.success) return res.status(502).json(outcome);
    res.status(201).json(outcome);
  } catch (err) { next(err); }
});

// GET /v1/enhance/:postId/history
router.get('/:postId/history', async (req, res, next) => {
  try {
    const rows = await enhancementHistory(req.params.postId, Number(req.query.limit) || 10);
    res.json({ postId: req.params.postId, history: rows });
  } catch (err) { next(err); }
});

// POST /v1/enhance/batch/low-performers?metric=views&limit=10
// Convenience: run AI enhancement across the current worst performers in one call.
//
// SECURITY FIX (this patch): `metric` used to be interpolated directly into
// `ORDER BY ${metric}` with no validation — a classic SQL injection point.
// It's now checked against analytics.js's METRIC_COLUMNS allowlist via
// assertMetric(), which throws a 400 error (caught below and forwarded to
// the centralized error handler) for anything not on that list.
router.post('/batch/low-performers', async (req, res, next) => {
  try {
    const metric = req.query.metric || 'views';
    assertMetric(metric); // throws { status: 400 } for unknown metrics — never reaches the SQL string unvalidated
    const limit = Math.min(Number(req.query.limit) || 5, 25);

    const rows = await query(
      `SELECT * FROM posts ORDER BY ${metric} ASC NULLS FIRST LIMIT $1`,
      [limit]
    );

    const results = [];
    for (const post of rows.rows) {
      const outcome = await requestEnhancement(post);
      results.push({ postId: post.post_id, ...outcome });
    }
    res.status(201).json({ metric, limit, results });
  } catch (err) { next(err); }
});

module.exports = router;


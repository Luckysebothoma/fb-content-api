const express = require('express');
const { pool } = require('../db/pool');
const router = express.Router();

function orderClause(metric) {
  const allowed = ['interactions', 'reactions', 'comments', 'shares', 'views', 'impressions'];
  return allowed.includes(metric) ? metric : 'interactions';
}

router.get('/top5', async (req, res, next) => {
  try {
    const metric = orderClause(req.query.metric);
    const { rows } = await pool.query(
      `SELECT post_id, page_name, title, post_type, publish_time, permalink, ${metric}
       FROM posts ORDER BY ${metric} DESC NULLS LAST LIMIT 5`
    );
    res.json({ metric, rows });
  } catch (err) { next(err); }
});

router.get('/worst5', async (req, res, next) => {
  try {
    const metric = orderClause(req.query.metric);
    const { rows } = await pool.query(
      `SELECT post_id, page_name, title, post_type, publish_time, permalink, ${metric}
       FROM posts ORDER BY ${metric} ASC NULLS LAST LIMIT 5`
    );
    res.json({ metric, rows });
  } catch (err) { next(err); }
});

module.exports = router;

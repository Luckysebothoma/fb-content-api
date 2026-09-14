// PATCH-MARK:phase2-analytics:v1
'use strict';

const { query } = require('../db/pool');

const METRIC_COLUMNS = new Set([
  'comments', 'reactions', 'shares', 'saves', 'interactions',
  'viewers', 'views', 'impressions', 'net_follows',
  'approximate_earnings_usd', 'stars_usd',
  'engagement_rate', 'view_to_impression_ratio', 'save_rate', 'duration_sec',
]);

/**
 * Central allowlist gate for any metric name that will be interpolated
 * into a SQL identifier position (ORDER BY / column list). Every call site
 * in this file — and enhance.js's batch route — must call this before
 * touching the metric string. Throws a 400 error the route layer forwards
 * straight to the error handler.
 */
function assertMetric(name) {
  if (!METRIC_COLUMNS.has(name)) {
    const err = new Error(`Unknown metric "${name}". Valid metrics: ${[...METRIC_COLUMNS].join(', ')}`);
    err.status = 400;
    err.code = 'INVALID_METRIC';
    throw err;
  }
}

/** Executive summary for an arbitrary date range (inclusive). */
async function summaryForRange(startDate, endDate) {
  const totals = await query(
    `SELECT
       COUNT(*)::int                              AS post_count,
       COALESCE(SUM(views),0)::bigint              AS total_views,
       COALESCE(SUM(viewers),0)::bigint            AS total_viewers,
       COALESCE(SUM(impressions),0)::bigint        AS total_impressions,
       COALESCE(SUM(interactions),0)::bigint       AS total_interactions,
       COALESCE(SUM(reactions),0)::bigint          AS total_reactions,
       COALESCE(SUM(comments),0)::bigint           AS total_comments,
       COALESCE(SUM(shares),0)::bigint             AS total_shares,
       COALESCE(SUM(saves),0)::bigint              AS total_saves,
       COALESCE(SUM(net_follows),0)::bigint        AS total_net_follows,
       COALESCE(SUM(approximate_earnings_usd),0)   AS total_earnings_usd,
       COALESCE(SUM(stars_usd),0)                  AS total_stars_usd,
       COALESCE(AVG(engagement_rate),0)            AS avg_engagement_rate,
       COALESCE(AVG(view_to_impression_ratio),0)   AS avg_view_to_impression_ratio
     FROM posts
     WHERE publish_date BETWEEN $1 AND $2`,
    [startDate, endDate]
  );

  const byType = await query(
    `SELECT post_type, COUNT(*)::int AS post_count, COALESCE(SUM(views),0)::bigint AS total_views,
            COALESCE(AVG(engagement_rate),0) AS avg_engagement_rate
     FROM posts
     WHERE publish_date BETWEEN $1 AND $2
     GROUP BY post_type
     ORDER BY total_views DESC`,
    [startDate, endDate]
  );

  const topByViews = await query(
    `SELECT post_id, title, post_type, permalink, publish_time, views, viewers, interactions, engagement_rate
     FROM posts
     WHERE publish_date BETWEEN $1 AND $2
     ORDER BY views DESC NULLS LAST
     LIMIT 5`,
    [startDate, endDate]
  );

  const lowByViews = await query(
    `SELECT post_id, title, post_type, permalink, publish_time, views, viewers, interactions, engagement_rate
     FROM posts
     WHERE publish_date BETWEEN $1 AND $2
     ORDER BY views ASC NULLS FIRST
     LIMIT 5`,
    [startDate, endDate]
  );

  return {
    range: { start: startDate, end: endDate },
    totals: totals.rows[0],
    byPostType: byType.rows,
    topPerformers: topByViews.rows,
    lowPerformers: lowByViews.rows,
  };
}

async function topPerformers(metric, limit = 10, { postType, since } = {}) {
  assertMetric(metric);
  const params = [limit];
  let where = 'WHERE 1=1';
  if (postType) { params.push(postType); where += ` AND post_type = $${params.length}`; }
  if (since) { params.push(since); where += ` AND publish_date >= $${params.length}`; }

  const res = await query(
    `SELECT post_id, title, post_type, permalink, publish_time, ${metric} AS metric_value,
            views, viewers, interactions, reactions, comments, shares, saves,
            approximate_earnings_usd, stars_usd
     FROM posts
     ${where}
     ORDER BY ${metric} DESC NULLS LAST
     LIMIT $1`,
    params
  );
  return res.rows;
}

async function lowPerformers(metric, limit = 10, { postType, since } = {}) {
  assertMetric(metric);
  const params = [limit];
  let where = 'WHERE 1=1';
  if (postType) { params.push(postType); where += ` AND post_type = $${params.length}`; }
  if (since) { params.push(since); where += ` AND publish_date >= $${params.length}`; }

  const res = await query(
    `SELECT post_id, title, post_type, permalink, publish_time, ${metric} AS metric_value,
            views, viewers, interactions, reactions, comments, shares, saves
     FROM posts
     ${where}
     ORDER BY ${metric} ASC NULLS FIRST
     LIMIT $1`,
    params
  );
  return res.rows;
}

/** Posts that earned anything — the "microscope" view on monetized content. */
async function starContent({ limit = 25 } = {}) {
  const res = await query(
    `SELECT post_id, title, post_type, permalink, publish_time, views, viewers, interactions,
            reactions, comments, shares, saves, approximate_earnings_usd, stars_usd,
            engagement_rate
     FROM posts
     WHERE stars_usd > 0 OR approximate_earnings_usd > 0
     ORDER BY (approximate_earnings_usd + stars_usd) DESC
     LIMIT $1`,
    [limit]
  );
  return res.rows;
}

/** Pearson correlation between two numeric metrics across all posts. */
async function correlateMetrics(metricX, metricY, { since } = {}) {
  assertMetric(metricX);
  assertMetric(metricY);

  const params = [];
  let where = `WHERE ${metricX} IS NOT NULL AND ${metricY} IS NOT NULL`;
  if (since) { params.push(since); where += ` AND publish_date >= $${params.length}`; }

  const res = await query(
    `SELECT
       COUNT(*)::int AS n,
       CORR(${metricX}::float, ${metricY}::float) AS pearson_r,
       REGR_SLOPE(${metricY}::float, ${metricX}::float) AS slope,
       REGR_INTERCEPT(${metricY}::float, ${metricX}::float) AS intercept
     FROM posts
     ${where}`,
    params
  );

  return { metricX, metricY, ...res.rows[0] };
}

/** Performance broken down by day-of-week and by hour, to find best posting windows. */
async function postingWindowAnalysis({ since } = {}) {
  const params = [];
  let where = 'WHERE publish_dow IS NOT NULL';
  if (since) { params.push(since); where += ` AND publish_date >= $${params.length}`; }

  const byDow = await query(
    `SELECT publish_dow, COUNT(*)::int AS post_count,
            COALESCE(AVG(views),0) AS avg_views,
            COALESCE(AVG(engagement_rate),0) AS avg_engagement_rate
     FROM posts ${where}
     GROUP BY publish_dow ORDER BY publish_dow`,
    params
  );

  const byHour = await query(
    `SELECT publish_hour, COUNT(*)::int AS post_count,
            COALESCE(AVG(views),0) AS avg_views,
            COALESCE(AVG(engagement_rate),0) AS avg_engagement_rate
     FROM posts ${where}
     GROUP BY publish_hour ORDER BY publish_hour`,
    params
  );

  return { byDayOfWeek: byDow.rows, byHour: byHour.rows };
}

/** Daily time series for a metric, for trend charts. */
async function timeSeries(metric, { since, until } = {}) {
  assertMetric(metric);
  const params = [];
  let where = 'WHERE publish_date IS NOT NULL';
  if (since) { params.push(since); where += ` AND publish_date >= $${params.length}`; }
  if (until) { params.push(until); where += ` AND publish_date <= $${params.length}`; }

  const res = await query(
    `SELECT publish_date, COUNT(*)::int AS post_count, COALESCE(SUM(${metric}),0) AS total,
            COALESCE(AVG(${metric}),0) AS average
     FROM posts ${where}
     GROUP BY publish_date ORDER BY publish_date`,
    params
  );
  return res.rows;
}

module.exports = {
  METRIC_COLUMNS,
  assertMetric,
  summaryForRange,
  topPerformers,
  lowPerformers,
  starContent,
  correlateMetrics,
  postingWindowAnalysis,
  timeSeries,
};


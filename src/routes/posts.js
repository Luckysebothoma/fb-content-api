const express = require('express');
const { query } = require('../db/pool');
const { cached } = require('../db/redis');
const { categorizeRow } = require('../services/columnCategories');

const router = express.Router();

// GET /v1/posts?limit=&offset=&postType=&sortBy=&sortDir=
router.get('/', async (req, res, next) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 20, 200);
    const offset = Number(req.query.offset) || 0;
    const sortBy = ['views', 'viewers', 'interactions', 'engagement_rate', 'publish_time', 'stars_usd']
      .includes(req.query.sortBy) ? req.query.sortBy : 'publish_time';
    const sortDir = req.query.sortDir === 'asc' ? 'ASC' : 'DESC';

    const params = [limit, offset];
    let where = 'WHERE 1=1';
    if (req.query.postType) {
      params.push(req.query.postType);
      where += ` AND post_type = $${params.length}`;
    }
    if (req.query.hashtag) {
      params.push(req.query.hashtag.toLowerCase());
      where += ` AND $${params.length} = ANY(hashtags)`;
    }

    const cacheKey = `posts:list:${JSON.stringify({ limit, offset, sortBy, sortDir, ...req.query })}`;
    const data = await cached(cacheKey, async () => {
      const result = await query(
        `SELECT post_id, permalink, page_name, title, post_type, publish_time, views, viewers,
                impressions, interactions, reactions, comments, shares, saves,
                engagement_rate, approximate_earnings_usd, stars_usd
         FROM posts ${where}
         ORDER BY ${sortBy} ${sortDir} NULLS LAST
         LIMIT $1 OFFSET $2`,
        params
      );
      const countResult = await query(`SELECT COUNT(*)::int AS total FROM posts ${where}`, params.slice(2));
      return { total: countResult.rows[0].total, limit, offset, posts: result.rows };
    }, 60);

    res.json(data);
  } catch (err) { next(err); }
});

// GET /v1/posts/:postId  — full categorized (topic-grouped) view of one post
router.get('/:postId', async (req, res, next) => {
  try {
    const result = await query(`SELECT * FROM posts WHERE post_id = $1`, [req.params.postId]);
    if (!result.rows.length) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Post not found' } });

    const post = result.rows[0];
    res.json({
      postId: post.post_id,
      categories: categorizeRow(post),
      derived: {
        engagement_rate: post.engagement_rate,
        view_to_impression_ratio: post.view_to_impression_ratio,
        save_rate: post.save_rate,
      },
      lastUpdatedAt: post.last_updated_at,
    });
  } catch (err) { next(err); }
});

module.exports = router;

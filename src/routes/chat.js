const express = require('express');
const axios = require('axios');
const { pool } = require('../db/pool');

const router = express.Router();

const AI_GATEWAY_URL = process.env.AI_GATEWAY_URL || 'http://192.168.0.140:4407';
const AI_GATEWAY_TIMEOUT_MS = parseInt(process.env.AI_GATEWAY_TIMEOUT_MS || '15000', 10);
const SESSION_PREFIX = process.env.AI_GATEWAY_SESSION_PREFIX || 'fb-content-';
const MAX_POSTS = parseInt(process.env.CHAT_CONTEXT_MAX_POSTS || '25', 10);

// POST /v1/chat  { message, postIds: [...], sessionId? }
// Builds context from the posts selected in the GUI list and forwards to
// Stack 5's POST /v1/chat (https://github.com/Luckysebothoma/PROMPT-03-AI-INTELLIGENCE-STACK)
router.post('/', async (req, res, next) => {
  try {
    const { message, postIds = [], sessionId } = req.body || {};
    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'message is required' } });
    }

    let contextBlock = '';
    if (Array.isArray(postIds) && postIds.length > 0) {
      const ids = postIds.slice(0, MAX_POSTS);
      const { rows } = await pool.query(
        `SELECT post_id, page_name, title, post_type, publish_time, permalink,
                comments, interactions, reactions, shares, views, impressions
         FROM posts WHERE post_id = ANY($1::text[])`,
        [ids]
      );
      contextBlock = rows.map(r => (
        `Post ${r.post_id} | ${r.page_name} | ${r.post_type} | ${r.publish_time}\n` +
        `Title: ${r.title || ''}\n` +
        `Metrics: comments=${r.comments} interactions=${r.interactions} reactions=${r.reactions} ` +
        `shares=${r.shares} views=${r.views} impressions=${r.impressions}\n` +
        `Permalink: ${r.permalink}`
      )).join('\n---\n');
    }

    const prompt = contextBlock
      ? `Context (selected Facebook posts):\n${contextBlock}\n\nUser question: ${message}`
      : message;

    const session_id = sessionId || `${SESSION_PREFIX}${Date.now()}`;

    const gwResp = await axios.post(
      `${AI_GATEWAY_URL}/v1/chat`,
      { message: prompt, session_id },
      { timeout: AI_GATEWAY_TIMEOUT_MS }
    );

    res.json({
      session_id,
      posts_used: contextBlock ? postIds.slice(0, MAX_POSTS) : [],
      reply: gwResp.data,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;

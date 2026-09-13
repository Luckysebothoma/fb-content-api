const axios = require('axios');
const { query } = require('../db/pool');

const AI_GATEWAY_URL = process.env.AI_GATEWAY_URL || 'http://127.0.0.1:4407';
const TIMEOUT_MS = Number(process.env.AI_GATEWAY_TIMEOUT_MS || 15000);
const SESSION_PREFIX = process.env.AI_GATEWAY_SESSION_PREFIX || 'fb-content-';

/**
 * Builds a structured brief for a post so Stack 5's classifier/worker gets
 * clean signal instead of a raw DB row. Kept in prose because Day 5's
 * /v1/chat takes a single `message` string.
 */
function buildEnhancementPrompt(post) {
  const lines = [
    'You are helping improve Facebook content performance. Analyze this post and suggest concrete improvements.',
    '',
    `Post type: ${post.post_type || 'unknown'}`,
    `Published: ${post.publish_time || 'unknown'}`,
    `Caption: ${(post.title || '').slice(0, 600)}`,
    '',
    'Metrics:',
    `- Viewers: ${post.viewers ?? 0}, Views: ${post.views ?? 0}, Impressions: ${post.impressions ?? 0}`,
    `- Interactions: ${post.interactions ?? 0} (Reactions: ${post.reactions ?? 0}, Comments: ${post.comments ?? 0}, Shares: ${post.shares ?? 0}, Saves: ${post.saves ?? 0})`,
    `- Engagement rate: ${post.engagement_rate ?? 'n/a'}`,
    `- Earnings: $${post.approximate_earnings_usd ?? 0}, Stars: $${post.stars_usd ?? 0}`,
    '',
    'Give: (1) a one-line verdict on how this post performed relative to typical content,',
    '(2) 3 specific, actionable suggestions to improve future posts like this,',
    '(3) one hypothesis for why it performed the way it did.',
  ];
  return lines.join('\n');
}

/**
 * Calls Stack 5's POST /v1/chat and persists the result against the post.
 * Never throws to the caller for upstream failures — returns a structured
 * error object instead, matching Day 5's own normalized-error convention,
 * so a flaky AI gateway never breaks the reporting API around it.
 */
async function requestEnhancement(post) {
  const prompt = buildEnhancementPrompt(post);
  const sessionId = `${SESSION_PREFIX}${post.post_id}`;

  let result;
  try {
    const { data } = await axios.post(
      `${AI_GATEWAY_URL}/v1/chat`,
      { message: prompt, session_id: sessionId },
      { timeout: TIMEOUT_MS }
    );
    result = data;
  } catch (err) {
    const upstream = err.response?.data;
    return {
      success: false,
      error: upstream?.error || {
        code: err.code === 'ECONNABORTED' ? 'TIMEOUT' : 'PROVIDER_UNAVAILABLE',
        message: err.message,
        retryable: true,
      },
    };
  }

  await query(
    `INSERT INTO ai_enhancements
       (post_id, request_id, trace_id, intent, task, worker, provider, model, prompt, response, degraded)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      post.post_id,
      result.request_id || null,
      result.trace_id || null,
      result.intent || null,
      result.task || null,
      result.worker || null,
      result.provider || null,
      result.model || null,
      prompt,
      typeof result.response === 'string' ? result.response : JSON.stringify(result.response),
      Boolean(result.context_degraded || result.degraded),
    ]
  );

  return { success: true, ...result };
}

async function enhancementHistory(postId, limit = 10) {
  const res = await query(
    `SELECT id, request_id, trace_id, intent, task, worker, provider, model, response, degraded, created_at
     FROM ai_enhancements WHERE post_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [postId, limit]
  );
  return res.rows;
}

module.exports = { buildEnhancementPrompt, requestEnhancement, enhancementHistory };

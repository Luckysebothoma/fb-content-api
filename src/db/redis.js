const Redis = require('ioredis');

const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
  lazyConnect: false,
  maxRetriesPerRequest: 2,
  retryStrategy: (times) => Math.min(times * 200, 2000),
});

redis.on('error', (err) => {
  // Redis is a cache, not the source of truth — never let it take the API down.
  console.error('[redis] connection error (continuing without cache):', err.message);
});

const DEFAULT_TTL = Number(process.env.REDIS_CACHE_TTL_SECONDS || 300);

/**
 * Cache-aside helper: try Redis, fall back to `loader()`, and repopulate.
 * Any Redis failure is swallowed — Postgres remains authoritative.
 */
async function cached(key, loader, ttlSeconds = DEFAULT_TTL) {
  try {
    const hit = await redis.get(key);
    if (hit) return JSON.parse(hit);
  } catch (err) {
    console.warn(`[redis] read failed for ${key}:`, err.message);
  }

  const value = await loader();

  try {
    await redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  } catch (err) {
    console.warn(`[redis] write failed for ${key}:`, err.message);
  }

  return value;
}

async function invalidatePrefix(prefix) {
  try {
    const stream = redis.scanStream({ match: `${prefix}*`, count: 100 });
    const keys = [];
    for await (const batch of stream) keys.push(...batch);
    if (keys.length) await redis.del(keys);
  } catch (err) {
    console.warn(`[redis] invalidate failed for ${prefix}:`, err.message);
  }
}

module.exports = { redis, cached, invalidatePrefix };

const { Pool } = require('pg');

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL })
  : new Pool({
      host: process.env.PGHOST || 'localhost',
      port: Number(process.env.PGPORT || 5432),
      user: process.env.PGUSER || 'fb_intel',
      password: process.env.PGPASSWORD || 'fb_intel',
      database: process.env.PGDATABASE || 'fb_content_intel',
    });

pool.on('error', (err) => {
  // Idle client errors shouldn't crash the whole API.
  console.error('[pg] unexpected idle client error', err);
});

async function query(text, params) {
  const start = Date.now();
  const res = await pool.query(text, params);
  const ms = Date.now() - start;
  if (ms > 200) console.warn(`[pg] slow query (${ms}ms): ${text.slice(0, 120)}`);
  return res;
}

module.exports = { pool, query };

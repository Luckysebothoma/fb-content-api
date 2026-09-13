const fs = require('fs');
const path = require('path');
const { pool } = require('./pool');

const RETRY_MS = Number(process.env.SCHEMA_RETRY_MS || 5000);
const MAX_ATTEMPTS = Number(process.env.SCHEMA_MAX_ATTEMPTS || 12); // ~1 min at 5s

function loadSql(file) {
  const p = path.join(__dirname, file);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
}

/**
 * Checks Postgres is reachable and applies schema.sql + schema_dedup.sql
 * (both are idempotent CREATE TABLE IF NOT EXISTS). Runs in the background
 * after the HTTP server is already listening — never blocks or crashes
 * server startup. GET /ready reflects live DB status independently.
 */
async function ensureSchema() {
  const files = ['schema.sql', 'schema_dedup.sql'].map(loadSql).filter(Boolean);

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      await pool.query('SELECT 1');
      for (const sql of files) {
        await pool.query(sql);
      }
      console.log(`[schema] verified/applied (${files.length} file(s)) on attempt ${attempt}.`);
      return true;
    } catch (err) {
      console.warn(`[schema] attempt ${attempt}/${MAX_ATTEMPTS} failed: ${err.message}`);
      if (attempt === MAX_ATTEMPTS) {
        console.error('[schema] giving up — API stays up, but data endpoints will fail until DB is reachable and migrated manually (npm run migrate).');
        return false;
      }
      await new Promise((r) => setTimeout(r, RETRY_MS));
    }
  }
}

module.exports = { ensureSchema };

// PATCH-MARK:phase2-csvingest:v1
'use strict';

const path = require('path');
const fsp = require('fs').promises;
const crypto = require('crypto');
const { parse } = require('csv-parse/sync');
const { query } = require('../db/pool');
const { CSV_HEADER_TO_FIELD } = require('./columnCategories');
const { invalidatePrefix } = require('../db/redis');
const logger = require('./logger').child({ component: 'csvIngest' });

/** Facebook exports use "--" / "" / "N/A" as "no value". */
function toNumber(raw) {
  if (raw === undefined || raw === null) return 0;
  const s = String(raw).trim();
  if (s === '' || s === '--' || s.toUpperCase() === 'N/A') return 0;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function toNullableText(raw) {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (s === '' || s === '--') return null;
  return s;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Facebook "Publish time" export format: MM/DD/YYYY HH:mm, given in the
 * Page's local timezone (this deployment: Africa/Johannesburg per
 * CRON_TZ), NOT UTC.
 *
 * Timezone-correctness note (fixed in this patch): we intentionally build
 * the Date with Date.UTC(...) using the raw numbers exactly as exported,
 * rather than the local `new Date(y,m,d,h,min)` constructor. The local
 * constructor's behavior depends on the *server process's* TZ setting —
 * if a container ever runs with TZ=Africa/Johannesburg (matching
 * CRON_TZ), the local constructor would additionally apply a UTC-2h
 * conversion on top of numbers that are already local time, silently
 * shifting `publish_date` back a calendar day for early-morning posts.
 * Anchoring to Date.UTC() with the raw numbers means the stored instant
 * and every derived field (publish_date/publish_dow/publish_hour) are
 * 100% independent of the server's TZ environment variable and always
 * match the calendar date/time as reported by the export. This does not
 * change previously-ingested data's semantics unless the API was
 * previously run with a non-UTC TZ env var; if it was, re-ingest affected
 * exports to correct `publish_date`.
 */
function parsePublishTime(raw) {
  const s = toNullableText(raw);
  if (!s) return null;
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})/);
  if (!m) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const [, mm, dd, yyyy, hh, min] = m;
  return new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(min)));
}

/**
 * The "Title" cell in this export is a multi-line block:
 *   line 1: headline
 *   ...body paragraph(s)...
 *   last line: space-separated hashtags
 * We keep the full text as `title` and additionally extract hashtags into
 * their own array so they're queryable (topics/tagging).
 */
function extractHashtags(titleBlock) {
  if (!titleBlock) return [];
  const matches = titleBlock.match(/#[\p{L}0-9_]+/gu);
  if (!matches) return [];
  return [...new Set(matches.map((h) => h.toLowerCase()))];
}

function normalizeHeader(h) {
  return String(h || '').trim().toLowerCase();
}

/**
 * Maps a single parsed CSV record (object keyed by raw header) into the
 * flat shape that matches the `posts` table, using the topic taxonomy's
 * header lookup so column categorization and ingestion never drift apart.
 */
function mapRecord(record) {
  const byDbColumn = {};
  for (const [rawHeader, rawValue] of Object.entries(record)) {
    const hit = CSV_HEADER_TO_FIELD[normalizeHeader(rawHeader)];
    if (hit) byDbColumn[hit.dbColumn] = rawValue;
  }

  const publishTime = parsePublishTime(byDbColumn.publish_time);
  const title = toNullableText(byDbColumn.title);

  const views = toNumber(byDbColumn.views);
  const impressions = toNumber(byDbColumn.impressions);
  const interactions = toNumber(byDbColumn.interactions);
  const saves = toNumber(byDbColumn.saves);

  // Derived purely from the UTC-anchored publish_time (see parsePublishTime
  // doc comment) so these are stable regardless of server TZ.
  const publishDate = publishTime
    ? `${publishTime.getUTCFullYear()}-${pad2(publishTime.getUTCMonth() + 1)}-${pad2(publishTime.getUTCDate())}`
    : null;
  const publishDow = publishTime ? publishTime.getUTCDay() : null;
  const publishHour = publishTime ? publishTime.getUTCHours() : null;

  return {
    post_id: toNullableText(byDbColumn.post_id),
    page_id: toNullableText(byDbColumn.page_id),
    page_name: toNullableText(byDbColumn.page_name),
    permalink: toNullableText(byDbColumn.permalink),

    title,
    post_type: toNullableText(byDbColumn.post_type),
    duration_sec: toNumber(byDbColumn.duration_sec),
    hashtags: extractHashtags(title),

    publish_time: publishTime,
    publish_date: publishDate,
    publish_dow: publishDow,
    publish_hour: publishHour,
    date_label: toNullableText(byDbColumn.date_label),

    comments: toNumber(byDbColumn.comments),
    reactions: toNumber(byDbColumn.reactions),
    shares: toNumber(byDbColumn.shares),
    saves,
    interactions,

    distribution: toNullableText(byDbColumn.distribution),
    viewers: toNumber(byDbColumn.viewers),
    views,
    impressions,
    net_follows: toNumber(byDbColumn.net_follows),

    approximate_earnings_usd: toNumber(byDbColumn.approximate_earnings_usd),
    stars_usd: toNumber(byDbColumn.stars_usd),

    data_comment: toNullableText(byDbColumn.data_comment),

    engagement_rate: views > 0 ? interactions / views : null,
    view_to_impression_ratio: impressions > 0 ? views / impressions : null,
    save_rate: views > 0 ? saves / views : null,

    raw: record,
  };
}

const UPSERT_SQL = `
INSERT INTO posts (
  post_id, page_id, page_name, permalink,
  title, post_type, duration_sec, hashtags,
  publish_time, publish_date, publish_dow, publish_hour, date_label,
  comments, reactions, shares, saves, interactions,
  distribution, viewers, views, impressions, net_follows,
  approximate_earnings_usd, stars_usd,
  data_comment,
  engagement_rate, view_to_impression_ratio, save_rate,
  raw, source_import_id, last_updated_at
) VALUES (
  $1,$2,$3,$4,
  $5,$6,$7,$8,
  $9,$10,$11,$12,$13,
  $14,$15,$16,$17,$18,
  $19,$20,$21,$22,$23,
  $24,$25,
  $26,
  $27,$28,$29,
  $30,$31, now()
)
ON CONFLICT (post_id) DO UPDATE SET
  page_id = EXCLUDED.page_id,
  page_name = EXCLUDED.page_name,
  permalink = EXCLUDED.permalink,
  title = EXCLUDED.title,
  post_type = EXCLUDED.post_type,
  duration_sec = EXCLUDED.duration_sec,
  hashtags = EXCLUDED.hashtags,
  publish_time = EXCLUDED.publish_time,
  publish_date = EXCLUDED.publish_date,
  publish_dow = EXCLUDED.publish_dow,
  publish_hour = EXCLUDED.publish_hour,
  date_label = EXCLUDED.date_label,
  comments = EXCLUDED.comments,
  reactions = EXCLUDED.reactions,
  shares = EXCLUDED.shares,
  saves = EXCLUDED.saves,
  interactions = EXCLUDED.interactions,
  distribution = EXCLUDED.distribution,
  viewers = EXCLUDED.viewers,
  views = EXCLUDED.views,
  impressions = EXCLUDED.impressions,
  net_follows = EXCLUDED.net_follows,
  approximate_earnings_usd = EXCLUDED.approximate_earnings_usd,
  stars_usd = EXCLUDED.stars_usd,
  data_comment = EXCLUDED.data_comment,
  engagement_rate = EXCLUDED.engagement_rate,
  view_to_impression_ratio = EXCLUDED.view_to_impression_ratio,
  save_rate = EXCLUDED.save_rate,
  raw = EXCLUDED.raw,
  source_import_id = EXCLUDED.source_import_id,
  last_updated_at = now()
RETURNING (xmax = 0) AS inserted;
`;

function sha256Of(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

async function findExistingSuccessfulFile(sha256) {
  const res = await query(
    `SELECT id, csv_import_id FROM processed_files WHERE sha256 = $1 AND status = 'success' LIMIT 1`,
    [sha256]
  );
  return res.rows[0] || null;
}

async function recordProcessedFile({ filename, sha256, rowCount, status, csvImportId }) {
  try {
    await query(
      `INSERT INTO processed_files (filename, sha256, row_count, status, csv_import_id)
       VALUES ($1,$2,$3,$4,$5)`,
      [filename, sha256, rowCount || 0, status, csvImportId || null]
    );
  } catch (err) {
    // The dedup ledger is best-effort observability, not the source of
    // truth for post data — never fail ingestion because of it.
    logger.warn('processed_files_record_failed', { filename, status, err });
  }
}

/**
 * Ingest CSV text and upsert rows by Post ID (row-level dedup, unconditional
 * — a post's metrics simply refresh on every re-ingest).
 *
 * File-level dedup (this patch): before parsing, the SHA-256 of the exact
 * CSV text is checked against `processed_files`. If an identical file was
 * already ingested successfully, ingestion is skipped by default — pass
 * `{ force: true }` to re-run it anyway (Post ID upsert still guarantees
 * no duplicate post rows even when forced).
 *
 * @param {string} csvText
 * @param {string} filename
 * @param {{ source?: string, force?: boolean }} opts
 */
async function ingestCsv(csvText, filename = 'upload.csv', opts = {}) {
  const source = opts.source || 'unknown';
  const force = Boolean(opts.force);
  const startedAt = Date.now();
  const sha256 = sha256Of(csvText);

  if (!force) {
    const existing = await findExistingSuccessfulFile(sha256);
    if (existing) {
      logger.info('csv_ingestion_skipped_duplicate', { filename, source, sha256 });
      await recordProcessedFile({ filename, sha256, status: 'skipped_duplicate' });
      return {
        importId: null, rowCount: 0, inserted: 0, updated: 0, skipped: 0,
        dedup: true, sha256, reason: 'duplicate_file',
      };
    }
  }

  let records;
  try {
    records = parse(csvText, {
      columns: true,
      skip_empty_lines: true,
      relax_column_count: true,
      trim: false, // titles legitimately contain leading/trailing whitespace across lines
    });
  } catch (err) {
    logger.error('csv_parse_failed', { filename, source, err });
    await recordProcessedFile({ filename, sha256, status: 'failed' });
    throw err;
  }

  const importRow = await query(
    `INSERT INTO csv_imports (filename, row_count) VALUES ($1, $2) RETURNING id`,
    [filename, records.length]
  );
  const importId = importRow.rows[0].id;
  logger.info('csv_ingestion_started', { filename, source, importId, rowsParsed: records.length });

  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  try {
    for (const record of records) {
      const mapped = mapRecord(record);
      if (!mapped.post_id) {
        skipped += 1;
        continue;
      }

      const res = await query(UPSERT_SQL, [
        mapped.post_id, mapped.page_id, mapped.page_name, mapped.permalink,
        mapped.title, mapped.post_type, mapped.duration_sec, mapped.hashtags,
        mapped.publish_time, mapped.publish_date, mapped.publish_dow, mapped.publish_hour, mapped.date_label,
        mapped.comments, mapped.reactions, mapped.shares, mapped.saves, mapped.interactions,
        mapped.distribution, mapped.viewers, mapped.views, mapped.impressions, mapped.net_follows,
        mapped.approximate_earnings_usd, mapped.stars_usd,
        mapped.data_comment,
        mapped.engagement_rate, mapped.view_to_impression_ratio, mapped.save_rate,
        mapped.raw, importId,
      ]);

      if (res.rows[0].inserted) inserted += 1;
      else updated += 1;
    }
  } catch (err) {
    logger.error('csv_ingestion_failed', { filename, source, importId, err });
    await recordProcessedFile({ filename, sha256, rowCount: records.length, status: 'failed', csvImportId: importId });
    throw err;
  }

  await query(
    `UPDATE csv_imports SET inserted_count=$1, updated_count=$2, skipped_count=$3 WHERE id=$4`,
    [inserted, updated, skipped, importId]
  );

  // Any cached reports/summaries are now stale.
  await invalidatePrefix('report:');
  await invalidatePrefix('posts:');

  await recordProcessedFile({ filename, sha256, rowCount: records.length, status: 'success', csvImportId: importId });

  const durationMs = Date.now() - startedAt;
  logger.info('csv_ingestion_completed', {
    filename, source, importId,
    rowsParsed: records.length, rowsInserted: inserted, rowsUpdated: updated, rowsSkipped: skipped,
    durationMs,
  });

  return { importId, rowCount: records.length, inserted, updated, skipped, sha256 };
}

/**
 * Reads a CSV file from disk and ingests it through the same `ingestCsv()`
 * path used by the HTTP upload/raw routes — the inbox watcher's only job
 * is to read the file and forward `source`/`force`, never a second
 * competing ingestion implementation.
 *
 * @param {string} filePath
 * @param {{ source?: string, force?: boolean }} opts
 */
async function ingestCsvFile(filePath, opts = {}) {
  const text = await fsp.readFile(filePath, 'utf8');
  const filename = path.basename(filePath);
  return ingestCsv(text, filename, opts);
}

module.exports = { ingestCsv, ingestCsvFile, mapRecord, extractHashtags, toNumber, parsePublishTime };


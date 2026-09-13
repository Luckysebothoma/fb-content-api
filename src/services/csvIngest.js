const { parse } = require('csv-parse/sync');
const { query } = require('../db/pool');
const { CSV_HEADER_TO_FIELD } = require('./columnCategories');
const { invalidatePrefix } = require('../db/redis');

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

/** Facebook "Publish time" export format: MM/DD/YYYY HH:mm */
function parsePublishTime(raw) {
  const s = toNullableText(raw);
  if (!s) return null;
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})/);
  if (!m) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const [, mm, dd, yyyy, hh, min] = m;
  return new Date(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(min));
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
    publish_date: publishTime ? publishTime.toISOString().slice(0, 10) : null,
    publish_dow: publishTime ? publishTime.getDay() : null,
    publish_hour: publishTime ? publishTime.getHours() : null,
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

/**
 * Ingest a CSV buffer/string. Returns a summary the caller can log /
 * persist to csv_imports.
 */
async function ingestCsv(csvText, filename = 'upload.csv') {
  const records = parse(csvText, {
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
    trim: false, // titles legitimately contain leading/trailing whitespace across lines
  });

  const importRow = await query(
    `INSERT INTO csv_imports (filename, row_count) VALUES ($1, $2) RETURNING id`,
    [filename, records.length]
  );
  const importId = importRow.rows[0].id;
  console.log(`[ingest] parsed :  rows -> import #`);

  let inserted = 0;
  let updated = 0;
  let skipped = 0;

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

  await query(
    `UPDATE csv_imports SET inserted_count=$1, updated_count=$2, skipped_count=$3 WHERE id=$4`,
    [inserted, updated, skipped, importId]
  );

  // Any cached reports/summaries are now stale.
  await invalidatePrefix('report:');
  await invalidatePrefix('posts:');

  console.log(`[ingest] committed : inserted= updated= skipped=`);
  return { importId, rowCount: records.length, inserted, updated, skipped };
}

module.exports = { ingestCsv, mapRecord, extractHashtags, toNumber, parsePublishTime };

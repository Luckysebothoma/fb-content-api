/**
 * Every column in the Facebook Page content-performance CSV export, grouped
 * into topics. This is the single source of truth used to:
 *   1. Shape the "categorized" post detail view (GET /v1/posts/:postId)
 *   2. Decide which fields feed which report (identity fields never appear
 *      in metrics aggregates; monetization is broken out for "star" content).
 *   3. Drive the AI-enhancement prompt builder, so Stack 5 gets a clean,
 *      labeled brief instead of a raw row dump.
 *
 * dbColumn -> the posts table column
 * csvHeader -> the exact header text as exported by Facebook, for ingest mapping
 */

const CATEGORIES = {
  identity: {
    label: 'Identity',
    description: 'Who/what the content is and where it lives.',
    fields: [
      { dbColumn: 'post_id', csvHeader: 'Post ID' },
      { dbColumn: 'page_id', csvHeader: 'Page ID' },
      { dbColumn: 'page_name', csvHeader: 'Page name' },
      { dbColumn: 'permalink', csvHeader: 'Permalink' },
    ],
  },

  content: {
    label: 'Content',
    description: 'The creative itself — caption, format, length.',
    fields: [
      { dbColumn: 'title', csvHeader: 'Title' },
      { dbColumn: 'post_type', csvHeader: 'Post type' },
      { dbColumn: 'duration_sec', csvHeader: 'Duration (sec)' },
      { dbColumn: 'hashtags', csvHeader: null }, // derived from title
    ],
  },

  timing: {
    label: 'Timing',
    description: 'When it was posted — drives day/hour/date correlation.',
    fields: [
      { dbColumn: 'publish_time', csvHeader: 'Publish time' },
      { dbColumn: 'publish_date', csvHeader: null }, // derived
      { dbColumn: 'publish_dow', csvHeader: null }, // derived
      { dbColumn: 'publish_hour', csvHeader: null }, // derived
      { dbColumn: 'date_label', csvHeader: 'Date' },
    ],
  },

  engagement: {
    label: 'Engagement',
    description: 'How people actively responded to the content.',
    fields: [
      { dbColumn: 'comments', csvHeader: 'Comments' },
      { dbColumn: 'reactions', csvHeader: 'Reactions' },
      { dbColumn: 'shares', csvHeader: 'Shares' },
      { dbColumn: 'saves', csvHeader: 'Saves' },
      { dbColumn: 'interactions', csvHeader: 'Interactions' },
    ],
  },

  reach: {
    label: 'Reach',
    description: 'How far the content traveled and to how many unique people.',
    fields: [
      { dbColumn: 'distribution', csvHeader: 'Distribution' },
      { dbColumn: 'viewers', csvHeader: 'Viewers' },
      { dbColumn: 'views', csvHeader: 'Views' },
      { dbColumn: 'impressions', csvHeader: 'Impressions' },
      { dbColumn: 'net_follows', csvHeader: 'Net follows' },
    ],
  },

  monetization: {
    label: 'Monetization',
    description: 'Direct earnings signal for the post — the "star" lens.',
    fields: [
      { dbColumn: 'approximate_earnings_usd', csvHeader: 'Approximate earnings (USD)' },
      { dbColumn: 'stars_usd', csvHeader: 'Stars (USD)' },
    ],
  },

  meta: {
    label: 'Meta',
    description: "Export bookkeeping fields that aren't performance signals.",
    fields: [{ dbColumn: 'data_comment', csvHeader: 'Data comment' }],
  },
};

// Flat lookup: csvHeader (lowercased, trimmed) -> { category, dbColumn }
const CSV_HEADER_TO_FIELD = {};
for (const [categoryKey, cat] of Object.entries(CATEGORIES)) {
  for (const field of cat.fields) {
    if (field.csvHeader) {
      CSV_HEADER_TO_FIELD[field.csvHeader.trim().toLowerCase()] = {
        category: categoryKey,
        dbColumn: field.dbColumn,
      };
    }
  }
}

function categorizeRow(flatRow) {
  const out = {};
  for (const [categoryKey, cat] of Object.entries(CATEGORIES)) {
    out[categoryKey] = { label: cat.label, fields: {} };
    for (const field of cat.fields) {
      out[categoryKey].fields[field.dbColumn] = flatRow[field.dbColumn];
    }
  }
  return out;
}

module.exports = { CATEGORIES, CSV_HEADER_TO_FIELD, categorizeRow };

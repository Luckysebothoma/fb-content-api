-- ============================================================================
-- Facebook Content Intelligence API — schema
-- Post ID is the durable, unique key for a piece of content. Every table that
-- describes a post hangs off posts.post_id.
-- ============================================================================

CREATE TABLE IF NOT EXISTS csv_imports (
    id              BIGSERIAL PRIMARY KEY,
    filename        TEXT NOT NULL,
    row_count       INTEGER NOT NULL DEFAULT 0,
    inserted_count  INTEGER NOT NULL DEFAULT 0,
    updated_count   INTEGER NOT NULL DEFAULT 0,
    skipped_count   INTEGER NOT NULL DEFAULT 0,
    imported_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per Facebook post. Columns are grouped below by the topic
-- taxonomy used throughout the API (see src/services/columnCategories.js) —
-- the grouping is enforced in application code, not in the table structure,
-- so the raw CSV shape stays a straightforward 1:1 mapping.
CREATE TABLE IF NOT EXISTS posts (
    -- ===== Identity =====
    post_id                 TEXT PRIMARY KEY,
    page_id                 TEXT,
    page_name               TEXT,
    permalink               TEXT,

    -- ===== Content =====
    title                   TEXT,          -- full caption block (headline + body + hashtags)
    post_type               TEXT,          -- Photo, Video, Reel, Link, Status...
    duration_sec            NUMERIC,
    hashtags                TEXT[],        -- extracted from title at ingest time

    -- ===== Timing =====
    publish_time            TIMESTAMPTZ,
    publish_date            DATE,          -- generated from publish_time, used for correlation/date rollups
    publish_dow             SMALLINT,      -- 0=Sunday .. 6=Saturday
    publish_hour            SMALLINT,
    date_label              TEXT,          -- raw "Date" column value from the export (often "Lifetime")

    -- ===== Engagement =====
    comments                INTEGER DEFAULT 0,
    reactions               INTEGER DEFAULT 0,
    shares                  INTEGER DEFAULT 0,
    saves                   INTEGER DEFAULT 0,
    interactions            INTEGER DEFAULT 0,

    -- ===== Reach =====
    distribution            TEXT,          -- raw value (Facebook sometimes exports "--" / organic-paid label)
    viewers                 INTEGER DEFAULT 0,
    views                   INTEGER DEFAULT 0,
    impressions             INTEGER DEFAULT 0,
    net_follows             INTEGER DEFAULT 0,

    -- ===== Monetization =====
    approximate_earnings_usd NUMERIC DEFAULT 0,
    stars_usd                NUMERIC DEFAULT 0,

    -- ===== Meta =====
    data_comment            TEXT,

    -- ===== Derived / computed (kept on the row so reporting queries stay cheap) =====
    engagement_rate          NUMERIC,       -- interactions / NULLIF(views,0)
    view_to_impression_ratio NUMERIC,       -- views / NULLIF(impressions,0)
    save_rate                NUMERIC,       -- saves / NULLIF(views,0)

    -- ===== Bookkeeping =====
    raw                     JSONB,          -- full original row, for anything not modeled above
    first_seen_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    source_import_id        BIGINT REFERENCES csv_imports(id)
);

CREATE INDEX IF NOT EXISTS idx_posts_publish_date   ON posts (publish_date);
CREATE INDEX IF NOT EXISTS idx_posts_views          ON posts (views DESC);
CREATE INDEX IF NOT EXISTS idx_posts_viewers        ON posts (viewers DESC);
CREATE INDEX IF NOT EXISTS idx_posts_engagement     ON posts (engagement_rate DESC);
CREATE INDEX IF NOT EXISTS idx_posts_stars          ON posts (stars_usd DESC) WHERE stars_usd > 0;
CREATE INDEX IF NOT EXISTS idx_posts_post_type      ON posts (post_type);
CREATE INDEX IF NOT EXISTS idx_posts_hashtags       ON posts USING GIN (hashtags);

-- AI content-enhancement suggestions, generated via Stack 5 (AI Intelligence
-- Stack, Day 5 /v1/chat). One post can accumulate a history of runs.
CREATE TABLE IF NOT EXISTS ai_enhancements (
    id              BIGSERIAL PRIMARY KEY,
    post_id         TEXT NOT NULL REFERENCES posts(post_id) ON DELETE CASCADE,
    request_id      TEXT,
    trace_id        TEXT,
    intent          TEXT,
    task            TEXT,
    worker          TEXT,
    provider        TEXT,
    model           TEXT,
    prompt          TEXT,
    response        TEXT,
    degraded        BOOLEAN DEFAULT false,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_enhancements_post_id ON ai_enhancements (post_id, created_at DESC);

-- Snapshot of generated periodic reports (daily/weekly/monthly), so the
-- cron jobs have an audit trail and the API can serve "last report" fast
-- without recomputing, even before Redis is warm.
CREATE TABLE IF NOT EXISTS report_runs (
    id              BIGSERIAL PRIMARY KEY,
    period          TEXT NOT NULL,      -- 'daily' | 'weekly' | 'monthly' | 'adhoc'
    range_start     DATE NOT NULL,
    range_end       DATE NOT NULL,
    payload         JSONB NOT NULL,
    pushed          BOOLEAN DEFAULT false,
    push_target     TEXT,
    generated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_report_runs_period ON report_runs (period, generated_at DESC);

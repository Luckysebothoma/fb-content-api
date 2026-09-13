# FB Content Intelligence API

A tiny Node/Express API that ingests Facebook Page content-performance CSV
exports (Meta Business Suite "content" export) into Postgres, caches
reporting through Redis, and exposes observability, reporting, correlation
and AI content-enhancement endpoints — keyed by **Post ID**.

Tested end-to-end against the real export format during build (see
`scripts/sample.csv`, taken from the columns/format actually provided).

## Why it's shaped this way

- **Post ID is the primary key everywhere.** Ingest is an upsert
  (`ON CONFLICT (post_id) DO UPDATE`), so re-running the same export, or a
  fresher export of the same Page, never creates duplicates — it just
  refreshes metrics. This is also the join key every other endpoint
  (`/v1/enhance/:postId`, `/v1/posts/:postId`) hangs off.
- **Every CSV column is categorized into a topic** (`src/services/columnCategories.js`):
  Identity, Content, Timing, Engagement, Reach, Monetization, Meta. This
  taxonomy is the single source of truth used both to shape the
  categorized post-detail response and to map incoming CSV headers to DB
  columns, so ingestion and reporting can't drift apart.
- **Postgres is authoritative, Redis is cache-aside only.** Every cache
  read (`src/db/redis.js` `cached()`) falls through to Postgres on a miss
  or on any Redis error — losing Redis costs a warm-up round trip, never
  data.
- **Periodic jobs are entirely `.env`-gated.** `PERIODIC_JOBS_ENABLED=true`
  is the single switch; when it's unset/false the scheduler registers
  nothing (see the boot log). When enabled, daily/weekly/monthly reports
  are generated on cron, always stored in `report_runs`, and *additionally*
  pushed to `INTERNAL_WEBHOOK_URL` if that's set — so the push is
  opportunistic but the report itself is never lost.
- **Stack 5 integration is isolated and fails soft.** `src/services/aiGateway.js`
  calls your AI Intelligence Stack's `POST /v1/chat` (Day 5) with a
  structured per-post brief. Any upstream failure returns a normalized
  `{ success:false, error:{ code, message, retryable } }` shape — matching
  Day 5's own error convention — instead of throwing, so a flaky AI gateway
  never takes down reporting.

## Quick start (Docker)

```bash
cp .env.example .env
# edit .env: set AI_GATEWAY_URL to your Stack 5 deployment, set
# INTERNAL_WEBHOOK_URL + PERIODIC_JOBS_ENABLED=true if you want cron pushes.

docker compose up -d --build     # postgres + redis + api
docker compose exec api npm run migrate
```

## Quick start (bare metal, what was used to validate this build)

```bash
npm install
cp .env.example .env
npm run migrate                  # applies src/db/schema.sql
npm start                        # listens on PORT (default 4500)
```

Smoke test everything end-to-end:

```bash
BASE_URL=http://localhost:4500 bash scripts/smoke-test.sh
```

## Ingesting a CSV export

```bash
curl -X POST http://localhost:4500/v1/ingest/csv \
  -F "file=@/path/to/facebook_content_export.csv"
```

Or pipe raw CSV text (handy from a cron/n8n job pulling the export some
other way):

```bash
curl -X POST "http://localhost:4500/v1/ingest/csv-raw?filename=weekly.csv" \
  -H "Content-Type: text/csv" --data-binary @export.csv
```

## API surface

| Method | Path | Purpose |
|---|---|---|
| POST | `/v1/ingest/csv` | Upload a CSV export (multipart `file`), upserts by Post ID |
| POST | `/v1/ingest/csv-raw` | Same, as a raw text body |
| GET | `/v1/posts` | List posts, filter by `postType`/`hashtag`, sort, paginate |
| GET | `/v1/posts/:postId` | Full post, fields grouped by topic category |
| GET | `/v1/reports/summary?period=daily\|weekly\|monthly&date=` | Executive summary for the period containing `date` |
| GET | `/v1/reports/summary/range?start=&end=` | Ad-hoc range summary |
| GET | `/v1/reports/top?metric=&limit=&postType=&since=` | Best performers by any numeric metric |
| GET | `/v1/reports/low?metric=&limit=` | Worst performers — what to fix next |
| GET | `/v1/reports/stars?limit=` | Microscope view: posts with earnings/Stars > 0 |
| GET | `/v1/reports/correlation?x=&y=&since=` | Pearson r, slope, intercept between two metrics |
| GET | `/v1/reports/posting-windows?since=` | Avg views/engagement by day-of-week and hour |
| GET | `/v1/reports/timeseries?metric=&since=&until=` | Daily series for charting trends |
| POST | `/v1/enhance/:postId` | Run Stack 5 AI enhancement for one post, store result |
| GET | `/v1/enhance/:postId/history` | Past AI enhancement runs for a post |
| POST | `/v1/enhance/batch/low-performers?metric=&limit=` | Run AI enhancement across current worst performers |
| GET | `/health` \| `/ready` \| `/dependencies` \| `/help` | Ops endpoints |

Valid `metric` values: `comments, reactions, shares, saves, interactions,
viewers, views, impressions, net_follows, approximate_earnings_usd,
stars_usd, engagement_rate, view_to_impression_ratio, save_rate, duration_sec`.

## Data model

See `src/db/schema.sql`:

- `posts` — one row per Post ID, columns grouped by topic (see comments in file), plus derived `engagement_rate`, `view_to_impression_ratio`, `save_rate`, and a `raw` JSONB fallback for anything not explicitly modeled.
- `csv_imports` — audit trail of every ingest run (row/insert/update/skip counts).
- `ai_enhancements` — history of Stack 5 runs per post (intent, worker, provider, model, response).
- `report_runs` — every generated daily/weekly/monthly report, whether or not the internal push succeeded.

## Extending this

- **New metric to categorize:** add it to `src/services/columnCategories.js`
  under the right topic, add the column in `schema.sql`, map it in
  `csvIngest.js`'s `mapRecord()`, and add it to `analytics.js`'s
  `METRIC_COLUMNS` if reports/correlation should cover it.
- **New periodic cadence:** add a `CRON_*` env var and a line in
  `src/jobs/scheduler.js`'s `specs` object.
- **Swap the AI backend:** everything Stack-5-specific lives in
  `src/services/aiGateway.js` — the rest of the API only calls
  `requestEnhancement(post)`.
# fb-content-api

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

<!-- PATCH-MARK:phase2-readme:v1 -->
## Phase 2 patch notes (applied by patch-fb-content-api.sh)

This section documents what changed when `patch-fb-content-api.sh` was run
against this repository, and corrects a couple of claims from the original
README.

### Corrected: this repo's `docker-compose.yml` does NOT run its own Postgres/Redis

`docker-compose.yml` and `docker-stack.yml` both join an **external**
`databases` network and point `PGHOST`/`REDIS_URL` at containers that must
already be running on that network (this deployment: `hp-server`, external
Postgres/Redis, image pushed to `192.168.0.140:5000`). Running
`docker compose up` here does **not** provision a database for you — it
only starts the API container, which will retry connecting to Postgres
(`ensureSchema`'s built-in backoff) until the external DB is reachable.

`docker compose` (this repo's single-container `api` service against an
external network) and `docker stack deploy` (`docker-stack.yml`, Swarm
mode with `deploy:`/replica/restart-policy semantics) are two different
deployment paths for the same image — use compose for local iteration
against the shared `databases` network, and Swarm for the `hp-server`
production deployment (`fb-content-intel_api`).

### Startup order (race condition fixed)

Boot now proceeds strictly: config → logger → **verify Postgres/schema**
→ start HTTP server → register cron jobs → start inbox watcher → ready.
The inbox watcher will not start at all if schema verification fails
after its retry budget (`SCHEMA_RETRY_MS` / `SCHEMA_MAX_ATTEMPTS`) —
`/ready` will report `503 { status: "not_ready", schema: false }` in that
case, `/health` still reports `200 ok` (the process itself is alive).

### Structured logging

`src/services/logger.js` — JSON lines in production
(`NODE_ENV=production`), readable single-line output otherwise. Controlled
by `LOG_LEVEL` (`debug|info|warn|error`, default `info`). Every log line
includes `service`, `env`, `pid`, `event`, and a `requestId` where
applicable. Secrets (passwords, tokens, connection strings, auth headers)
are redacted automatically — see `REDACT_KEYS` in that file. Stable event
names used throughout (`application_start`, `schema_initialization_*`,
`http_request`, `csv_ingestion_*`, `scheduled_job_*`, etc.) are designed to
be consumed by Docker logs, Loki, ELK, or Fluent Bit without extra parsing.

### Request correlation

Every request gets an `X-Request-ID` (reused from an incoming
`X-Request-ID` header if present and well-formed, otherwise generated).
It's included in the response header and in every log line for that
request, and in every JSON error body under `error.requestId`.

### CSV ingestion: file-level dedup (in addition to Post-ID upsert)

Post ID upsert (unconditional — a post's metrics always refresh on
re-ingest) is unchanged. New: before parsing, the exact CSV text's SHA-256
is checked against the `processed_files` table (see `schema_dedup.sql`).
An identical file that already ingested successfully is skipped by
default. Pass `?force=true` on `POST /v1/ingest/csv`, `POST
/v1/ingest/csv-raw`, or set `{ force: true }` when calling `ingestCsvFile`
from the inbox watcher, to re-run it anyway. `GET /v1/ingest/files` lists
the dedup ledger (filename, hash, status, timestamp).

### Inbox watcher hardening

`src/jobs/inboxWatcher.js` now: only starts once schema is verified;
ignores dotfiles/`.tmp`/`.part`/`.crdownload`; skips (and retries next
tick) zero-byte or still-being-written files via a stability check
(`INBOX_STABLE_CHECKS` reads, `INBOX_STABLE_DELAY_MS` apart, default 2 ×
1000ms); guards against re-processing a file that's still mid-ingestion
from a previous tick; and calls the actual `ingestCsvFile()` export from
`csvIngest.js` (previously `ingestCsvFile` didn't exist, so every inbox
file failed and landed in `failed/` with `TypeError: ingestCsvFile is not
a function`).

### Security: SQL injection fix

`POST /v1/enhance/batch/low-performers?metric=` used to interpolate the
`metric` query param directly into `ORDER BY ${metric}` with no
validation. It now calls `assertMetric()` (the same allowlist
`analytics.js` already used for `top`/`low`/`correlation`/`timeseries`),
returning `400 { error: { code: "INVALID_METRIC" } }` for anything not in
the fixed metric column list.

### Health vs. readiness vs. version

- `GET /health` — process liveness only, always `200` if the process is up. Never checks Postgres/Redis.
- `GET /ready` — `200` only if Postgres is reachable **and** schema init succeeded; `503` otherwise, with a reason.
- `GET /version` — `{ service, version, nodeEnv }`. `version` comes from `APP_VERSION` / `BUILD_VERSION` / `GIT_COMMIT` (first one set), falling back to `"unknown"`. The Docker build sets `APP_VERSION`/`GIT_COMMIT` build args automatically when built via the patch script's `--deploy` path.

If a health/ready check ever returns HTML instead of JSON in production,
that is **not** a bug in this API's route definitions — it means traffic
is hitting the wrong container/port/proxy target. `scripts/smoke-test.sh`
now detects this pattern explicitly and prints `WRONG SERVICE / STALE
IMAGE / PROXY MISMATCH SUSPECTED` along with the offending page's
`<title>`.

### Timezone correctness for `publish_date`

`parsePublishTime()` now anchors the exported `MM/DD/YYYY HH:mm` value
with `Date.UTC(...)` instead of the local `Date` constructor, and
`publish_date`/`publish_dow`/`publish_hour` are derived from the same
UTC-anchored value using `getUTC*()` accessors. This makes those fields
100% independent of the server process's `TZ` environment variable — they
always match the calendar date/time exactly as exported, whether the
container's `TZ` is unset (UTC default) or explicitly set to
`Africa/Johannesburg` (as `CRON_TZ` implies the Page's timezone is). See
the comment in `src/services/csvIngest.js` for the full rationale. If this
API was ever previously run with `TZ=Africa/Johannesburg` (or any non-UTC
value) set on the container, re-ingest affected exports with `?force=true`
to correct historical `publish_date` values — this patch does not rewrite
existing rows automatically.

### Docker image

Non-root (`app`, uid 1000) via `docker-entrypoint.sh`, which fixes
ownership of the mounted `/app/inbox` volume as root before dropping
privileges (a named volume is root-owned by default; a static
Dockerfile `USER` alone can't write to it). `npm ci` for deterministic
installs. A `HEALTHCHECK` hits `/health` directly via Node (no extra
curl/wget dependency). `APP_VERSION`/`GIT_COMMIT` build args are surfaced
through `/version`.

### Smoke test

`scripts/smoke-test.sh` now reports PASS/WARN/FAIL per check, checks
`Content-Type` and validates JSON (not just HTTP status), verifies the
SQL-injection guard returns `400` rather than `500`/HTML, and detects the
wrong-service/stale-image HTML symptom described above. Exits non-zero
only on FAIL (warnings don't fail the run). `scripts/sample.csv` is a data
fixture consumed by this script as ingest input — it is not itself
executable.

### Backups

Every run of `patch-fb-content-api.sh` writes a full timestamped snapshot
to `_backup/YYYYMMDD_HHMMSS/` before changing anything (tracked files
about to be touched, `git status`/`diff`/`diff --cached`/`log -n 10`, and
an environment summary — no `.env` contents, no secrets). The script never
deletes `_backup/`. If patching would conflict with uncommitted local
changes to a file it needs to touch, it stops before touching that file
and tells you which file and why.


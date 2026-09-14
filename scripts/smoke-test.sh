#!/usr/bin/env bash
# PATCH-MARK:phase2-smoketest:v1
#
# End-to-end smoke test for fb-content-intel-api. Distinguishes PASS / WARN
# / FAIL per check and exits non-zero if any critical check FAILs.
#
# scripts/sample.csv is a DATA FIXTURE used as ingest input by this script —
# it is not executable and must never be run directly (`bash scripts/sample.csv`
# is not a valid invocation of anything in this repo).
set -uo pipefail

BASE_URL="${BASE_URL:-http://localhost:4500}"
CSV_PATH="${CSV_PATH:-$(dirname "$0")/sample.csv}"
WAIT_ATTEMPTS="${WAIT_ATTEMPTS:-20}"
WAIT_SLEEP="${WAIT_SLEEP:-2}"

PASS_COUNT=0
WARN_COUNT=0
FAIL_COUNT=0

need() { command -v "$1" >/dev/null 2>&1 || { echo "missing required tool: $1"; exit 1; }; }
need curl
need jq

pass() { echo "  PASS: $1"; PASS_COUNT=$((PASS_COUNT + 1)); }
warn() { echo "  WARN: $1"; WARN_COUNT=$((WARN_COUNT + 1)); }
fail() { echo "  FAIL: $1"; FAIL_COUNT=$((FAIL_COUNT + 1)); }

# request METHOD PATH [curl-args...]
# Populates: RESP_STATUS RESP_CTYPE RESP_BODY
request() {
  local method="$1" path="$2"; shift 2
  local tmp_headers tmp_body
  tmp_headers=$(mktemp)
  tmp_body=$(mktemp)
  RESP_STATUS=$(curl -s -o "$tmp_body" -D "$tmp_headers" -w '%{http_code}' -X "$method" "$BASE_URL$path" "$@")
  RESP_CTYPE=$(grep -i '^content-type:' "$tmp_headers" | head -1 | tr -d '\r' | sed 's/^[Cc]ontent-[Tt]ype: *//')
  RESP_BODY=$(cat "$tmp_body")
  rm -f "$tmp_headers" "$tmp_body"
}

# Detects the specific "wrong service" symptom this project has hit in
# production: an HTML page (e.g. a different app's UI) returned where this
# API's JSON was expected — usually a stale image, wrong port/service, or
# reverse-proxy misroute, NOT a bug in this API's route definitions.
check_json_endpoint() {
  local label="$1" path="$2"
  request GET "$path"

  if [[ "$RESP_STATUS" -lt 200 || "$RESP_STATUS" -ge 300 ]]; then
    fail "$label — HTTP $RESP_STATUS from GET $path"
    echo "    raw body: $(echo "$RESP_BODY" | head -c 300)"
    return 1
  fi

  if echo "$RESP_BODY" | head -c 200 | grep -qi '<html' ; then
    fail "$label — received HTML instead of JSON (Content-Type: ${RESP_CTYPE:-unknown})"
    echo "    >>> WRONG SERVICE / STALE IMAGE / PROXY MISMATCH SUSPECTED <<<"
    local title
    title=$(echo "$RESP_BODY" | grep -io '<title>[^<]*</title>' | head -1)
    echo "    page title: ${title:-<none found>}"
    echo "    raw body (first 300 chars): $(echo "$RESP_BODY" | head -c 300)"
    return 1
  fi

  if ! echo "$RESP_BODY" | jq . >/dev/null 2>&1; then
    fail "$label — non-JSON, non-HTML response (Content-Type: ${RESP_CTYPE:-unknown})"
    echo "    raw body: $(echo "$RESP_BODY" | head -c 300)"
    return 1
  fi

  if [[ "$RESP_CTYPE" != application/json* ]]; then
    warn "$label — JSON body but Content-Type is '${RESP_CTYPE:-missing}', not application/json"
  else
    pass "$label — HTTP $RESP_STATUS, valid JSON, correct Content-Type"
  fi
  return 0
}

# hit() prints the raw body on failure instead of feeding jq garbage — kept
# for existing functional checks below (list/detail/report endpoints).
hit() {
  local method="$1" path="$2"; shift 2
  request "$method" "$path" "$@"
  if [[ "$RESP_STATUS" -lt 200 || "$RESP_STATUS" -ge 300 ]]; then
    echo "  !! HTTP $RESP_STATUS from $method $path"
    echo "  !! raw body: $(echo "$RESP_BODY" | head -c 300)"
    fail "$method $path"
    return 1
  fi
  if ! echo "$RESP_BODY" | jq . >/dev/null 2>&1; then
    echo "  !! non-JSON response from $method $path"
    echo "  !! raw body: $(echo "$RESP_BODY" | head -c 300)"
    fail "$method $path"
    return 1
  fi
  echo "$RESP_BODY" | jq .
  pass "$method $path"
}

echo "== waiting for /ready =="
ready=0
for i in $(seq 1 "$WAIT_ATTEMPTS"); do
  if curl -s -o /dev/null -w '%{http_code}' "$BASE_URL/ready" 2>/dev/null | grep -q '^200$'; then
    ready=1
    echo "  ready after $((i * WAIT_SLEEP))s"
    break
  fi
  sleep "$WAIT_SLEEP"
done
if [[ "$ready" -ne 1 ]]; then
  echo "API never became ready at $BASE_URL — is the stack up? (check with your deploy script's 'ps'/'logs' commands)"
  exit 1
fi

echo "== health/ready identity checks (JSON + HTML-mismatch detection) =="
check_json_endpoint "health"  "/health"
check_json_endpoint "ready"   "/ready"
check_json_endpoint "version" "/version"

echo "== API identity/version =="
request GET "/version"
if echo "$RESP_BODY" | jq -e '.service, .version' >/dev/null 2>&1; then
  SERVICE=$(echo "$RESP_BODY" | jq -r '.service')
  VERSION=$(echo "$RESP_BODY" | jq -r '.version')
  echo "  service=$SERVICE version=$VERSION"
  pass "version endpoint reports identity"
else
  warn "version endpoint present but missing service/version fields"
fi

echo "== ingest csv =="
hit POST /v1/ingest/csv -F "file=@${CSV_PATH}"

echo "== ingest history =="
hit GET /v1/ingest/history

echo "== ingest files (dedup ledger) =="
hit GET /v1/ingest/files

echo "== list posts =="
hit GET "/v1/posts?limit=5"

POST_ID=$(curl -s "$BASE_URL/v1/posts?limit=1" | jq -r '.posts[0].post_id // empty')
if [[ -n "$POST_ID" ]]; then
  echo "== post detail ($POST_ID) =="
  hit GET "/v1/posts/$POST_ID"
else
  warn "post detail skipped — no posts returned yet"
fi

echo "== weekly summary =="
hit GET "/v1/reports/summary?period=weekly"

echo "== top by views =="
hit GET "/v1/reports/top?metric=views&limit=5"

echo "== low by views =="
hit GET "/v1/reports/low?metric=views&limit=5"

echo "== top5 =="
hit GET "/v1/reports/top5"

echo "== worst5 =="
hit GET "/v1/reports/worst5"

echo "== star content =="
hit GET "/v1/reports/stars"

echo "== SQL-injection guard on enhance batch metric (expect 400, not 500/HTML) =="
request POST "/v1/enhance/batch/low-performers?metric=views%3BDROP+TABLE+posts%3B--"
if [[ "$RESP_STATUS" == "400" ]]; then
  pass "invalid metric correctly rejected with 400"
else
  fail "invalid metric returned HTTP $RESP_STATUS (expected 400) — SQL injection guard may be missing"
fi

echo "== metrics endpoint (Prometheus text format, not JSON) =="
request GET "/metrics"
if [[ "$RESP_STATUS" == "200" ]] && echo "$RESP_BODY" | head -1 | grep -q '^#'; then
  pass "metrics endpoint returns Prometheus text format"
else
  warn "metrics endpoint returned unexpected content"
fi

echo ""
echo "================= SUMMARY ================="
echo "PASS: $PASS_COUNT   WARN: $WARN_COUNT   FAIL: $FAIL_COUNT"
echo "============================================="

if [[ "$FAIL_COUNT" -gt 0 ]]; then
  echo "Result: FAIL — see FAIL lines above."
  exit 1
fi
if [[ "$WARN_COUNT" -gt 0 ]]; then
  echo "Result: PASS WITH WARNINGS."
  exit 0
fi
echo "Result: ALL PASS."


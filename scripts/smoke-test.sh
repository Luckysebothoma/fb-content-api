#!/usr/bin/env bash
# Basic end-to-end smoke test. Requires the API + Postgres + Redis running
# and a sample CSV at scripts/sample.csv.
set -uo pipefail

BASE_URL="${BASE_URL:-http://localhost:4500}"
CSV_PATH="${CSV_PATH:-$(dirname "$0")/sample.csv}"
WAIT_ATTEMPTS="${WAIT_ATTEMPTS:-20}"
WAIT_SLEEP="${WAIT_SLEEP:-2}"

need() { command -v "$1" >/dev/null 2>&1 || { echo "missing required tool: $1"; exit 1; }; }
need curl
need jq

# hit() prints the raw body on failure instead of feeding jq garbage.
hit() {
  local method="$1" path="$2" extra_curl_args=("${@:3}")
  local resp status body
  resp=$(curl -s -w '\n%{http_code}' -X "$method" "$BASE_URL$path" "${extra_curl_args[@]}")
  status="${resp##*$'\n'}"
  body="${resp%$'\n'*}"
  if [[ "$status" -lt 200 || "$status" -ge 300 ]]; then
    echo "  !! HTTP $status from $method $path"
    echo "  !! raw body: $body"
    return 1
  fi
  if ! echo "$body" | jq . >/dev/null 2>&1; then
    echo "  !! non-JSON response from $method $path"
    echo "  !! raw body: $body"
    return 1
  fi
  echo "$body" | jq .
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
[[ "$ready" -eq 1 ]] || { echo "API never became ready at $BASE_URL — is the stack up? (deploy-facebook-ai-api-analyst-stack.sh ps)"; exit 1; }

fail=0
run() { echo "== $1 =="; shift; "$@" || fail=1; }

run "health"        hit GET /health
run "ready"         hit GET /ready
run "ingest csv"    hit POST /v1/ingest/csv -F "file=@${CSV_PATH}"
run "ingest history" hit GET /v1/ingest/history
run "list posts"    hit GET "/v1/posts?limit=5"

POST_ID=$(curl -s "$BASE_URL/v1/posts?limit=1" | jq -r '.posts[0].post_id // empty')
if [[ -n "$POST_ID" ]]; then
  run "post detail ($POST_ID)" hit GET "/v1/posts/$POST_ID"
else
  echo "== post detail == !! skipped, no posts returned yet"
  fail=1
fi

run "weekly summary" hit GET "/v1/reports/summary?period=weekly"
run "top by views"   hit GET "/v1/reports/top?metric=views&limit=5"
run "low by views"   hit GET "/v1/reports/low?metric=views&limit=5"
run "top5"           hit GET "/v1/reports/top5"
run "worst5"         hit GET "/v1/reports/worst5"
run "star content"   hit GET "/v1/reports/stars"
run "metrics"        curl -sf "$BASE_URL/metrics" | head -5

if [[ "$fail" -eq 0 ]]; then
  echo "All smoke tests passed."
else
  echo "Some smoke tests FAILED — see !! lines above."
  exit 1
fi

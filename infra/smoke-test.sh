#!/usr/bin/env bash
# Read-only post-deploy smoke test. Safe against production: it never writes
# data (the only POST is deliberately invalid and rejected before Firestore).
#
#   infra/smoke-test.sh https://dropi-tn.web.app [max_wait_seconds]
set -uo pipefail

BASE_URL="${1:?usage: smoke-test.sh BASE_URL [max_wait_seconds]}"
BASE_URL="${BASE_URL%/}"
MAX_WAIT="${2:-180}"
CURL=(curl -sS --max-time 20 -o /dev/null -w '%{http_code}')

# A fresh deploy can take a little while to propagate through the CDN and for
# the new function revision to warm up, so poll the health endpoint first.
echo "Waiting up to ${MAX_WAIT}s for ${BASE_URL}/api/healthz ..."
deadline=$((SECONDS + MAX_WAIT))
until [[ "$("${CURL[@]}" "$BASE_URL/api/healthz" 2>/dev/null)" == "200" ]]; do
  if (( SECONDS >= deadline )); then
    echo "::error::${BASE_URL}/api/healthz did not return 200 within ${MAX_WAIT}s"
    exit 1
  fi
  sleep 5
done

failures=0
expect() { # expect NAME ACTUAL EXPECTED
  if [[ "$2" == "$3" ]]; then
    echo "  ✔ $1"
  else
    echo "::error::smoke test failed: $1 (got '$2', expected '$3')"
    failures=$((failures + 1))
  fi
}

expect "GET / -> 200"                 "$("${CURL[@]}" "$BASE_URL/")" 200
expect "GET / serves the Dropi page"  "$(curl -sS --max-time 20 "$BASE_URL/" | grep -c '<title>.*Dropi' || true)" 1
expect "GET /unknown/path -> SPA 200" "$("${CURL[@]}" "$BASE_URL/smoke-test/unknown")" 200
expect "GET /api/healthz body"        "$(curl -sS --max-time 20 "$BASE_URL/api/healthz")" '{"status":"ok"}'
expect "GET /api/readyz (database)"  "$(curl -sS --max-time 20 "$BASE_URL/api/readyz")" '{"status":"ok"}'
expect "POST /api/waitlist invalid -> 400" \
  "$("${CURL[@]}" -X POST -H 'Content-Type: application/json' -d '{"email":"invalid","tag":"waitlist"}' "$BASE_URL/api/waitlist")" 400
expect "GET /api/seller-guide.pdf is a PDF" \
  "$(curl -sS --max-time 20 -o /dev/null -w '%{content_type}' "$BASE_URL/api/seller-guide.pdf")" application/pdf

if (( failures > 0 )); then
  echo "::error::${failures} smoke check(s) failed against ${BASE_URL}"
  exit 1
fi
echo "All smoke checks passed against ${BASE_URL}"

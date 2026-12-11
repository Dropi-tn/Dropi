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
# Customer app (artifacts/web, #131): /app and deep links serve the app shell, not the landing page.
for p in /app /app/ /app/smoke-test/deep-link; do
  expect "GET $p serves the customer app" "$(curl -sS --max-time 20 -L "$BASE_URL$p" | grep -c 'src="/web-assets/app-' || true)" 1
done
app_js="$(curl -sS --max-time 20 "$BASE_URL/app" | grep -o '/web-assets/app-[A-Za-z0-9_-]*\.js' | head -n1)"
expect "GET app bundle cached as immutable" \
  "$(curl -sS --max-time 20 -D - -o /dev/null "$BASE_URL$app_js" | tr -d '\r' | grep -ci '^cache-control:.*immutable' || true)" 1
# The Content-Security-Policy is enforced, not only reported (#359).
for p in / /app /ops; do
  csp="$(curl -sS --max-time 20 -D - -o /dev/null "$BASE_URL$p" | tr -d '\r' | grep -ci '^content-security-policy:' || true)"
  expect "GET $p sends an enforcing Content-Security-Policy" "$([[ "${csp:-0}" -ge 1 ]] && echo yes || echo no)" yes
done
expect "GET /api/healthz body"        "$(curl -sS --max-time 20 "$BASE_URL/api/healthz")" '{"status":"ok"}'
expect "GET /api/readyz (database)"  "$(curl -sS --max-time 20 "$BASE_URL/api/readyz")" '{"status":"ok"}'
expect "POST /api/waitlist invalid -> 400" \
  "$("${CURL[@]}" -X POST -H 'Content-Type: application/json' -d '{"email":"invalid","tag":"waitlist"}' "$BASE_URL/api/waitlist")" 400
# /api/v1 is private by default (#96); deployed functions also enforce App Check (#130),
# so an anonymous call is refused before authentication. Never cached.
v1="$(curl -sS --max-time 20 -D - -o /dev/null -w '%{http_code}' "$BASE_URL/api/v1/me" | tr -d '\r')"
expect "GET /api/v1/me anonymous -> 401" "$(tail -n1 <<<"$v1")" 401
expect "GET /api/v1/me not cacheable" "$(grep -ci '^cache-control:.*no-store' <<<"$v1" || true)" 1
if [[ ! "$BASE_URL" =~ ^http://(127\.0\.0\.1|localhost) ]]; then
  expect "GET /api/v1/me requires App Check" \
    "$(curl -sS --max-time 20 "$BASE_URL/api/v1/me" | grep -c '"reason":"app_check_required"' || true)" 1
fi
# The Cloud Functions framework parses JSON before Express and answers parse errors
# itself (HTML), so only "400 and no stack trace" can be asserted here.
malformed="$(curl -sS --max-time 20 -w '\n%{http_code}' -X POST -H 'Content-Type: application/json' -d '{' "$BASE_URL/api/waitlist")"
expect "POST malformed JSON -> 400" "$(tail -n1 <<<"$malformed")" 400
# The Functions *emulator* runs the framework in development mode (stack traces in its
# error page), so the no-stack assertion only applies to deployed environments.
if [[ ! "$BASE_URL" =~ ^http://(127\.0\.0\.1|localhost) ]]; then
  expect "POST malformed JSON leaks no stack trace" "$(grep -cE 'at [^ ]+ \(|SyntaxError|node_modules' <<<"$malformed" || true)" 0
fi
expect "GET unknown /api path -> 404 JSON" \
  "$(curl -sS --max-time 20 -o /dev/null -w '%{http_code} %{content_type}' "$BASE_URL/api/smoke-test-unknown" | cut -d';' -f1)" "404 application/json"
expect "GET /api/seller-guide.pdf is a PDF" \
  "$(curl -sS --max-time 20 -o /dev/null -w '%{content_type}' "$BASE_URL/api/seller-guide.pdf")" application/pdf

if (( failures > 0 )); then
  echo "::error::${failures} smoke check(s) failed against ${BASE_URL}"
  exit 1
fi
echo "All smoke checks passed against ${BASE_URL}"

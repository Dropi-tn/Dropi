#!/usr/bin/env bash
# Full-stack integration test against the Firebase emulators (Hosting ->
# rewrite -> Cloud Function -> PostgreSQL). Needs DATABASE_URL pointing at a
# migrated, THROWAWAY database (it is also written to the functions source as
# .secret.local so the emulated function can read its secret). Run via:
#
#   firebase emulators:exec --project demo-dropi --only hosting,functions \
#     "bash infra/emulator-test.sh"
#
# The "demo-" project prefix keeps Firebase offline: no credentials needed.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
HOSTING="http://127.0.0.1:5000"
: "${DATABASE_URL:?DATABASE_URL must point at a throwaway test database}"

bash "$HERE/smoke-test.sh" "$HOSTING" 60 || exit 1

failures=0
expect() {
  if [[ "$2" == "$3" ]]; then echo "  ✔ $1"; else echo "::error::$1 (got '$2', expected '$3')"; failures=$((failures + 1)); fi
}
post() { curl -sS -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d "$1" "$HOSTING/api/waitlist"; }

expect "waitlist signup -> 201"           "$(post '{"email":" Test@Example.com ","tag":"waitlist"}')" 201
expect "duplicate signup (upsert) -> 201" "$(post '{"email":"test@example.com","tag":"waitlist"}')" 201
expect "seller-guide signup -> 201"       "$(post '{"email":"test@example.com","firstName":"Amel","tag":"seller-guide","monthlyOrders":"20-100"}')" 201
expect "seller-guide without name -> 400" "$(post '{"email":"test@example.com","tag":"seller-guide"}')" 400

# Inspect what was stored, directly in Postgres (DATABASE_URL = throwaway test DB).
# Uses the workspace's own `pg` driver so no psql client is required.
count="$(node --input-type=module -e '
  import { createRequire } from "node:module";
  const pg = createRequire(process.cwd() + "/lib/db/package.json")("pg");
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const { rows } = await client.query("select count(*)::int as n from waitlist_signups where email = $1", ["test@example.com"]);
  console.log(rows[0].n);
  await client.end();
')"
expect "one row per (email, tag)" "$count" 2

if (( failures > 0 )); then echo "::error::${failures} emulator check(s) failed"; exit 1; fi
echo "All emulator integration checks passed"

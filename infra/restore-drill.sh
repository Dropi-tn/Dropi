#!/usr/bin/env bash
# Quarterly restore drill (#184): measures how long a real recovery takes (RTO) and how
# much data it would lose (RPO), in two ways, without touching production data:
#
#   A. point in time: a new Neon branch of the production branch at TARGET_TIME
#      (Neon history), then checks;
#   B. from the dump: a new Neon branch, its `public` schema emptied, then the newest
#      nightly dump (#57) restored into it with pg_restore, then checks.
#
#   NEON_API_KEY=… NEON_PROJECT_ID=… [NEON_PARENT_BRANCH=main] [NEON_DATABASE=neondb] \
#   [NEON_ROLE=neondb_owner] [TARGET_TIME=<ISO 8601, default 1 hour ago>] \
#   [DUMP=<file> DUMP_CREATED=<ISO 8601>] bash infra/restore-drill.sh
#
# Safety: the script only creates branches named restore-drill-*, and only deletes and
# empties branches it created in this run (never the parent). Both branches are deleted
# on exit, even on failure. The checks print counts and timestamps, never rows. Connection
# URLs are masked in the GitHub log and passed to psql through the environment.
# Runbook: docs/runbooks/backup.md (Quarterly restore drill).
set -euo pipefail

: "${NEON_API_KEY:?NEON_API_KEY (project-scoped Neon API key) is required}"
: "${NEON_PROJECT_ID:?NEON_PROJECT_ID is required}"
PARENT_NAME="${NEON_PARENT_BRANCH:-main}"
DATABASE="${NEON_DATABASE:-neondb}"
ROLE="${NEON_ROLE:-neondb_owner}"
TARGET_TIME="${TARGET_TIME:-$(date -u -d '1 hour ago' +%Y-%m-%dT%H:%M:%SZ)}"
PG_IMAGE="${PG_IMAGE:-postgres:18}"
JOURNAL="${JOURNAL:-lib/db/migrations/meta/_journal.json}"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
API="${NEON_API:-https://console.neon.tech/api/v2}/projects/$NEON_PROJECT_ID"
RUN_ID="${GITHUB_RUN_ID:-local}-$(date -u +%H%M%S)"
[[ "$TARGET_TIME" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] \
  || { echo "::error::TARGET_TIME must look like 2026-12-12T09:00:00Z" >&2; exit 2; }

fail() {
  echo "::error::restore drill: $*" >&2
  printf '\n❌ %s\n' "$*" >>"$summary"
  exit 1
}

neon() { # neon METHOD PATH [JSON] -> body; non-zero on HTTP >= 400
  local out code
  out="$(mktemp)"
  code="$(curl -sS -o "$out" -w '%{http_code}' -X "$1" -H "Authorization: Bearer $NEON_API_KEY" \
    -H 'Accept: application/json' -H 'Content-Type: application/json' ${3:+--data "$3"} "$API$2")"
  cat "$out"
  rm -f "$out"
  [[ "$code" -lt 400 ]]
}

# psql/pg_restore of the server's major version (ADR 0003). The URL reaches the container
# as an environment variable, never on a command line; SQL comes on stdin.
pg() { docker run --rm -i --network host -e PGURL "${@:2}" "$PG_IMAGE" sh -c "$1"; }
sql() { pg 'psql "$PGURL" -v ON_ERROR_STOP=1 -qAt'; }

created=()
cleanup() {
  for id in "${created[@]+"${created[@]}"}"; do
    if neon DELETE "/branches/$id" >/dev/null 2>&1; then
      echo "deleted branch $id"
    else
      echo "::warning::could not delete branch $id: delete it in the Neon console (Branches)"
    fi
  done
}
trap cleanup EXIT

parent_id="$(neon GET /branches | jq -r --arg n "$PARENT_NAME" '.branches[] | select(.name == $n) | .id')" \
  || fail "cannot list the branches of the Neon project (check NEON_API_KEY and NEON_PROJECT_ID)"
[[ "$parent_id" =~ ^br-[a-z0-9-]+$ ]] || fail "no branch named $PARENT_NAME in the Neon project"

# new_branch NAME_SUFFIX [PARENT_TIMESTAMP] -> sets BRANCH_ID and PGURL (masked)
new_branch() {
  local name="restore-drill-$RUN_ID-$1" body
  body="$(jq -nc --arg name "$name" --arg parent "$parent_id" --arg ts "${2:-}" \
    '{branch: ({name: $name, parent_id: $parent} + (if $ts == "" then {} else {parent_timestamp: $ts} end)),
      endpoints: [{type: "read_write"}]}')"
  BRANCH_ID="$(neon POST /branches "$body" | jq -r '.branch.id')" || fail "could not create branch $name"
  [[ "$BRANCH_ID" =~ ^br-[a-z0-9-]+$ && "$BRANCH_ID" != "$parent_id" ]] || fail "unexpected branch id for $name"
  created+=("$BRANCH_ID")
  PGURL="$(neon GET "/connection_uri?branch_id=$BRANCH_ID&database_name=$DATABASE&role_name=$ROLE" | jq -r '.uri')" \
    || fail "could not get the connection URL of $name"
  echo "::add-mask::$PGURL"
  export PGURL
  # Ready when a query answers (the compute starts on the first connection).
  for _ in $(seq 1 60); do
    sql <<<'select 1' >/dev/null 2>&1 && return 0
    sleep 5
  done
  fail "branch $name did not accept connections within 5 minutes"
}

# checks LABEL -> sets TABLES, NEWEST (newest write, RPO evidence) and MIGRATIONS
expected="$(jq '.entries | length' "$JOURNAL")"
checks() {
  MIGRATIONS="$(sql <<<'select count(*) from public.__drizzle_migrations')" || fail "$1: the migrations table is missing"
  [[ "$MIGRATIONS" =~ ^[0-9]+$ && "$MIGRATIONS" -ge 1 && "$MIGRATIONS" -le "$expected" ]] \
    || fail "$1: $MIGRATIONS migrations (repository: $expected)"
  TABLES="$(sql <<<"select count(*) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'")"
  NEWEST="$(sql <<<"select coalesce(max(t)::text, 'none') from (
      select max(created_at) t from public.waitlist_signups
      union all select max(occurred_at) from public.audit_events
      union all select max(created_at) from public.orders) s" 2>/dev/null)" || NEWEST="n/a"
}

{
  echo "## Restore drill"
  echo
  echo "Neon project \`$NEON_PROJECT_ID\`, parent branch \`$PARENT_NAME\`, run $RUN_ID."
  echo
  echo "| Method | Target | Ready after (RTO) | Tables | Newest write | Migrations |"
  echo "|---|---|---|---|---|---|"
} >>"$summary"

# A. Point in time
start=$(date +%s)
new_branch pitr "$TARGET_TIME"
rto_a=$(( $(date +%s) - start ))
checks "point in time"
echo "| Point in time | $TARGET_TIME | ${rto_a} s | $TABLES | $NEWEST | $MIGRATIONS/$expected |" >>"$summary"
echo "point in time: ready in ${rto_a}s, $TABLES tables, newest write $NEWEST, $MIGRATIONS/$expected migrations"

# B. From the dump
if [[ -n "${DUMP:-}" ]]; then
  [[ -s "$DUMP" ]] || fail "the dump file is empty or missing"
  dir="$(cd "$(dirname "$DUMP")" && pwd)"
  file="$(basename "$DUMP")"
  start=$(date +%s)
  new_branch dump
  # Only this run's own branch is emptied: new_branch refuses the parent's id.
  sql <<<'drop schema public cascade; create schema public;' || fail "could not empty the dump branch"
  pg 'pg_restore --no-owner --exit-on-error --dbname="$PGURL" "/in/'"$file"'"' -v "$dir:/in:ro" </dev/null \
    || fail "pg_restore into the Neon branch failed"
  rto_b=$(( $(date +%s) - start ))
  checks "dump"
  echo "| Dump | ${DUMP_CREATED:-?} (dump time = RPO) | ${rto_b} s | $TABLES | $NEWEST | $MIGRATIONS/$expected |" >>"$summary"
  echo "dump: restored in ${rto_b}s, $TABLES tables, newest write $NEWEST, $MIGRATIONS/$expected migrations"
fi

{
  echo
  echo "Copy this table into the drill record in docs/runbooks/backup.md, with who ran it and what went wrong."
} >>"$summary"
echo "restore drill passed"

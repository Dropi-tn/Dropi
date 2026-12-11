#!/usr/bin/env bash
# Restore check of a database dump (#62): proves a nightly backup (#57) can be restored.
#
#   RESTORE_URL=postgres://... bash infra/restore-check.sh <dump-file> [journal.json]
#
# Restores <dump-file> (pg_dump custom format) into the EMPTY database at RESTORE_URL,
# a throwaway Postgres 18 (CI service container): never Neon, never production.
# Fails when the file is empty or unreadable, when pg_restore reports any error, when a
# table that has data in the dump is missing after the restore, or when the migrations
# table is empty or holds more migrations than the repository's journal. Prints row
# counts per table and the restore time (RTO). The dump holds personal data: counts
# only, never rows.
set -euo pipefail

dump="${1:?usage: restore-check.sh <dump-file> [journal.json]}"
journal="${2:-lib/db/migrations/meta/_journal.json}"
: "${RESTORE_URL:?RESTORE_URL (an empty throwaway database) is required}"
PG_IMAGE="${PG_IMAGE:-postgres:18}"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"

fail() {
  echo "::error::restore check: $*" >&2
  printf '## Restore check\n\n❌ %s\n' "$*" >>"$summary"
  exit 1
}

[[ -s "$dump" ]] || fail "the dump file is empty or missing"
dir="$(cd "$(dirname "$dump")" && pwd)"
file="$(basename "$dump")"

# Client tools of the same major version as the server (ADR 0003). The URL reaches the
# container as an environment variable, never on a command line.
pg() { docker run --rm --network host -e RESTORE_URL -v "$dir:/in:ro" "$PG_IMAGE" "$@"; }

toc="$(pg pg_restore --list "/in/$file" 2>&1)" || fail "the dump is not a readable pg_dump archive"
mapfile -t tables < <(sed -n 's/.* TABLE DATA public \([^ ]*\) .*/\1/p' <<<"$toc" | sort -u)
(( ${#tables[@]} > 0 )) || fail "the dump holds no table data"

start=$(date +%s)
pg sh -c 'pg_restore --no-owner --no-acl --exit-on-error --single-transaction --dbname="$RESTORE_URL" "/in/'"$file"'"' \
  || fail "pg_restore failed"
seconds=$(( $(date +%s) - start ))

rows=""
for table in "${tables[@]}"; do
  [[ "$table" =~ ^[a-z_][a-z0-9_]*$ ]] || fail "unexpected table name in the dump"
  n="$(pg sh -c "psql \"\$RESTORE_URL\" -v ON_ERROR_STOP=1 -Atc 'select count(*) from public.\"$table\"'" 2>/dev/null)" \
    || fail "table $table has data in the dump but is missing after the restore"
  rows+="| \`$table\` | $n |"$'\n'
  [[ "$table" == "__drizzle_migrations" ]] && migrations="$n"
done

expected="$(jq '.entries | length' "$journal")"
[[ -n "${migrations:-}" && "$migrations" -ge 1 ]] || fail "the migrations table is empty or missing"
(( migrations <= expected )) || fail "the dump has $migrations migrations, more than the $expected in the repository"

echo "restore check passed: ${#tables[@]} tables, $migrations/$expected migrations, restored in ${seconds}s"
{
  echo "## Restore check"
  echo
  echo "✅ Restored in **${seconds} s** (RTO for this dump size), ${#tables[@]} tables, $migrations of $expected migrations."
  echo
  echo "| Table | Rows |"
  echo "|---|---|"
  printf '%s' "$rows"
} >>"$summary"

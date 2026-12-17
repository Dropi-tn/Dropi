#!/usr/bin/env bash
# One-off import of the Replit waitlist into Neon (#58). Additive and idempotent:
# rows already present (same lower-cased email + tag) are left untouched.
#
#   DATABASE_URL_DIRECT=… infra/import-replit-waitlist.sh replit-waitlist.csv           # dry run (default)
#   DATABASE_URL_DIRECT=… infra/import-replit-waitlist.sh replit-waitlist.csv --apply   # commit
#
# Input: CSV with header, exported from the Replit database with
#   \copy (select first_name, email, tag, monthly_orders, created_at, updated_at
#          from waitlist_signups) to 'replit-waitlist.csv' csv header
# Run a dry run on a Neon branch first (docs/runbooks/replit-import.md). The CSV
# holds personal data: keep it off the repo and delete it after the cutover.
set -euo pipefail

CSV="${1:?usage: import-replit-waitlist.sh FILE.csv [--apply]}"
MODE="${2:-}"
[[ -z "$MODE" || "$MODE" == "--apply" ]] || { echo "unknown option: $MODE" >&2; exit 2; }
: "${DATABASE_URL_DIRECT:?set DATABASE_URL_DIRECT (direct, non-pooled owner URL)}"
[[ -r "$CSV" ]] || { echo "cannot read $CSV" >&2; exit 2; }
command -v psql >/dev/null || { echo "psql is required" >&2; exit 2; }

END="rollback"; [[ "$MODE" == "--apply" ]] && END="commit"
# Sequences are not transactional: only touch it on a real run.
SETVAL=""
[[ "$MODE" == "--apply" ]] && SETVAL="select setval(pg_get_serial_sequence('waitlist_signups', 'id'), greatest((select coalesce(max(id), 1) from waitlist_signups), 1));"
echo "Mode: $([[ $END == commit ]] && echo APPLY || echo 'DRY RUN (rolled back)')"

psql "$DATABASE_URL_DIRECT" -v ON_ERROR_STOP=1 -X -q <<SQL
begin;

create temp table replit_in (
  first_name text, email text, tag text, monthly_orders text,
  created_at timestamptz, updated_at timestamptz
) on commit drop;
\copy replit_in from '$CSV' csv header

\echo '--- Replit side (rows per tag, distinct lower(email))'
select tag, count(*) as rows, count(distinct lower(btrim(email))) as distinct_emails
  from replit_in group by tag order by tag;

create temp table before_counts on commit drop as
  select tag, count(*) as n from waitlist_signups group by tag;

insert into waitlist_signups (first_name, email, tag, monthly_orders, created_at, updated_at)
select first_name, lower(btrim(email)), tag, monthly_orders,
       coalesce(created_at, now()), coalesce(updated_at, created_at, now())
  from replit_in
 where email is not null and btrim(email) <> '' and tag is not null
 order by created_at nulls last
on conflict (email, tag) do nothing;

$SETVAL

\echo '--- Neon side after import (compare with the Replit side; new = added by this run)'
select a.tag, a.n as total, a.n - coalesce(b.n, 0) as new
  from (select tag, count(*) as n from waitlist_signups group by tag) a
  left join before_counts b using (tag) order by a.tag;

$END;
SQL
echo "Done ($END)."

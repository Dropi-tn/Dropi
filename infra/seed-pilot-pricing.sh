#!/usr/bin/env bash
# Loads the pilot zones and the draft price table (#142) from lib/db/seed/pilot-pricing.sql.
# Idempotent; never touches a price table that is already active or archived.
#
#   DATABASE_URL_DIRECT=… infra/seed-pilot-pricing.sh           # dry run (rolled back), prints the result
#   DATABASE_URL_DIRECT=… infra/seed-pilot-pricing.sh --apply   # commit
#
# Run it only after the team signed the price sheet off on #142. Then ops review the
# draft in the console and activate it (#140). Runbook: docs/runbooks/go-live.md.
set -euo pipefail

MODE="${1:-}"
[[ -z "$MODE" || "$MODE" == "--apply" ]] || { echo "unknown option: $MODE" >&2; exit 2; }
: "${DATABASE_URL_DIRECT:?set DATABASE_URL_DIRECT (direct, non-pooled owner URL)}"
command -v psql >/dev/null || { echo "psql is required" >&2; exit 2; }
SEED="$(cd "$(dirname "$0")/.." && pwd)/lib/db/seed/pilot-pricing.sql"
[[ -r "$SEED" ]] || { echo "cannot read $SEED" >&2; exit 2; }

END="rollback"; [[ "$MODE" == "--apply" ]] && END="commit"
echo "Mode: $([[ $END == commit ]] && echo APPLY || echo 'DRY RUN (rolled back)')"

psql "$DATABASE_URL_DIRECT" -v ON_ERROR_STOP=1 -X -q <<SQL
begin;
\i '$SEED'
\echo '--- Zones'
select code, name_fr, active, sort_order from zones order by sort_order, code;
\echo '--- Price table (activate it in the ops console after review)'
select t.name, t.status, count(p.*) as cells, min(p.amount_millimes) as min_millimes, max(p.amount_millimes) as max_millimes
  from price_tables t left join prices p on p.price_table_id = t.id
 where t.name = 'Pilot Grand Tunis 2026-12' group by t.id;
$END;
SQL
echo "Done ($END)."

#!/usr/bin/env bash
# Demo data for walking through every role (#441): lib/db/seed/demo.sql.
#
#   DATABASE_URL_DIRECT=... infra/seed-demo.sh [--apply | --remove] [--owner-uid <firebase uid>]
#
# Default is a dry run: everything runs in one transaction that is rolled back, and the
# summary shows what would be there. --apply commits a fresh copy (old demo rows removed,
# new ones dated from now: run it again to refresh). --remove commits the removal only.
# --owner-uid: an existing account (signed in once) that also gets demo orders, addresses,
# a courier profile with today's jobs, and shop_member of the demo shop.
# Runbook: docs/runbooks/demo-data.md.
set -euo pipefail

mode=dry-run
owner_uid=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) mode=apply ;;
    --remove) mode=remove ;;
    --owner-uid) owner_uid="${2:?--owner-uid needs a value}"; shift ;;
    -h | --help) sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

: "${DATABASE_URL_DIRECT:?Set DATABASE_URL_DIRECT (the direct, non-pooled URL; never print it)}"
command -v psql >/dev/null || { echo "psql is required (Postgres client 16+)" >&2; exit 1; }
if [[ -n "$owner_uid" && ! "$owner_uid" =~ ^[A-Za-z0-9_-]{1,128}$ ]]; then
  echo "--owner-uid does not look like a Firebase uid" >&2
  exit 2
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
sql="$here/../lib/db/seed/demo.sql"
remove_only=false
[[ "$mode" == remove ]] && remove_only=true
finish=rollback
[[ "$mode" != dry-run ]] && finish=commit

echo "Demo data: $mode${owner_uid:+ (with the owner account)}"
{
  echo "begin;"
  echo "\\i $sql"
  echo "$finish;"
} | psql "$DATABASE_URL_DIRECT" -X -q -v ON_ERROR_STOP=1 -v owner_uid="$owner_uid" -v remove_only="$remove_only" -P pager=off
[[ "$mode" == dry-run ]] && echo "Dry run: rolled back. Run with --apply to write it."
exit 0

#!/usr/bin/env bash
# Runs the k6 load test (#182) against ONE local API instance: the built Express app
# (the same app the Cloud Function wraps) with the production pool size, behind the
# Auth emulator for ID tokens. Run inside the Auth emulator, which sets
# FIREBASE_AUTH_EMULATOR_HOST and GCLOUD_PROJECT:
#
#   firebase emulators:exec --project demo-dropi --only auth "bash infra/load/run.sh"
#
# Needs: DATABASE_URL (the runtime role on a THROWAWAY database seeded with
# infra/load/seed.sql), k6 on PATH, `pnpm --filter @workspace/api-server run build`.
# Optional: DURATION (default 2m), SUMMARY (k6 summary JSON path).
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL (runtime role, throwaway database) is required}"
: "${FIREBASE_AUTH_EMULATOR_HOST:?run inside: firebase emulators:exec --only auth}"
port=8787
# Production settings that matter for load: pool of 2 connections per instance;
# request logs off (warn and above still logged).
PORT=$port NODE_ENV=production PG_POOL_MAX=2 LOG_LEVEL=warn \
  node artifacts/api-server/dist/index.mjs &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT

for _ in $(seq 1 60); do
  curl -fsS "http://127.0.0.1:$port/api/healthz" >/dev/null 2>&1 && break
  sleep 0.5
done
curl -fsS "http://127.0.0.1:$port/api/healthz" >/dev/null || { echo "the API did not start" >&2; exit 1; }

k6 run ${SUMMARY:+--summary-export="$SUMMARY"} \
  -e BASE_URL="http://127.0.0.1:$port" -e AUTH_EMULATOR="http://$FIREBASE_AUTH_EMULATOR_HOST" \
  -e DURATION="${DURATION:-2m}" infra/load/pilot.js

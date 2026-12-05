#!/bin/bash
set -e
pnpm install --frozen-lockfile
# Apply committed migrations (expand-then-contract rule, docs/adr/0002).
pnpm --filter db migrate

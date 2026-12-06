# Dropi

Tunisia-focused parcel pickup and delivery service (FR/AR landing page with a waitlist today).

**All engineering instructions are in [CLAUDE.md](CLAUDE.md)** (architecture, rules, commands) and [docs/architecture/](docs/architecture/README.md). This file only keeps Replit-specific notes so there is one source of truth.

## Replit notes
- Production runs on Firebase (deployed from GitHub Actions), not on Replit — see [docs/firebase-deployment.md](docs/firebase-deployment.md).
- Local API: `PORT=8080 DATABASE_URL=<throwaway Postgres> pnpm --filter @workspace/api-server run dev` (the port comes from `PORT`; Replit's artifact config uses 8080).
- `scripts/post-merge.sh` (Replit hook) runs `pnpm --filter db migrate` on Replit's own database; never point it at the production Neon database.
- Replit configuration (`.replit`, `artifacts/*/.replit-artifact/`) is scheduled for removal after the cutover (#58, #65).

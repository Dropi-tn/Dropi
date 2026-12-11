# Runbook: rotating the database credentials

Two Neon roles, two GitHub `production` Environment secrets ([ADR 0008](../adr/0008-runtime-secrets-from-github.md)):

| Role | GitHub secret | Used by | Where else it lives |
|---|---|---|---|
| `dropi_app` (DML only) | `DATABASE_URL` (pooled URL) | the Cloud Function at runtime | copied to Secret Manager `DATABASE_URL` by the deploy job |
| `neondb_owner` (owner/migrator) | `DATABASE_URL_DIRECT` (direct URL, no `-pooler`) | the deploy job's migrate step only | nowhere else |

Rotate immediately when a credential is exposed (chat, logs, screenshots, a laptop), when someone with access leaves, and otherwise at least yearly. Never paste a password in chat, issues or commits; generate it and pipe it straight into the secret.

## Rotate `dropi_app` (runtime) — zero downtime is not guaranteed; do it off-peak
1. Generate a password and set it (as the owner, e.g. Neon SQL editor or `psql "$DATABASE_URL_DIRECT"`):
   ```sql
   ALTER ROLE dropi_app LOGIN PASSWORD '<64 random hex chars>';   -- openssl rand -hex 32
   ```
   Running function instances lose new connections from this moment until the redeploy below (~5 min).
2. Update the GitHub secret with the **pooled** URL:
   ```bash
   printf %s 'postgresql://dropi_app:<password>@<endpoint>-pooler.<region>.aws.neon.tech/neondb?sslmode=require&channel_binding=require' \
     | gh secret set DATABASE_URL --env production -R Dropi-tn/Dropi
   ```
3. Deploy: `gh workflow run deploy-production.yml -R Dropi-tn/Dropi --ref main -f ref=main -f confirm=production`. The step *Sync the runtime DATABASE_URL to Secret Manager* must log "Added a new Secret Manager version"; the function deploy pins it.
4. Verify: smoke test green in the run, `curl -s https://dropi-tn.web.app/api/readyz` → `{"status":"ok"}`.
5. Optional clean-up (Owner, Cloud Shell): `gcloud secrets versions list DATABASE_URL --project dropi-tn`, then `gcloud secrets versions disable <old> --secret=DATABASE_URL --project dropi-tn`.

## Rotate `neondb_owner` (migrations) — no runtime impact
1. As the owner, change its own password: `ALTER ROLE CURRENT_USER PASSWORD '<64 random hex chars>';` (or reset it in the Neon console).
2. `printf %s 'postgresql://neondb_owner:<password>@<endpoint>.<region>.aws.neon.tech/neondb?sslmode=require&channel_binding=require' | gh secret set DATABASE_URL_DIRECT --env production -R Dropi-tn/Dropi`
3. Verify the old password is refused (`28P01 password authentication failed`) and run the deploy workflow manually: *Apply database migrations* must succeed.

## `WEBHOOK_SIGNING_KEY` (shop webhooks, #194) — only if it leaked
Every shop's webhook signing secret is derived from this key (ADR 0021 §2), so rotating it changes them all at once, with no overlap: receivers reject deliveries until each shop rotates its subscription's secret (`POST /shop-api/v1/webhooks/{id}/rotate-secret`) and stores the new one.
1. Tell the shops with active subscriptions first (`select distinct shop_id from webhook_subscriptions where deleted_at is null`).
2. `openssl rand -base64 32 | tr -d '\n' | gcloud secrets versions add WEBHOOK_SIGNING_KEY --data-file=- --project dropi-tn`, then redeploy and disable the old version.
3. Each shop calls rotate-secret. Undelivered events keep retrying for about 2 days.

## Rollback
- `dropi_app`: set the previous password again (`ALTER ROLE`) and the previous GitHub secret value, redeploy; or `gcloud secrets versions enable <N>` + redeploy.
- Owner: reset the password in the Neon console and update `DATABASE_URL_DIRECT`.

## Rotation log
| Date | Role | Reason | Evidence |
|---|---|---|---|
| 2026-12-06 | runtime switched from `neondb_owner` to `dropi_app` (new random password) | least privilege (#63) | deploy run 47601071818 (new Secret Manager version), `pg_stat_activity` shows `dropi_app` |
| 2026-12-06 | `neondb_owner` | password had been pasted in a chat (#54) | old password refused (28P01); deploy run 47601453308 migrated with the new secret |

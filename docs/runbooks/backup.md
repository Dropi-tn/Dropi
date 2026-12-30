# Runbook: nightly database backup and restore

The production Postgres (Neon) is dumped every night by **Nightly database backup** (`.github/workflows/backup.yml`, #57) to a private Cloud Storage bucket, `gs://dropi-tn-db-backups`. Neon's own point-in-time history on our plan covers hours; these dumps cover **30 days** and live outside Neon, so they also protect against a bad migration noticed late or a problem with the Neon account.

| What | Value |
|---|---|
| Schedule | every day at 01:17 UTC (02:17 in Tunisia); can also be run by hand |
| Format | `pg_dump --format=custom` (compressed, restorable table by table) |
| Object name | `YYYY/MM/DD/dropi-YYYYMMDDTHHMMSSZ.dump` (never overwritten) |
| Retention | deleted automatically after 30 days (bucket lifecycle rule) |
| Location | `europe-west1`, uniform access, public access prevented |
| Database role | `dropi_backup`: read-only (`SELECT` on every table and sequence, migration `0013_backup_role.sql`) |
| Google identity | `dropi-db-backup@dropi-tn.iam.gserviceaccount.com`: may only **create** objects in this bucket (no read, list, overwrite or delete) |
| GitHub | Environment `backup` (runs from `main` only), secret `DATABASE_URL_BACKUP` |
| On failure | the run is red and an issue *Nightly database backup failed* is opened (or commented) |

The dumps contain **personal data** (phone numbers, addresses, emails). Only project Owners can read them. Never copy a dump to a laptop unless you're restoring, and delete the copy afterwards.

## One-time setup

1. **Owner, Cloud Shell**: re-run the bootstrap (`bash bootstrap.sh --project dropi-tn --github-repo Dropi-tn/Dropi --github-repo-id 1475773238 --environment production=main`). It creates the bucket, the lifecycle rule, the `dropi-db-backup` service account, its `objectCreator` binding on the bucket only and the WIF binding for `backup:refs/heads/main`. It then prints the variables for the `backup` environment.
2. **Deploy once** (*Deploy — production*): the migrate step creates the `dropi_backup` role (without login).
3. **Neon owner**: give the role a login. Generate the password and never paste it in chat (`openssl rand -hex 32`):
   ```sql
   ALTER ROLE dropi_backup LOGIN PASSWORD '<64 random hex chars>';
   ```
4. **Repository admin**: create the GitHub Environment `backup` and limit it to the `main` branch (Settings → Environments → backup → *Deployment branches*: selected branches, `main`). Set the variables printed by the bootstrap (`GCP_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_BACKUP_SERVICE_ACCOUNT`, `BACKUP_BUCKET`) and the secret, using the **direct** URL (host without `-pooler`; `pg_dump` needs a session):
   ```bash
   printf %s 'postgresql://dropi_backup:<password>@<endpoint>.<region>.aws.neon.tech/neondb?sslmode=require&channel_binding=require' \
     | gh secret set DATABASE_URL_BACKUP --env backup -R Dropi-tn/Dropi
   ```
5. Run it once: `gh workflow run backup.yml -R Dropi-tn/Dropi --ref main && gh run watch -R Dropi-tn/Dropi`. The job summary shows the object, its size and SHA-256.
6. **Owner, Cloud Shell**: check the object exists and the bucket is private:
   ```bash
   gcloud storage ls -l gs://dropi-tn-db-backups/**
   gcloud storage buckets describe gs://dropi-tn-db-backups --format='value(public_access_prevention,uniform_bucket_level_access,lifecycle_config)'
   ```
   Expected: `enforced`, `True` and a delete rule at 30 days.

## When the backup fails

The issue links the failed run. Common causes:
- **`password authentication failed`**: the `dropi_backup` password changed; update `DATABASE_URL_BACKUP` (step 3–4).
- **`server version mismatch`**: Neon moved to a newer major version; change `PG_IMAGE` in the workflow to the same major.
- **`Permission denied` from Google**: re-run the bootstrap; check `GCP_BACKUP_SERVICE_ACCOUNT` and that the run was on `main`.
- **No data for a table**: a table was renamed or the role lost access; the integration test `backup-role.integration.test.ts` should have caught it in CI.

Re-run the workflow by hand after the fix and close the issue when it's green.

## Restore

Never restore over the production database. Restore into a **new Neon branch** (or a local Docker Postgres for a single table), compare, then decide what to copy back. For an incident, follow [incident.md](incident.md) first.

1. **Owner, Cloud Shell**: pick the dump and download it to Cloud Shell (not a laptop):
   ```bash
   gcloud storage ls gs://dropi-tn-db-backups/2026/12/
   gcloud storage cp gs://dropi-tn-db-backups/<YYYY/MM/DD>/<file>.dump ./restore.dump
   ```
2. Create a Neon branch from the production branch (Neon console → Branches → *New branch*; any point in time is fine, the restore replaces the data) and take its **direct** owner URL.
3. Empty the branch's `public` schema, then restore. Use the `postgres:18` client; Cloud Shell has Docker:
   ```bash
   docker run --rm -i -e URL='<branch owner URL>' -v "$PWD:/w" postgres:18 sh -ec '
     psql "$URL" -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
     pg_restore --no-owner --exit-on-error --dbname="$URL" /w/restore.dump'
   ```
   A branch created from production has copies of its roles (`dropi_app`, `dropi_backup`), so the grants in the dump apply. Into a database without those roles, add `--no-privileges`.
4. Check: `select count(*) from __drizzle_migrations;` must match the migrations of the commit that was live at that time, and spot-check the tables you need.
5. Copy back only what's needed, as the owner, in a transaction, and record what was done in the incident issue. Then **delete the branch and `restore.dump`**.

A single table can be restored with `pg_restore --table=<name> --data-only` into a scratch database, then copied with `INSERT … SELECT`.

Practise a restore into a Neon branch at least once before the pilot, and after any major Postgres upgrade; the weekly check below only proves the dump is restorable.

## Weekly restore check
`.github/workflows/restore-check.yml` (#62), Sundays 03:47 UTC and on demand: downloads the newest dump, fails if it is more than 48 hours old (the nightly backup stopped), and restores it into a **throwaway Postgres 18 in the runner** with `infra/restore-check.sh`. The check fails on an empty or unreadable file, any `pg_restore` error, a table missing after the restore, or a migration count outside 1 to the repository's count. The run summary shows the row count per table and the **restore time (RTO for the data)**; add the time to download the dump and create a Neon branch for an incident. A failure opens or updates the issue *Weekly backup restore check failed*.

One-time setup (Owner, then a repository admin): re-run the bootstrap; it creates `dropi-db-restore-check` (`roles/storage.objectViewer` on the bucket only) and prints the `restore-check` Environment variables (no secrets); create that Environment restricted to `main`. Then run the workflow once and record the restore time here.

| Date | Dump size | Restore time |
|---|---|---|
| 2026-12-12 ([run](https://github.com/Dropi-tn/Dropi/actions/runs/48947780230)) | 52 KB (16 tables, 15 migrations) | 0 s |

## Quarterly restore drill
`.github/workflows/restore-drill.yml` (#184), **run by hand** once a quarter, after any major Postgres upgrade, and before the pilot. It measures a real recovery **into Neon**, which the weekly check (a runner container) doesn't, in two ways, with `infra/restore-drill.sh`:

- **A. Point in time:** a new branch of the production branch at `target_time` (default: one hour ago). The time until it answers is the RTO. Neon history means the RPO is close to zero within the history window.
- **B. From the dump:** a new branch, its `public` schema emptied, then the newest nightly dump restored with `pg_restore`. The time includes the restore. The RPO is the age of the dump (up to 24 h).

The script only creates branches named `restore-drill-*`. It only empties and deletes the branches it created in that run, never the parent, and deletes them even when a check fails. The run summary shows a table (tables, newest write, migrations, time per method), without rows or URLs.

**One-time setup:**
1. **Owner:** re-run the bootstrap. It binds the `restore-drill` Environment to the read-only `dropi-db-restore-check` account and prints the Environment's variables.
2. **Owner:** create a **project-scoped** Neon API key (Neon console → *Settings → API keys*).
3. **Repository admin:** create the `restore-drill` Environment (main only) with the printed variables, `NEON_PROJECT_ID` and the secret `NEON_API_KEY`.

**After each drill:**
1. Copy the summary table here, with who ran it and anything that went wrong.
2. Check in the Neon console that no `restore-drill-*` branch is left.
3. If the drill found a problem, open an issue.

| Date | Run by | Point in time: ready after | Dump: restored in (dump age) | Notes |
|---|---|---|---|---|
| *first drill* | | | | |

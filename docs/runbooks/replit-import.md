# Runbook: import the Replit waitlist into Neon (#58)

Moves the signups collected by the old Replit form into `waitlist_signups`. Additive: a row with the same lower-cased email and tag is never overwritten (`ON CONFLICT DO NOTHING`). The CSV contains personal data: never commit it, and delete it after the cutover (register: [retention](../privacy/retention.md)).

## 1. Freeze the Replit form
Disable or redirect the Replit form first (so no signup arrives after the export). Note the time.

## 2. Export from Replit (operator machine with `psql`)
```bash
psql "$REPLIT_DATABASE_URL" -c "\copy (select first_name, email, tag, monthly_orders, created_at, updated_at from waitlist_signups) to 'replit-waitlist.csv' csv header"
psql "$REPLIT_DATABASE_URL" -c "select tag, count(*) from waitlist_signups group by 1 order by 1"   # keep this output
```

## 3. Dry run on a Neon branch
Create a Neon branch of production, take its **direct** URL, and run:
```bash
DATABASE_URL_DIRECT='<neon branch direct url>' infra/import-replit-waitlist.sh replit-waitlist.csv
```
It prints the per-tag counts on both sides and rolls back. Check that `distinct_emails` matches what you expect and that totals add up (`total = previous + new`; rows already in Neon are skipped, not duplicated).

## 4. Apply to production
```bash
read -rs DATABASE_URL_DIRECT && export DATABASE_URL_DIRECT   # owner direct URL, typed hidden, never in the shell history
infra/import-replit-waitlist.sh replit-waitlist.csv --apply
```
Post the Replit and Neon per-tag counts as a comment on #58 (acceptance criterion). The sequence is reset to the highest id, so new signups keep working.

## Rollback
Before `--apply`, create a Neon branch (or note the exact time) as a restore point. To undo, restore from it with Neon point-in-time restore; the nightly dump ([backup runbook](backup.md)) is the fallback. Do not delete by tag: rows that were already in Neon must stay.

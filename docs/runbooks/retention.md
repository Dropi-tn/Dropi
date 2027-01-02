# Runbook: retention job (#115)

`retentionPurge` (Cloud Scheduler, every day 03:30 Africa/Tunis) deletes personal data past its retention period in [the register](../privacy/retention.md). Code: `artifacts/api-server/src/lib/retention`.

## Rules in the job today
Only rows marked **Decided** in the register:

| Rule | Table | Condition |
|---|---|---|
| `waitlist-24-months` | `waitlist_signups` | `updated_at` older than 24 months |
| `webhook-deliveries-30-days` | `webhook_deliveries` | `created_at` older than 30 days |
| `courier-documents-90-days-after-offboarding` | `courier_documents` (object in `<project>-courier-docs`) | courier inactive with `deactivated_at` older than 90 days; deletes the object, then sets `deleted_at` (the row stays) |

**Courier documents need a delete permission the job doesn't have yet.** `retentionPurge` runs as the runtime service account, which has only `objectCreator` and `objectViewer` on the documents bucket (ADR 0019 §4). Dry runs count correctly, but with `retention_apply` on the documents rule fails (403) and marks nothing, so the run ends red. Before turning `retention_apply` on, give the purge its own service account with `roles/storage.objectAdmin` on the documents bucket only (a reviewed `infra/bootstrap.sh` change, #115), or delete the counted objects by hand and set `deleted_at` (two people, noted in the incident log).

Rules still **Proposed** (quotes, outbox, order anonymisation, payment event payloads, courier applications and the documents of applications not approved, shops) and the append-only `audit_events` purge (needs a migration-owned function) are **not** in the job. Add each in its own PR once the register confirms it.

## Dry run first (default)
The runtime flag `retention_apply` is off by default: the job only counts. Read the report in Cloud Logging:

```bash
gcloud logging read 'resource.type="cloud_run_revision" AND jsonPayload.message:"retention:"' --project dropi-tn --limit 5 --format='value(jsonPayload.retention)'
```

Check that `expired` per rule is plausible (no run should expect most of a table) before enabling.

## Enable deletion (owner decision)
Turn on the flag `retention_apply` with the *Set runtime config* workflow (no redeploy, [firebase-deployment.md §8](../firebase-deployment.md#turning-a-feature-flag-on-or-off-75)), then check the next report: `dryRun: false`, `deleted` equals the earlier `expired`. Each run is capped at 50 000 rows per rule, in batches of 1 000. To stop: turn the flag off (it takes effect at the next run; the flag cache lasts under a minute).

## If a rule fails
The run ends red (`retention rules failed: <names>`), which triggers the error alert. The report never contains row data, only rule names and counts. Deleted data cannot be restored from Postgres; it stays in the nightly dumps for 30 days ([backup runbook](backup.md)).

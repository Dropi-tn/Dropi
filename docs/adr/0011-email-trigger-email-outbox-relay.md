# ADR 0011: Email through a Postgres outbox, a Firestore `mail` queue and Trigger Email, with a migration off Extensions before 2027-03-31

Status: Accepted
Date: 2026-12-07; accepted 2026-12-08 by the issue owner, firas-ben-said
Issue: #223 (epic #222; provider and sender domain: #117 / ADR 0010 proposed in PR #265)

## Context
Dropi must send transactional email: the calculator report (#127), waitlist double opt-in (#118), and later account, order, payment and shop notifications (#233–#238). The team chose Firebase's **Trigger Email** extension (`firebase/firestore-send-email`, epic #222). It sends one email for each document written to a Firestore collection.

The existing architecture imposes these constraints:
- All application data lives in **PostgreSQL on Neon** (ADR 0003). Firestore is not an application database.
- Side effects that must happen exactly once after a database change go through the **transactional outbox** (`outbox` table and `enqueueOutbox()`, #112, [data model](../architecture/data-model.md)). A side effect is sent if and only if its business transaction committed.
- The API is one Express app in a 2nd-gen Cloud Function in `europe-west1` (ADR 0001). Clients are created lazily, so the bundle loads without credentials. Secrets live in Secret Manager (ADR 0008).
- Personal data (email addresses, message content) must never be logged ([security rules](../../.claude/rules/security.md)).
- **Firebase Extensions shut down on 2027-03-31** (epic #222, citing the Firebase "migrate" page). The extension is a stop-gap, and the email design must survive its removal without application code changes.

### Verified extension facts
These come from the extension source at **version 0.2.11** (`extension.yaml`, `functions/src/index.ts`, `logs.ts` and `POSTINSTALL.md` on the `master` branch of `github.com/firebase/extensions`, read 2026-12-07). Re-check them against the version pinned at install time (#225).

| Item | Value |
|---|---|
| Function | `processQueue`, 2nd gen, runtime `nodejs22`, timeout 120 s, trigger `google.cloud.firestore.document.v1.written` on `${MAIL_COLLECTION}/{documentId}` |
| Role granted to the extension's service account | `roles/datastore.user` |
| `DATABASE` | Firestore database id, default `(default)` |
| `DATABASE_REGION` | Firestore location; the function triggers in this region. `europe-west1` and `eur3` are among the supported options |
| `AUTH_TYPE` | `UsernamePassword` (default) or `OAuth2` |
| `SMTP_CONNECTION_URI` | `smtp(s)://[user@]host:port`; the password goes in `SMTP_PASSWORD`, not in the URI. Port 25 is blocked on GCP, so use 587 or 465 |
| `SMTP_PASSWORD` | `type: secret` (Secret Manager) |
| `HOST`, `OAUTH_PORT`, `OAUTH_SECURE`, `USER`, `CLIENT_ID`, `CLIENT_SECRET`, `REFRESH_TOKEN` | OAuth2 only; the three credentials are `type: secret` |
| `MAIL_COLLECTION` | default `mail` |
| `DEFAULT_FROM` (required), `DEFAULT_REPLY_TO` | sender identity (from #117) |
| `USERS_COLLECTION` | resolves `toUids` against a Firestore users collection |
| `TEMPLATES_COLLECTION` | Handlebars templates keyed by name (fields `subject`, `html`, `text`, `amp`, `attachments`, `partial`) |
| `TTL_EXPIRE_TYPE` | `never` (default), `hour`, `day`, `week`, `month`, `year` |
| `TTL_EXPIRE_VALUE` | positive integer, default `1` |
| `TLS_OPTIONS` | optional JSON |
| Delivery states (`delivery.state`) | `PENDING` (set by the extension on a new document) → `PROCESSING` (60 s lease) → `SUCCESS` or `ERROR`. A writer sets `RETRY` to request a new attempt. A `PROCESSING` document whose lease expires becomes `ERROR` |
| Delivery fields | `delivery.startTime`, `endTime`, `attempts`, `error`, `leaseExpireTime`, `expireAt` (only when the TTL type is not `never`), `info.{messageId, accepted, rejected, pending, response}` |
| TTL | The extension only writes `delivery.expireAt`. A Firestore TTL policy on that field has to be created separately |
| Automatic retries | **None.** The extension tries once; a retry happens only when someone writes `RETRY` |
| Logging | At info level, `processQueue` logs the whole `mailOptions` object (recipients, subject, rendered HTML and text) before sending. Errors are logged with the document path and the SMTP error text |

## Decision

### 1. Flow
```
business transaction ──► outbox row (kind = email, dedupe_key)      [Postgres, atomic with the change]
relay (scheduled)    ──► mail/{outboxId} created with firebase-admin [Firestore, create-only]
Trigger Email        ──► SMTP provider (#117)                          [extension, later our own function]
status sync (#228)   ──► reads delivery.* back into Postgres
```
- **Enqueue (#226):** `enqueueEmail(tx, { to, template, data, locale, dedupeKey, category })` is a thin wrapper over `enqueueOutbox(tx, { kind: "email", ... })` and runs inside the caller's transaction. `dedupeKey` names the logical message (for example `waitlist:<id>:confirm`), so a business operation can be retried without sending a second email.
- **Relay (#226):** a scheduled function (Cloud Scheduler, #114) runs every minute. It claims due `email` rows with `FOR UPDATE SKIP LOCKED` and writes `mail/<outboxId>` with `DocumentReference.create()`, never `set()`. Because the document id is deterministic, a relay that crashes after writing to Firestore but before committing in Postgres does not send twice: on the next run `create()` fails with `ALREADY_EXISTS`, and the relay treats that as success. After a successful create, the outbox row becomes `sent` with `sent_at`, meaning **handed to the mail queue**, not delivered. Firestore write errors back off through `attempts` and `next_attempt_at`, as the outbox already allows. The relay never logs the payload.

  > **Amendment (2026-12-15, #226, PR #443; decided by @firas-ben-said after review by @Bouchiba43).** The relay does **not** run every minute. A per-minute job reads the settings in Postgres on every run, and Neon only suspends after about 5 idle minutes (ADR 0003). That would keep the compute awake all month, about 730 compute-hours for a feature that is switched off, which conflicts with ADR 0024 (zero-cost pilot). It would also take the third of the three free Cloud Scheduler jobs. Instead:
  > - **Send on enqueue:** after its transaction commits, the producer calls `relayEnqueuedEmails()` with the rows it enqueued, and awaits it before answering. That hands them to `mail` at once, so email latency stays at seconds. It never throws: anything not handed over stays pending. In a request it uses a 2.5 s deadline per `create()` and stops at the first timeout, so a hung Firestore never takes a request past the `api` function's 30 s timeout.
  > - **Sweep every 30 minutes:** the scheduled function `outboxSweep` retries the rest (backoff, failures, a crash between commit and relay). It is one job for every outbox kind, so the SMS relay (#368) joins it instead of adding a job. With `email` off it reads the settings and stops: 48 short reads a day, which lets Neon idle between them.
  > - **Document id:** `mail/<outboxId>-<created_at ms>`, not `mail/<outboxId>`. A `bigserial` that restarts after a Neon point-in-time restore or a branch reset could reuse an id whose old document still exists (7-day TTL). The relay would then read `ALREADY_EXISTS` and mark the new email as sent without delivering it.
  > - **A hung Firestore:** each `create()` has a 10-second deadline, and a run stops claiming new rows after 30 seconds. So the rows a run holds are released well before the function timeout. A late write that still lands is read as `ALREADY_EXISTS` on the retry and counted once.
  > - **Permanent failures** are logged at ERROR (outbox ids only), so the error alert (#61) fires. `outboxsweep` is in the alert's filter.
- **Delivery outcome (#228):** a scheduled sync reads `delivery.state`, `attempts`, `error` and `info.messageId` back into Postgres. Where they are stored is #228's decision. It writes `RETRY` only for transient failures (connection errors, SMTP 4xx), up to a maximum number of attempts. Permanent failures (SMTP 5xx, rejected recipients) go to a suppression list. Delivery is **at least once** at the SMTP layer: if the function dies after the provider accepted the message, the lease expires and the document shows `ERROR`. So a lease-expiry `ERROR` is never retried automatically.

  > **Implementation note (#228; the suppression refinement was accepted by the owner on 2026-12-30, PR #509).**
  > - **Storage:** outcomes go to a new table `email_deliveries`, one row per email outbox row (FK `ON DELETE CASCADE`, so it follows the outbox's retention), holding the state, `delivery.attempts`, retries requested, an error class and the SMTP code. **Never the error text:** nodemailer's message quotes the recipient. The sync reads only the `delivery.*` fields (Firestore field mask), never `to` or the template data.
  > - **When:** in `outboxSweep`, after the relay. It reads rows handed over in the last 8 days (the documents live 7) whose outcome isn't final, at most 200 per run, never-checked rows first, then the least recently checked. Its time budget counts from the start of the sweep (50 s of the function's 60 s), checked before each row; after one retry request times out it asks for no more retries in that run (#509 review).
  > - **Retries:** `RETRY` is written only for connection errors and SMTP 4xx, at most **5 sends** in all (up to 4 retries, one per 30-minute sweep, so fixed 30 minutes apart rather than a backoff; capped on both `delivery.attempts` and the retries the sync requested), and only if the document is still at the version just read (`lastUpdateTime` precondition), so it never races the extension.
  > - **Suppression, refined:** only failures that blame the address are suppressed: enhanced codes 5.1.1, 5.1.2, 5.1.3, 5.1.6, 5.1.10 and 5.2.1, or nodemailer's "all recipients were rejected" with a bare 5xx. Other permanent failures (5.1.7 and 5.1.8, which are *sender* address errors, 5.7.x authentication or policy, 5.3.x, a 5xx without those) fail the email **without** suppressing the address, because they would otherwise suppress every recipient after one configuration error; they are logged at ERROR, so the alert fires. Suppressed addresses are kept as a SHA-256 in `email_suppressions`; the relay fails a match with `last_error = suppressed`.
  > - **Alerting:** emails failed for a reason other than the address, and a run where 20% or more of at least 5 final outcomes are failures, are logged at ERROR (outbox ids and counts only).
  > - **Not covered:** bounces the provider reports after accepting a message (asynchronous bounces, Brevo webhooks) never reach the `mail` document. They are left to #231.

### 2. What goes into Firestore (data minimisation)
- A `mail` document contains only `to` (one address), `template: { name, data }` with the **minimum** data the template renders, and optionally `headers` (for example `List-Unsubscribe`, #229) and `categories`. It has no user ids, phone numbers or Postgres rows beyond what the email shows.
- `USERS_COLLECTION` stays **unset**: recipients are resolved in Postgres (#229), never through `toUids`.
- **TTL:** `TTL_EXPIRE_TYPE=day`, `TTL_EXPIRE_VALUE=7`, plus a TTL policy on `mail` for `delivery.expireAt` (#224). Seven days leaves time for the status sync (#228) to read results back. Firestore deletes expired documents some time after expiry, not immediately.
- **Logs:** because the extension logs recipients and rendered content at info level, #225 adds a Cloud Logging **exclusion** on the `_Default` sink for the extension function's logs below `WARNING`. Its error logs are kept, because they hold the document path and the SMTP error, which may include the recipient address. Their retention is recorded in the retention register (#85). The exact log resource name is verified at install time. The self-managed function (section 5) removes this gap because we control its logs.

### 3. Templates
- Templates are **Handlebars documents in a Firestore templates collection** (`TEMPLATES_COLLECTION=mail_templates`). Their source of truth is a folder in this repo, with a shared base layout as a `partial`, `subject`, `html` and `text` per template, and one template per locale (for example `waitlist_confirm_fr`, `_ar`, `_en`). Arabic templates use `dir="rtl"`.
- The deploy workflow syncs templates (#227): it creates or updates them by name and never deletes a template that queued mail may still reference.
- Snapshot tests render every template with Handlebars and sample data in CI (#227, #230). Templates escape by default; `{{{ }}}` is used only for URLs the server builds.
- Why not inline HTML rendered by the API: rendering in the extension keeps `mail` documents small and keeps rendered content out of Postgres. Templates stay reviewable code either way. The migrated function (section 5) keeps the same templates collection and Handlebars, so templates survive the migration unchanged.

### 4. Firestore and IAM (#224, #225)
- Firestore database in **`europe-west1`**, the same region as the API function, and a supported `DATABASE_REGION`. Use `(default)` if the project has none or has one in a supported location. Otherwise create a named database (`mail`) in `europe-west1` and set `DATABASE` to it. `dropi-tn-dev` gets its own database (#66).
  - *Implementation note (#224, 2026-12-09):* `dropi-tn` already has a `(default)` database in `eur3`, a supported `DATABASE_REGION`, so it is used (`DATABASE=(default)`, `DATABASE_REGION=eur3`). There is no dev project (#66 closed by the 2026-12-08 decisions, #52), so this applies to production only.
- Firestore security rules **deny all** client reads and writes on every path. Only server identities write, through the Admin SDK, which bypasses rules.
- The API runtime service account gets `roles/datastore.user`, granted explicitly in `infra/bootstrap.sh` (it was removed as a leftover by `--harden-default-sas`, #92). The extension's service account receives the same role from the extension itself.
- Firestore is a **delivery queue only**. Nothing reads it as a source of truth, and ADR 0003 is unchanged.

### 5. Migration off Extensions (#232)
- **Target:** a self-managed 2nd-gen Firestore-triggered function in this repository's Functions codebase, deployed by the existing GitHub Actions workflow (ADR 0001). It is ported from the Apache-2.0 extension source at the pinned version, unless Firebase publishes an official replacement for Trigger Email before the decision date below, in which case that replacement is evaluated first.
- **Contract kept unchanged:** collection `mail`, document id `<outboxId>`, fields `to`, `template.{name,data}`, `headers` and `categories`, the `delivery.*` fields and states above, the `mail_templates` collection, SMTP through Secret Manager. The relay (#226), the status sync (#228) and the templates (#227) do not change.
- **Order:** deploy on `dropi-tn-dev` next to the extension using a different collection, switch the dev relay, verify end to end (#230), then do the same in production and uninstall the extension instance.
- **Deadlines:** choose the target by **2027-01-31**; production migrated and the extension uninstalled by **2027-02-28**, one month before the 2027-03-31 shutdown.
- Re-verify the shutdown date and any official migration tooling on the Firebase "migrate" page when #232 starts. The page could not be read from the environment where this ADR was written.

### 6. Rollout
Sending is behind the `email` flag (#226), whose storage is decided in #74. Until the provider and domain (#117) are verified, nothing is sent: there is no dev project (#66 closed), so the extension is installed in production only, behind the `EMAIL_EXTENSION` switch and the `email` flag (see the implementation note below).

> **Implementation note (#225, 2026-12-19).** Installed as code: `firebase.json` `extensions` pins `firebase/firestore-send-email@0.2.11`, `extensions/firestore-send-email.env` holds the fixed parameters, and the deploy job writes `SMTP_CONNECTION_URI`, `SMTP_PASSWORD`, `DEFAULT_FROM` and `DEFAULT_REPLY_TO` to `extensions/firestore-send-email.env.<project>` from GitHub Environment variables. The deploy includes `extensions` only when `EMAIL_EXTENSION=on`. Checked against the sources this session could read:
> - **Parameters:** `extension.yaml` 0.2.11 (`firebase/extensions`, `master`, read 2026-12-19): the table above still holds (`DATABASE_REGION` offers `eur3`; `SMTP_PASSWORD` is `type: secret`; the extension's role is `datastore.user`; the function is `processQueue`, `nodejs22`, 120 s). 0.2.11 is the published version (`latestApprovedVersion` on extensions.dev, checked by @NesrineBousrih in the #512 review).
> - **Secret parameter:** in firebase-tools 15.38.1 (the version CI pins) a manifest's secret parameter is a Secret Manager version name, `projects/<project>/secrets/<name>/versions/<v>`. A non-interactive deploy fails if that secret doesn't exist, and grants the Firebase Extensions service agent `roles/secretmanager.admin` on it, so the deployer administers that one secret. Hence the `EMAIL_EXTENSION` switch, turned on only after the Owner stores the key (`infra/bootstrap.sh`).
> - **Permissions:** the CLI checks `firebaseextensions.instances.list/create/update/delete` (`roles/firebaseextensions.admin` for the deployer), and that the default compute SA has `roles/eventarc.eventReceiver` (otherwise it tries `setIamPolicy` itself, which the deployer can't): `infra/bootstrap.sh` grants it. The extension's service account and its role are created by the Extensions service agent. Confirm on the first deploy that nothing else is refused.
> - **Rollback guard (#200):** the `delete_functions` guard counts only functions labelled `deployment-tool=cli-firebase…`, as the CLI does before deleting, so the installed extension's function doesn't stop deploys.
> - **Cost (ADR 0024):** one Cloud Function (`ext-firestore-send-email-processqueue`), Eventarc events from Firestore writes to `mail`, and one more Secret Manager secret. All three are idle while no mail is written, so the pilot stays within the free tier.
> - **No dev project** (#66 closed): it is installed in production directly, behind the `email` flag (ADR 0024), and checked with one test document first ([runbook](../firebase-deployment.md#trigger-email-225)).

## Alternatives considered
- **Write `mail` documents directly in the request (no outbox).** Firestore and Postgres cannot commit atomically: an email could go out for a rolled-back change, or be lost after a commit. Rejected (#112 exists for this).
- **Relay with `set()` or an auto-generated id.** A relay crash between the Firestore write and the Postgres commit would send a duplicate. Rejected in favour of a deterministic id and `create()`.
- **Send SMTP directly from the relay with nodemailer and skip the extension.** This is simpler and avoids a migration, but it goes against the team's choice in #222. It is close to where section 5 ends up anyway. If the team prefers to skip the extension now, #225 and #232 collapse into one issue, and this ADR's contract still holds.
- **Inline HTML rendered by the API (no templates collection).** Possible, and it avoids template sync. Rejected for the reasons in section 3. It stays available as a per-message fallback (`message.html`).
- **Firestore TTL `never`.** Personal data would stay in Firestore indefinitely. Rejected.
- **Rely on extension retries.** The extension does not retry on its own. Retries are explicit and bounded (#228).

## Consequences
- Email latency is seconds when the producer relays right after its commit (amendment above). A missed or failed hand-over waits for the 30-minute sweep. That is acceptable for reports and notifications. One-time codes keep using SMS or Firebase Auth, not email.
- Two new runtime pieces: a scheduled relay (#114 enables scheduled functions) and, after #232, a Firestore-triggered sender. Both deploy with the existing workflow. ADR 0001's "one function" for the HTTP API stays true; these are background functions in the same codebase.
- New infrastructure: a Firestore database, rules, a TTL policy, IAM (#224); an extension manifest and secret parameter (#225); a log exclusion (#225).
- Personal data now also exists in Firestore (up to TTL) and in extension error logs. Both must appear in the retention register (#85).
- Hard external deadline: #232 must finish before 2027-03-31, with internal deadlines on 2027-01-31 and 2027-02-28.

## Affected components
`artifacts/api-server/src/lib/outbox/` and a new `src/lib/email/` (#226), the scheduled relay and status sync (#226, #228), `lib/db/src/schema` (delivery or suppression storage, #228/#229), `firebase.json` (`firestore`, `extensions`), `firestore.rules`, `extensions/` (#224, #225), `infra/bootstrap.sh` (Firestore role, extension deployer IAM), `.github/workflows/_deploy.yml` (`--only` list, template sync), [integrations](../architecture/integrations.md), [data model](../architecture/data-model.md), the email runbook (#231).

## References
Epic #222; #85, #112, #114, #117, #118, #127, #224–#233; ADR 0001, 0003, 0008; ADR 0010 (email provider, proposed in PR #265).
Extension source: `firebase/extensions` repository, `firestore-send-email/` (`extension.yaml` v0.2.11, `functions/src/index.ts`, `functions/src/logs.ts`, `POSTINSTALL.md`, `CHANGELOG.md`).

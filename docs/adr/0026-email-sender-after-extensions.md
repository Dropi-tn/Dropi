# ADR 0026: Email sender after Firebase Extensions: the outbox relay sends SMTP itself, without the Firestore `mail` hop

Status: Proposed
Date: 2026-12-30
Issue: #232 (epic #222); amends [ADR 0011](0011-email-trigger-email-outbox-relay.md) §1–§5 if accepted; related: #117, #225 (PR #512), #226, #227, #228 (PR #509), #229 (PR #510), #230, #231

## Context
Firebase Extensions shut down on **2027-03-31**. After that date the CLI can no longer read an extension's configuration ([Firebase: migrate](https://firebase.google.com/docs/extensions/users/migrate), [migration best practices](https://firebase.google.com/docs/extensions/migration-best-practices)). Neither page says whether an installed instance keeps running after that date. ADR 0011 §5 chose the target: a self-managed 2nd-gen function ported from the extension source, deadline for the choice **2027-01-31**.

Where we are on 2026-12-30:
- **The extension has never been deployed.** #225 (PR #512) pins `firebase/firestore-send-email@0.2.11` in `firebase.json`, but the deploy skips it while `EMAIL_EXTENSION` is off. It is off, because the Brevo account and the SMTP key don't exist yet (#117). The secret `firestore-send-email-SMTP_PASSWORD` doesn't exist either.
- So there is **nothing to migrate**: no instance, no configuration to export, no queued mail. `firebase ext:migrate` and `ext:export` have nothing to act on.
- The relay (#226) is merged. It writes `mail/<outboxId>-<created_at ms>` with `create()`.
- No producer sends email yet (#118 and #127 wait on #117). Templates (#227) are not written. Nothing renders Handlebars today.
- Two open PRs build on the `mail` document:
  - **#509 (#228)** reads `delivery.state`, `attempts`, `error` and `info.*` back from Firestore every 30 minutes, writes `RETRY` for transient failures (at most 5 sends), and suppresses hard-bounced addresses. Its tables `email_deliveries` and `email_suppressions`, and its SMTP error classifier, don't depend on Firestore.
  - **#510 (#229)** adds `List-Unsubscribe` headers to the `mail` document and removes the unsubscribe token from the outbox payload once the email is handed over.
- The SMS sender (#164, ADR 0017) already calls its provider directly from the outbox, with an adapter in `src/lib/sms/provider.ts`. It claims a row (status `processing`, committed) before the provider call and never resends an unknown outcome. Email is the only outbox kind that goes through a second queue.

### What Firebase offers (checked 2026-12-30)
- `firebase ext:migrate` (firebase-tools 15.32.0 or later; CI pins 15.38.1) only works for extensions with an official **function kit**. It installs the kit, copies the instance's configuration, deploys it, checks it and uninstalls the extension ([migrate](https://firebase.google.com/docs/extensions/users/migrate)). Without a kit, the guide says to fork the extension ([self-created kit](https://firebase.google.com/docs/extensions/users/migrate-self-created)).
- An official kit **exists, but only as a release candidate**: [`@firebase-function-kits/firestore-send-email`](https://www.npmjs.com/package/@firebase-function-kits/firestore-send-email). The `latest` tag is `0.0.1`, an empty 302-byte placeholder. The real code is `0.0.2-rc.0` (`next` tag, published 2026-09-09, Apache-2.0). Its README says:
  - it is extension 0.2.10 repackaged: same `delivery` state machine, document fields, Handlebars templates and environment variables;
  - it deploys as a separate codebase behind the `kits` CLI experiment;
  - "Do not set a custom runtime service account for this codebase": the CLI creates the account and grants it `datastore.user`, `eventarc.eventReceiver` and `run.invoker`;
  - it needs four secrets named exactly `SMTP_PASSWORD`, `CLIENT_ID`, `CLIENT_SECRET` and `REFRESH_TOKEN` (the OAuth2 ones as placeholders), or a CI deploy fails;
  - nothing checks the settings at deploy time.

  Its source still logs the whole `mailOptions` (recipient, rendered HTML and text) at info level (`src/handlers.ts`, `logs.info("Sending via transport.sendMail()", { mailOptions })`).
- The extension source (`firestore-send-email/` in [firebase/extensions](https://github.com/firebase/extensions/tree/master/firestore-send-email)) is Apache-2.0, version 0.2.11, about 58 KB of TypeScript in `functions/src` (about 1,500 lines). Runtime dependencies: `nodemailer`, `handlebars`, `@sendgrid/mail`, `firebase-admin`, `firebase-functions`, `zod`. About half of it is SendGrid, OAuth2, `toUids` lookup and Eventarc events, which Dropi doesn't use (ADR 0011 §2).

## Options considered

### A. The official kit `@firebase-function-kits/firestore-send-email`
- Pros: maintained by Firebase; same contract, so the relay, #509 and #510 don't change.
- Cons:
  - Release candidate only, with a placeholder as `latest`. We would ship a pre-release to production.
  - Needs the `kits` CLI experiment in the deploy job and a second functions codebase in `firebase.json`.
  - Its own runtime account, created and granted by the CLI. Our deployer can't grant project IAM roles (`infra/bootstrap.sh` does, #92), so the CI deploy would likely be refused, or the deployer would need more power.
  - Four secrets with generic names, three of them placeholders (ADR 0008 names secrets per use).
  - Still logs recipients and content: the log exclusion of #225 stays.
  - A Firestore-triggered function, Eventarc and Firestore holding personal data for 7 days, all to forward one SMTP call.

### B. Fork the extension into this repo (ADR 0011 §5 as written)
A 2nd-gen `onDocumentCreated("mail/{id}")` function in the existing codebase, ported from 0.2.11 and trimmed to what we use: one `to`, templates, `headers`, `categories`, the `delivery` state machine and the lease.
- Pros: keeps the `mail` contract, so #509 and #510 merge unchanged. Uses our runtime account and our logger (no exclusion needed). No pre-release dependency.
- Cons:
  - We own about 700 lines of ported code and its Apache-2.0 notice.
  - We keep a second queue: Firestore database, rules, TTL policy, Eventarc trigger, `roles/datastore.user`, template sync to `mail_templates` (#227).
  - The outcome is known only on the document, so #509 has to poll it back every 30 minutes.
  - Delivery depends on two async hops (relay, then trigger).

### C. The relay sends SMTP itself; no Firestore `mail` hop (recommended)
The relay that already writes `mail/<id>` sends the email through Brevo's SMTP relay with `nodemailer`, behind a small adapter like the SMS one. It records the outcome in Postgres.
- Pros:
  - Removes a whole component instead of porting it: no extension, kit or Firestore trigger, no Eventarc, no `mail_templates` sync, no log exclusion, no personal data in Firestore.
  - Same shape as the SMS relay (one pattern for every outbox kind).
  - The outcome is known at once. #509's classifier, tables, retry cap and suppression are kept; only its Firestore reader goes.
  - Fits ADR 0003 better: Postgres holds the whole email lifecycle. Firestore is left with no use (it can be removed later, see consequences).
  - Nothing to migrate and no external deadline: the extension is never installed.
  - No extra function or Scheduler job (ADR 0024).
- Cons:
  - Breaks the issue's "keep the same collection and document format". That requirement protected the relay, #228 and #229 code from a sender swap. With C the relay and #509 change once, before any of it runs in production.
  - Rework in #509 and #510 while they are being finished (see below).
  - Goes against the team's choice of Trigger Email in #222. ADR 0011 already lists this option and says #225 and #232 collapse into one issue if the team prefers it.
  - The SMTP call runs in the `api` function on the request path (after the commit), so it needs a tight deadline (below).

## Decision (proposed)
**Option C**, chosen by the product owner on 2026-12-30 (see below). Had the `mail` contract been kept, the fallback would have been B, not A: A depends on a release candidate and on IAM our deployer doesn't have. Re-check the kit's status before choosing B.

### How C works
1. **Adapter:** `src/lib/email/transport.ts` exposes `EmailTransport.send(message) → sent | retry | failed | unknown`, as `src/lib/sms/provider.ts` does for SMS. The Brevo implementation uses `nodemailer` over `smtp-relay.brevo.com:587` with STARTTLS required, `tls.minVersion: "TLSv1.2"` and a socket timeout (so a server that stalls after `DATA` ends as `unknown` instead of hanging the function), created lazily (the bundle loads without credentials, ADR 0001). It never logs the address or the content. Errors carry the class and SMTP code only (#509's `classifySmtpError`).
2. **Templates (#227):** Handlebars files in the repo, bundled with the function and rendered by the relay just before sending. Rendered content stays in memory, never in Postgres or logs. The template folder layout, locales and snapshot tests of ADR 0011 §3 are unchanged; only the deploy-time sync to Firestore goes.
3. **No double sending: the SMS sender's claim, reused** (`src/lib/sms/index.ts`). The relay never holds a Postgres transaction open during the SMTP call:
   - claim due rows (`FOR UPDATE SKIP LOCKED`), set them to outbox status `processing`, then commit;
   - send each one, then record the outcome in `email_deliveries` and the outbox row;
   - a row still `processing` after its stale delay has an **unknown** outcome and is never resent (`failed`, `unknown_outcome`). That is the same rule as the extension's lease expiry (ADR 0011 §1) and as the SMS sender.
   - Only failures before the message was handed over (connection refused, greeting or connection timeout, SMTP 4xx) are retried, through the outbox's `attempts` and `next_attempt_at`, at most 5 sends (#509's cap). A timeout after `DATA` is unknown, like the SMS `timeout_unknown_outcome`.
4. **When it runs:** unchanged from the ADR 0011 amendment of 2026-12-15. `relayEnqueuedEmails()` right after the producer's commit, plus the 30-minute `outboxSweep`. On the request path: one SMTP connection, a 5-second connection deadline and about 6 seconds in all, stopping at the first timeout (a landing-page form waits for the answer). The sweep sends what is left.
5. **Secret:** one Secret Manager secret for the Brevo SMTP key, named for what it is: `BREVO_SMTP_KEY`, added to `FUNCTION_SECRETS` in `infra/bootstrap.sh` (ADR 0008). It is attached to `api` and `outboxSweep`. The login, sender and reply-to are plain runtime settings, not secrets.
6. **Flag:** sending stays behind the `email` flag. `EMAIL_EXTENSION` goes away.

### What changes in the open PRs
- **#509 (#228):**
  - kept: `email_deliveries`, `email_suppressions`, `classifySmtpError`, `decideOutcome`'s rules, the 5-send cap, the suppression check in the relay, the error-rate alert;
  - removed: `MailDeliveryReader` (Firestore `read` and `requestRetry`) and the sync step in `outboxSweep`. The relay writes the outcome when it sends;
  - the `lease_expired` class becomes the stale `processing` row (outcome unknown, never retried).
- **#510 (#229):** the headers go on the SMTP message instead of the `mail` document. The token is removed from the outbox payload when the outcome is recorded (sent, failed or unknown), not when it is handed to Firestore. So it is never in Firestore, and its 7-day exposure there is gone. The endpoints, page and tokens table are unchanged.
- Simplest order: #509 and #510 merge as they are (they are tested, and the `email` flag is off), then the #232 implementation PR makes these changes. The other order (rework them first) avoids writing code that is removed a week later. That is a call for Bouchiba43 and the master (question 2).

### Cutover and rollback
- **Nothing installed (expected):** one implementation PR adds the transport and the relay change. A second PR (or the same one) removes the extension: the `extensions` block in `firebase.json`, `extensions/`, the `EMAIL_EXTENSION` gate in `_deploy.yml`, the extension parts of `infra/bootstrap.sh` (Extensions API and admin role, the `eventarc.eventReceiver` grant, the log exclusion, `EMAIL_SMTP_SECRET`) and their checks in `infra/validate-firebase-config.mjs`. No double sending is possible: only one sender ever exists. Rollback: revert the PR. With the `email` flag off nothing is sent either way.
- **If the extension was turned on meanwhile** (only if question 4 says yes): add a runtime setting `email_transport` (`firestore` or `smtp`, ADR 0012). Switch it to `smtp`, wait until no `mail` document is `PENDING`, `PROCESSING` or `RETRY`, then uninstall the extension. Only one path is live at a time, so nothing is sent twice. Rollback: set it back to `firestore`.
- **Smoke (#230):** there is no dev project (#66). In production, with the `email` flag on for an allow-list address only: one transactional email, one optional email with its unsubscribe link, one forced failure (wrong recipient domain) that ends `failed` and suppressed.

### Deadlines
- Product owner decision on this ADR by **2027-01-31** (ADR 0011).
- Implementation (about 2 days, size M) and the extension removal merged by **2027-02-28**.
- Until then, `EMAIL_EXTENSION` stays off. The 2027-03-31 shutdown then has nothing to break.

## Consequences
- Email has one fewer moving part, and one pattern (outbox → provider adapter) for SMS, email and webhooks.
- The `api` function opens SMTP connections, so request latency grows by the send time when a producer sends email (about 1–2 seconds, bounded by the deadline above).
- After C, Firestore has no use. Its database, rules, TTL policy and the runtime account's `roles/datastore.user` stay until a follow-up issue removes them (expand, then contract). They cost nothing while idle.
- ADR 0011 would be amended: §1 (flow, delivery outcome), §2 (Firestore minimisation, TTL, log exclusion), §3 (template storage: templates live in `artifacts/api-server/src/lib/email/templates/` and are rendered in process, #227 / PR #551; no `mail_templates` sync), §4 (Firestore IAM) and §5 (migration) no longer apply. ADR 0018 stays: same provider, sender and domain plan. Its consequence "the SMTP credential becomes the extension's secret parameter" becomes "a function secret".
- The retention register (#85) loses the Firestore `mail` entry and the extension error logs.
- Asynchronous bounces (Brevo webhooks after acceptance) stay out of scope, as in #509; they remain #231.
- If C is rejected, B keeps all of ADR 0011 and the work of #509 and #510 as they are.

## Product owner's answers (2026-12-30)
@firas-ben-said answered these before review. The status stays *Proposed* until the team has reviewed this ADR.
1. **C or B:** **C.** The `mail` collection and document format don't need to be kept: the extension was never deployed and no mail was ever written.
2. **If #117 (Brevo, sender) is ready before the new sender:** **wait.** The extension is not turned on in the meantime; `EMAIL_EXTENSION` stays off until it is removed.

## Open points, with the proposed default
1. **Order with #509 and #510:** merge them as they are (tested, and nothing sends email yet), then adapt them in #232's implementation.
2. **Firestore after C:** remove the database, rules and TTL policy in a follow-up issue. They cost nothing while idle.
3. **Request-path deadline:** about 6 seconds in all on the requests that send email (waitlist sign-up, calculator report), with a 5-second connection deadline and a stop at the first timeout. Anything left goes to the sweep. (Was 10 seconds; shortened after review on #550.)

## Affected components
`artifacts/api-server/src/lib/email/` (transport, relay, templates), `artifacts/api-server/src/function.ts` (secret on `api` and `outboxSweep`), `artifacts/api-server/package.json` (`nodemailer`, `handlebars`), `firebase.json` (`extensions`), `extensions/`, `.github/workflows/_deploy.yml`, `infra/bootstrap.sh`, `infra/validate-firebase-config.mjs`, ADR 0011, ADR 0018, [integrations](../architecture/integrations.md), [firebase-deployment.md](../firebase-deployment.md) (Trigger Email section), the email runbook (#231), the retention register.

## References
Issues #222, #232, #117, #225–#231, #66, #92; PRs #509, #510, #512; ADR 0001, 0003, 0008, 0011, 0012, 0017, 0018, 0024.
Sources (read 2026-12-30):
- [Firebase: migrate extensions to function kits](https://firebase.google.com/docs/extensions/users/migrate)
- [Firebase: migrate to a self-created function kit](https://firebase.google.com/docs/extensions/users/migrate-self-created)
- [Firebase: migration best practices](https://firebase.google.com/docs/extensions/migration-best-practices)
- [npm: @firebase-function-kits/firestore-send-email](https://www.npmjs.com/package/@firebase-function-kits/firestore-send-email) (`0.0.2-rc.0` README, CHANGELOG and `src/`)
- [GitHub: firebase/extensions, firestore-send-email](https://github.com/firebase/extensions/tree/master/firestore-send-email) (`extension.yaml` 0.2.11, `functions/package.json`, `functions/src/`)

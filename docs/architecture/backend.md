# Backend (`artifacts/api-server`)

Express 5 + TypeScript, bundled by esbuild into ES modules (`build.mjs`), Node 22 runtime in production.

## Layout (implemented)
```
artifacts/api-server/
  build.mjs                 esbuild: target `server` → dist/, target `firebase` → dist-firebase/ (+ generated package.json)
  src/app.ts                Express app: pino-http logging, cors, JSON body, mounts router at /api
  src/index.ts              local server entry (requires PORT)
  src/function.ts           Cloud Function entry (region, runtime SA, secrets, maxInstances)
  src/routes/index.ts       mounts domain routers
  src/routes/health.ts      GET /healthz (no DB) and GET /readyz (SELECT 1)
  src/routes/waitlist/      POST /waitlist, GET /seller-guide.pdf
  src/routes/v1/            /api/v1 router: private by default (public / signed-in / user route groups)
  src/routes/v1/me.ts       GET/POST/PATCH /v1/me: lazy provisioning of the signed-in user (#129)
  src/routes/v1/config.ts   GET /v1/config: client-visible flags, public (#75)
  src/routes/v1/catalog.ts  GET /v1/zones, GET /v1/slots: public reference data, CDN-cacheable (#139)
  src/routes/v1/addresses.ts /v1/addresses: the user's own addresses, CRUD (#136)
  src/lib/addresses/        owner-scoped queries, phone normalisation, zone resolution, soft delete (#136)
  src/routes/v1/quotes.ts   POST /v1/quotes: price a delivery before booking (#146)
  src/lib/quotes/           server-side pricing from the active table, pilot/flag checks, getValidQuote for booking (#146)
  src/lib/pagination.ts     encodeCursor / decodeCursor for newest-first cursor pages (ADR 0006 §6)
  src/routes/v1/ops-price-tables.ts  /v1/ops/price-tables: ops/admin edit and activate price tables (#140)
  src/lib/pricing/          price-tables.ts: drafts, cell replacement, atomic activation, audited (#140)
  src/routes/v1/ops-order-actions.ts  GET /v1/ops/couriers, POST /v1/ops/orders/{id}/assignment and /status:
                            ops/admin act on the courier's behalf (#158); POST /v1/ops/couriers/{courierId}/deactivation (#402)
  src/lib/courier/offboarding.ts deactivateCourier: profile inactive, `courier` role removed, sessions revoked,
                            audited `courier.deactivate`, in one transaction (#402)
  src/lib/orders/ops-actions.ts assignCourier (assign via applyTransition, or reassign under the version lock,
                            audited `order.reassign`), setStatusAsOps, listActiveCouriers (#158)
  src/routes/v1/ops-orders.ts  GET /v1/ops/orders: ops/admin order list, filters, masked contacts (#156)
  src/lib/orders/ops-list.ts listOpsOrders(): newest change first, (updated_at, id) cursor, `asOf` with a 30 s
                            overlap for `updatedSince` polling (#156)
  src/routes/v1/ops-contact-reveal.ts  POST /v1/ops/orders/{id}/contact-reveal: audited reveal for staff (#104)
  src/lib/privacy/          mask.ts: maskPhone/maskName/maskAddress for staff screens (lists show masked data by
                            default, #104); reveal.ts: revealOrderContact(), read + audit in one transaction
                            account.ts: exportAccountData, requestAccountDeletion (close + revoke at once),
                            purgeDeletedAccounts after a 14-day grace period (#165); CLI src/cli/purge-deleted-accounts.ts
  src/routes/v1/me-data.ts  GET /v1/me/export, POST /v1/me/deletion (#165)
  src/routes/v1/ops-cash.ts POST /v1/ops/orders/{id}/cash-collection, /cash-remittance, GET /v1/ops/cash-report,
                            GET /v1/ops/cash/orders (#449): pilot cash on delivery, ops/admin, `pilot_cash` setting
                            (#169); GET /v1/ops/cash/closes,
                            POST /v1/ops/cash/closes/{courierId}/{date}/declaration|confirmation (#180, `courier_cash`)
  src/lib/cash/             recordCashCollection (corrections need a reason, frozen once remitted), recordRemittance,
                            dailyCashReport (Tunis day, per courier and per sender; fee deducted from the cash); audited.
                            With `courier_cash` (#180): recordCourierCollection; ledger.ts posts each collection as a
                            `cod_collected` journal (a correction = reversal + new journal), remittances as
                            `cod_remitted`, return fees (#468) as `return_fee`; closes.ts: declareClose,
                            confirmClose (a second person, same count; posts `cash_handover`; a discrepancy is audited
                            and logged at ERROR), closesForDay, eveningCloseCheck (scheduled `cashCloseCheck`, 21:30)
  src/routes/v1/ops-shop-payouts.ts GET /v1/ops/shops (what each shop is owed, #605), GET /v1/ops/shop-statement (+ /export CSV), POST /v1/ops/shops/{shopId}/payouts:
                            ops/admin (#192); lib/payouts: statements from `payable:shop:<id>`, payouts as ledger journals
                            (never above what is owed, advisory lock per shop, audited), `shop_payouts` setting
  src/routes/v1/ops-anomalies.ts GET /v1/ops/anomalies: fraud-review signals, ops/admin (#108); logic in
                            lib/fraud/anomalies.ts (cash shortfalls, uncollected COD, courier failure rate, repeated failures)
  src/lib/ledger/           double-entry cash ledger (#107, E2): postJournal (idempotent per key, accounts created on
                            first use), reverseJournal, accountBalance(s), closeDay, tunisBusinessDate; the rules
                            themselves are enforced by Postgres (migration 0023). Posting cash, fees, payouts: #180/#192/#210
  src/lib/payments/stripe-webhook.ts Stripe webhook events (#111, ADR 0009), for the route of #207: verifyStripeEvent()
                            (Stripe-Signature v1 HMAC over the raw body, constant-time, 5-minute tolerance, several
                            secrets during a rotation); ingestStripeEvent() stores the event once in payment_events
                            (allow-listed, non-personal fields only) and runs the effect in the same transaction:
                            replays are no-ops, an amount/currency mismatch is audited and never applied
  src/lib/sms/               SMS sender (#164, ADR 0017): smsOutbox() = one outbox row per message (dedupe
                            order:<id>:<event>:<audience>); runSmsBatch() claims due rows (SKIP LOCKED, claim committed
                            before the provider call), never resends an unknown outcome, retries refusals with backoff,
                            daily cap; templates.ts (FR/EN GSM-7, AR, no address/name); provider.ts (Twilio adapter)
  src/lib/email/             Email queue (#226, ADR 0011): enqueueEmail() = one outbox row in the caller's transaction
                            (template `<name>_<locale>`, minimum data); runEmailRelay() claims due rows (SKIP LOCKED,
                            held until committed) and creates mail/<outboxId>-<createdAt ms> in Firestore (create-only,
                            ALREADY_EXISTS = done, 10 s deadline per call), backoff on errors; producers call
                            relayEnqueuedEmails() after their commit; scheduled `outboxSweep` every 30 min retries the rest
                            (ADR 0011 amendment), behind the `email` flag
  src/routes/v1/support.ts  /v1/support/*: search by phone or code (masked), timeline, internal notes, SMS resend (#185)
  src/lib/support/          searchOrders (phone expression indexes, migration 0025), listNotes/addNote, resendSms (audited)
  src/routes/v1/courier.ts  /v1/courier/*: the courier app's shifts, jobs and status changes, role courier (#177)
  src/routes/v1/courier-applications.ts POST /v1/courier-applications, GET …/me, PUT …/me/documents/{type}: a
                            signed-in user applies and uploads the CIN and driving licence (raw image body, 2 MB,
                            COURIER_DOCUMENT_PATH in http-config), behind `courier_applications` (#176)
  src/routes/v1/ops-courier-applications.ts GET /v1/ops/courier-applications (queue, masked), GET …/{id} (audited
                            reveal), GET …/{id}/documents/{documentId} (streamed, `private, no-store`, nosniff, audited,
                            120/h per staff member), POST …/{id}/decision (audited); ops and admin (#176)
  src/lib/courier/applications.ts createApplication, uploadDocument (inspectImage, then a new random object name, then
                            the row; same bytes again = no-op), listApplications, getApplicationForOps, readDocument,
                            decideApplication (approve: courier row + grantRole + documents linked, one transaction)
  src/lib/courier/          courierOf (active profile), start/endShift, listJobs, setJobStatus (open shift, delivery
                            code via lib/tracking, then applyTransition) (#177)
  src/routes/v1/tracking.ts POST /v1/tracking: public, the recipient's link token is the credential (#103);
                            ETag / If-None-Match → 304 for the polling tracking page (#161)
  src/lib/tracking/         link tokens (128-bit, SHA-256 stored, expire 7 days after the final status), delivery
                            codes (6 digits, scrypt-salted; 5 wrong → locked, 429, audited, ERROR log) (#103).
                            The SMS sender (#164) calls issueTrackingToken()/issueDeliveryCode() right before sending
  src/routes/v1/orders.ts   POST /v1/orders: book from a quote, Idempotency-Key required (#147); GET /v1/orders,
                            /orders/{id}, /orders/{id}/events: own orders only, 404 otherwise (#148);
                            POST /orders/{id}/cancel, /orders/{id}/reschedule before the cutoff (#153)
  src/lib/orders/           create-order.ts: booking in one transaction (slot claim, snapshots, quote price, first
                            event, outbox; #147); read.ts: owner-scoped list/get/timeline (#148); view.ts: the API `Order` shape; transitions.ts: the order lifecycle map (role × from → to, #143); apply-transition.ts:
                            applyTransition() — optimistic locking on orders.version, order_events row, outbox
                            messages and (staff) audit in one transaction; 409 `transition_not_allowed` /
                            `stale_version` / `courier_unavailable`, 404 when the customer/courier isn't theirs;
                            a cancel gives the slot place back (#153); customer-changes.ts: cancel and reschedule
                            until `change_cutoff_minutes` before the slot, place moved in one transaction (#153)
  src/lib/db-errors.ts      isUniqueViolation(): Postgres unique violations behind Drizzle errors
  src/lib/api-error.ts      ApiHttpError + unauthenticated() / forbidden() / notFound() (ADR 0006 bodies)
  src/lib/auth/             firebase.ts: lazy Admin SDK verifyIdToken; principal.ts: user + roles from Postgres;
                            sessions.ts: revokeSessions, banUser/unbanUser, grantRole/removeRole (audited, #97)
  src/middlewares/auth.ts   authenticate, requireUser, requireRole(), assertOwns(), principalOf()
  src/cli/grant-role.ts     role changes from the guarded grant-role.yml workflow only (#160)
  src/lib/flags/            feature flags (ADR 0012, #75): registry (defaults off), pure parser, 60 s cached
                            fail-closed reader `flags.get()`. Guard a route with `(await flags.get()).booking`
  src/cli/set-config.ts     flag changes from the guarded set-config.yml workflow only (#75)
  src/middlewares/app-check.ts  requireAppCheck: X-Firebase-AppCheck on every /v1 request in production (#130)
  src/middlewares/idempotency.ts  idempotent({ required }): Idempotency-Key per user, stored 48 h in Postgres (#145)
  src/lib/rate-limit/       consume(key, limit, windowMs): shared fixed-window counters in Postgres, one upsert (#119)
  src/middlewares/rate-limit.ts  rateLimit({ name, limit, windowMs, key }): 429 rate_limited + Retry-After (#119)
  src/lib/auth/phone.ts     Tunisia-only phone numbers for accounts (#130)
  src/lib/logger.ts         pino logger (JSON in production)
  src/lib/seller-guide-pdf.ts  PDF generated in code
  src/lib/audit/            recordAuditEvent(): append-only audit log for sensitive actions
  src/lib/http-config.ts    trust proxy, CORS allow-list, body limit
  src/lib/outbound-http/    safeDeliver(): SSRF-safe requests to user-supplied URLs (webhooks)
  src/lib/files/            inspectImage(): upload safety for proof photos and courier documents (#106, ADR 0019):
                            JPEG/WebP only, size limits, magic bytes, metadata stripped, SHA-256 of the stored bytes;
                            storage.ts: the private courier documents bucket (lazy firebase-admin Storage, put never
                            overwrites, `setCourierDocsStore()` swaps in the in-memory store for tests) (#176)
  src/middlewares/errors.ts JSON 404 for unknown /api paths + last-resort error handler
  test/                     vitest + supertest (contract + Postgres integration)
```

## Approved patterns
- **Route module per domain**: `src/routes/<domain>/index.ts` exports an `IRouter`; register it in `src/routes/index.ts`.
- **Validation**: parse request bodies with generated api-zod schemas (`safeParse` → `400`), build responses with the generated response schema (`.parse`). See `routes/waitlist/index.ts`.
- **Database**: import `db` and tables from `@workspace/db`; use Drizzle query builders; upserts with `onConflictDoUpdate` on a unique index.
- **Errors (current)**: `res.status(4xx|5xx).json({ error })`; unexpected errors are logged with `req.log.error({ err }, "…")` and return a generic message. `src/middlewares/errors.ts` turns anything that escapes a handler into JSON: malformed JSON → 400 (in the deployed function the Cloud Functions framework parses JSON first and answers parse errors itself — HTML, no stack), oversized body → 413, unknown `/api` path → 404, otherwise 500 `{error, requestId}` (stack only in logs). On `/api/v1` every error carries `code` and `requestId` (`ApiHttpError`); legacy routes keep their bodies (#77).
- **Authentication and authorization (`/api/v1`, ADR 0007, #96)**: add a router to one of the groups in `src/routes/v1/index.ts`:
  - `publicRoutes`: no token; an explicit, reviewed allow-list (empty today, pinned by a test).
  - `signedInRoutes`: a verified Firebase ID token; the user may not be provisioned yet (only `/v1/me`).
  - `userRoutes`: a verified token **and** a provisioned, non-deleted Postgres user.

  Anything else, including unknown paths, answers 401 without a token. Inside a handler:
  - use `principalOf(req)` for the user and roles, always from Postgres, never from token claims;
  - use `requireRole("ops", …)` for role-only routes (403);
  - use `assertOwns(principal, row?.ownerId, { staffRoles })` for objects. Someone else's object is a 404, the same as a missing one.

  Change roles, bans and sessions only through `src/lib/auth/sessions.ts`, inside the transaction of the change, so every change is audited and a role removal ends the sessions. Never write `user_roles` directly.

  Throw `ApiHttpError` (`src/lib/api-error.ts`) for 4xx; the error handler writes `{ error, code, details?, requestId }`. `/v1` responses are `Cache-Control: private, no-store`.
- **Domain logic** that outgrows a handler goes into `src/lib/<domain>/` as plain functions (no service/repository/controller layers, no DI container).
- **Configuration and secrets**: read from `process.env` lazily; production secrets come from `defineSecret` in `src/function.ts` and `FUNCTION_SECRETS` in `infra/bootstrap.sh`.
- **Logging**: use `req.log` inside requests and `logger` elsewhere; never log bodies or personal data. Lines are JSON with Cloud Logging's `severity` (DEBUG/INFO/WARNING/ERROR/CRITICAL, from the pino level) and `message`; a logged `err` also gets `stack_trace`, so Error Reporting groups it (#60). Every request has an id: a well-formed incoming `X-Request-Id` (8–128 of `A-Za-z0-9._:-`) or a new UUID. It is returned as `X-Request-Id` on every response, bound to every `req.log` line (`req.id`), and put in error bodies (`requestId`) and audit events. In Logs Explorer: `jsonPayload.req.id="<id>"`.
- **Audit**: every sensitive action (role changes, reassignments, status changes on someone's behalf, personal-data reveals, cash) calls `recordAuditEvent(tx, …, req)` from `src/lib/audit` inside the same transaction as the change.
- **Uploaded files (ADR 0019, #106)**: an upload route (#176 courier documents, #178 proof photos) passes the raw body and its `Content-Type` to `inspectImage(bytes, type, "proof" | "document")` from `src/lib/files` **before** storing anything, and stores only the returned `bytes` (recording `type`, `size` and `sha256` in Postgres). It refuses anything but `image/jpeg` and `image/webp` (`unsupported_type`), an empty body (`empty`), more than `MAX_PROOF_BYTES` (512 kB) or `MAX_DOCUMENT_BYTES` (2 MB) (`too_large`, checked before parsing), magic bytes that don't match the declared type (`type_mismatch`), and any structure it can't walk safely (`malformed`); it never throws on hostile input. Metadata is stripped without decoding or re-encoding the pixels:
  - JPEG: keeps JFIF APP0 (thumbnail removed), APP2 `ICC_PROFILE` (colours), APP14 `Adobe` (needed to decode CMYK/YCCK), DQT, DHT, DAC, DRI, DNL, SOFn, SOS and the scan data (RSTn included), EOI; drops APP1 (Exif with GPS, XMP), APP13 (IPTC), every other APPn (MPF secondary images, vendor data), COM comments and anything after EOI.
  - WebP: keeps VP8X (EXIF and XMP flags cleared), VP8, VP8L, ALPH, ICCP; refuses animations (the VP8X animation flag, ANIM, ANMF) as `malformed`, since a frame carries its own sub-chunks; drops EXIF, XMP and unknown chunks and bytes after the RIFF payload; the RIFF size is rewritten.
  - Orientation: stripping Exif drops the orientation tag. The courier app must send already-rotated pixels (Expo ImageManipulator applies the rotation when it resizes and compresses, ADR 0014); the server does not rotate.
  - Not covered: no malware or content scanning (no free-tier scanner fits the single-function design). What limits the risk: only two image types are accepted and rebuilt from parsed segments (no trailers or polyglot payloads survive), the files are only served back through authorized API reads with `Cache-Control: private, no-store` from private buckets, and nothing on the server decodes them. Pixel dimensions are not capped.
- **HTTP config** (`src/lib/http-config.ts`): `trust proxy` trusts only link-local and Google proxy ranges (measured on production, so `req.ip` is the real client via Hosting and the direct URL); CORS allow-list = the project's Hosting origins + local dev (`CORS_ALLOWED_ORIGINS` overrides); JSON body limit 32 kB.

## Known gaps (tracked)
None open at the moment: rate limiting (#119, #120) and request ids / Cloud Logging severity (#60) are done.

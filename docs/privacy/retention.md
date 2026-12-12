# Data retention register

Single list of every place Dropi keeps **personal data**: what is stored, why, how long, and how it is removed. It applies to the INPDP declaration (#170), the privacy notice (#83), account deletion and export (#165, epic #48), and the retention job (#115).

**Rule for every PR:** a PR that adds or changes a column, file, log field or third-party transfer containing personal data updates this register in the same PR ([database rules](../../.claude/rules/database.md), [PR template](../../.github/pull_request_template.md)).

## Decided retention periods (2026-12-08, #85)
| Category | Retention |
|---|---|
| Waitlist sign-ups | until the person unsubscribes, or **24 months after the last contact** |
| Customer and courier accounts | **until the account is deleted** |
| Orders and cash records | **10 years** (accounting); **anonymised after 12 months**, except the fields accounting needs |
| Proof-of-delivery photos | **90 days** |
| Audit log | **3 years** |
| Server logs | **30 days** |

Rows below marked **Open** have no agreed period yet. Collecting that data in production waits for a decision recorded in this file.

## Register
Columns: **Data** (where it lives) · **Personal fields** · **Purpose** · **Retention** · **Removal** (how, and who runs it) · **Status**.

### Implemented today
| Data | Personal fields | Purpose | Retention | Removal | Status |
|---|---|---|---|---|---|
| `waitlist_signups` (Postgres, `lib/db/src/schema/waitlist-signups.ts`) | `email`, `first_name`, `monthly_orders`; time calculator (#121): `lang`, `send_report`, `report` (calculator inputs and results, no further personal data), `report_sent_at` | launch notification, seller guide, calculator report | until unsubscribe, or 24 months after `updated_at` (last contact) | row **deleted** by the retention job (#115); deleted at once on unsubscribe (#229) | Decided |
| `users`, `user_roles` (Postgres, #95) | `phone_e164`, `lang`, `firebase_uid` | account and authorization | until the account is deleted, plus a **14-day grace period** (proposed) during which support can restore it | account deletion (#165, `POST /v1/me/deletion`): `deleted_at` set and sessions revoked at once; after the grace period `purgeDeletedAccounts()` sets `phone_e164` and `lang` to NULL, replaces `firebase_uid` with `deleted:<id>` and deletes `user_roles`; the row stays so orders keep their owner id. Runs from the retention job (#115) or `src/cli/purge-deleted-accounts.ts` | Decided; grace period proposed in #165 |
| `addresses` (Postgres, #100) | `label`, `governorate`, `delegation`, `area`, `landmark`, `street`, `lat`/`lng`, `recipient_name`, `recipient_phone_e164` | pickup and delivery | until the customer deletes the address or the account | soft delete (`deleted_at`) then hard delete by #115 after 30 days (proposed); all of a deleted account's addresses and quotes are hard-deleted when it is anonymised (#165); copies inside orders follow the order rule, so orders must not keep a foreign key that blocks the purge | Decided (account); 30-day purge proposed |
| `quotes` (Postgres, #146) | none of its own: `user_id` and address ids link to rows that hold personal data; zones, size and amounts | showing a price and checking it at booking (#147) | **30 minutes** of use; proposed: deleted 7 days after `expires_at` | rows deleted by #115 (proposed); cascade when the user row is deleted, address links set to NULL when an address is purged | Proposed: confirm in review |
| `couriers` (Postgres, #157) | `name`, `phone_e164` | assigning and contacting couriers; the **first name** is shown on the recipient's tracking page while the courier carries the parcel (#161) | while the courier works with Dropi (`active`), then as long as orders and cash records reference the courier | proposed: anonymise `name` and `phone_e164` when the related orders and ledger rows are anonymised (order rule: 12 months), keeping the id | Proposed: confirm in review |
| `couriers` (Postgres, #157) | `name`, `phone_e164` | assigning and contacting couriers (ops see names only in the courier list, #158) | while the courier works with Dropi (`active`), then as long as orders and cash records reference the courier | proposed: anonymise `name` and `phone_e164` when the related orders and ledger rows are anonymised (order rule: 12 months), keeping the id | Proposed: confirm in review |
| `idempotency_keys` (Postgres, #145) | `response_body`: a copy of the API response for a retried request (may include order details) | replaying the same response when a client retries (ADR 0006 §5) | **48 hours** | expired rows are ignored and deleted by the API (batched clean-up on new keys); cascades when a user row is deleted | Decided |
| `rate_limits` (Postgres, #119) | `key`: a SHA-256 of the limited value (IP address or email with the limit name), never the value itself | abuse protection (per-IP / per-email request limits) | **until the window ends** (minutes to one day) | expired windows deleted by the API in batches (`cleanupExpired()`, also run opportunistically) | Decided |
| `audit_events` (Postgres) | `actor_id` (user id); `summary` holds **no** personal data by rule | accountability for sensitive actions | 3 years after `occurred_at` | purge of expired rows by #115. The table is append-only (triggers reject `DELETE` for every role, migration `0002_audit_events.sql`), so #115 must add a controlled purge path, for example a migration-owned function or time partitions | Decided; purge mechanism to build |
| `outbox` (Postgres) | `payload` (recipient email or phone, message data) | deliver emails, SMS and webhooks once | `sent` and `failed` rows: **30 days** after `created_at` (proposed, aligned with logs) | rows deleted by #115 | Proposed: confirm in review |
| Server logs (Cloud Logging, `_Default` bucket) | request method, path, status, request id; **no** bodies, emails, phones or tokens by rule (#91) | operations and debugging | 30 days | Cloud Logging bucket retention (30 days) | Decided |
| Cloud Run request logs of the API function | client IP address, user agent | operations, abuse detection | 30 days | Cloud Logging bucket retention | Decided |
| `orders`, `order_events` (Postgres, #101) | `orders.pickup` and `orders.dropoff`: address snapshots with recipient name and phone (copied at booking; shown in full to the assigned courier while the job is unfinished, #177); `customer_id` links to the user. `order_events` holds **no** personal data by rule (`actor_id` is a user id, `reason` is a code) | perform and prove the delivery | 10 years; personal fields **anonymised after 12 months**; amounts, dates, ids, zones and status kept for accounting | anonymisation by #115 replaces the snapshots (the rows stay: `order_events` is append-only and blocks deleting its order); `actor_id` is set to NULL if a user row is ever deleted | Decided |
| Nightly database dumps (Cloud Storage `gs://dropi-tn-db-backups`, #57) | a full copy of the Postgres data above | recovery from a bad migration, a data error or a provider problem | **30 days** per dump (bucket lifecycle rule); data deleted from Postgres disappears from the backups within 30 days | deleted automatically by the lifecycle rule; readable only by project Owners ([runbook](../runbooks/backup.md)) | Proposed (#57) |
| `tracking_tokens`, `orders.delivery_code_*` (Postgres, #102; used by #103) | token SHA-256 digest, delivery code salted hash, attempt count, lock time (no personal data in clear) | recipient tracking link and code check | tokens: until 7 days after the order's final status (`expires_at`, #103), then deleted by #115 (proposed: 30 days after expiry); code fields: with the order | tokens deleted by #115; code fields anonymised with the order | Expiry decided (#103); purge delay proposed |
| `courier_applications` (Postgres, #175) | `name`, `phone_e164`, `zone_id`, `vehicle`; review decision and reason code | courier recruitment | approved: as the `couriers` row; rejected or withdrawn: 12 months after the decision (proposed) | proposed: rejected/withdrawn rows deleted by #115 after 12 months, with their documents. Account deletion (#165) does **not** remove them earlier: they follow this 12-month rule; they are included in the data export (document metadata only) | Proposed: confirm in review |
| `shops` (Postgres, #189) | `name`, `contact_phone_e164` (may be a person's number) | contacting the sending shop | while the shop is a customer, then as long as its orders are kept | proposed: `contact_phone_e164` set to NULL 12 months after the shop is deactivated (with the order rule) | Proposed: confirm in review |
| `webhook_subscriptions` (Postgres, #194) | none: shop id, the URL the shop chose, event types, delivery state | sending order events to the shop's own system | until the shop deletes it (soft delete), then as long as the shop's orders are kept | none needed | Decided (#194, ADR 0021) |
| `ledger_journals`, `ledger_entries`, `ledger_accounts`, `ledger_closed_days` (Postgres, #107) | none of their own: `created_by`/`closed_by` are user ids (set to null when the user is purged); account codes hold ids, never names | accounting: cash, fees and payouts (E2) | 10 years (accounting records); never edited | none needed; user ids are nulled by the foreign keys on purge | Proposed (#107): the 10-year period follows Tunisian accounting-record rules, to confirm with the accountant |
| `webhook_deliveries` (Postgres, #194) | none: subscription and event ids, HTTP status or error class, duration; no bodies | showing shops their delivery history; debugging | 30 days | delete rows older than 30 days (purge job #115) | Decided (#194, ADR 0021) |
| `order_notes` (Postgres, #185) | `body`: free text written by support staff (instructed to write the minimum personal data); `author_id` (user id), `author_role` | support follow-up of an order | as the order: deleted when the order is anonymised (12 months); not part of the customer's data export or account deletion (#165): they are staff notes about an order, removed with the order | proposed: deleted by the retention job (#115) with the order's anonymisation; the API never edits or deletes notes | Proposed: confirm in review |
| `payments` (Postgres, #110) | none of their own: order id, Stripe PaymentIntent id, amounts, status, Stripe decline code; no card data (ADR 0009, PCI SAQ A) | online payment of an order, refunds, accounting | 10 years (accounting records), like the ledger | none before 10 years | Proposed (#110): same period as the ledger, to confirm with the accountant |
| `payment_events` (Postgres, #110) | `payload`: the Stripe event as received, which can include billing name and email collected by Stripe | idempotent webhook processing, replay, disputes | payload: 90 days, then set to null; the row (event id, type, times) as long as `payments` | set `payload` to null after 90 days (purge job #115) | Proposed (#110): to confirm in review |
| `payment_customers` (Postgres, #110) | Stripe customer id of a user | reusing the customer at Stripe | while the account exists | deleted by the account purge (#165, `purgeDeletedAccounts()`: the user row is anonymised, not deleted, so the foreign key cascade does not fire); deleting the customer at Stripe itself is not done yet (#206, after the Stripe go-live decision) | Proposed (#110): to confirm in review |
| `shop_api_keys` (Postgres, #193) | none of its own: `created_by`, `revoked_by` are user ids; the key is stored only as a SHA-256 | authenticating shops' systems on the shop API | as long as the shop's orders are kept (revoked keys are kept as history) | none needed; user ids are left as they are when an account is anonymised | Decided (#193) |

### Planned (with the issue that introduces the data)
| Data | Personal fields | Purpose | Retention | Removal | Status |
|---|---|---|---|---|---|
| `analytics_events` (Postgres, planned; dictionary [#187](../architecture/analytics-events.md)) | **none**: no user, order or address ids, no IP or user agent stored; `visit` is a random per-page-load id kept only in memory on the device | measuring the landing page and booking funnel | **13 months** | rows deleted by the retention job (#115) | Decided (#187) |
| Firestore `mail` queue (ADR 0011, #224) | recipient email, template data | hand emails to the sender | **7 days** after the document is created | Firestore TTL policy on `delivery.expireAt` | Decided (ADR 0011) |
| Trigger Email extension logs (ADR 0011, #225) | info logs: recipients and rendered content; error logs: document path and SMTP error, which may contain an address | sending diagnostics | info logs **not kept** (log exclusion); error logs 30 days | Cloud Logging exclusion and bucket retention | Decided (ADR 0011) |
| Brevo, the email provider (#117) | recipient email, message content, delivery events | sending email (processor) | provider's log retention, to be set to the shortest available | Brevo account settings; listed as a processor in the notice (#83) | Open: check Brevo settings |
| Twilio, the SMS provider (#163) | recipient phone, message text | SMS notifications (processor) | provider's log retention, shortest available | Twilio settings; listed as a processor | Open: check Twilio settings |
| Firebase Authentication user (ADR 0007) | phone number (E.164), uid | sign-in | until the account is deleted | disabled when the account is deleted, `deleteUser` when it is anonymised (#165); needs the Firebase Authentication admin permission on the runtime service account | Decided |
| Cash and ledger entries (#107, #22) | courier id, order id, amounts | cash-on-delivery accounting | 10 years | none before 10 years; no free-text personal data allowed in ledger rows | Decided |
| Payments (ADR 0009, #110) | Stripe ids, amount, currency, status; **no card data** (Stripe Payment Element, SAQ A) | online payment and refunds | 10 years (accounting) | none before 10 years | Decided |
| Stripe (processor) | card and billing data held by Stripe | payment processing | Stripe's own retention | Stripe dashboard; listed as a processor | Decided (ADR 0009) |
| Proof-of-delivery photos (Cloud Storage, #105, #178) | photo of parcel or place (may show people or addresses) | proof of delivery and disputes | **90 days** after delivery | Cloud Storage lifecycle rule (age 90 days) plus removal of the path from Postgres | Decided |
| Courier documents (ID card, licence; #18; table `courier_documents` exists since #175, holding only the Storage object path) | images and numbers of the national ID card (CIN) and driving licence only (decided 2026-12-08, #52 item 16) | courier vetting | **Open**: retention period not decided yet | — | Planned: collection decided (CIN + licence only); do not collect before the retention period is decided |
| Courier locations (#30, ADR 0014 background GPS) | position, time, courier id | dispatch and live map | **Open** | — | Open: decide before #30 |
| Idempotency keys (#145) | request hash, response body (may contain personal data) | safe retries | 24 hours (proposed) | deleted by #115 or the middleware | Proposed: confirm in #145 |
| Rate-limit counters (#119) | phone or IP-derived key | abuse protection | the window length plus 1 day | deleted by #119's own cleanup | Proposed |
| Support and ops reveals (#104, #185) | reveal events in `audit_events` (`order.contact_reveal`: actor, order id, reason code; never the revealed data) | accountability | 3 years (audit log rule) | as audit log | Decided |

## Removal rules
- **Deletion** removes the row or object. **Anonymisation** replaces personal fields with `NULL` or a fixed placeholder, keeps ids and non-personal fields, and must make re-identification impractical (no hashes of phone numbers or emails).
- Backups: Neon point-in-time history holds deleted data for the plan's restore window, then drops it. The notice (#83) states this.
- Account deletion (#165) applies the account rows above at once. Orders follow the 12-month anonymisation and 10-year accounting rule.
- The retention job (#115) runs on a schedule, supports a dry run, and records each run in the audit log (counts only).

## Hosting locations (for the notice and the INPDP transfer, #170)
| Where | Provider and region |
|---|---|
| Application database | Neon PostgreSQL, eu-central-1 (Frankfurt) |
| API, Hosting, logs, Firestore mail queue, Cloud Storage (database backups included, #57) | Google Cloud / Firebase, europe-west1 (Belgium) |
| Email, SMS and payment processors | Brevo, Twilio, Stripe (regions per each provider's terms) |

## Changing this register
A change of a retention period is a team decision recorded in #52 or the issue that owns the data, then applied here and in the notice (#83) in the same PR.

# ADR 0021: Shop webhooks: Standard Webhooks signatures, derived secrets, outbox relay

Status: Accepted
Date: 2026-12-11
Issue: #194

## Context
Shops want to be told when their orders change status (#32, #194). Delivery must be:
- reliable: retried when the receiver fails;
- verifiable: signed;
- free of personal data;
- safe against SSRF.

Pieces that already exist:
- the outbox (#112);
- `safeDeliver()` (#113): https only, public addresses, pinned connection, no redirects;
- shop API keys and the `/api/shop-api/v1` router (ADR 0020).

Four questions are not covered by an existing decision:
1. where the signing secret lives (HMAC needs it in clear, unlike API keys, which are only stored hashed);
2. which worker delivers;
3. the public payload format;
4. the delivery log.

## Decision

### 1. Subscriptions are managed on the shop API
- Managed on `/api/shop-api/v1/webhooks` with a new key scope, `webhooks:manage` (anticipated by ADR 0020 §4):
  - `POST` to create, `GET` to list, `DELETE` to remove;
  - `POST …/{id}/rotate-secret`;
  - `GET …/{id}/deliveries` for the last 30 days.
- A subscription has: an https URL, validated with `validateOutboundUrl()` at creation and again at every delivery; the event types; and `active`.
- At most **5** subscriptions per shop.
- Creating and removing subscriptions is audited.

### 2. Secrets are derived, not stored
- A subscription's signing secret is `whsec_` + base64(HMAC-SHA256(`WEBHOOK_SIGNING_KEY`, subscription id ‖ secret version)).
- `WEBHOOK_SIGNING_KEY` is a new 32-byte secret in Secret Manager, created by `infra/bootstrap.sh` and listed in `FUNCTION_SECRETS`. That needs an **Owner bootstrap run**.
- The secret is shown once, at creation and at each rotation. Postgres stores only the version number, so a database leak alone can't forge signatures.
- **Rotation** bumps the version. For 24 hours deliveries are signed with **both** the old and the new secret (the Standard Webhooks header carries several signatures), so the shop can switch without dropping messages.

### 3. Signature format: [Standard Webhooks](https://www.standardwebhooks.com/)
- Headers: `webhook-id` (the event id, stable across retries), `webhook-timestamp`, and `webhook-signature: v1,<base64 HMAC-SHA256(secret, "<id>.<timestamp>.<body>")>`.
- Shops can verify with existing open-source libraries, and dedupe on `webhook-id` (acceptance criterion of #194).

### 4. Payload, versioned and without personal data
One event type to start, `order.status_changed`:

```json
{ "id": "evt_…", "type": "order.status_changed", "apiVersion": "2026-12-11", "createdAt": "…",
  "data": { "orderId": "…", "publicCode": "DRP-…", "externalRef": "…", "status": "…", "previousStatus": "…", "occurredAt": "…" } }
```

- No names, phone numbers, addresses or amounts. The shop reads details through the shop API with `orders:read`.
- The payload schema lives in `openapi.yaml` (`webhooks:` section, OpenAPI 3.1). Breaking changes follow E1 under a new `apiVersion`.

### 5. Enqueue in the same transaction
- When `applyTransition()` changes an order that has a `shop_id`, it writes one outbox row per active subscription of that shop for the event, inside the transition's transaction.
- The dedupe key is `webhook:<subscription>:<order_event id>`.
- Nothing is enqueued while the `webhooks` flag (new, off) is off.

### 6. One relay for the outbox
- #368's scheduled `smsRelay` (still a draft, never deployed) becomes **`outboxRelay`**: every 2 minutes, `maxInstances 1`, handling `sms` and `webhook` rows in separate batches.
- Since it was never deployed, renaming it now has no rollback cost (#200). It also avoids a third function.

> **Amendment (2026-12-17, #226, PR #443; agreed with @Bouchiba43 in its review).** The single outbox job is **`outboxSweep`**, every **30 minutes**, added by #443 for email (ADR 0011 amendment). It replaces `outboxRelay` every 2 minutes. SMS (`runSmsBatch`, delivery-report polling) and webhooks (`runWebhookBatch`) join that same job when #368 lands, instead of adding their own. Why the change: each run reads the settings in Postgres, and Neon only suspends after about 5 idle minutes (ADR 0003). So a job every 2 minutes would keep the compute awake around the clock, which conflicts with the zero-cost pilot (ADR 0024). It would also take a fourth Cloud Scheduler job, past the three free ones. Latency stays low because producers hand their rows over right after their commit (ADR 0011 amendment), so the sweep only retries.

### 7. Retries
- **Success:** a 2xx within 10 s (`safeDeliver` timeout, 64 kB response cap).
- **Retried:** a timeout, a connection error, 429 or any other non-2xx. Backoff after 1 min, 5 min, 30 min, 2 h, 6 h, 12 h, then 24 h, for **8 attempts over about 2 days**; after that the row is `failed`.
- An unknown outcome is retried, unlike SMS: receivers dedupe on `webhook-id`.
- **Disabling:** `410 Gone` disables the subscription at once. Every failure for 3 days in a row disables it too (`disabled_reason`). Shops re-enable through the API.

### 8. Delivery log
- New table `webhook_deliveries`, one row per attempt: subscription, event id, attempt, HTTP status or error class, duration, time. **No bodies, no response text.**
- Kept for **30 days** (retention register; purged by #115). Shops read it through the shop API.

## Alternatives considered
- **Store each secret encrypted with a master key:** same Secret Manager dependency as derivation, plus ciphertext and key handling in Postgres. Derivation is simpler and stores nothing secret.
- **Store secrets in clear:** a database leak would let anyone forge webhooks to every shop. Rejected.
- **Our own signature format:** shops would have to write verification code. Standard Webhooks has libraries.
- **A separate `webhookRelay` function:** one more function, schedule and rollback risk, for the same outbox loop.
- **Management on `/v1` by shop members:** the systems that receive webhooks are the ones that hold keys. A members' UI can come later on top of the same module.

## Consequences
- **Owner action before go-live:** bootstrap run for `WEBHOOK_SIGNING_KEY`, then a deploy that syncs it, the same path as #368's Twilio secrets.
- **#368 changes:** the function is renamed `outboxRelay` and also delivers webhooks. *Amended 2026-12-17: it runs inside `outboxSweep` (every 30 minutes) instead, see §6.*
- **In practice:** shops get events only for orders with a `shop_id`. Shop-created orders come with #190 or future shop-API order endpoints, so until then webhooks are only testable with seeded orders.
- **New ErrorCode values:** none. Delivery failures are recorded, never returned.

## Affected components
- `lib/db` (`webhook_subscriptions`, `webhook_deliveries`, a migration);
- `openapi.yaml` (operations and the `webhooks:` payload);
- `src/lib/webhooks/`, `src/routes/shop-api/`, `applyTransition()`;
- the relay in `src/function.ts` (#368);
- `infra/bootstrap.sh`, `_deploy.yml` (secret sync and check);
- flags registry and docs;
- the retention register.

## References
#194, #32, #112 (outbox), #113 (`safeDeliver`), #193 / ADR 0020 (shop API), #368 (relay), #200 (rollback guard), #85 / #115 (retention), [Standard Webhooks](https://www.standardwebhooks.com/).

# API changelog

Changes to the HTTP API (`/api`) that clients can see, newest first. The contract is [`lib/api-spec/openapi.yaml`](../../lib/api-spec/openapi.yaml), and the generated [reference](reference.md) is built from it. Every PR that changes the contract adds a line here, in the same PR.

## Compatibility and deprecation policy
Based on [ADR 0006](../adr/0006-api-conventions.md) §1 and the E1 rule in [api-design](../architecture/api-design.md):

1. **Additive changes ship any time.** Examples: a new endpoint, a new optional request field, a new response field, a new enum value in a response, or a new error status on an existing endpoint, documented in the spec. Clients must ignore unknown response fields.
2. **Breaking changes need the `E1-breaking-api` label and explicit approval.** Examples: removing or renaming a path or field, making a field required, changing a status code or a body, or removing an enum value. On `/v1` they ship as `/v2` next to `/v1`, never in place.
3. **Retiring an endpoint or a value** takes these steps:
   1. mark it `deprecated: true` in the spec (codegen then marks the generated hooks `@deprecated`), and add a **Deprecated** entry here;
   2. log each use so the remaining traffic can be measured (`event: "deprecated_use"`, see #126);
   3. once the removal is approved, announce a date with a `Sunset` response header ([RFC 8594](https://www.rfc-editor.org/rfc/rfc8594)) and in this file, **at least 90 days ahead** (30 days if the logs show no use for 30 days). These periods are *proposed in #195* and need team confirmation;
   4. remove it only after that date, in a PR labelled `E1-breaking-api`, with a **Removed** entry here.
4. **Native apps:** before a change that old app versions can't handle, raise `client_min_version` (426 below it, #181), between shifts (E3).

Entry types: **Added**, **Changed** (compatible), **Deprecated**, **Removed**, **Fixed**.

## 2026-12-12
- **Added:** `POST /api/v1/orders/{id}/share` (ADR 0024, zero-cost pilot without SMS): the order's owner gets a new tracking token and a new 6-digit delivery code (`OrderShare`) to forward to the recipient. The previous code stops working, earlier links keep working. Only before delivery (409 `not_shareable`), never for a locked code (409 `delivery_code_locked`), 5 per order per day (429), `Cache-Control: no-store`, audited as `order.share`, no `Idempotency-Key` (a stored replay would keep the code in clear text).
- **Added:** `GET /api/v1/config` answers `courierApp` (runtime flag `courier_app`, off by default): the courier Android app lets couriers past its sign-in only when it is on (#173). Native apps may send `X-Dropi-Client: <app>/<version>[+<build>]` from `@workspace/api-client-react` with `setClientHeader()` (#181).
- **Changed:** `POST /api/v1/me/deletion` (#417) needs a recent sign-in: a token whose `auth_time` is more than 5 minutes old answers 401 `unauthenticated` with `details.reason = reauth_required`. Re-authenticate (SMS code), refresh the ID token and retry. The app already re-authenticates before deleting (#166).

## 2026-12-11
- **Added:** the courier app API (#177), role `courier` with an active courier profile (403 `courier_profile_missing`): `POST /api/v1/courier/shift/start` and `/shift/end`, `GET /api/v1/courier/jobs` (own unfinished jobs with full pickup and delivery details, open shift), `POST /api/v1/courier/jobs/{id}/status` (picked up, in transit, delivered with the delivery code, failed attempt, returned; open shift required; `Idempotency-Key` required; answers only `{id, status, version}` (`CourierJobChange`); 409 `wrong_delivery_code` with `attemptsLeft`, 429 `delivery_code_locked` after 5). Tag `courier`; schemas `CourierShift`, `CourierJob`, `CourierJobChange`, `CourierJobList`, `CourierStatusInput`.
- **Added:** `POST /api/v1/tracking` (#161) answers `courierFirstName` (while a courier carries the parcel, else null) and `recipientInitials` (e.g. `L. B. A.`), and an `ETag`; sending it back in `If-None-Match` answers 304 without a body while nothing changed. The token stays in the body (#103), so there is no `GET /track/{token}`.
- **Added:** ops actions for the ops-assisted pilot (#158), roles `ops`/`admin`, every change audited: `GET /api/v1/ops/couriers` (active couriers by name), `POST /api/v1/ops/orders/{id}/assignment` (assign a `booked` order or reassign an `assigned` one; 409 `stale_version`, `courier_unavailable`, `already_assigned`, `transition_not_allowed`) and `POST /api/v1/ops/orders/{id}/status` (lifecycle changes on a courier's or customer's behalf, `reason` code required). Schemas `OpsCourier`, `OpsCourierList`, `AssignCourierInput`, `OpsStatusInput`, `OpsOrderChange`.
- **Added:** data-subject rights (#165): `GET /api/v1/me/export` (all own data as a JSON download; 5 per hour) and `POST /api/v1/me/deletion` with `{"confirm": true}` (202; the account is closed and signed out at once, anonymised after 14 days; 409 `orders_in_progress` / `staff_account`). Schemas `AccountExport`, `ExportedAddress`, `AccountDeletionInput`, `AccountDeletion`.
- **Added:** `POST /api/v1/orders/{id}/cancel` and `POST /api/v1/orders/{id}/reschedule` (#153): the customer cancels (`booked`/`assigned`) or moves (`booked`) their own order until `changeCutoffMinutes` before the pickup slot; the slot place is released or moved in the same transaction. 409 reasons `cutoff_passed`, `not_reschedulable`, `slot_full`, `stale_version`, `transition_not_allowed`. New `changeCutoffMinutes` in `GET /api/v1/config` (120 by default). Schemas `CancelOrderInput`, `RescheduleOrderInput`. Any cancellation (customer or ops) now gives the slot place back.
- **Added:** `GET /api/v1/ops/orders` (#156), roles `ops`/`admin`: every order, most recently changed first, filters `status`, `zone` (pickup or delivery), `date` (Tunis day of the pickup slot) and `updatedSince` for polling (send back the `asOf` of the previous refresh; 30 s overlap). Contacts masked as in #104. Schemas `OpsOrder`, `OpsOrderList`, `MaskedAddress`.
- **Added:** shop statements and payouts (#192), roles `ops` and `admin`: `GET /v1/ops/shop-statement` (`ShopStatement`: opening, one line per ledger journal, credited, paid, closing, for business days `from`..`to` in Tunis), `GET /v1/ops/shop-statement/export` (the same as CSV), `POST /v1/ops/shops/{shopId}/payouts` (`ShopPayoutInput` → `ShopPayout`; `Idempotency-Key` required; 409 `amount_above_balance` / `day_closed`; 503 `payouts_disabled` while the `shop_payouts` setting is off).
- **Added:** `GET /v1/ops/anomalies` (#108), roles `ops` and `admin`: courier and cash anomalies of up to 31 Tunis days for fraud review (`AnomalyReport`: thresholds in force and items of type `cash_shortfall`, `cash_not_collected`, `courier_failure_rate`, `repeated_failed_attempts`).
- **Added:** shop webhooks (#194, ADR 0021) on the shop API, scope `webhooks:manage` (new value of `ShopApiScope`): `GET`/`POST /shop-api/v1/webhooks`, `DELETE /shop-api/v1/webhooks/{webhookId}`, `POST …/{webhookId}/rotate-secret`, `POST …/{webhookId}/enable`, `GET …/{webhookId}/deliveries`. 503 `unavailable` until the deployment has `WEBHOOK_SIGNING_KEY`. Event `order.status_changed` (OpenAPI `webhooks:` section, schema `OrderStatusChangedEvent`, `apiVersion` `2026-12-11`), signed with Standard Webhooks headers; enqueued only while the `webhooks` flag is on.
- **Added:** `POST /api/client-errors` (#197): log-only reports of uncaught browser errors from the landing page, `/app` and `/ops`; 204, 30/hour per IP. Outside `/v1` (no App Check) by decision in #197.
- **Added:** shop API keys (#193, ADR 0020): `GET`/`POST /api/v1/shops/{shopId}/api-keys`, `DELETE /api/v1/shops/{shopId}/api-keys/{keyId}` for shop members and admins; and the new shop API `/api/shop-api/v1` (API keys only) with `GET /shop-api/v1/shop`.
- **Changed (E1, approval requested in #150):** `POST /api/v1/orders` requires `termsVersion`, the terms of service version the customer accepted (text at `/terms`); it is stored on the order. Missing: 400 `validation_failed` (`details.invalid = ["termsVersion"]`); not the current version: 409 `terms_outdated` with `details.termsVersion`. No client books yet (booking UI #151; `booking` off until go-live).
- **Added:** `termsVersion` in `GET /api/v1/config`: the current terms of service version (#150).
- **Added:** pilot cash on delivery (#169), roles `ops`/`admin`, behind the `pilot_cash` setting (503 `cash_disabled` when off): `POST /api/v1/ops/orders/{id}/cash-collection` (delivered orders; a correction needs a `reason`; 409 once remitted), `POST /api/v1/ops/orders/{id}/cash-remittance` (once), `GET /api/v1/ops/cash-report?date=` (per courier and per sender, Tunis day). All writes audited. Schemas `CashCollectionInput`, `CashRemittanceInput`, `OrderCash`, `CashReport`.
- **Added:** `maxCodMillimes` in `GET /api/v1/config`; `POST /api/v1/orders` answers 400 `validation_failed` with `details.reason = cod_too_high` above it (500 TND by default, #169).
- **Added:** `POST /api/v1/ops/orders/{id}/contact-reveal` (roles `ops`, `support`, `admin`): the full pickup and delivery contact details of one order, with a reason code; audited (`order.contact_reveal`, reason only); 429 above 60 reveals per hour per staff member. Schemas `RevealContactInput`, `RevealedContact` (#104).
- **Added:** `POST /api/v1/tracking` (public, tag `tracking`): a recipient follows a parcel with the token from the SMS link, sent in the body so logs never hold it. Answers code, status, zones, slot and the status timeline only (no names, phones or addresses). Unknown, malformed or expired tokens answer 404; 429 above 30 lookups per 10 minutes per IP. Schemas `TrackingLookupInput`, `TrackedParcel` (#103).
- **Added:** `GET /api/v1/orders` (own orders, newest first, cursor), `GET /api/v1/orders/{id}` and `GET /api/v1/orders/{id}/events` (timeline with the actor's role, never their identity); another user's order answers 404. Schemas `OrderList`, `OrderEvent`, `OrderEventList`, parameter `OrderId` (#148).
- **Added:** `POST /api/v1/orders`: book a delivery from a quote, in one transaction (slot place claimed, addresses copied, price from the quote, first event, SMS queued). Requires `Idempotency-Key`; 409 `quote_expired` / `quote_used` / `quote_mismatch` / `slot_full`, 503 `booking_disabled`. Schemas `Order`, `OrderStatus`, `OrderSlot`, `AddressSnapshot`, `CreateOrderInput` (#147).
- **Added:** `staffMfa` in the `Me` response of `GET/POST/PATCH /api/v1/me`, and the `403` reason `mfa_required` on staff routes when the `staff_mfa_required` flag is on and the session has no second factor (#104).
- **Added:** `POST /api/v1/quotes`: server-side price from the active price table, stored as a quote valid 30 minutes; new error code `out_of_area` (#146).
- **Added:** `GET/POST /api/v1/addresses` and `GET/PATCH/DELETE /api/v1/addresses/{id}`: the signed-in user's own addresses (another user's id answers 404), at most 50, soft delete (#136).
- **Changed:** every `/api` error body now includes `code` and `requestId`, legacy routes included; their `error` strings and statuses are unchanged (#77).
- **Added:** `POST /api/v1/me` answers 429 `rate_limited` (with `Retry-After`) above 30 calls per hour per IP address (#130).
- **Deprecated:** `GET /api/seller-guide.pdf` and the `seller-guide` value of `POST /api/waitlist` `tag` (#126). Both still work and each use is logged. No sunset date yet: that comes with the E1 approval to remove them.
- **Added:** `/api/v1/ops/price-tables`: list, create (optionally copied), get, replace cells, activate. For roles `ops` and `admin` only (#140).
- **Added:** `Conflict` (409) response component; schemas `PriceTable`, `PriceTableSummary`, `PriceTableList`, `PriceCell`, `ParcelSize`, `CreatePriceTableInput`, `ReplacePricesInput` (#140).

## 2026-12-10
- **Added:** `minVersion` and `latestVersion` in `GET /api/v1/config`. Native apps that send `X-Dropi-Client` below the minimum get **426 `app_version_unsupported`** on `/v1`, except on `/v1/config` and on replays that carry an `Idempotency-Key` (#181).
- **Added:** `POST /api/waitlist` accepts the time-calculator payload: `tag: time-calculator`, `lang`, `sendReport`, `report`; the server computes `hoursPerYear` (#122).
- **Added:** `POST /api/waitlist` answers **429 `rate_limited`** with `Retry-After` above 10 requests per hour per IP or 5 per day per email, and ignores bots that fill the honeypot field `website` (#120).
- **Added:** public `GET /api/v1/zones` and `GET /api/v1/slots?zone=&date=` (#139).
- **Added:** `supportPhone` and `supportWhatsapp` in `GET /api/v1/config` (#167).
- **Added:** public `GET /api/v1/config`, the client-visible feature flags (#75).

## 2026-12-09
- **Added:** `GET`, `POST` and `PATCH /api/v1/me`, with lazy provisioning of the signed-in user (#129).

## 2026-12-06
- **Added:** API conventions for `/v1` (ADR 0006): the `ApiError` body with `code` and `requestId`, the `ErrorCode` enum, `Idempotency-Key`, and the `limit`/`cursor` pagination parameters (#76).

## 2026-12-05 and before
- **Added:** `GET /api/healthz`, `GET /api/readyz`, `POST /api/waitlist` and `GET /api/seller-guide.pdf`. Their paths, status codes and bodies are pinned by `artifacts/api-server/test/waitlist.test.ts`.

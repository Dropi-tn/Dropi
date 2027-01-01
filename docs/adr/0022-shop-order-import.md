# ADR 0022: Shop orders: CSV import and shop API booking through the customer booking path

Status: Proposed
Date: 2026-12-11 (revised 2026-12-17)
Issue: #190

## Context
Shops send many parcels at once (#28). #190 asks for a CSV import with a dry run, an error per row, partial imports and no duplicates on re-import (by `external_ref`). ADR 0020 also leaves order endpoints on the shop API to #190.

What exists:
- the customer booking path, one order per call: `createQuote` (#146), then `createOrder` (#147, a slot claim and address snapshots in one transaction);
- shops and memberships (#189: `orders.shop_id`, `orders.external_ref`, unique per shop);
- shop API keys (ADR 0020, with `created_by` the member who created the key);
- the `shop_cod` and `max_cod_millimes` settings.

These questions are not decided anywhere:
1. who the order's customer is;
2. where the parcel is picked up;
3. which slot each row uses;
4. how rows are priced;
5. who accepts the terms;
6. what the file looks like;
7. whether the import runs as a background job.

## Decision (proposed)

### 1. One booking path
Shop orders go through the same code as customer bookings: an internal quote per row (the price is computed by the server from the active table, never sent by the shop), then `createOrder`, which claims the slot and snapshots the addresses in one transaction. No second booking implementation. The rows' logic lives in `src/lib/shop-orders/`.

### 2. The customer is a shop member
- `orders.customer_id` is the **member who imports**. For the shop API, it is the member who created the key (`shop_api_keys.created_by`).
- `orders.shop_id` is the shop. Every member of the shop sees the shop's orders (#191); the customer-only checks stay as they are for personal orders.
- **Data-subject rights (#165).** Orders with a `shop_id` belong to the shop, not to the member who imported them:
  - the member's `/v1/me` export leaves them out (it would otherwise hold every recipient the shop ever sent to);
  - they don't block the member's account deletion: the orders stay with the shop, and how the member's id on them is handled follows the account-deletion rules of #165 for orders (written down in the implementation PR);
  - the retention register says so.

### 3. Pickup and slot: one per import
- A shop has **one pickup address**, stored on the shop: expand-only columns `shops.pickup_*` (governorate, delegation, area, street, landmark, optional pin) and `shops.pickup_zone_id`. A `shop_member` of that shop, or an admin, reads and sets it with `GET`/`PUT /v1/shops/{shopId}/pickup-address`; every change is audited.
- Every import uses that address. The request names **one pickup slot** in that address's zone. An import while the shop has no pickup address fails with `pickup_address_missing`. Shops don't get an address column in the file.
- Each row claims a place in that slot. A row that finds the slot full fails with `slot_full`; the rows before it stay booked (a partial import).

### 4. Delivery side from the file, with the zone named
Each row gives the recipient's address and an explicit `delivery_zone` code (from GET /v1/zones), because the server can't guess a zone from free text. An unknown or closed zone makes that row fail with `out_of_area`.

### 5. Terms and cash on delivery
- The importing member accepts the current `termsVersion` once for the whole import, as in the booking flow (#150).
- A row with cash to collect needs the `shop_cod` setting on, and is capped by `max_cod_millimes` (`cod_too_high` otherwise).
- **Who pays (ADR 0025 §2):** each row says `sender` or `recipient`. With `sender`, the shop pays the delivery price on its statement (#28), not in cash at pickup; with `recipient`, it is part of the one amount collected at delivery. Prices are always computed by the server.

### 6. File format
- UTF-8 (a BOM is accepted). The separator is a comma or a semicolon (French-locale Excel), detected from the header row, which is required. At most **100 rows** and **256 KB** per request (see §7).
- Columns: `external_ref` (required, the shop's id, `^[A-Za-z0-9._:/#-]{1,64}$`), `recipient_name`, `recipient_phone` (Tunisian, normalised to E.164), `governorate`, `delegation`, `area`, `landmark` (required, as in #138), `street`, `delivery_zone`, `size` (`small`, `medium`, `large`), `weight_bracket` (`w2`, `w5`, `w10`, `w20`, ADR 0025 §4; empty = `w2`), `payer` (`sender` or `recipient`, required), `cod_tnd` (dinars, `85` or `85,500`; empty = 0).
- **CSV injection:** a free-text cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return is refused (`invalid`), so nothing that a spreadsheet would run is stored. The `+216…` phone column is the exception: it is parsed as a phone number, not free text, and stored normalised.
- The file is parsed in memory and **never stored**; rows are never logged. Errors name a row number, a column and a code (`required`, `invalid`, `out_of_area`, `slot_full`, `cod_too_high`, `cod_disabled`), never the cell's content.

### 7. Synchronous, with a dry run
- **Portal:** `POST /v1/shops/{shopId}/order-imports` (`shop_member` of that shop, or admin). It needs an `Idempotency-Key`. The body is JSON: `{ csv, slotId, termsVersion, dryRun }` (the pickup address is the shop's, §3).
  - With `dryRun: true`, every row is validated and priced and nothing is booked. A dry run doesn't store or use up the `Idempotency-Key`. A real run stores it as usual (ADR 0006): the same key with a different body answers 422.
- **Audit:** each booked row writes its `shop.import_row` audit entry in the row's own transaction, with the import's idempotency key. A request that dies halfway leaves an audit for every order it created.
  - Otherwise each valid row is booked in its own transaction.
- **The answer** has one entry per row: `ok` (with `orderId` and `priceMillimes`), `duplicate` (the `external_ref` already exists for this shop: the existing `orderId`, and nothing created) or `error` (with codes), plus totals.
- **Re-importing the same file creates nothing new.**
- **Size and time:** the `api` function has `timeoutSeconds: 30`. One row is a quote plus a `createOrder` transaction, about 6–8 round trips to Neon, so the first cap is **100 rows**. The implementation (#190) measures a 100-row import against the pilot database and records the time here; the cap is raised only from that measurement. A bigger import needs a background job and storing the file, which gets its own ADR.
- **Rate limit:** at most 10 real imports and 600 shop API orders per shop per hour, with the existing shared Postgres limiter (`src/lib/rate-limit`). Over that: 429 `rate_limited`.
- **Slot capacity:** a shop can fill a standard slot (ADR 0025 §6). For the pilot that is accepted. Individuals come first (ADR 0025 §1) and ops can raise a slot's capacity. A per-shop share of a slot is left for a later decision if walk-in senders are crowded out.
- **Shop API:** `POST /shop-api/v1/orders` (scope `orders:write`) books one order with the same row fields as JSON plus `slotId`, from the shop's pickup address (§3). It needs an `Idempotency-Key`; a repeated `external_ref` answers 409 `duplicate` with the existing order id. `GET /shop-api/v1/orders/{id}` and `GET …/orders?externalRef=` use scope `orders:read`.

### 8. Behind the existing switches
Everything answers 503 `booking_disabled` while `booking` is off, like the booking flow, and only members of an existing shop can call it. No new setting: #190's `shop_portal` flag is replaced by this (to be updated on #190).

## Alternatives considered
- **Asynchronous job with the file in Cloud Storage:** it handles any size, but it adds storage of personal data, a job table and polling, for files a pilot shop won't have. It is postponed until shops need more than the measured cap (§7).
- **Prices sent in the file:** rejected; the server always computes prices (security rules).
- **The importing member's address book (#138):** rejected. A shop's warehouse isn't a member's personal address, every member would have to save it separately, and ADR 0025 §3 keeps a customer's saved addresses to their own addresses.
- **One transaction for the whole file:** one bad row would block the others; #190 asks for partial imports.

## Consequences
- Shops book exactly like customers: the same prices, capacity, snapshots, terms and events (`booked`). SMS and webhooks follow automatically.
- One slot per import: a shop sending to several pickup windows imports several times.
- One schema change: expand-only `shops.pickup_*` columns. A shop with several warehouses needs a second shop, or a later ADR.
- 100 rows per request, until measured otherwise, is a limit to document in the shop guide.
- The importing member's id is on every order: if they leave the shop, the orders stay theirs as customer and the shop's as `shop_id`; the shop's view (#191) reads by `shop_id`.

## Affected components
`lib/api-spec/openapi.yaml` (two order-import paths, the shop pickup-address path and the shop API order paths), `lib/db` (`shops.pickup_*` columns), `artifacts/api-server/src/lib/shop-orders` (new), `src/routes/v1`, `src/routes/shop-api`, the authorization matrix, `docs/architecture/api-design.md`, #191 (portal screens).

## References
#190, #189, #146, #147, #150, #138, #191, #461, ADR 0006, ADR 0007, ADR 0020, ADR 0025 (amends §3: the shop's own pickup address).

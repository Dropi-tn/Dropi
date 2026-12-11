# Analytics event dictionary (#187)

How Dropi measures the landing page and the booking funnel (#26) **without personal data, cookies or a consent banner**.

**Decision (2026-12-08, #187, recorded in #52):** own events, sent to our API and stored in Postgres. No Google Analytics or other third-party tag, no cookies, no device storage, no personal data. That keeps the CSP unchanged, involves no EU/US transfer, and needs no consent banner.

Implementation is a separate issue; until then this file is the contract. An event or property that isn't listed here isn't collected: **add it here first, in the same PR**.

## Rules
1. **No identifiers for people.** No user id, order id, address id, phone, email, IP address, user agent or free text in any event. Only the values listed below, from fixed lists or small numbers.
2. **No device storage.** No cookies, `localStorage`, `sessionStorage` or IndexedDB for analytics.
   - The only link between the events of one visit is `visit`: 128 random bits made in memory when the page loads and lost when the tab closes or reloads.
   - Visits can't be linked to each other or to a person.
3. **Staff surfaces are never measured** (`/ops`), and neither is the courier app.
4. **Global Privacy Control:** if `navigator.globalPrivacyControl` is true, nothing is sent. This costs nothing and follows the user's choice.
5. **The server validates:**
   - unknown events and properties are rejected with 400, never stored;
   - the server sets the time; client clocks aren't trusted;
   - the server drops the IP and user agent after the rate limit (#119) has used them, and never stores them.
6. **Business facts come from business tables, not events.** Bookings, deliveries and cash are counted from `orders` and the ledger. Events only measure what happens *before* the data exists: views, steps, abandonments.

## Common fields (every event)
| Field | Type | Values |
|---|---|---|
| `name` | enum | an event below |
| `visit` | string | 22 base64url characters (128 bits), random per page load, in memory only |
| `surface` | enum | `landing`, `app` |
| `lang` | enum | `fr`, `ar`, `en` (the UI language) |
| `release` | string | short commit SHA of the deployed build |
| `occurred_at` | timestamp | **set by the server** at receipt |

## Events

### Landing page (`surface = landing`)
| Event | When | Properties |
|---|---|---|
| `landing_viewed` | page load | `source`: `sms`, `facebook`, `instagram`, `whatsapp`, `email`, `other` or `direct`, mapped from `utm_source` (anything else becomes `other`; the raw value is never sent) |
| `waitlist_submitted` | the API answered the waitlist form | `result`: `ok`, `invalid`, `rate_limited`, `error` |
| `seller_guide_downloaded` | the PDF link was clicked | – |

### Customer app (`surface = app`)
| Event | When | Properties |
|---|---|---|
| `app_opened` | first screen rendered | `signed_in`: boolean |
| `sign_in_started` | a sign-in method was chosen | `method`: `phone`, `google`, `email` |
| `sign_in_completed` | Firebase sign-in succeeded and `/v1/me` answered | `method`; `new_account`: boolean |
| `sign_in_failed` | a sign-in attempt ended in error | `method`; `reason`: `code_invalid`, `too_many_requests`, `popup_closed`, `wrong_password`, `other` |
| `phone_verified` | the one-time phone check succeeded (ADR 0016) | – |
| `address_saved` | an address was created | `has_pin`: boolean (map pin set) |
| `booking_started` | the booking flow opened | `addresses`: number of saved addresses, capped at 5 |
| `booking_step_viewed` | each step of the flow (#149) | `step`: `addresses`, `size`, `slot`, `price`, `cod`, `confirm` |
| `quote_shown` | a price was displayed | `size`: `small`, `medium`, `large`; `same_zone`: boolean; `price_band`: `lt5`, `5to8`, `8to12`, `ge12` (dinars) |
| `quote_failed` | the quote request was refused | `reason`: the API error `code` (e.g. `out_of_area`, `slot_full`, `booking_disabled`, `rate_limited`) |
| `booking_submitted` | `POST /v1/orders` answered | `result`: `ok` or the API error `code`; `cod`: boolean |
| `tracking_viewed` | the tracking page loaded (#162) | `status`: the order status shown (no code, no token) |

Deliberately **not** collected: COD amounts, slot times, zone codes (they would make small, re-identifiable groups during the pilot), scroll or click streams, and screen sizes.

## Funnel definitions
Every funnel counts **visits**:
- **Booking conversion** = visits with `booking_submitted{result=ok}` ÷ visits with `booking_started`.
- **Step drop-off** = for each `step`, visits that viewed it ÷ visits that viewed the previous step.
- **Price acceptance** = visits with `booking_submitted` ÷ visits with `quote_shown`.
- **Sign-in success** = `sign_in_completed` ÷ `sign_in_started`, by `method`.
- **Landing to waitlist** = `waitlist_submitted{result=ok}` ÷ `landing_viewed`, by `source`.

A visit ends with the page, so a booking resumed after a reload counts as a new visit. That's the accepted price of having no device storage.

## Storage and retention (for the implementation issue)
- **Table `analytics_events`:** `id`, `name`, `visit`, `surface`, `lang`, `release`, `props jsonb` (validated against this file), `occurred_at`.
  - Written by the API: `POST /api/v1/events`, batches of at most 20, sent with `navigator.sendBeacon` and rate-limited per IP.
  - Public route behind App Check, so a reviewed `publicRoutes` entry.
- **Retention:** raw events **13 months**, then deleted by the retention job (#115). Monthly aggregates may be kept.
- **The retention register** ([retention.md](../privacy/retention.md)) lists the table as **holding no personal data**: no person identifiers, and `visit` can't be linked to anyone.
- **Read access:** admins, through SQL views or a later dashboard. Nothing is exported to third parties.

## References
#187, #26, #52, #85 ([retention register](../privacy/retention.md)), ADR 0007 (public routes), ADR 0016 (sign-in methods), #119 (rate limits), #149 (booking flow steps), #197 (front-end error reports, which are not analytics).

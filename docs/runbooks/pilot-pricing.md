# Pilot zones and prices (#142)

**Status: proposal, awaiting the team's sign-off on #142.** Nothing is loaded in production until then.

## What is proposed
- **Zones**: the four governorates of Grand Tunis, one zone each: `tunis`, `ariana`, `ben-arous`, `manouba`. Customers pick their zone in the address form (#138). Splitting a governorate later means adding zones; existing codes never change.
- **Prices** (integer millimes, ADR 0006; shown with 3 decimals):

| Size | Same governorate | Another governorate of Grand Tunis |
|---|---|---|
| small | 7.000 TND | 8.000 TND |
| medium | 9.000 TND | 10.000 TND |
| large | 12.000 TND | 13.000 TND |

This is the starting grid the product owner accepted in [ADR 0025 §4](../adr/0025-product-decisions-2026-12.md#4-price-size-weight-route), for parcels up to 2 kg (bracket `w2`).

**Still to add once weight brackets are on `main` (#466, PR #474):** the heavier brackets, from the ADR's surcharge: +1.000 TND for `w5` (2–5 kg), +3.000 for `w10` (5–10 kg), +6.000 for `w20` (10–20 kg). That makes 192 cells, and they are added to the seed and the sheet in this PR before sign-off. A table with `w2` prices only would refuse every heavier parcel.

To check during the review: competitor rates for Grand Tunis, and the courier cost per drop at the load cap in [pilot-ops.md](pilot-ops.md) (12 parcels per half day). The return fee is settled by ADR 0025 §5 (half the delivery price).

## Where the data lives
- `lib/db/seed/pilot-pricing.sql`: the reviewed data. Change the numbers here, never in a console.
- `artifacts/api-server/test/fixtures/pilot-price-sheet.csv`: the signed-off sheet. A test seeds a throwaway database and requires a quote for every zone pair and size to equal this sheet, so the SQL and the sheet can't drift.
- The seed is idempotent. It creates the price table **`Pilot Grand Tunis 2026-12` as a draft**, and it never rewrites a table that is active or archived.

## Load it (after sign-off)
1. Dry run (rolled back, prints zones and the draft): `DATABASE_URL_DIRECT=… infra/seed-pilot-pricing.sh`. Use the direct owner URL, from a Neon branch first.
2. Apply: `DATABASE_URL_DIRECT=… infra/seed-pilot-pricing.sh --apply`.
3. Ops open the draft in the console, check it and **activate** it (#140). The previous active table is archived in the same transaction.
4. At go-live, set `pilot_cities` to `["tunis","ariana","ben-arous","manouba"]` ([go-live.md](go-live.md)).

## Change prices later
Never edit a table that orders reference. Copy the SQL into a new table name (for example `Pilot Grand Tunis 2027-03`), update the sheet and the test, load it as a draft, and activate it. Orders keep the price snapshot they were booked with.

# Pilot zones and prices (#142)

**Status: proposal, awaiting the team's sign-off on #142.** Nothing is loaded in production until then.

## What is proposed
- **Zones**: the four governorates of Grand Tunis, one zone each: `tunis`, `ariana`, `ben-arous`, `manouba`. Customers pick their zone in the address form (#138). Splitting a governorate later means adding zones; existing codes never change.
- **Prices** (integer millimes, ADR 0006; shown with 3 decimals):

| Size | Same governorate | Another governorate of Grand Tunis |
|---|---|---|
| small | 6.000 TND | 7.000 TND |
| medium | 7.500 TND | 8.500 TND |
| large | 11.000 TND | 12.000 TND |

To check during the review: competitor rates for Grand Tunis, the courier cost per drop at the load cap in [pilot-ops.md](pilot-ops.md) (12 parcels per half day), and the fee for a returned COD parcel (still open in #198).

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

-- Pilot zones and initial price table (#142). Reviewed data, loaded by
-- infra/seed-pilot-pricing.sh (dry run by default). Idempotent: run it again and nothing changes.
--
-- STATUS: PROPOSAL, awaiting the team's sign-off on #142. Prices are in integer millimes
-- (1 TND = 1000, ADR 0006). The price table is created as a **draft**: ops review it in
-- the console and activate it (POST /api/v1/ops/price-tables/{id}/activate, #140). Once
-- active or archived it is never edited here; a correction is a new table (new name).
--
-- Zones = the four governorates of Grand Tunis. Addresses pick their zone (#138); the
-- `pilot_cities` setting opens them for booking (docs/runbooks/go-live.md). Each zone covers
-- its own governorate (`zones.governorates`, #490, by the exact names TUNISIA_GOVERNORATES
-- uses: `Manouba`, not `La Manouba`), so a recipient typed in another governorate is refused.
-- Grid (ADR 0025 §4, the accepted starting grid): size base for a parcel up to 2 kg, same
-- governorate small 7.000 / medium 9.000 / large 12.000 TND; another governorate of Grand
-- Tunis +1.000 TND; weight surcharge w2 (up to 2 kg) +0, w5 (2–5 kg) +1.000, w10 (5–10 kg)
-- +3.000, w20 (10–20 kg) +6.000 TND. 4 × 4 zones × 3 sizes × 4 brackets = 192 cells.
-- Must equal artifacts/api-server/test/fixtures/pilot-price-sheet.csv, which lists every
-- cell (checked by a test), so the formula below and the reviewed sheet can't drift.

insert into zones (code, name_fr, name_ar, name_en, sort_order, governorates) values
  ('tunis', 'Tunis', 'تونس', 'Tunis', 10, '{Tunis}'),
  ('ariana', 'Ariana', 'أريانة', 'Ariana', 20, '{Ariana}'),
  ('ben-arous', 'Ben Arous', 'بن عروس', 'Ben Arous', 30, '{"Ben Arous"}'),
  ('manouba', 'La Manouba', 'منوبة', 'Manouba', 40, '{Manouba}')
on conflict (code) do update
  set name_fr = excluded.name_fr, name_ar = excluded.name_ar, name_en = excluded.name_en, sort_order = excluded.sort_order,
      governorates = excluded.governorates;

insert into price_tables (name, status, created_by)
select 'Pilot Grand Tunis 2026-12', 'draft', 'seed #142'
 where not exists (select 1 from price_tables where name = 'Pilot Grand Tunis 2026-12');

-- Prices are written only while the table is still a draft.
insert into prices (price_table_id, from_zone_id, to_zone_id, size, weight_bracket, amount_millimes)
select t.id, f.id, d.id, g.size, w.bracket,
       g.base + case when f.code = d.code then 0 else 1000 end + w.surcharge
  from zones f
  cross join zones d
  cross join (values ('small', 7000), ('medium', 9000), ('large', 12000)) as g (size, base)
  cross join (values ('w2', 0), ('w5', 1000), ('w10', 3000), ('w20', 6000)) as w (bracket, surcharge)
  cross join (select id from price_tables where name = 'Pilot Grand Tunis 2026-12' and status = 'draft') t
 where f.code in ('tunis', 'ariana', 'ben-arous', 'manouba')
   and d.code in ('tunis', 'ariana', 'ben-arous', 'manouba')
on conflict (price_table_id, from_zone_id, to_zone_id, size, weight_bracket) do update set amount_millimes = excluded.amount_millimes;

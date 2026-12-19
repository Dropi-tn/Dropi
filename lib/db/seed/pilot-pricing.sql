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
-- Grid (ADR 0025 §4, accepted starting grid, up to 2 kg): same governorate small 7.000 /
-- medium 9.000 / large 12.000 TND; another governorate of Grand Tunis +1.000 TND.
-- Weight brackets are added once #466 is on main. Must equal
-- artifacts/api-server/test/fixtures/pilot-price-sheet.csv (checked by a test).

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
insert into prices (price_table_id, from_zone_id, to_zone_id, size, amount_millimes)
select t.id, f.id, d.id, g.size, g.amount
  from (values
    ('tunis', 'tunis', 'small', 7000),
    ('tunis', 'tunis', 'medium', 9000),
    ('tunis', 'tunis', 'large', 12000),
    ('tunis', 'ariana', 'small', 8000),
    ('tunis', 'ariana', 'medium', 10000),
    ('tunis', 'ariana', 'large', 13000),
    ('tunis', 'ben-arous', 'small', 8000),
    ('tunis', 'ben-arous', 'medium', 10000),
    ('tunis', 'ben-arous', 'large', 13000),
    ('tunis', 'manouba', 'small', 8000),
    ('tunis', 'manouba', 'medium', 10000),
    ('tunis', 'manouba', 'large', 13000),
    ('ariana', 'tunis', 'small', 8000),
    ('ariana', 'tunis', 'medium', 10000),
    ('ariana', 'tunis', 'large', 13000),
    ('ariana', 'ariana', 'small', 7000),
    ('ariana', 'ariana', 'medium', 9000),
    ('ariana', 'ariana', 'large', 12000),
    ('ariana', 'ben-arous', 'small', 8000),
    ('ariana', 'ben-arous', 'medium', 10000),
    ('ariana', 'ben-arous', 'large', 13000),
    ('ariana', 'manouba', 'small', 8000),
    ('ariana', 'manouba', 'medium', 10000),
    ('ariana', 'manouba', 'large', 13000),
    ('ben-arous', 'tunis', 'small', 8000),
    ('ben-arous', 'tunis', 'medium', 10000),
    ('ben-arous', 'tunis', 'large', 13000),
    ('ben-arous', 'ariana', 'small', 8000),
    ('ben-arous', 'ariana', 'medium', 10000),
    ('ben-arous', 'ariana', 'large', 13000),
    ('ben-arous', 'ben-arous', 'small', 7000),
    ('ben-arous', 'ben-arous', 'medium', 9000),
    ('ben-arous', 'ben-arous', 'large', 12000),
    ('ben-arous', 'manouba', 'small', 8000),
    ('ben-arous', 'manouba', 'medium', 10000),
    ('ben-arous', 'manouba', 'large', 13000),
    ('manouba', 'tunis', 'small', 8000),
    ('manouba', 'tunis', 'medium', 10000),
    ('manouba', 'tunis', 'large', 13000),
    ('manouba', 'ariana', 'small', 8000),
    ('manouba', 'ariana', 'medium', 10000),
    ('manouba', 'ariana', 'large', 13000),
    ('manouba', 'ben-arous', 'small', 8000),
    ('manouba', 'ben-arous', 'medium', 10000),
    ('manouba', 'ben-arous', 'large', 13000),
    ('manouba', 'manouba', 'small', 7000),
    ('manouba', 'manouba', 'medium', 9000),
    ('manouba', 'manouba', 'large', 12000)
  ) as g (from_code, to_code, size, amount)
  join zones f on f.code = g.from_code
  join zones d on d.code = g.to_code
  cross join (select id from price_tables where name = 'Pilot Grand Tunis 2026-12' and status = 'draft') t
on conflict (price_table_id, from_zone_id, to_zone_id, size) do update set amount_millimes = excluded.amount_millimes;

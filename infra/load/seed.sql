-- Load-test seed (#182): run as the owner on a THROWAWAY database only (CI service
-- container), never on Neon. Two active zones, an active price table, open slots with
-- room for the whole run, booking on, and one booked order with a known tracking token.
\set ON_ERROR_STOP on
begin;
insert into zones (code, name_fr, name_ar, name_en) values
  ('lt-a', 'Load A', 'تحميل أ', 'Load A'), ('lt-b', 'Load B', 'تحميل ب', 'Load B');
update price_tables set status = 'archived' where status = 'active';
with t as (insert into price_tables (name, status) values ('load test', 'active') returning id)
insert into prices (price_table_id, from_zone_id, to_zone_id, size, amount_millimes)
select t.id, a.id, b.id, 'small', 7000 from t, zones a, zones b where a.code = 'lt-a' and b.code = 'lt-b';
-- Tomorrow in Tunis, 08:00 to 19:00, with room for the whole run.
insert into slots (zone_id, starts_at, ends_at, capacity)
select z.id, (d + make_interval(hours => h)) at time zone 'Africa/Tunis', (d + make_interval(hours => h + 1)) at time zone 'Africa/Tunis', 100000
from zones z, generate_series(8, 19) h, (select date_trunc('day', now() at time zone 'Africa/Tunis') + interval '1 day' as d) t
where z.code = 'lt-a';
insert into runtime_config (key, value) values ('booking', 'true'), ('pilot_cities', '["lt-a","lt-b"]')
  on conflict (key) do update set value = excluded.value;
-- The tracking scenario follows this order with the token "LoadTestTrackingTok_A1".
with u as (insert into users (firebase_uid) values ('load-test-tracker') returning id),
     o as (
       insert into orders (public_code, status, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes)
       select 'DRP-LOADT1', 'booked', u.id, a.id, b.id,
              '{"governorate":"Tunis","landmark":"L","recipientName":"R","recipientPhoneE164":"+21620000001"}',
              '{"governorate":"Tunis","landmark":"L","recipientName":"R","recipientPhoneE164":"+21620000002"}',
              'small', (select id from price_tables where name = 'load test'), 7000
       from u, zones a, zones b where a.code = 'lt-a' and b.code = 'lt-b'
       returning id)
insert into tracking_tokens (token_hash, order_id)
select encode(sha256(convert_to('LoadTestTrackingTok_A1', 'UTF8')), 'hex'), o.id from o;
commit;

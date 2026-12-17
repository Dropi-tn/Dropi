-- Demo data for walking through every role (#441). Run it with infra/seed-demo.sh, never by hand.
--
-- One transaction: it first takes down the previous demo data, then (unless :remove_only)
-- inserts a fresh copy dated relative to now. The script commits or rolls back (dry run).
--
-- Every demo row can be recognised, and only those rows are ever touched:
--   users        firebase_uid 'demo-…' (no Firebase account: they can't sign in), except the
--                sign-in accounts 'demo-login-…' (one per role, docs/runbooks/demo-data.md),
--                which have a Firebase account with the same uid. Those are KEPT on take-down
--                (they may have acted, and history rows point at them); only their roles and
--                demo rows go.
--   orders       public_code 'DEMO-…'
--   couriers     phone '+21600…' and a name ending in '(démo)'
--   shops        name ending in '(démo)'
--   zones        code 'demo-…'
--   price table  name 'DEMO …', status draft (never activated: pilot prices are #142)
--   addresses    label ending in '(démo)'
-- +216 00… numbers are unallocated in Tunisia: a WhatsApp share or an SMS can't reach anyone.
--
-- Orders are RETIRED, not deleted: order timelines (order_events) are append-only, and
-- that protection is not bypassed. Retired DEMO- orders move to the hidden account
-- 'demo-archive', lose their courier, shop and slot, and so leave every customer, courier
-- and shop view; they stay on the ops board's past days. Their zones stay, inactive, and
-- the draft DEMO price table stays. Everything else is deleted.
-- So timeline events never name a demo user as actor (deleting one would update history).
-- Not touched: audit_events (never deleted), payments and ledger rows (never deleted, so
-- the seed writes none, and removal refuses if someone recorded money on a demo order).
--
-- psql variables: owner_uid (Firebase uid of an existing account that also gets demo
-- data and roles, or ''), remove_only ('true'/'false').

\set ON_ERROR_STOP on
\o /dev/null
select set_config('dropi.demo_owner', :'owner_uid', false), set_config('dropi.demo_remove_only', :'remove_only', false);
\o

-- ---------------------------------------------------------------------------- take down
do $remove$
declare
  money int;
  archive uuid;
begin
  select (select count(*) from payments p join orders o on o.id = p.order_id where o.public_code like 'DEMO-%')
       + (select count(*) from ledger_journals j join orders o on o.id = j.order_id where o.public_code like 'DEMO-%')
    into money;
  if money > 0 then
    raise exception 'Money was recorded on % demo order row(s): payments and ledger rows are never deleted. Leave the demo data or ask the team.', money;
  end if;

  create temp table demo_couriers on commit drop as
    select id, user_id from couriers where phone_e164 like '+21600%' and name like '%(démo)';
  create temp table demo_users on commit drop as
    select id from users where firebase_uid like 'demo-%' and firebase_uid <> 'demo-archive' and firebase_uid not like 'demo-login-%';
  create temp table demo_logins on commit drop as
    select id from users where firebase_uid like 'demo-login-%';
  create temp table demo_zones on commit drop as select id from zones where code like 'demo-%';
  create temp table demo_shops on commit drop as select id from shops where name like '%(démo)';

  -- Retire the orders: a hidden owner, no courier, shop or slot.
  insert into users (firebase_uid) values ('demo-archive') on conflict (firebase_uid) do nothing;
  select id into archive from users where firebase_uid = 'demo-archive';
  update orders
     set customer_id = archive, courier_id = null, shop_id = null, external_ref = null, slot_id = null,
         delivery_code_hash = null
   where public_code like 'DEMO-%' and customer_id <> archive;
  delete from tracking_tokens where order_id in (select id from orders where public_code like 'DEMO-%');

  delete from quotes
   where from_zone_id in (select id from demo_zones) or to_zone_id in (select id from demo_zones)
      or user_id in (select id from demo_users) or user_id in (select id from demo_logins)
      or slot_id in (select s.id from slots s where s.zone_id in (select id from demo_zones));
  delete from shifts where courier_id in (select id from demo_couriers);
  delete from courier_documents where courier_id in (select id from demo_couriers);
  delete from courier_applications where courier_id in (select id from demo_couriers) or user_id in (select id from demo_users);
  -- Real people's rows that point at a demo zone keep existing, without the zone.
  update courier_applications set zone_id = null where zone_id in (select id from demo_zones);
  -- Roles the seed gave a real account: courier (through its demo courier row) and shop_member of the demo shop.
  delete from user_roles
   where (role = 'courier' and user_id in (select user_id from demo_couriers where user_id is not null))
      or shop_id in (select id from demo_shops)
      or user_id in (select id from demo_users)
      or user_id in (select id from demo_logins);
  delete from couriers where id in (select id from demo_couriers);
  delete from addresses where label like '%(démo)' or user_id in (select id from demo_users) or user_id in (select id from demo_logins);
  update addresses set zone_id = null where zone_id in (select id from demo_zones);
  delete from slots where zone_id in (select id from demo_zones);
  update zones set active = false where id in (select id from demo_zones);
  delete from shop_api_keys where shop_id in (select id from demo_shops);
  delete from webhook_deliveries where subscription_id in (select id from webhook_subscriptions where shop_id in (select id from demo_shops));
  delete from webhook_subscriptions where shop_id in (select id from demo_shops);
  delete from shops where id in (select id from demo_shops);
  delete from users where id in (select id from demo_users);
end
$remove$;

-- ---------------------------------------------------------------------------- seed
do $seed$
declare
  owner_id uuid;
  owner_courier uuid;
  login_user uuid;
  shop_owner uuid;
  shop uuid;
  tbl uuid;
  customers uuid[] := '{}';
  couriers uuid[] := '{}';
  zone_codes text[] := array['demo-tunis', 'demo-ariana', 'demo-ben-arous', 'demo-manouba'];
  -- Real Grand Tunis places: governorate, delegation, area, landmark, zone.
  places text[][] := array[
    ['Tunis', 'El Menzah', 'Menzah 6', 'En face de la pharmacie de nuit', 'demo-tunis'],
    ['Tunis', 'La Marsa', 'Marsa Plage', 'Près de la station TGM', 'demo-tunis'],
    ['Tunis', 'Bab Bhar', 'Avenue de France', 'À côté du Monoprix', 'demo-tunis'],
    ['Tunis', 'El Omrane', 'Cité Ettahrir', 'Derrière le stade', 'demo-tunis'],
    ['Ariana', 'Ariana Ville', 'Ennasr 2', 'Derrière la mosquée Ennasr', 'demo-ariana'],
    ['Ariana', 'Raoued', 'Cité Ghazela', 'Près de l''école primaire', 'demo-ariana'],
    ['Ariana', 'La Soukra', 'Chotrana 1', 'En face de la station Agil', 'demo-ariana'],
    ['Ben Arous', 'El Mourouj', 'Mourouj 3', 'En face du café Ennakhil', 'demo-ben-arous'],
    ['Ben Arous', 'Radès', 'Radès Méliane', 'Près de la gare', 'demo-ben-arous'],
    ['Ben Arous', 'Hammam Lif', 'Bou Kornine', 'À côté de la poste', 'demo-ben-arous'],
    ['Manouba', 'Den Den', 'Cité Den Den', 'À côté de la boulangerie', 'demo-manouba'],
    ['Manouba', 'Oued Ellil', 'Cité Essaada', 'Près du marché municipal', 'demo-manouba']
  ];
  first_names text[] := array['Amira', 'Youssef', 'Salma', 'Karim', 'Ines', 'Mehdi', 'Rania', 'Aymen', 'Nesrine', 'Bilel', 'Mariem', 'Oussama'];
  last_names text[] := array['Ben Ali', 'Trabelsi', 'Gharbi', 'Jebali', 'Hammami', 'Mejri', 'Chaabane', 'Sassi', 'Ayari', 'Belhaj'];
  -- Day offset from today (Tunis), slot hour, status. Past days: finished; today: every
  -- active status; next days: booked or assigned.
  plan text[][] := array[
    ['-10', '9', 'delivered'], ['-9', '11', 'delivered'], ['-9', '14', 'returned'], ['-8', '9', 'delivered'],
    ['-8', '16', 'cancelled'], ['-7', '11', 'delivered'], ['-7', '14', 'delivered'], ['-6', '9', 'delivered'],
    ['-6', '16', 'delivered'], ['-5', '11', 'returned'], ['-5', '14', 'delivered'], ['-4', '9', 'cancelled'],
    ['-4', '11', 'delivered'], ['-3', '14', 'delivered'], ['-3', '16', 'delivered'], ['-2', '9', 'delivered'],
    ['-2', '11', 'delivered'], ['-2', '14', 'cancelled'], ['-1', '9', 'delivered'], ['-1', '11', 'returned'],
    ['-1', '14', 'delivered'], ['-1', '16', 'delivered'],
    ['0', '9', 'delivered'], ['0', '9', 'delivered'], ['0', '9', 'in_transit'], ['0', '9', 'failed_attempt'],
    ['0', '11', 'in_transit'], ['0', '11', 'picked_up'], ['0', '11', 'picked_up'], ['0', '14', 'assigned'],
    ['0', '14', 'assigned'], ['0', '16', 'assigned'], ['0', '16', 'booked'], ['0', '16', 'booked'],
    ['1', '9', 'assigned'], ['1', '9', 'booked'], ['1', '11', 'booked'], ['1', '14', 'booked'],
    ['1', '16', 'cancelled'], ['2', '9', 'booked'], ['2', '11', 'booked'], ['2', '14', 'booked'],
    ['3', '11', 'booked'], ['3', '16', 'booked']
  ];
  chains jsonb := '{
    "booked": ["booked"],
    "assigned": ["booked", "assigned"],
    "picked_up": ["booked", "assigned", "picked_up"],
    "in_transit": ["booked", "assigned", "picked_up", "in_transit"],
    "delivered": ["booked", "assigned", "picked_up", "in_transit", "delivered"],
    "failed_attempt": ["booked", "assigned", "picked_up", "in_transit", "failed_attempt"],
    "returned": ["booked", "assigned", "picked_up", "in_transit", "failed_attempt", "returned"],
    "cancelled": ["booked", "cancelled"]
  }';
  -- Minutes from the slot start at which each step happens.
  offsets jsonb := '{"booked": -1300, "assigned": -120, "picked_up": 25, "in_transit": 40, "delivered": 95, "failed_attempt": 110, "returned": 1500, "cancelled": -600}';
  i int;
  n int := 0;
  today date := (now() at time zone 'Africa/Tunis')::date;
  day_off int;
  hour int;
  v_status text;
  chain jsonb;
  pick int;
  drop_ int;
  pz uuid;
  dz uuid;
  v_slot bigint;
  slot_start timestamptz;
  v_size text;
  price int;
  cod int;
  customer uuid;
  shop_order boolean;
  courier uuid;
  courier_user uuid;
  v_order uuid;
  t timestamptz;
  prev timestamptz;
  created timestamptz;
  step int;
  actor_role text;
  actor uuid;
  reason text;
  sizes text[] := array['small', 'medium', 'large'];
begin
  if current_setting('dropi.demo_remove_only') = 'true' then
    return;
  end if;

  if current_setting('dropi.demo_owner') <> '' then
    select id into owner_id from users where firebase_uid = current_setting('dropi.demo_owner') and deleted_at is null;
    if owner_id is null then
      raise exception 'No account with that Firebase uid: sign in once first, then run again.';
    end if;
  end if;

  -- Zones and their slots: 10 days back to 5 days ahead, four 2-hour slots a day (Tunis time).
  insert into zones (code, name_fr, name_ar, name_en, sort_order) values
    ('demo-tunis', 'Tunis (démo)', 'تونس (تجربة)', 'Tunis (demo)', 900),
    ('demo-ariana', 'Ariana (démo)', 'أريانة (تجربة)', 'Ariana (demo)', 901),
    ('demo-ben-arous', 'Ben Arous (démo)', 'بن عروس (تجربة)', 'Ben Arous (demo)', 902),
    ('demo-manouba', 'Manouba (démo)', 'منوبة (تجربة)', 'Manouba (demo)', 903)
  on conflict (code) do update set active = true;
  insert into slots (zone_id, starts_at, ends_at, capacity)
  select z.id, (d + make_time(h, 0, 0)) at time zone 'Africa/Tunis', (d + make_time(h + 2, 0, 0)) at time zone 'Africa/Tunis', 8
    from zones z, generate_series(today - 10, today + 5, interval '1 day') g(d0), lateral (select g.d0::date as d) dd,
         unnest(array[9, 11, 14, 16]) h
   where z.code like 'demo-%';

  -- Draft price table for the demo orders' prices: never active, so nobody can book with it.
  select id into tbl from price_tables where name = 'DEMO prix (brouillon, démo)';
  if tbl is null then
    insert into price_tables (name, status, created_by) values ('DEMO prix (brouillon, démo)', 'draft', 'seed-demo') returning id into tbl;
  end if;
  insert into prices (price_table_id, from_zone_id, to_zone_id, size, amount_millimes)
  select tbl, f.id, t.id, s.size,
         s.base + case when f.code = t.code then 0 else 1000 end
    from zones f, zones t, (values ('small', 6000), ('medium', 7500), ('large', 11000)) s(size, base)
   where f.code like 'demo-%' and t.code like 'demo-%'
  on conflict do nothing;

  -- People. Phones +21600…: unallocated in Tunisia.
  -- Customer 1 and the shop owner are sign-in accounts (demo-login-…): kept between runs.
  for i in 1..6 loop
    insert into users (firebase_uid, phone_e164, lang)
    -- The sign-in accounts have numbers no earlier seed gave out (+…100000, +…300000),
    -- so they never collide with a demo user still on a database seeded before them.
    values (case when i = 1 then 'demo-login-customer' else 'demo-customer-' || i end,
            case when i = 1 then '+21600100000' else '+2160010000' || i end,
            (array['fr', 'ar', 'fr', 'en', 'ar', 'fr'])[i])
    on conflict (firebase_uid) do update set phone_e164 = excluded.phone_e164, deleted_at = null, updated_at = now()
    returning id into customer;
    insert into user_roles (user_id, role) values (customer, 'customer');
    customers := customers || customer;
  end loop;

  insert into shops (name, contact_phone_e164) values ('Boutique Yasmine (démo)', '+21600300001') returning id into shop;
  insert into users (firebase_uid, phone_e164, lang) values ('demo-login-shop', '+21600300000', 'fr')
  on conflict (firebase_uid) do update set phone_e164 = excluded.phone_e164, deleted_at = null, updated_at = now()
  returning id into shop_owner;
  insert into user_roles (user_id, role) values (shop_owner, 'customer');
  insert into user_roles (user_id, role, shop_id) values (shop_owner, 'shop_member', shop);

  for i in 1..5 loop
    insert into couriers (name, phone_e164, zone_id)
    values ((array['Sami Trabelsi', 'Hichem Jaziri', 'Amel Ben Salah', 'Walid Mansouri', 'Nour Chaabane'])[i] || ' (démo)',
            '+2160020000' || i, (select id from zones where code = zone_codes[1 + (i - 1) % 4]))
    returning id into courier;
    couriers := couriers || courier;
    if i = 1 then
      -- Sami is the courier sign-in account: on shift, with today's jobs.
      insert into users (firebase_uid, phone_e164, lang) values ('demo-login-courier', '+21600200001', 'fr')
      on conflict (firebase_uid) do update set phone_e164 = excluded.phone_e164, deleted_at = null, updated_at = now()
      returning id into login_user;
      update couriers set user_id = login_user where id = courier;
      insert into user_roles (user_id, role) values (login_user, 'courier') on conflict do nothing;
    end if;
    if i <= 3 then
      insert into shifts (courier_id, started_at) values (courier, greatest((today + time '08:00') at time zone 'Africa/Tunis', now() - interval '3 hours'));
    end if;
  end loop;

  -- Staff sign-in accounts: the support, ops and admin consoles.
  for i in 1..3 loop
    insert into users (firebase_uid, phone_e164, lang)
    values ('demo-login-' || (array['support', 'ops', 'admin'])[i], '+2160050000' || i, 'fr')
    on conflict (firebase_uid) do update set phone_e164 = excluded.phone_e164, deleted_at = null, updated_at = now()
    returning id into login_user;
    insert into user_roles (user_id, role) values (login_user, (array['support', 'ops', 'admin'])[i]) on conflict do nothing;
  end loop;

  if owner_id is not null then
    -- The owner sees the courier app (today's jobs) and the shop's orders too.
    insert into couriers (user_id, name, phone_e164, zone_id)
    values (owner_id, 'Moi, coursier (démo)', '+21600299999', (select id from zones where code = 'demo-tunis'))
    returning id into owner_courier;
    insert into user_roles (user_id, role) values (owner_id, 'courier') on conflict do nothing;
    insert into user_roles (user_id, role, shop_id) values (owner_id, 'shop_member', shop) on conflict do nothing;
    insert into addresses (user_id, label, governorate, delegation, area, landmark, street, lat, lng, zone_id, recipient_name, recipient_phone_e164)
    values
      (owner_id, 'Maison (démo)', 'Ariana', 'Ariana Ville', 'Ennasr 2', 'Derrière la mosquée Ennasr', 'Rue Hédi Nouira', 36.8619, 10.1647, (select id from zones where code = 'demo-ariana'), 'Moi', '+21600400001'),
      (owner_id, 'Bureau (démo)', 'Tunis', 'Bab Bhar', 'Avenue de France', 'À côté du Monoprix', null, 36.7997, 10.1806, (select id from zones where code = 'demo-tunis'), 'Moi', '+21600400001'),
      (owner_id, 'Maman (démo)', 'Ben Arous', 'El Mourouj', 'Mourouj 3', 'En face du café Ennakhil', null, null, null, (select id from zones where code = 'demo-ben-arous'), 'Latifa Ben Ali', '+21600400002');
  end if;

  -- Orders.
  for i in 1..array_length(plan, 1) loop
    day_off := plan[i][1]::int;
    hour := plan[i][2]::int;
    v_status := plan[i][3];
    chain := chains -> v_status;
    pick := 1 + (i * 5) % 12;
    drop_ := 1 + (i * 7 + 3) % 12;
    if drop_ = pick then drop_ := 1 + drop_ % 12; end if;
    pz := (select id from zones where code = places[pick][5]);
    dz := (select id from zones where code = places[drop_][5]);
    select s.id, s.starts_at into v_slot, slot_start from slots s
     where s.zone_id = pz and s.starts_at = ((today + day_off) + make_time(hour, 0, 0)) at time zone 'Africa/Tunis';
    v_size := sizes[1 + (i % 3)];
    select amount_millimes into price from prices where price_table_id = tbl and from_zone_id = pz and to_zone_id = dz and prices.size = v_size;

    -- Who: every 4th order is the owner's, every 5th a shop's, the rest demo customers.
    shop_order := i % 5 = 0;
    if owner_id is not null and i % 4 = 1 then
      customer := owner_id;
    elsif shop_order then
      customer := shop_owner;
    else
      customer := customers[1 + i % 6];
    end if;
    cod := case when shop_order then (array[35000, 48500, 89000, 125000, 62000])[1 + i % 5]
                when i % 3 = 0 then (array[20000, 45000, 75000])[1 + i % 3] else 0 end;

    -- Courier: the owner takes today's active jobs that aren't their own orders.
    courier := null;
    courier_user := null;
    if jsonb_array_length(chain) > 1 and v_status <> 'cancelled' then
      if owner_courier is not null and day_off = 0 and v_status in ('assigned', 'picked_up', 'in_transit', 'failed_attempt') and customer <> owner_id then
        courier := owner_courier;
        courier_user := owner_id;
      else
        courier := couriers[1 + i % 5];
      end if;
    end if;

    n := n + 1;
    insert into orders (public_code, status, version, customer_id, shop_id, external_ref, courier_id, pickup_zone_id, dropoff_zone_id,
                        pickup, dropoff, slot_id, size, price_table_id, price_millimes, cod_millimes, terms_version)
    values (
      'DEMO-' || upper(substr(md5(now()::text || '-' || i), 1, 4)) || to_char(i, 'FM00'), -- new codes each run (retired ones stay)
      v_status, jsonb_array_length(chain) - 1, customer,
      case when shop_order then shop end,
      case when shop_order then 'YAS-' || (1040 + i) end,
      courier, pz, dz,
      jsonb_build_object('governorate', places[pick][1], 'delegation', places[pick][2], 'area', places[pick][3],
        'landmark', places[pick][4], 'street', null, 'lat', null, 'lng', null,
        'recipientName', case when shop_order then 'Boutique Yasmine' when customer = owner_id then 'Moi'
                              else first_names[1 + (i * 3) % 12] || ' ' || last_names[1 + i % 10] end,
        'recipientPhoneE164', '+21600' || to_char(500000 + i, 'FM000000')),
      jsonb_build_object('governorate', places[drop_][1], 'delegation', places[drop_][2], 'area', places[drop_][3],
        'landmark', places[drop_][4], 'street', null, 'lat', null, 'lng', null,
        'recipientName', first_names[1 + (i * 7) % 12] || ' ' || last_names[1 + (i * 3) % 10],
        'recipientPhoneE164', '+21600' || to_char(600000 + i, 'FM000000')),
      v_slot, v_size, tbl, price, cod, '2026-11-01')
    returning id into v_order;

    -- Timeline: planned minutes from the slot start, kept in the past and in order.
    prev := null;
    for step in 0..jsonb_array_length(chain) - 1 loop
      t := least(slot_start + make_interval(mins => (offsets ->> (chain ->> step))::int),
                 now() - make_interval(mins => 6 * (jsonb_array_length(chain) - step)) - make_interval(mins => (i * 13) % 40));
      if prev is not null and t <= prev then t := prev + interval '1 minute'; end if;
      actor_role := case chain ->> step
        when 'booked' then 'customer' when 'assigned' then 'ops' when 'cancelled' then 'customer' else 'courier' end;
      -- Only the real owner is named as actor: a demo user can be deleted, history can't change.
      actor := case when actor_role = 'customer' and customer = owner_id then owner_id
                    when actor_role = 'courier' then courier_user end;
      reason := case chain ->> step when 'failed_attempt' then 'recipient_absent' when 'returned' then 'recipient_refused'
                                    when 'cancelled' then 'customer_request' end;
      insert into order_events (order_id, seq, from_status, to_status, actor_id, actor_role, reason, at)
      values (v_order, step + 1, case when step > 0 then chain ->> (step - 1) end, chain ->> step, actor, actor_role, reason, t);
      if step = 0 then created := t; end if;
      prev := t;
    end loop;
    update orders set created_at = created, updated_at = prev where id = v_order;
  end loop;

  -- Slots count the places their orders hold.
  update slots s set booked = c.cnt
    from (select slot_id, count(*)::int as cnt from orders where public_code like 'DEMO-%' and status <> 'cancelled' group by slot_id) c
   where s.id = c.slot_id;

  raise notice 'Demo data: % orders, % couriers, 1 shop, 4 zones, owner %.', n, array_length(couriers, 1) + (owner_courier is not null)::int,
    case when owner_id is null then 'none' else 'included' end;
end
$seed$;

-- Summary of what is there now (counts only, no personal data).
with live as (select o.* from orders o join users u on u.id = o.customer_id where o.public_code like 'DEMO-%' and u.firebase_uid <> 'demo-archive')
select 'orders' as what, count(*) as n from live
union all select 'orders ' || status, count(*) from live group by status
union all select 'orders retired (demo-archive)', count(*) from orders o join users u on u.id = o.customer_id where o.public_code like 'DEMO-%' and u.firebase_uid = 'demo-archive'
union all select 'couriers', count(*) from couriers where phone_e164 like '+21600%'
union all select 'zones active', count(*) from zones where code like 'demo-%' and active
union all select 'slots', count(*) from slots s join zones z on z.id = s.zone_id where z.code like 'demo-%'
union all select 'users', count(*) from users where firebase_uid like 'demo-%' and firebase_uid <> 'demo-archive'
union all select 'active price tables (unchanged)', count(*) from price_tables where status = 'active'
order by 1;

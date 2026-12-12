import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TERMS_VERSION } from "../src/lib/terms";

// Shop pickup address and CSV import (#190) on the real app and a migrated throwaway
// Postgres. Only Firebase token verification is faked. Never point at production.
// The suite makes its own price table active and restores the previous one; orders
// stay (append-only history), zones are deactivated afterwards.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `si${Date.now()}`;

vi.mock("../src/lib/auth/firebase", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/firebase")>();
  return {
    ...original,
    // "Bearer tok-<firebase uid>"
    verifyIdToken: vi.fn(async (token: string) => {
      if (!token.startsWith("tok-")) throw Object.assign(new Error("bad"), { code: "auth/argument-error" });
      return { uid: token.slice(4), auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: "phone" } };
    }),
  };
});

type Who = "member" | "otherMember" | "admin" | "customer" | "bareMember";

describe.skipIf(!hasDb)("shop pickup address and CSV import (#190)", () => {
  let dbModule: typeof import("@workspace/db");
  let flagsModule: typeof import("../src/lib/flags");
  let app: import("express").Express;
  const userId: Partial<Record<Who, string>> = {};
  const shop = { main: "", other: "", bare: "" };
  const zoneId: Record<string, string> = {};
  const zone = (s: string) => `${run}-${s}`;
  let previouslyActive: string[] = [];
  let tableId = "";
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const as = (who: Who, r: request.Test) => r.set("Authorization", `Bearer tok-${run}-${who}`);
  const setFlags = async (values: Record<string, unknown>) => {
    await q("delete from runtime_config where key = any($1)", [Object.keys(values)]);
    for (const [key, value] of Object.entries(values)) {
      await q("insert into runtime_config (key, value) values ($1, $2)", [key, JSON.stringify(value)]);
    }
    flagsModule.flags.reset();
  };
  const slot = async (zoneKey: string, capacity: number) =>
    (
      await q<{ id: string }>(
        "insert into slots (zone_id, starts_at, ends_at, capacity) values ($1, now() + make_interval(hours => 48, secs => $2), now() + interval '50 hours', $3) returning id",
        [zoneId[zoneKey], ++n, capacity],
      )
    ).rows[0].id;
  const pickupBody = {
    governorate: "Tunis",
    delegation: "La Marsa",
    landmark: "Dépôt derrière la station Total",
    street: "Rue 3",
    zoneCode: zone("a"),
    contactName: "Hela Shop",
    contactPhone: "20 111 222",
  };
  const putPickup = (who: Who, shopId: string, body: object) =>
    as(who, request(app).put(`/api/v1/shops/${shopId}/pickup-address`).send(body));
  const importRows = (who: Who, shopId: string, body: object) =>
    as(
      who,
      request(app)
        .post(`/api/v1/shops/${shopId}/imports`)
        .send({ termsVersion: TERMS_VERSION, ...body }),
    );
  const goodRow = (ref: string, extra: object = {}) => ({
    externalRef: ref,
    recipientName: "Leila Ben Ali",
    recipientPhone: "+216 98 765 432",
    governorate: "Ariana",
    landmark: "En face de la pharmacie",
    zoneCode: zone("b"),
    size: "small",
    codMillimes: "",
    ...extra,
  });
  const slotBooked = async (slotId: string) =>
    Number((await q<{ booked: number }>("select booked from slots where id = $1", [slotId])).rows[0].booked);
  const shopOrders = async (shopId: string) =>
    Number((await q<{ c: string }>("select count(*) c from orders where shop_id = $1", [shopId])).rows[0].c);

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    flagsModule = await import("../src/lib/flags");
    app = (await import("../src/app")).default;
    for (const key of ["main", "other", "bare"] as const) {
      shop[key] = (await q<{ id: string }>("insert into shops (name) values ($1) returning id", [`${run} ${key}`])).rows[0].id;
    }
    for (const who of ["member", "otherMember", "admin", "customer", "bareMember"] as const) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${who}`]);
      userId[who] = rows[0].id;
      const grant = (role: string, shopId: string | null) =>
        q("insert into user_roles (user_id, role, shop_id) values ($1, $2, $3)", [rows[0].id, role, shopId]);
      if (who === "member") await grant("shop_member", shop.main);
      if (who === "otherMember") await grant("shop_member", shop.other);
      if (who === "bareMember") await grant("shop_member", shop.bare);
      if (who === "admin") await grant("admin", null);
      if (who === "customer") await grant("customer", null);
    }
    // a: the shop's zone; b: served; c: inactive; d: active but not in the pilot.
    for (const key of ["a", "b", "c", "d"]) {
      zoneId[key] = (
        await q<{ id: string }>(
          "insert into zones (code, name_fr, name_ar, name_en, active) values ($1, 'Z', 'م', 'Z', $2) returning id",
          [zone(key), key !== "c"],
        )
      ).rows[0].id;
    }
    previouslyActive = (
      await q<{ id: string }>("update price_tables set status = 'archived' where status = 'active' returning id")
    ).rows.map((r) => r.id);
    tableId = (await q<{ id: string }>("insert into price_tables (name, status) values ($1, 'active') returning id", [run]))
      .rows[0].id;
    // a → b: small 7 TND, medium 9 TND; no large price (route_not_served).
    for (const [size, amount] of [
      ["small", 7000],
      ["medium", 9000],
    ] as const) {
      await q(
        "insert into prices (price_table_id, from_zone_id, to_zone_id, size, amount_millimes) values ($1, $2, $3, $4, $5)",
        [tableId, zoneId.a, zoneId.b, size, amount],
      );
    }
    await setFlags({ booking: true, pilot_cities: [zone("a"), zone("b"), zone("c")], shop_cod: true });
  });

  afterAll(async () => {
    if (tableId) await q("update price_tables set status = 'archived' where id = $1", [tableId]);
    if (previouslyActive.length) await q("update price_tables set status = 'active' where id = any($1)", [previouslyActive]);
    await q("delete from runtime_config where key in ('booking', 'pilot_cities', 'shop_cod')");
    for (const id of Object.values(zoneId)) await q("update zones set active = false where id = $1", [id]);
    await dbModule?.pool.end();
  });

  it("sets and reads the shop's pickup address, audited, for its members and admins only", async () => {
    expect((await as("member", request(app).get(`/api/v1/shops/${shop.main}/pickup-address`))).body).toEqual({ address: null });
    expect((await putPickup("member", shop.main, { ...pickupBody, contactPhone: "123" })).body.details.invalid).toEqual([
      "contactPhone",
    ]);
    expect((await putPickup("member", shop.main, { ...pickupBody, zoneCode: zone("c") })).body.details.invalid).toEqual([
      "zoneCode",
    ]);
    const res = await putPickup("member", shop.main, pickupBody);
    expect(res.status).toBe(200);
    expect(res.body.address).toEqual({
      zoneCode: zone("a"),
      governorate: "Tunis",
      delegation: "La Marsa",
      area: null,
      landmark: "Dépôt derrière la station Total",
      street: "Rue 3",
      pin: null,
      contactName: "Hela Shop",
      contactPhoneE164: "+21620111222",
    });
    expect((await as("admin", request(app).get(`/api/v1/shops/${shop.main}/pickup-address`))).body.address.zoneCode).toBe(
      zone("a"),
    );
    expect((await as("otherMember", request(app).get(`/api/v1/shops/${shop.main}/pickup-address`))).status).toBe(404);
    expect((await putPickup("otherMember", shop.main, pickupBody)).status).toBe(404);
    expect((await as("customer", request(app).get(`/api/v1/shops/${shop.main}/pickup-address`))).status).toBe(403);
    const audit = await q<{ actor_role: string; summary: unknown }>(
      "select actor_role, summary from audit_events where action = 'shop.pickup_address_set' and entity_id = $1",
      [shop.main],
    );
    expect(audit.rows).toEqual([{ actor_role: "shop_member", summary: { zoneCode: zone("a") } }]);
  });

  it("flags every planted error in a 200-row file, writes nothing on a dry run, then imports the valid rows once", async () => {
    const slotId = await slot("a", 300);
    // Planted errors, by row index (0-based): the expected { field, code } of each.
    const planted: Record<number, [object, { field: string; code: string }]> = {
      3: [{ externalRef: "" }, { field: "externalRef", code: "required" }],
      17: [{ externalRef: "has space" }, { field: "externalRef", code: "invalid_format" }],
      25: [{ recipientName: "  " }, { field: "recipientName", code: "required" }],
      40: [{ recipientPhone: "12345" }, { field: "recipientPhone", code: "invalid_phone" }],
      55: [{ recipientPhone: "+33612345678" }, { field: "recipientPhone", code: "invalid_phone" }],
      61: [{ governorate: "" }, { field: "governorate", code: "required" }],
      77: [{ landmark: "x".repeat(201) }, { field: "landmark", code: "too_long" }],
      88: [{ zoneCode: "nowhere" }, { field: "zoneCode", code: "unknown_zone" }],
      99: [{ zoneCode: zone("c") }, { field: "zoneCode", code: "zone_not_served" }],
      101: [{ zoneCode: zone("d") }, { field: "zoneCode", code: "zone_not_served" }],
      120: [{ size: "huge" }, { field: "size", code: "invalid_size" }],
      133: [{ size: "large" }, { field: "zoneCode", code: "route_not_served" }],
      150: [{ codMillimes: "12.5" }, { field: "codMillimes", code: "invalid_amount" }],
      161: [{ codMillimes: -5 }, { field: "codMillimes", code: "invalid_amount" }],
      177: [{ codMillimes: 600000 }, { field: "codMillimes", code: "cod_too_high" }],
      190: [{ externalRef: `${run}-dup` }, { field: "externalRef", code: "duplicate_in_file" }],
      191: [{ externalRef: `${run}-dup` }, { field: "externalRef", code: "duplicate_in_file" }],
    };
    const rows = Array.from({ length: 200 }, (_, i) =>
      goodRow(`${run}-${i}`, {
        ...(i % 2 ? { size: "Medium", codMillimes: 45000 } : {}),
        ...(planted[i]?.[0] ?? {}),
      }),
    );
    const bookedBefore = await slotBooked(slotId);

    const dry = await importRows("member", shop.main, { dryRun: true, slotId, rows });
    expect(dry.status).toBe(200);
    const invalidRows = dry.body.rows.filter((r: { status: string }) => r.status === "invalid");
    expect(invalidRows.map((r: { row: number }) => r.row - 1)).toEqual(Object.keys(planted).map(Number));
    for (const r of invalidRows) expect(r.errors).toContainEqual(planted[r.row - 1][1]);
    expect(dry.body.counts).toEqual({ rows: 200, created: 0, wouldCreate: 183, duplicate: 0, invalid: 17, failed: 0 });
    expect(dry.body.rows[1]).toMatchObject({ status: "would_create", priceMillimes: 9000 });
    expect(await shopOrders(shop.main)).toBe(0);
    expect(await slotBooked(slotId)).toBe(bookedBefore);
    expect(JSON.stringify(dry.body)).not.toMatch(/Leila|98765432|pharmacie/i); // no personal data echoed

    const real = await importRows("member", shop.main, { dryRun: false, slotId, rows });
    expect(real.body.counts).toEqual({ rows: 200, created: 183, wouldCreate: 0, duplicate: 0, invalid: 17, failed: 0 });
    expect(await shopOrders(shop.main)).toBe(183);
    expect(await slotBooked(slotId)).toBe(bookedBefore + 183);
    const created = real.body.rows.find((r: { row: number }) => r.row === 2);
    const stored = await q<{
      customer_id: string;
      external_ref: string;
      price_millimes: number;
      cod_millimes: number;
      size: string;
      pickup: { recipientName: string; landmark: string };
      dropoff: { recipientPhoneE164: string };
      terms_version: string;
    }>(
      "select customer_id, external_ref, price_millimes, cod_millimes, size, pickup, dropoff, terms_version from orders where id = $1",
      [created.orderId],
    );
    expect(stored.rows[0]).toMatchObject({
      customer_id: userId.member,
      external_ref: `${run}-1`,
      price_millimes: 9000,
      cod_millimes: 45000,
      size: "medium",
      pickup: { recipientName: "Hela Shop", landmark: "Dépôt derrière la station Total" },
      dropoff: { recipientPhoneE164: "+21698765432" },
      terms_version: TERMS_VERSION,
    });
    const events = await q("select actor_role from order_events where order_id = $1", [created.orderId]);
    expect(events.rows).toEqual([{ actor_role: "shop_member" }]);
    const sms = await q("select 1 from outbox where kind = 'sms' and dedupe_key like $1", [`order:${created.orderId}:booked:%`]);
    expect(sms.rowCount).toBeGreaterThan(0);
    const audit = await q<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where action = 'shop.import' and entity_id = $1",
      [shop.main],
    );
    expect(audit.rows.at(-1)?.summary).toMatchObject({ rows: 200, created: 183, invalid: 17 });

    // Re-importing the same file creates nothing twice.
    const again = await importRows("member", shop.main, { dryRun: false, slotId, rows });
    expect(again.body.counts).toEqual({ rows: 200, created: 0, wouldCreate: 0, duplicate: 183, invalid: 17, failed: 0 });
    expect(again.body.rows[1]).toMatchObject({ status: "duplicate", orderId: created.orderId, publicCode: created.publicCode });
    expect(await shopOrders(shop.main)).toBe(183);
    expect(await slotBooked(slotId)).toBe(bookedBefore + 183);
  });

  it("imports partially when the slot fills up, and previews it on a dry run", async () => {
    const slotId = await slot("a", 3);
    const rows = Array.from({ length: 5 }, (_, i) => goodRow(`${run}-cap-${i}`));
    const dry = await importRows("admin", shop.main, { dryRun: true, slotId, rows });
    expect(dry.body.rows.map((r: { status: string }) => r.status)).toEqual([
      "would_create",
      "would_create",
      "would_create",
      "failed",
      "failed",
    ]);
    const real = await importRows("admin", shop.main, { dryRun: false, slotId, rows });
    expect(real.body.rows.map((r: { status: string }) => r.status)).toEqual([
      "created",
      "created",
      "created",
      "failed",
      "failed",
    ]);
    expect(real.body.rows[4].errors).toEqual([{ field: "row", code: "slot_full" }]);
    expect(await slotBooked(slotId)).toBe(3);
    // The failed rows can be imported later into another slot; the others are duplicates.
    const later = await importRows("admin", shop.main, { dryRun: false, slotId: await slot("a", 10), rows });
    expect(later.body.rows.map((r: { status: string }) => r.status)).toEqual([
      "duplicate",
      "duplicate",
      "duplicate",
      "created",
      "created",
    ]);
  });

  it("refuses cash on delivery while shop_cod is off", async () => {
    await setFlags({ shop_cod: false });
    try {
      const res = await importRows("member", shop.main, {
        dryRun: true,
        slotId: await slot("a", 5),
        rows: [goodRow(`${run}-cod`, { codMillimes: 1000 }), goodRow(`${run}-nocod`, { codMillimes: 0 })],
      });
      expect(res.body.rows.map((r: { status: string }) => r.status)).toEqual(["invalid", "would_create"]);
      expect(res.body.rows[0].errors).toEqual([{ field: "codMillimes", code: "cod_not_enabled" }]);
    } finally {
      await setFlags({ shop_cod: true });
    }
  });

  it("rejects the whole file when the request itself is not acceptable", async () => {
    const slotId = await slot("a", 5);
    const rows = [goodRow(`${run}-req`)];
    expect((await importRows("bareMember", shop.bare, { dryRun: true, slotId, rows })).body.details.reason).toBe(
      "pickup_address_missing",
    );
    expect(
      (await importRows("member", shop.main, { dryRun: true, slotId, rows, termsVersion: "2000-01-01" })).body.details.reason,
    ).toBe("terms_outdated");
    expect(
      (await importRows("member", shop.main, { dryRun: true, slotId: await slot("b", 5), rows })).body.details.invalid,
    ).toEqual(["slotId"]);
    expect((await importRows("member", shop.main, { dryRun: true, slotId, rows: [] })).status).toBe(400);
    const tooMany = Array.from({ length: 501 }, (_, i) => goodRow(`${run}-many-${i}`));
    expect((await importRows("member", shop.main, { dryRun: true, slotId, rows: tooMany })).status).toBe(400);
    expect((await importRows("otherMember", shop.main, { dryRun: true, slotId, rows })).status).toBe(404);
    expect((await importRows("customer", shop.main, { dryRun: true, slotId, rows })).status).toBe(403);
    expect((await importRows("member", randomUUID(), { dryRun: true, slotId, rows })).status).toBe(404);

    await setFlags({ booking: false });
    try {
      expect((await importRows("member", shop.main, { dryRun: true, slotId, rows })).status).toBe(503);
    } finally {
      await setFlags({ booking: true });
    }
    await q("update shops set active = false where id = $1", [shop.main]);
    try {
      expect((await importRows("member", shop.main, { dryRun: true, slotId, rows })).body.details.reason).toBe("shop_inactive");
    } finally {
      await q("update shops set active = true where id = $1", [shop.main]);
    }
  });
});

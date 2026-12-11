import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Audited contact reveal (#104) on the real app and a migrated throwaway Postgres.
// Only Firebase token verification is faked. Never point at production. Orders and
// audit rows are append-only and stay; the zone is deactivated afterwards.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `rv${Date.now()}`;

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

const snapshot = (name: string, phone: string) => ({
  governorate: "Ariana",
  delegation: "Ariana Ville",
  area: "Ennasr 2",
  landmark: "En face de la pharmacie",
  street: "Rue 12",
  lat: null,
  lng: null,
  recipientName: name,
  recipientPhoneE164: phone,
});

type Who = "ops" | "support" | "admin" | "customer" | "courier";

describe.skipIf(!hasDb)("ops contact reveal (#104)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: import("express").Express;
  const userId: Partial<Record<Who, string>> = {};
  const ids = { zone: "", table: "", order: "" };
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const reveal = (who: Who | null, orderId: string, body: object = { reason: "call_recipient" }) => {
    const r = request(app).post(`/api/v1/ops/orders/${orderId}/contact-reveal`).send(body);
    return who ? r.set("Authorization", `Bearer tok-${run}-${who}`) : r;
  };
  const audits = async (orderId: string) =>
    (
      await q<{ actor_id: string; actor_role: string; summary: unknown }>(
        "select actor_id, actor_role, summary from audit_events where action = 'order.contact_reveal' and entity_id = $1 order by occurred_at",
        [orderId],
      )
    ).rows;

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    for (const role of ["ops", "support", "admin", "customer", "courier"] as const) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${role}`]);
      userId[role] = rows[0].id;
      await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, role]);
    }
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run,
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
    ids.order = (
      await q<{ id: string }>(
        `insert into orders (public_code, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes)
         values ($1, $2, $3, $3, $4, $5, 'small', $6, 7000) returning id`,
        [
          `RV-${Date.now().toString(36).toUpperCase()}`,
          userId.customer,
          ids.zone,
          JSON.stringify(snapshot("Sami Sender", "+21620111222")),
          JSON.stringify(snapshot("Leila Ben Ali", "+21698765432")),
          ids.table,
        ],
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    if (ids.zone) await q("update zones set active = false where id = $1", [ids.zone]);
    await dbModule?.pool.end();
  });

  it("returns the full contact details to staff and audits each reveal with the reason only", async () => {
    const res = await reveal("ops", ids.order);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      pickup: { recipientName: "Sami Sender", recipientPhoneE164: "+21620111222", street: "Rue 12" },
      delivery: { recipientName: "Leila Ben Ali", recipientPhoneE164: "+21698765432", landmark: "En face de la pharmacie" },
    });
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect((await reveal("support", ids.order, { reason: "dispute" })).status).toBe(200);
    expect((await reveal("admin", ids.order, { reason: "failed_attempt" })).status).toBe(200);

    const rows = await audits(ids.order);
    expect(rows).toEqual([
      { actor_id: userId.ops, actor_role: "ops", summary: { reason: "call_recipient" } },
      { actor_id: userId.support, actor_role: "support", summary: { reason: "dispute" } },
      { actor_id: userId.admin, actor_role: "admin", summary: { reason: "failed_attempt" } },
    ]);
    expect(JSON.stringify(rows)).not.toContain("98765432"); // the audit never holds the data
  });

  it("refuses non-staff (403), anonymous (401), missing reasons (400) and unknown orders (404), without auditing", async () => {
    const before = (await audits(ids.order)).length;
    expect((await reveal("customer", ids.order)).status).toBe(403);
    expect((await reveal("courier", ids.order)).status).toBe(403);
    expect((await reveal(null, ids.order)).status).toBe(401);
    expect((await reveal("ops", ids.order, {})).status).toBe(400);
    expect((await reveal("ops", ids.order, { reason: "curiosity" })).status).toBe(400);
    expect((await reveal("ops", randomUUID())).status).toBe(404);
    expect((await reveal("ops", "not-a-uuid")).status).toBe(404);
    expect(await audits(ids.order)).toHaveLength(before);
  });
});

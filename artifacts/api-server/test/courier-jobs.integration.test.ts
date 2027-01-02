import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Courier app API (#177) on the real app and a migrated throwaway Postgres. Only
// Firebase token verification is faked. Never point at production. Orders, events
// and audit rows are append-only and stay; couriers and the zone are deactivated.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `cj${Date.now()}`;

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

const snapshot = (name: string) => ({
  governorate: "Ariana",
  delegation: null,
  area: null,
  landmark: "Pharmacie",
  street: "Rue 7",
  lat: null,
  lng: null,
  recipientName: name,
  recipientPhoneE164: "+21698765432",
});

type Who = "courier" | "rival" | "noProfile" | "customer" | "ops";

describe.skipIf(!hasDb)("courier shifts, jobs and status changes (#177)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: import("express").Express;
  let tracking: typeof import("../src/lib/tracking");
  const userId: Partial<Record<Who, string>> = {};
  const ids = { zone: "", table: "", courier: "", rival: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const as = (who: Who, r: request.Test, key: string | null = randomUUID()) => {
    const authed = r.set("Authorization", `Bearer tok-${run}-${who}`);
    return key ? authed.set("Idempotency-Key", key) : authed;
  };
  const shift = (who: Who, action: "start" | "end") => as(who, request(app).post(`/api/v1/courier/shift/${action}`));
  const jobs = (who: Who) => as(who, request(app).get("/api/v1/courier/jobs"), null);
  const status = (who: Who, orderId: string, body: object, key?: string) =>
    as(who, request(app).post(`/api/v1/courier/jobs/${orderId}/status`).send(body), key ?? randomUUID());
  /** An order assigned to `courierId`, optionally with a delivery code; returns its id and code. */
  const assignedOrder = async (courierId: string, withCode = true) => {
    const { rows } = await q<{ id: string }>(
      `insert into orders (public_code, status, version, customer_id, courier_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes, cod_millimes)
       values ($1, 'assigned', 1, $2, $3, $4, $4, $5, $6, 'small', $7, 7000, 45000) returning id`,
      [
        `${run}-${++n}`.toUpperCase(),
        userId.customer,
        courierId,
        ids.zone,
        JSON.stringify(snapshot("Sami Sender")),
        JSON.stringify(snapshot("Leila Recipient")),
        ids.table,
      ],
    );
    const id = rows[0].id;
    await q(
      "insert into order_events (order_id, seq, from_status, to_status, actor_role) values ($1, 1, null, 'booked', 'customer'), ($1, 2, 'booked', 'assigned', 'ops')",
      [id],
    );
    const code = withCode ? await tracking.issueDeliveryCode(dbModule.db, id) : null;
    return { id, code };
  };

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    tracking = await import("../src/lib/tracking");
    for (const who of ["courier", "rival", "noProfile", "customer", "ops"] as const) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${who}`]);
      userId[who] = rows[0].id;
      const role = who === "customer" ? null : who === "ops" ? "ops" : "courier";
      if (role) await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, role]);
    }
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run,
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
    for (const who of ["courier", "rival"] as const) {
      ids[who] = (
        await q<{ id: string }>("insert into couriers (name, phone_e164, user_id) values ($1, $2, $3) returning id", [
          `${run} ${who}`,
          `+2165${String(Date.now() + n++).slice(-7)}`,
          userId[who],
        ])
      ).rows[0].id;
    }
  });

  afterAll(async () => {
    await q("update couriers set active = false where id = any($1)", [[ids.courier, ids.rival]]);
    if (ids.zone) await q("update zones set active = false where id = $1", [ids.zone]);
    await dbModule?.pool.end();
  });

  it("starts and ends one shift at a time", async () => {
    const started = await shift("rival", "start");
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({ id: expect.any(String), endedAt: null });
    expect((await shift("rival", "start")).body.details.reason).toBe("shift_open");
    const ended = await shift("rival", "end");
    expect(ended.status).toBe(200);
    expect(ended.body.endedAt).not.toBeNull();
    expect((await shift("rival", "end")).body.details.reason).toBe("no_open_shift");
    // Idempotent replay: the same key returns the stored answer, no second shift.
    const key = randomUUID();
    const first = await as("rival", request(app).post("/api/v1/courier/shift/start"), key);
    const replay = await as("rival", request(app).post("/api/v1/courier/shift/start"), key);
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(first.body);
    await shift("rival", "end");
  });

  it("lists only the courier's own unfinished jobs, with what they need at the door", async () => {
    const mine = await assignedOrder(ids.courier);
    const theirs = await assignedOrder(ids.rival);
    const res = await jobs("courier");
    expect(res.status).toBe(200);
    const listed = res.body.items.map((j: { id: string }) => j.id);
    expect(listed).toContain(mine.id);
    expect(listed).not.toContain(theirs.id);
    expect(res.body.items.find((j: { id: string }) => j.id === mine.id)).toMatchObject({
      status: "assigned",
      version: 1,
      codMillimes: 45000,
      // What was booked, so the courier can check the parcel at pickup (#540).
      weightBracket: "w2",
      needsDeliveryCode: true,
      delivery: { recipientName: "Leila Recipient", recipientPhoneE164: "+21698765432", landmark: "Pharmacie" },
    });
    expect(JSON.stringify(res.body)).not.toMatch(/deliveryCodeHash|scrypt/);
  });

  it("shows no pickup fee for an order booked before the payer choice (#465)", async () => {
    const fresh = await assignedOrder(ids.courier);
    const legacy = await assignedOrder(ids.courier);
    await q("update orders set legacy_fee_rule = true where id = $1", [legacy.id]);
    const items = (await jobs("courier")).body.items as { id: string; payer: string; collectAtPickupMillimes: number }[];
    expect(items.find((j) => j.id === fresh.id)).toMatchObject({ payer: "sender", collectAtPickupMillimes: 7000 });
    expect(items.find((j) => j.id === legacy.id)).toMatchObject({ payer: "sender", collectAtPickupMillimes: 0 });
  });

  it("runs pickup, departure and delivery with the code, and replays safely", async () => {
    const job = await assignedOrder(ids.courier);
    expect((await status("courier", job.id, { to: "picked_up", version: 1 })).body.details.reason).toBe("not_on_shift");
    await shift("courier", "start");
    const pickKey = randomUUID();
    const picked = await status("courier", job.id, { to: "picked_up", version: 1 }, pickKey);
    expect(picked.body).toMatchObject({ status: "picked_up", version: 2 });
    const replay = await status("courier", job.id, { to: "picked_up", version: 1 }, pickKey);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(picked.body);
    expect((await status("courier", job.id, { to: "in_transit", version: 2 })).body.status).toBe("in_transit");
    expect((await status("courier", job.id, { to: "delivered", version: 3 })).status).toBe(400); // code required
    const wrong = await status("courier", job.id, {
      to: "delivered",
      version: 3,
      deliveryCode: job.code === "000000" ? "111111" : "000000",
    });
    expect(wrong.status).toBe(409);
    expect(wrong.body.details).toMatchObject({ reason: "wrong_delivery_code", attemptsLeft: 4 });
    const doneKey = randomUUID();
    const done = await status("courier", job.id, { to: "delivered", version: 3, deliveryCode: job.code }, doneKey);
    expect(done.body).toEqual({ id: job.id, status: "delivered", version: 4 });
    // The answer kept with the Idempotency-Key (replayed for 48 h) holds no contact data.
    const stored = await q<{ response_body: unknown }>(
      "select response_body from idempotency_keys where user_id = $1 and key = $2",
      [userId.courier, doneKey],
    );
    expect(stored.rows).toHaveLength(1);
    expect(JSON.stringify(stored.rows[0].response_body)).not.toMatch(/Leila|Sami|98765432|Rue 7|Pharmacie|recipient/i);
    expect((await jobs("courier")).body.items.map((j: { id: string }) => j.id)).not.toContain(job.id);
    const events = await q<{ to_status: string; actor_role: string }>(
      "select to_status, actor_role from order_events where order_id = $1 and seq > 2 order by seq",
      [job.id],
    );
    expect(events.rows).toEqual([
      { to_status: "picked_up", actor_role: "courier" },
      { to_status: "in_transit", actor_role: "courier" },
      { to_status: "delivered", actor_role: "courier" },
    ]);
  });

  it("locks the code after 5 wrong tries: the 6th answers 429", async () => {
    const job = await assignedOrder(ids.courier);
    await status("courier", job.id, { to: "picked_up", version: 1 });
    await status("courier", job.id, { to: "in_transit", version: 2 });
    const wrongCode = job.code === "000000" ? "111111" : "000000";
    const left = [];
    for (let i = 0; i < 5; i++) {
      left.push(
        (await status("courier", job.id, { to: "delivered", version: 3, deliveryCode: wrongCode })).body.details.attemptsLeft,
      );
    }
    expect(left).toEqual([4, 3, 2, 1, 0]);
    const sixth = await status("courier", job.id, { to: "delivered", version: 3, deliveryCode: job.code });
    expect(sixth.status).toBe(429);
    expect(sixth.body.details.reason).toBe("delivery_code_locked");
    expect((await q("select status from orders where id = $1", [job.id])).rows[0]).toEqual({ status: "in_transit" });
  });

  it("never delivers without the code, even when a retry to in_transit races with the delivery (review #396)", async () => {
    const job = await assignedOrder(ids.courier);
    await status("courier", job.id, { to: "picked_up", version: 1 });
    await status("courier", job.id, { to: "in_transit", version: 2 });
    await status("courier", job.id, { to: "failed_attempt", version: 3, reason: "recipient_absent" });
    // From failed_attempt, a delivery with no code is refused up front (it used to reach the lifecycle check).
    const early = await status("courier", job.id, { to: "delivered", version: 5 });
    expect(early.status).toBe(400);
    expect(early.body.details.invalid).toEqual(["deliveryCode"]);
    // The race: a retry to in_transit (version 4) and a delivery without a code that
    // already expects the retry's version (5). Whatever the order, no code means no delivery.
    const [retry, deliver] = await Promise.all([
      status("courier", job.id, { to: "in_transit", version: 4 }),
      status("courier", job.id, { to: "delivered", version: 5 }),
    ]);
    expect(retry.body.status).toBe("in_transit");
    expect(deliver.status).toBe(400);
    expect((await q("select status from orders where id = $1", [job.id])).rows[0]).toEqual({ status: "in_transit" });
    // With the right code it goes through.
    expect((await status("courier", job.id, { to: "delivered", version: 5, deliveryCode: job.code })).body.status).toBe(
      "delivered",
    );
  });

  it("records a failed attempt and a return with a reason; delivers without a code when none was issued", async () => {
    const job = await assignedOrder(ids.courier);
    await status("courier", job.id, { to: "picked_up", version: 1 });
    await status("courier", job.id, { to: "in_transit", version: 2 });
    expect((await status("courier", job.id, { to: "failed_attempt", version: 3 })).status).toBe(400);
    expect((await status("courier", job.id, { to: "failed_attempt", version: 3, reason: "recipient_absent" })).body.status).toBe(
      "failed_attempt",
    );
    expect((await status("courier", job.id, { to: "returned", version: 4, reason: "returned_to_sender" })).body.status).toBe(
      "returned",
    );
    const noCode = await assignedOrder(ids.courier, false);
    expect((await jobs("courier")).body.items.find((j: { id: string }) => j.id === noCode.id).needsDeliveryCode).toBe(false);
    await status("courier", noCode.id, { to: "picked_up", version: 1 });
    await status("courier", noCode.id, { to: "in_transit", version: 2 });
    expect((await status("courier", noCode.id, { to: "delivered", version: 3 })).body.status).toBe("delivered");
  });

  it("refuses other couriers' orders (404), stale versions, skipped steps and non-couriers", async () => {
    const theirs = await assignedOrder(ids.rival);
    expect((await status("courier", theirs.id, { to: "picked_up", version: 1 })).status).toBe(404);
    expect((await status("courier", randomUUID(), { to: "picked_up", version: 1 })).status).toBe(404);
    const job = await assignedOrder(ids.courier);
    expect((await status("courier", job.id, { to: "picked_up", version: 0 })).body.details.reason).toBe("stale_version");
    expect((await status("courier", job.id, { to: "delivered", version: 1, deliveryCode: job.code })).body.details.reason).toBe(
      "transition_not_allowed",
    );
    expect((await status("courier", job.id, { to: "cancelled", version: 1 })).status).toBe(400);
    expect(
      (
        await as(
          "courier",
          request(app).post(`/api/v1/courier/jobs/${job.id}/status`).send({ to: "picked_up", version: 1 }),
          null,
        )
      ).status,
    ).toBe(400); // no Idempotency-Key
    const missing = await jobs("noProfile");
    expect(missing.status).toBe(403);
    expect(missing.body.details.reason).toBe("courier_profile_missing");
    for (const who of ["customer", "ops"] as const) expect((await jobs(who)).status).toBe(403);
    await shift("courier", "end");
  });
});

import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Data export and account deletion (#165) on the real app and a migrated throwaway
// Postgres. Firebase is faked: token verification, and the disable/delete calls are
// recorded. Never point at production. Orders and audit rows are append-only and
// stay; the zone is deactivated afterwards.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `ad${Date.now()}`;

const firebase = vi.hoisted(() => ({
  disabled: [] as string[],
  deleted: [] as string[],
  failDelete: false,
}));

vi.mock("../src/lib/auth/firebase", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/firebase")>();
  return {
    ...original,
    // "Bearer tok-<firebase uid>" (signed in 5 s ago), "Bearer old-<firebase uid>" (10 minutes ago, #417)
    verifyIdToken: vi.fn(async (token: string) => {
      const age = token.startsWith("tok-") ? 5 : token.startsWith("old-") ? 600 : null;
      if (age === null) throw Object.assign(new Error("bad"), { code: "auth/argument-error" });
      return { uid: token.slice(4), auth_time: Math.floor(Date.now() / 1000) - age, firebase: { sign_in_provider: "phone" } };
    }),
    disableFirebaseUser: vi.fn(async (uid: string) => {
      firebase.disabled.push(uid);
    }),
    deleteFirebaseUser: vi.fn(async (uid: string) => {
      if (firebase.failDelete) throw Object.assign(new Error("down"), { code: "app/network-error" });
      firebase.deleted.push(uid);
    }),
  };
});

const snapshot = (name: string, phone: string) => ({
  governorate: "Ariana",
  delegation: null,
  area: null,
  landmark: "Pharmacie",
  street: "Rue 7",
  lat: null,
  lng: null,
  recipientName: name,
  recipientPhoneE164: phone,
});

describe.skipIf(!hasDb)("data export and account deletion (#165)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: import("express").Express;
  let account: typeof import("../src/lib/privacy/account");
  const ids = { zone: "", table: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const as = (uid: string, r: request.Test) => r.set("Authorization", `Bearer tok-${uid}`);
  const phone = () => `+2162${String(Date.now() + n++).slice(-7)}`;

  /** A customer with an address, a deleted address, a quote and an order with its timeline. */
  async function customer(name: string, orderStatus = "delivered", role = "customer") {
    const uid = `${run}${name}`;
    const user = (
      await q<{ id: string }>("insert into users (firebase_uid, phone_e164, lang, name) values ($1, $2, 'fr', $1) returning id", [
        uid,
        phone(),
      ])
    ).rows[0].id;
    await q("insert into user_roles (user_id, role) values ($1, $2)", [user, role]);
    const address = async (recipient: string | null, deleted: boolean) =>
      (
        await q<{ id: string }>(
          `insert into addresses (user_id, governorate, landmark, street, zone_id, recipient_name, recipient_phone_e164, deleted_at)
           values ($1, 'Ariana', 'Pharmacie', 'Rue 7', $2, $3, $4, $5) returning id`,
          [user, ids.zone, recipient, recipient === null ? null : phone(), deleted ? new Date() : null],
        )
      ).rows[0].id;
    const live = await address(`${name} Home`, false);
    // Saved since ADR 0025: an own address with no contact (#462).
    const gone = await address(null, true);
    const quote = (
      await q<{ id: string }>(
        `insert into quotes (user_id, price_table_id, from_zone_id, to_zone_id, pickup_address_id, delivery_address_id, size, delivery_fee_millimes, total_millimes, expires_at)
         values ($1, $2, $3, $3, $4, $4, 'small', 7000, 7000, now() + interval '30 minutes') returning id`,
        [user, ids.table, ids.zone, live],
      )
    ).rows[0].id;
    const order = (
      await q<{ id: string }>(
        `insert into orders (public_code, status, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes, quote_id)
         values ($1, $2, $3, $4, $4, $5, $6, 'small', $7, 7000, $8) returning id`,
        [
          `${run}-${++n}`.toUpperCase(),
          orderStatus,
          user,
          ids.zone,
          JSON.stringify(snapshot(`${name} Sender`, "+21620000001")),
          JSON.stringify(snapshot(`${name} Recipient`, "+21620000002")),
          ids.table,
          quote,
        ],
      )
    ).rows[0].id;
    await q(
      "insert into order_events (order_id, seq, to_status, actor_id, actor_role) values ($1, 1, 'booked', $2, 'customer')",
      [order, user],
    );
    await q("insert into payment_customers (user_id, provider_customer_id) values ($1, $2)", [user, `cus_${run}_${name}${n}`]);
    const application = (
      await q<{ id: string }>(
        `insert into courier_applications (user_id, name, phone_e164, zone_id, vehicle, status)
         values ($1, $2, $3, $4, 'scooter', 'withdrawn') returning id`,
        [user, `${name} Applicant`, phone(), ids.zone],
      )
    ).rows[0].id;
    await q("insert into courier_documents (application_id, type, storage_path) values ($1, 'national_id', $2)", [
      application,
      `applications/${application}/secret-id.jpg`,
    ]);
    return { uid, user, live, gone, quote, order, application };
  }
  const userRow = async (id: string) =>
    (
      await q<{
        firebase_uid: string;
        phone_e164: string | null;
        lang: string | null;
        name: string | null;
        deleted_at: Date | null;
        tokens_valid_after: Date | null;
      }>("select firebase_uid, phone_e164, lang, name, deleted_at, tokens_valid_after from users where id = $1", [id])
    ).rows[0];
  const count = async (table: string, column: string, id: string) =>
    Number((await q<{ c: string }>(`select count(*) c from ${table} where ${column} = $1`, [id])).rows[0].c);

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    account = await import("../src/lib/privacy/account");
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run,
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
  });

  afterAll(async () => {
    if (ids.zone) await q("update zones set active = false where id = $1", [ids.zone]);
    await dbModule?.pool.end();
  });

  it("exports every own record, deleted addresses included, and nobody else's", async () => {
    const me = await customer("Amel");
    const other = await customer("Bassem");
    const res = await as(me.uid, request(app).get("/api/v1/me/export"));
    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toBe('attachment; filename="dropi-data.json"');
    expect(res.headers["cache-control"]).toBe("private, no-store");
    const body = res.body;
    expect(body.account).toMatchObject({ id: me.user, lang: "fr", name: me.uid, roles: ["customer"] });
    expect(body.account.phoneE164).toMatch(/^\+2162/);
    expect(body.addresses.map((a: { id: string }) => a.id).sort()).toEqual([me.live, me.gone].sort());
    expect(body.addresses.find((a: { id: string }) => a.id === me.gone)).toMatchObject({
      deletedAt: expect.any(String),
      recipientName: null,
      recipientPhoneE164: null,
    });
    expect(body.quotes.map((x: { id: string }) => x.id)).toEqual([me.quote]);
    expect(body.orders).toHaveLength(1);
    expect(body.orders[0].order).toMatchObject({ id: me.order, pickup: { recipientName: "Amel Sender" } });
    expect(body.orders[0].events).toEqual([expect.objectContaining({ seq: 1, toStatus: "booked" })]);
    expect(body.paymentCustomers).toEqual([
      expect.objectContaining({ provider: "stripe", customerId: expect.stringMatching(new RegExp(`^cus_${run}_Amel`)) }),
    ]);
    expect(body.courierApplications).toEqual([
      expect.objectContaining({
        id: me.application,
        name: "Amel Applicant",
        status: "withdrawn",
        vehicle: "scooter",
        zoneCode: run,
        documents: [expect.objectContaining({ type: "national_id", status: "pending", deletedAt: null })],
      }),
    ]);
    // Document metadata only: never the storage path (or a signed URL).
    expect(JSON.stringify(body)).not.toMatch(/secret-id|storagePath|applications\//);
    const text = JSON.stringify(body);
    for (const id of [other.user, other.order, other.live, other.quote, "Bassem"]) expect(text).not.toContain(id);
  });

  it("refuses without confirmation, with an order in progress, and for staff accounts", async () => {
    const busy = await customer("Chiraz", "in_transit");
    const staff = await customer("Dali", "delivered", "ops");
    const del = (uid: string, body: object) => as(uid, request(app).post("/api/v1/me/deletion").send(body));
    expect((await del(busy.uid, {})).status).toBe(400);
    expect((await del(busy.uid, { confirm: false })).status).toBe(400);
    const inProgress = await del(busy.uid, { confirm: true });
    expect(inProgress.status).toBe(409);
    expect(inProgress.body.details.reason).toBe("orders_in_progress");
    expect((await del(staff.uid, { confirm: true })).body.details.reason).toBe("staff_account");
    for (const who of [busy, staff]) expect((await userRow(who.user)).deleted_at).toBeNull();
    expect(firebase.disabled).not.toContain(busy.uid);
  });

  it("needs a sign-in from the last 5 minutes (#417)", async () => {
    const me = await customer("Ghada");
    const stale = await request(app)
      .post("/api/v1/me/deletion")
      .set("Authorization", `Bearer old-${me.uid}`)
      .send({ confirm: true });
    expect(stale.status).toBe(401);
    expect(stale.body.details.reason).toBe("reauth_required");
    expect((await userRow(me.user)).deleted_at).toBeNull();
    expect(firebase.disabled).not.toContain(me.uid);
    // The export does not need it (#417 scope: deletion only).
    expect((await request(app).get("/api/v1/me/export").set("Authorization", `Bearer old-${me.uid}`)).status).toBe(200);
    expect((await as(me.uid, request(app).post("/api/v1/me/deletion").send({ confirm: true }))).status).toBe(202);
  });

  it("closes the account at once, then anonymises it after the grace period, once", async () => {
    const me = await customer("Emna");
    const res = await as(me.uid, request(app).post("/api/v1/me/deletion").send({ confirm: true }));
    expect(res.status).toBe(202);
    const days = (Date.parse(res.body.anonymiseAfter) - Date.parse(res.body.deletedAt)) / 86_400_000;
    expect(days).toBe(account.ACCOUNT_DELETION_GRACE_DAYS);
    expect(firebase.disabled).toContain(me.uid);
    const closed = await userRow(me.user);
    expect(closed.deleted_at).not.toBeNull();
    expect(closed.tokens_valid_after).not.toBeNull();
    expect((await as(me.uid, request(app).get("/api/v1/me"))).status).toBe(401);
    expect((await as(me.uid, request(app).get("/api/v1/me/export"))).status).toBe(401);

    // Within the grace period nothing is anonymised (support can still restore).
    await account.purgeDeletedAccounts();
    expect((await userRow(me.user)).phone_e164).not.toBeNull();
    expect(firebase.deleted).not.toContain(me.uid);

    await q("update users set deleted_at = now() - interval '15 days' where id = $1", [me.user]);
    await account.purgeDeletedAccounts();
    expect(firebase.deleted).toContain(me.uid);
    const gone = await userRow(me.user);
    expect(gone).toMatchObject({ firebase_uid: `deleted:${me.user}`, phone_e164: null, lang: null, name: null });
    expect(await count("addresses", "user_id", me.user)).toBe(0);
    expect(await count("quotes", "user_id", me.user)).toBe(0);
    expect(await count("user_roles", "user_id", me.user)).toBe(0);
    // The users row is anonymised, not deleted, so the cascade from #110 never fires: deleted explicitly.
    expect(await count("payment_customers", "user_id", me.user)).toBe(0);
    // Courier applications follow their own 12-month rule (retention register).
    expect(await count("courier_applications", "user_id", me.user)).toBe(1);
    // The order stays (accounting; anonymised after 12 months by the retention job).
    const order = await q<{ customer_id: string; quote_id: string | null }>(
      "select customer_id, quote_id from orders where id = $1",
      [me.order],
    );
    expect(order.rows[0]).toEqual({ customer_id: me.user, quote_id: null });
    const audits = await q<{ action: string; actor_role: string; summary: unknown }>(
      "select action, actor_role, summary from audit_events where entity_type = 'user' and entity_id = $1 and action like 'user.%' order by occurred_at, id",
      [me.user],
    );
    expect(audits.rows.map((a) => [a.action, a.actor_role])).toEqual([
      ["user.delete_requested", "customer"],
      ["user.anonymised", "system"],
    ]);

    // Idempotent: a second run leaves it alone.
    const deletedBefore = firebase.deleted.filter((u) => u === me.uid).length;
    await account.purgeDeletedAccounts();
    expect(firebase.deleted.filter((u) => u === me.uid).length).toBe(deletedBefore);
  });

  it("leaves the account untouched when Firebase fails, so the next run retries", async () => {
    const me = await customer("Farah");
    await as(me.uid, request(app).post("/api/v1/me/deletion").send({ confirm: true }));
    await q("update users set deleted_at = now() - interval '20 days' where id = $1", [me.user]);
    firebase.failDelete = true;
    try {
      await expect(account.purgeDeletedAccounts()).rejects.toThrow();
    } finally {
      firebase.failDelete = false;
    }
    expect((await userRow(me.user)).phone_e164).not.toBeNull();
    expect(await count("addresses", "user_id", me.user)).toBe(2);
    await account.purgeDeletedAccounts();
    expect((await userRow(me.user)).phone_e164).toBeNull();
  });
});

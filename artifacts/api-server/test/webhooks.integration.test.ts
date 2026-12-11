import { createHash, createHmac, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import type https from "node:https";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Shop webhooks (#194, ADR 0021) on the real app and a migrated throwaway Postgres
// (never production): management on the shop API, enqueue inside applyTransition, and
// the delivery batch with Standard Webhooks signatures, retries and disabling. The
// receiver is a fake https.request; DNS is a fake public resolver.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `WH${Date.now().toString(36).toUpperCase()}`;
const snapshot = { governorate: "Tunis", landmark: "Près de la poste", recipientName: "R", recipientPhoneE164: "+21620000000" };
const MASTER = randomBytes(32).toString("base64");

const flagState = { webhooks: true };
vi.mock("../src/lib/flags", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/flags")>();
  return { ...original, flags: { ...original.flags, get: async () => ({ ...original.defaultFlags, ...flagState }) } };
});

let ipCounter = Math.floor(Math.random() * 2 ** 20);
const freshIp = () => `10.98.${(ipCounter >> 8) & 255}.${ipCounter++ & 255}`;
const publicResolver = async () => [{ address: "93.184.216.34", family: 4 }];

type Received = { headers: Record<string, string>; body: string };
/** A receiver answering `statuses` in turn (the last one repeats) and recording each request. */
function receiver(statuses: number[], received: Received[] = []) {
  let i = 0;
  const fake = ((
    options: https.RequestOptions,
    onResponse: (res: EventEmitter & { statusCode: number; destroy: () => void }) => void,
  ) => {
    const req = new EventEmitter() as EventEmitter & {
      write: (b: string) => void;
      end: () => void;
      destroy: (e?: Error) => void;
    };
    let body = "";
    req.write = (b) => {
      body += b;
    };
    req.destroy = (e) => e && req.emit("error", e);
    req.end = () => {
      received.push({ headers: options.headers as Record<string, string>, body });
      const status = statuses[Math.min(i++, statuses.length - 1)];
      const res = Object.assign(new EventEmitter(), { statusCode: status, destroy: () => {} });
      onResponse(res);
      res.emit("end");
    };
    return req;
  }) as unknown as typeof https.request;
  return { request: fake, received };
}

/** Standard Webhooks verification, as a shop would do it. */
function verify(secret: string, h: Record<string, string>, body: string): boolean {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${h["webhook-id"]}.${h["webhook-timestamp"]}.${body}`).digest("base64");
  return h["webhook-signature"].split(" ").some((s) => s === `v1,${expected}`);
}

describe.skipIf(!hasDb)("shop webhooks (#194)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: import("express").Express;
  let wh: typeof import("../src/lib/webhooks");
  let svc: typeof import("../src/lib/orders/apply-transition");
  const ids = { shopA: "", shopB: "", user: "", ops: "", zone: "", table: "" };
  const keys = { a: "", b: "", readOnly: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const api = (method: "get" | "post" | "delete", path: string, key: string) =>
    request(app)[method](`/api/shop-api/v1${path}`).set("X-Forwarded-For", freshIp()).set("Authorization", `Bearer ${key}`);
  const subscribe = (key: string, url = "https://shop.example/hooks/dropi") =>
    api("post", "/webhooks", key).send({ url, events: ["order.status_changed"] });
  const newKey = async (shopId: string, scopes: string[]) => {
    const secret = `dsk_live_${randomBytes(32).toString("base64url")}`;
    await q(
      "insert into shop_api_keys (shop_id, name, key_prefix, key_hash, scopes, created_by) values ($1, 'k', $2, $3, $4, $5)",
      [shopId, secret.slice(0, 21), createHash("sha256").update(secret).digest("hex"), scopes, ids.user],
    );
    return secret;
  };
  const newOrder = async (shopId: string | null) => {
    const code = `${run}-${++n}`;
    const { rows } = await q<{ id: string }>(
      `insert into orders (public_code, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes, shop_id, external_ref)
       values ($1, $2, $3, $3, $4, $4, 'small', $5, 7000, $6, $7) returning id`,
      [code, ids.user, ids.zone, JSON.stringify(snapshot), ids.table, shopId, shopId ? `WC-${n}` : null],
    );
    await q(
      "insert into order_events (order_id, seq, to_status, actor_id, actor_role) values ($1, 1, 'booked', $2, 'customer')",
      [rows[0].id, ids.user],
    );
    return rows[0].id;
  };
  const cancel = (orderId: string) =>
    svc.applyTransition({ orderId, expectedVersion: 0, to: "cancelled", actor: { role: "ops", userId: ids.ops } });
  const outboxFor = async (subscriptionId: string) =>
    (
      await q<{
        id: number;
        dedupe_key: string;
        status: string;
        attempts: number;
        last_error: string | null;
        next_attempt_at: Date;
      }>("select * from outbox where kind = 'webhook' and payload->>'subscriptionId' = $1 order by id", [subscriptionId])
    ).rows;
  const batch = (subId: string, statuses: number[], now?: Date, received: Received[] = []) =>
    wh.runWebhookBatch({
      key: wh.signingKey()!,
      now,
      dedupeKeyPrefix: `webhook:${subId}:`,
      deliver: { resolve: publicResolver, request: receiver(statuses, received).request },
    });

  beforeAll(async () => {
    process.env.WEBHOOK_SIGNING_KEY = MASTER;
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    wh = await import("../src/lib/webhooks");
    svc = await import("../src/lib/orders/apply-transition");
    const shop = async (name: string) =>
      (await q<{ id: string }>("insert into shops (name) values ($1) returning id", [name])).rows[0].id;
    ids.shopA = await shop(`${run} A`);
    ids.shopB = await shop(`${run} B`);
    ids.user = (await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-u`])).rows[0].id;
    ids.ops = (await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-ops`])).rows[0].id;
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run.toLowerCase(),
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
    keys.a = await newKey(ids.shopA, ["webhooks:manage"]);
    keys.b = await newKey(ids.shopB, ["webhooks:manage", "orders:read"]);
    keys.readOnly = await newKey(ids.shopA, ["orders:read"]);
  });

  afterAll(async () => {
    delete process.env.WEBHOOK_SIGNING_KEY;
    if (ids.zone) await q("update zones set active = false where id = $1", [ids.zone]);
    await q("update shops set active = false where name like $1", [`${run}%`]);
    await dbModule?.pool.end();
  });

  it("creates a subscription: secret shown once and never stored, creation audited", async () => {
    const res = await subscribe(keys.a);
    expect(res.status).toBe(201);
    const { subscription, secret } = res.body as { subscription: { id: string }; secret: string };
    expect(subscription).toMatchObject({
      url: "https://shop.example/hooks/dropi",
      events: ["order.status_changed"],
      active: true,
      disabledReason: null,
    });
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(secret).toBe(wh.deriveSecret(wh.signingKey()!, subscription.id, 1));
    const { rows } = await q("select * from webhook_subscriptions where id = $1", [subscription.id]);
    expect(JSON.stringify(rows[0])).not.toContain(secret.slice(6));
    const audit = await q<{ actor_role: string; summary: Record<string, unknown> }>(
      "select actor_role, summary from audit_events where action = 'webhook.create' and entity_id = $1",
      [subscription.id],
    );
    expect(audit.rows).toEqual([
      { actor_role: "shop_api_key", summary: { shopId: ids.shopA, host: "shop.example", events: ["order.status_changed"] } },
    ]);

    const list = await api("get", "/webhooks", keys.a);
    expect(list.status).toBe(200);
    expect((list.body as { items: { id: string }[] }).items.map((s) => s.id)).toContain(subscription.id);
  });

  it("refuses unsafe URLs, unknown or duplicate events and extra fields", async () => {
    for (const url of [
      "http://shop.example/h",
      "https://10.0.0.5/h",
      "https://localhost/h",
      "https://u:p@shop.example/h",
      "not a url",
    ]) {
      const res = await subscribe(keys.a, url);
      expect(res.status, url).toBe(400);
      expect(res.body.code).toBe("validation_failed");
    }
    const bad = [
      { url: "https://shop.example/h", events: [] },
      { url: "https://shop.example/h", events: ["order.created"] },
      { url: "https://shop.example/h", events: ["order.status_changed", "order.status_changed"] },
      { url: "https://shop.example/h", events: ["order.status_changed"], secret: "mine" },
    ];
    for (const body of bad) expect((await api("post", "/webhooks", keys.a).send(body)).status).toBe(400);
  });

  it("needs the webhooks:manage scope; another shop's subscription is a 404", async () => {
    expect((await api("get", "/webhooks", keys.readOnly)).status).toBe(403);
    const created = (await subscribe(keys.a)).body as { subscription: { id: string } };
    const id = created.subscription.id;
    expect((await api("delete", `/webhooks/${id}`, keys.b)).status).toBe(404);
    expect((await api("post", `/webhooks/${id}/rotate-secret`, keys.b)).status).toBe(404);
    expect((await api("get", `/webhooks/${id}/deliveries`, keys.b)).status).toBe(404);
    expect((await api("get", "/webhooks/not-a-uuid/deliveries", keys.a)).status).toBe(404);
    const listB = (await api("get", "/webhooks", keys.b)).body as { items: unknown[] };
    expect(listB.items).toEqual([]);
    expect((await api("delete", `/webhooks/${id}`, keys.a)).status).toBe(204);
    expect((await api("delete", `/webhooks/${id}`, keys.a)).status).toBe(404);
  });

  it("allows at most 5 subscriptions per shop", async () => {
    const live = ((await api("get", "/webhooks", keys.b)).body as { items: unknown[] }).items.length;
    for (let i = live; i < 5; i++) expect((await subscribe(keys.b)).status).toBe(201);
    const res = await subscribe(keys.b);
    expect(res.status).toBe(409);
    expect(res.body.details).toMatchObject({ reason: "too_many_subscriptions", limit: 5 });
    const items = ((await api("get", "/webhooks", keys.b)).body as { items: { id: string }[] }).items;
    for (const s of items) await api("delete", `/webhooks/${s.id}`, keys.b);
  });

  it("answers 503 while the deployment has no signing key", async () => {
    delete process.env.WEBHOOK_SIGNING_KEY;
    try {
      const res = await api("get", "/webhooks", keys.a);
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("unavailable");
    } finally {
      process.env.WEBHOOK_SIGNING_KEY = MASTER;
    }
  });

  it("a status change enqueues one signed, personal-data-free event per subscription and delivers it", async () => {
    const { subscription, secret } = (await subscribe(keys.b, "https://erp.example/in")).body as {
      subscription: { id: string };
      secret: string;
    };
    const orderId = await newOrder(ids.shopB);
    await cancel(orderId);
    const rows = await outboxFor(subscription.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].dedupe_key).toMatch(new RegExp(`^webhook:${subscription.id}:\\d+$`));

    const received: Received[] = [];
    const result = await batch(subscription.id, [204], undefined, received);
    expect(result).toMatchObject({ sent: 1, retried: 0, failed: 0 });
    expect(received).toHaveLength(1);
    const { headers, body } = received[0];
    const event = JSON.parse(body) as Record<string, unknown> & { data: Record<string, unknown> };
    expect(event).toMatchObject({ type: "order.status_changed", apiVersion: "2026-12-11" });
    expect(event.data).toMatchObject({
      orderId,
      externalRef: expect.stringMatching(/^WC-/),
      status: "cancelled",
      previousStatus: "booked",
    });
    expect(headers["webhook-id"]).toBe(event.id);
    expect(headers["content-type"]).toBe("application/json");
    expect(verify(secret, headers, body)).toBe(true);
    // Exactly these fields: no name, phone, address or amount can slip in.
    expect(Object.keys(event).sort()).toEqual(["apiVersion", "createdAt", "data", "id", "type"]);
    expect(Object.keys(event.data).sort()).toEqual([
      "externalRef",
      "occurredAt",
      "orderId",
      "previousStatus",
      "publicCode",
      "status",
    ]);
    expect(body).not.toMatch(/Tunis|poste|\+216/);
    expect((await outboxFor(subscription.id))[0].status).toBe("sent");

    const log = await api("get", `/webhooks/${subscription.id}/deliveries`, keys.b);
    expect(log.body.items).toEqual([expect.objectContaining({ eventId: event.id, attempt: 1, statusCode: 204, error: null })]);
    await api("delete", `/webhooks/${subscription.id}`, keys.b);
  });

  it("enqueues nothing while the flag is off, for orders without a shop, or for another shop", async () => {
    const { subscription } = (await subscribe(keys.b)).body as { subscription: { id: string } };
    flagState.webhooks = false;
    try {
      await cancel(await newOrder(ids.shopB));
    } finally {
      flagState.webhooks = true;
    }
    await cancel(await newOrder(null));
    await cancel(await newOrder(ids.shopA));
    expect(await outboxFor(subscription.id)).toEqual([]);
    await api("delete", `/webhooks/${subscription.id}`, keys.b);
  });

  it("retries failures with backoff and the same webhook-id, then gives up after 8 attempts", async () => {
    const { subscription } = (await subscribe(keys.b)).body as { subscription: { id: string } };
    await cancel(await newOrder(ids.shopB));
    let now = new Date(Date.now() + 1000);
    const ids_: string[] = [];
    for (let attempt = 1; attempt <= 8; attempt++) {
      const received: Received[] = [];
      const result = await batch(subscription.id, [500], now, received);
      ids_.push(received[0].headers["webhook-id"]);
      const [row] = await outboxFor(subscription.id);
      expect(row.attempts).toBe(attempt);
      if (attempt < 8) {
        expect(result.retried).toBe(1);
        expect(row).toMatchObject({ status: "pending", last_error: "http_500" });
        expect(row.next_attempt_at.getTime() - now.getTime()).toBe(wh.backoffMs(attempt));
        // Not due yet: nothing is sent before the backoff elapses.
        expect((await batch(subscription.id, [500], new Date(now.getTime() + 1000))).retried).toBe(0);
        now = new Date(row.next_attempt_at.getTime() + 1);
      } else {
        expect(row.status).toBe("failed");
      }
    }
    expect(new Set(ids_).size).toBe(1);
    // About 45 hours of retries: under the 3-day threshold, so the subscription stays active.
    const [sub] = (await q("select active from webhook_subscriptions where id = $1", [subscription.id])).rows;
    expect(sub).toEqual({ active: true });
    await api("delete", `/webhooks/${subscription.id}`, keys.b);
  });

  it("410 Gone disables the subscription; enabling it again resumes new events", async () => {
    const { subscription } = (await subscribe(keys.b)).body as { subscription: { id: string } };
    await cancel(await newOrder(ids.shopB));
    expect(await batch(subscription.id, [410])).toMatchObject({ failed: 1 });
    const disabled = ((await api("get", "/webhooks", keys.b)).body as { items: Record<string, unknown>[] }).items.find(
      (s) => s.id === subscription.id,
    );
    expect(disabled).toMatchObject({ active: false, disabledReason: "gone" });
    await cancel(await newOrder(ids.shopB));
    expect(await outboxFor(subscription.id)).toHaveLength(1); // nothing enqueued while disabled

    const enabled = await api("post", `/webhooks/${subscription.id}/enable`, keys.b);
    expect(enabled.body).toMatchObject({ active: true, disabledReason: null });
    await cancel(await newOrder(ids.shopB));
    expect(await outboxFor(subscription.id)).toHaveLength(2);
    await api("delete", `/webhooks/${subscription.id}`, keys.b);
  });

  it("disables a subscription after 3 days of failures", async () => {
    const { subscription } = (await subscribe(keys.b)).body as { subscription: { id: string } };
    await cancel(await newOrder(ids.shopB));
    await q("update webhook_subscriptions set failing_since = now() - interval '3 days 1 minute' where id = $1", [
      subscription.id,
    ]);
    expect(await batch(subscription.id, [503])).toMatchObject({ failed: 1, retried: 0 });
    const [row] = (await q("select active, disabled_reason from webhook_subscriptions where id = $1", [subscription.id])).rows;
    expect(row).toEqual({ active: false, disabled_reason: "failing" });
    await api("delete", `/webhooks/${subscription.id}`, keys.b);
  });

  it("rotation signs with both secrets for 24 hours, then only the new one", async () => {
    const { subscription, secret: oldSecret } = (await subscribe(keys.b)).body as {
      subscription: { id: string };
      secret: string;
    };
    const rotated = await api("post", `/webhooks/${subscription.id}/rotate-secret`, keys.b);
    expect(rotated.status).toBe(200);
    const newSecret = rotated.body.secret as string;
    expect(newSecret).not.toBe(oldSecret);

    await cancel(await newOrder(ids.shopB));
    const received: Received[] = [];
    await batch(subscription.id, [200], undefined, received);
    expect(verify(oldSecret, received[0].headers, received[0].body)).toBe(true);
    expect(verify(newSecret, received[0].headers, received[0].body)).toBe(true);

    await cancel(await newOrder(ids.shopB));
    const later: Received[] = [];
    await batch(subscription.id, [200], new Date(Date.now() + 25 * 3600 * 1000), later);
    expect(verify(newSecret, later[0].headers, later[0].body)).toBe(true);
    expect(verify(oldSecret, later[0].headers, later[0].body)).toBe(false);
    await api("delete", `/webhooks/${subscription.id}`, keys.b);
  });

  it("deleting a subscription drops its pending deliveries", async () => {
    const { subscription } = (await subscribe(keys.b)).body as { subscription: { id: string } };
    await cancel(await newOrder(ids.shopB));
    await api("delete", `/webhooks/${subscription.id}`, keys.b);
    expect((await outboxFor(subscription.id)).map((r) => [r.status, r.last_error])).toEqual([["failed", "subscription_deleted"]]);
  });
});

import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The real applyTransition() (#143) against Postgres, driven by random sequences of
// attempts (#144): the stored status and history must match the transition map,
// step for step. A few runs in CI (each run is one order); never production.
const hasDb = Boolean(process.env.DATABASE_URL);
const RUNS = Number(process.env.PROPERTY_DB_RUNS ?? 15);
const run = `P${Date.now().toString(36).toUpperCase()}`;
const snapshot = { governorate: "Sfax", landmark: "Près du stade", recipientName: "R", recipientPhoneE164: "+21620000001" };

describe.skipIf(!hasDb)("order lifecycle properties on Postgres (#144)", () => {
  let dbModule: typeof import("@workspace/db");
  let svc: typeof import("../src/lib/orders/apply-transition");
  let map: typeof import("../src/lib/orders/transitions");
  const ids = { customer: "", ops: "", courierUser: "", courier: "", zone: "", table: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    svc = await import("../src/lib/orders/apply-transition");
    map = await import("../src/lib/orders/transitions");
    const user = async (s: string) =>
      (await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${s}`])).rows[0].id;
    ids.customer = await user("customer");
    ids.ops = await user("ops");
    ids.courierUser = await user("courier");
    ids.courier = (
      await q<{ id: string }>("insert into couriers (name, phone_e164, user_id) values ('C', $1, $2) returning id", [
        `+2165${String(Date.now()).slice(-7)}`,
        ids.courierUser,
      ])
    ).rows[0].id;
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run.toLowerCase(),
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
  });

  afterAll(async () => {
    if (ids.zone) await q("update zones set active = false where id = $1", [ids.zone]);
    await dbModule?.pool.end();
  });

  it("stores exactly the transitions the map allows, with a chained history", async () => {
    const roles = ["customer", "courier", "ops"] as const;
    const statuses = Object.keys(map.TRANSITIONS);
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ to: fc.constantFrom(...statuses), role: fc.constantFrom(...roles) }), { maxLength: 12 }),
        async (steps) => {
          const { rows } = await q<{ id: string }>(
            `insert into orders (public_code, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes)
             values ($1, $2, $3, $3, $4, $4, 'small', $5, 7000) returning id`,
            [`${run}-${++n}`, ids.customer, ids.zone, JSON.stringify(snapshot), ids.table],
          );
          const orderId = rows[0].id;
          await q("insert into order_events (order_id, seq, to_status, actor_role) values ($1, 1, 'booked', 'customer')", [
            orderId,
          ]);

          let expected = "booked";
          let version = 0;
          const userOf = { customer: ids.customer, courier: ids.courierUser, ops: ids.ops };
          for (const { to, role } of steps) {
            const allowed = map.canTransition(expected as never, to as never, role);
            try {
              const order = await svc.applyTransition({
                orderId,
                expectedVersion: version,
                to: to as never,
                actor: { role, userId: userOf[role] },
                ...(to === "assigned" ? { courierId: ids.courier } : {}),
              });
              expect(allowed).toBe(true);
              expected = order.status;
              version = order.version;
            } catch (err) {
              // Every refusal is one the map refuses too (409; a courier on an unassigned order is 404).
              expect(allowed).toBe(false);
              expect([404, 409]).toContain((err as { status?: number }).status);
            }
          }

          const stored = await q<{ status: string; version: number }>("select status, version from orders where id = $1", [
            orderId,
          ]);
          expect(stored.rows[0]).toEqual({ status: expected, version });
          const history = (
            await q<{ seq: number; from_status: string | null; to_status: string }>(
              "select seq, from_status, to_status from order_events where order_id = $1 order by seq",
              [orderId],
            )
          ).rows;
          expect(history).toHaveLength(version + 1);
          history.forEach((e, i) => {
            expect(e.seq).toBe(i + 1);
            expect(e.from_status).toBe(i === 0 ? null : history[i - 1].to_status);
          });
          expect(history.at(-1)!.to_status).toBe(expected);
        },
      ),
      { numRuns: RUNS },
    );
  });
});

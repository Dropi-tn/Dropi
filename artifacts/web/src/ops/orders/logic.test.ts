import type { OpsOrder } from "@workspace/api-client-react";
import { describe, expect, it } from "vitest";
import {
  canAssign,
  mergeOrders,
  MOVE_REASONS,
  movesFor,
  OPS_MOVES,
  orderByCodePath,
  orderHandoff,
  readOrderCode,
  readOrderHandoff,
  sortOrders,
  stillMatches,
  tunisToday,
} from "./logic";

const o = (id: string, version: number, extra: Partial<OpsOrder> = {}): OpsOrder => ({
  id,
  publicCode: `DRP-${id}`,
  status: "booked",
  version,
  courierId: null,
  pickupZoneCode: "z1",
  deliveryZoneCode: "z2",
  pickup: { governorate: "Tunis", delegation: null, area: null, recipientName: "M.", recipientPhone: "+216 ••• 456" },
  delivery: { governorate: "Sousse", delegation: null, area: null, recipientName: "A.", recipientPhone: "+216 ••• 789" },
  slot: null,
  size: "small",
  weightBracket: "w2",
  priceMillimes: 7000,
  codMillimes: 0,
  payer: "sender",
  deliveryAttempts: 0,
  maxDeliveryAttempts: 3,
  returnFeeMillimes: null,
  collectAtReturnMillimes: 0,
  amountDueMillimes: 0,
  createdAt: "2030-01-01T08:00:00Z",
  updatedAt: "2030-01-01T08:00:00Z",
  ...extra,
});

describe("ops moves (#159)", () => {
  it("every move has reason codes the API accepts", () => {
    for (const targets of Object.values(OPS_MOVES)) {
      for (const to of targets) {
        expect(MOVE_REASONS[to]?.length).toBeGreaterThan(0);
        for (const r of MOVE_REASONS[to]!) expect(r).toMatch(/^[a-z0-9_]{1,40}$/);
      }
    }
  });
  it("final statuses allow nothing; assignment only before pickup", () => {
    expect(OPS_MOVES.delivered).toEqual([]);
    expect(OPS_MOVES.cancelled).toEqual([]);
    expect(canAssign("booked") && canAssign("assigned")).toBe(true);
    expect(canAssign("picked_up")).toBe(false);
  });
  it("after the last delivery attempt, only the return is offered (#468)", () => {
    const at = (deliveryAttempts: number) => movesFor({ status: "failed_attempt", deliveryAttempts, maxDeliveryAttempts: 3 });
    expect(at(1)).toEqual(["in_transit", "returned"]);
    expect(at(2)).toEqual(["in_transit", "returned"]);
    expect(at(3)).toEqual(["returned"]);
    expect(movesFor({ status: "in_transit", deliveryAttempts: 3, maxDeliveryAttempts: 3 })).toEqual([
      "delivered",
      "failed_attempt",
    ]);
  });
});

describe("mergeOrders (#159)", () => {
  it("updates in place, never reorders, appends new orders, keeps the highest version", () => {
    const current = [o("a", 1), o("b", 1), o("c", 1)];
    const { rows, changed } = mergeOrders(current, [o("c", 3, { status: "assigned" }), o("c", 2), o("d", 1), o("a", 1)]);
    expect(rows.map((r) => r.id)).toEqual(["a", "b", "c", "d"]);
    expect(rows[2]).toMatchObject({ version: 3, status: "assigned" });
    expect([...changed].sort()).toEqual(["c", "d"]);
  });
  it("ignores an older version coming back in the overlap", () => {
    const { rows, changed } = mergeOrders([o("a", 5)], [o("a", 4)]);
    expect(rows[0].version).toBe(5);
    expect(changed.size).toBe(0);
  });
});

describe("sortOrders (#159)", () => {
  const rows = [
    o("x", 1, { slot: { id: "1", startsAt: "2030-01-01T10:00:00Z", endsAt: "2030-01-01T12:00:00Z" }, status: "delivered" }),
    o("y", 1, { slot: null, status: "booked" }),
    o("z", 1, { slot: { id: "2", startsAt: "2030-01-01T08:00:00Z", endsAt: "2030-01-01T10:00:00Z" }, status: "in_transit" }),
  ];
  it("by slot, orders without a slot last", () => {
    expect(sortOrders(rows, "slot", "ascending").map((r) => r.id)).toEqual(["z", "x", "y"]);
  });
  it("by status in lifecycle order, both directions", () => {
    expect(sortOrders(rows, "status", "ascending").map((r) => r.id)).toEqual(["y", "z", "x"]);
    expect(sortOrders(rows, "status", "descending").map((r) => r.id)).toEqual(["x", "z", "y"]);
  });
  it("does not modify its input", () => {
    sortOrders(rows, "code", "descending");
    expect(rows.map((r) => r.id)).toEqual(["x", "y", "z"]);
  });
});

it("tunisToday uses Tunis time", () => {
  expect(tunisToday(new Date("2030-01-01T23:30:00Z"))).toBe("2030-01-02");
});

describe("refresh of a filtered list (#632)", () => {
  const slot = (startsAt: string) => ({ id: "1", startsAt, endsAt: startsAt });
  const day = "2030-01-02";
  const filters = { status: "booked" as const, date: day };
  const here = slot("2030-01-02T09:00:00Z");

  it("updates a row that left the filter, and adds only orders that match", () => {
    const { rows, changed } = mergeOrders(
      [o("a", 1, { slot: here }), o("b", 1, { slot: here })],
      [o("a", 2, { status: "assigned", slot: here }), o("c", 1, { slot: here }), o("d", 3, { status: "delivered", slot: here })],
      (x) => stillMatches(x, filters),
    );
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      ["a", "assigned"],
      ["b", "booked"],
      ["c", "booked"],
    ]);
    expect([...changed]).toEqual(["a", "c"]);
  });
  it("compares the slot's day in Tunis, and leaves out orders without a slot like the API", () => {
    expect(stillMatches(o("a", 1, { slot: slot("2030-01-01T23:30:00Z") }), { date: day })).toBe(true); // 00:30 in Tunis
    expect(stillMatches(o("a", 1, { slot: slot("2030-01-02T23:30:00Z") }), { date: day })).toBe(false);
    expect(stillMatches(o("a", 1), { date: day })).toBe(false);
    expect(stillMatches(o("a", 1), {})).toBe(true);
  });
});

describe("finding an order by its code (#636)", () => {
  it("reads a typed or pasted code, and refuses anything else", () => {
    expect(readOrderCode("  drp-7k3m9q ")).toBe("DRP-7K3M9Q");
    for (const bad of ["", "DRP", "DRP 7K3M9Q", "DRP_7K3M9Q", "x".repeat(21), "+216 20 123 456"])
      expect(readOrderCode(bad)).toBeNull();
  });
  it("links to the orders page", () => expect(orderByCodePath("DRP-7K3M9Q")).toBe("/orders?code=DRP-7K3M9Q"));
});

it("hands an order over to the orders page, and ignores any other history state (#626)", () => {
  expect(readOrderHandoff(orderHandoff("42"))).toBe("42");
  for (const state of [null, undefined, "42", {}, { openOrder: 42 }, { openOrder: "" }, { supportQuery: "x" }])
    expect(readOrderHandoff(state)).toBeNull();
});

import { OrderStatus } from "@workspace/api-client-react";
import fr from "@workspace/i18n/catalogs/fr.json";
import { describe, expect, it } from "vitest";
import { activeOrders, FINAL_STATUSES, isFinal, nextStep, statusMessage, statusTone } from "./status";

// Customer-facing order statuses (#152).
describe("order statuses", () => {
  it("every API status has a label in the catalogs and a tone", () => {
    for (const s of Object.values(OrderStatus)) {
      expect(fr[`app.${statusMessage(s)}` as keyof typeof fr], s).toBeTruthy();
      expect(["progress", "done", "problem", "closed"]).toContain(statusTone(s));
    }
  });

  it("stops polling only on final statuses", () => {
    expect(FINAL_STATUSES).toEqual(["delivered", "returned", "cancelled"]);
    expect(isFinal("in_transit")).toBe(false);
    expect(isFinal("failed_attempt")).toBe(false); // a new attempt can follow
    expect(isFinal("delivered")).toBe(true);
  });

  it("picks the orders still in progress, newest first as listed, at most three", () => {
    const list = [
      { id: "a", status: "delivered" },
      { id: "b", status: "booked" },
      { id: "c", status: "cancelled" },
      { id: "d", status: "failed_attempt" },
      { id: "e", status: "in_transit" },
      { id: "f", status: "assigned" },
    ] as const;
    expect(activeOrders(list).map((o) => o.id)).toEqual(["b", "d", "e"]);
    expect(activeOrders(list, 1).map((o) => o.id)).toEqual(["b"]);
    expect(activeOrders(list, 0)).toEqual([]);
    expect(activeOrders([{ id: "x", status: "returned" }])).toEqual([]);
    expect(activeOrders([])).toEqual([]);
  });
});

describe("nextStep (#544)", () => {
  const base = {
    status: "booked" as const,
    slot: { startsAt: "2027-01-04T09:00:00Z" },
    pickupFeeMillimes: 0,
    amountDueMillimes: 0,
    returnFeeMillimes: null,
    deliveryAttempts: 0,
    maxDeliveryAttempts: 3,
  };
  const ids = (s: ReturnType<typeof nextStep>) => s.lines.map((l) => l.id);

  it("before pickup: the slot, the fee only when the sender pays it, then the link to share", () => {
    expect(ids(nextStep(base))).toEqual(["next.pickup.slot", "next.pickup.share"]);
    const paying = nextStep({ ...base, status: "assigned", pickupFeeMillimes: 8000 });
    expect(paying.title).toBe("next.assigned.title");
    expect(paying.lines[1]).toEqual({ id: "next.pickup.pay", amountMillimes: 8000 });
    expect(ids(nextStep({ ...base, slot: null }))).toEqual(["next.pickup.share"]);
  });

  it("on the way: what the recipient pays, or nothing", () => {
    expect(nextStep({ ...base, status: "in_transit", amountDueMillimes: 53000 }).lines).toEqual([
      { id: "next.recipientPays", amountMillimes: 53000 },
    ]);
    expect(ids(nextStep({ ...base, status: "picked_up" }))).toEqual(["next.recipientPaysNothing"]);
  });

  it("a missed delivery says whether another attempt comes", () => {
    const first = nextStep({ ...base, status: "failed_attempt", deliveryAttempts: 1 });
    expect(first.titleValues).toEqual({ n: 1, max: 3 });
    expect(ids(first)).toEqual(["next.failed.retry", "next.failed.fee"]);
    expect(ids(nextStep({ ...base, status: "failed_attempt", deliveryAttempts: 3 }))[0]).toBe("next.failed.last");
  });

  it("a return shows the fee to pay at hand-back, from the server", () => {
    expect(nextStep({ ...base, status: "returned", returnFeeMillimes: 3500 }).lines).toEqual([
      { id: "next.returned.pay", amountMillimes: 3500 },
    ]);
    expect(nextStep({ ...base, status: "returned" }).lines).toEqual([]);
  });

  it("closing lines for delivered and cancelled", () => {
    expect(nextStep({ ...base, status: "delivered" }).title).toBe("next.delivered.title");
    expect(ids(nextStep({ ...base, status: "cancelled" }))).toEqual(["next.cancelled.body"]);
  });
});

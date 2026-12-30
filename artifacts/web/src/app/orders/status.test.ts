import { OrderStatus } from "@workspace/api-client-react";
import fr from "@workspace/i18n/catalogs/fr.json";
import { describe, expect, it } from "vitest";
import { activeOrders, FINAL_STATUSES, isFinal, statusMessage, statusTone } from "./status";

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

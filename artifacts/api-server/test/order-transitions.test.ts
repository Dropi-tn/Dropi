import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({}));
const { canTransition, FINAL_STATUSES, nextStatuses, TRANSITIONS } = await import("../src/lib/orders/transitions");
type Status = keyof typeof TRANSITIONS;

// The order lifecycle map (#143): checked as a whole, so a careless edit shows up here.
const STATUSES = Object.keys(TRANSITIONS) as Status[];
const ROLES = ["customer", "courier", "ops", "admin", "system"] as const;

describe("order transitions (#143)", () => {
  it("covers every order status", async () => {
    const { ORDER_STATUSES } = await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
    expect([...STATUSES].sort()).toEqual([...ORDER_STATUSES].sort());
  });

  it("has no way out of a final status", () => {
    for (const status of FINAL_STATUSES) for (const role of ROLES) expect(nextStatuses(status, role)).toEqual([]);
  });

  it("reaches every status from booked", () => {
    const seen = new Set<Status>(["booked"]);
    const queue: Status[] = ["booked"];
    while (queue.length > 0) {
      for (const next of Object.keys(TRANSITIONS[queue.shift()!]) as Status[]) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    expect([...seen].sort()).toEqual([...STATUSES].sort());
  });

  it("lets a customer only cancel, and only before pickup", () => {
    const moves = STATUSES.flatMap((from) => nextStatuses(from, "customer").map((to) => `${from}->${to}`));
    expect(moves.sort()).toEqual(["assigned->cancelled", "booked->cancelled"]);
  });

  it("never lets a courier assign, unassign or cancel", () => {
    for (const from of STATUSES) {
      for (const to of ["assigned", "booked", "cancelled"] as const) expect(canTransition(from, to, "courier")).toBe(false);
    }
  });

  it("follows the delivery path, with retry or return after a failed attempt", () => {
    expect(canTransition("booked", "assigned", "ops")).toBe(true);
    expect(canTransition("assigned", "picked_up", "courier")).toBe(true);
    expect(canTransition("picked_up", "in_transit", "courier")).toBe(true);
    expect(canTransition("in_transit", "delivered", "courier")).toBe(true);
    expect(canTransition("in_transit", "failed_attempt", "courier")).toBe(true);
    expect(nextStatuses("failed_attempt", "courier").sort()).toEqual(["in_transit", "returned"]);
    expect(canTransition("booked", "delivered", "admin")).toBe(false);
    expect(canTransition("picked_up", "cancelled", "ops")).toBe(false);
  });

  it("gives jobs (system) no transition yet", () => {
    for (const from of STATUSES) expect(nextStatuses(from, "system")).toEqual([]);
  });
});

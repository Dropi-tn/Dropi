import { OrderStatus } from "@workspace/api-client-react";
import { describe, expect, it } from "vitest";
import { orderChanges, slotRefusal } from "./changes";

// Which changes the order screen offers (#154); same rules as the API (#153).
const SLOT = { id: "7", startsAt: "2026-12-14T09:00:00Z", endsAt: "2026-12-14T11:00:00Z" };
const DEADLINE = Date.parse("2026-12-14T07:00:00Z"); // two hours before
const BEFORE = DEADLINE - 60_000;

describe("orderChanges", () => {
  it("booked, before the cutoff: cancel and reschedule, with the deadline", () => {
    expect(orderChanges({ status: "booked", slot: SLOT }, 120, BEFORE)).toEqual({
      cancel: true,
      reschedule: true,
      deadline: new Date(DEADLINE),
      reason: null,
    });
  });

  it("assigned: only cancel, and says why", () => {
    expect(orderChanges({ status: "assigned", slot: SLOT }, 120, BEFORE)).toMatchObject({
      cancel: true,
      reschedule: false,
      reason: "orderChange.assigned",
    });
  });

  it.each(["booked", "assigned"] as const)("%s: still possible at the cutoff itself, not after it", (status) => {
    expect(orderChanges({ status, slot: SLOT }, 120, DEADLINE)?.cancel).toBe(true);
    expect(orderChanges({ status, slot: SLOT }, 120, DEADLINE + 1)).toMatchObject({
      cancel: false,
      reschedule: false,
      reason: "orderChange.tooLate",
    });
  });

  it("the server's refusal wins over a device clock that runs late", () => {
    expect(orderChanges({ status: "booked", slot: SLOT }, 120, BEFORE, true)?.reason).toBe("orderChange.tooLate");
  });

  it("no slot: no cutoff", () => {
    expect(orderChanges({ status: "booked", slot: null }, 120, BEFORE)).toEqual({
      cancel: true,
      reschedule: true,
      deadline: null,
      reason: null,
    });
  });

  it("every other status: nothing to change, and a reason unless the order is final", () => {
    for (const status of Object.values(OrderStatus)) {
      if (status === "booked" || status === "assigned") continue;
      const changes = orderChanges({ status, slot: SLOT }, 120, BEFORE);
      if (["delivered", "returned", "cancelled"].includes(status)) expect(changes, status).toBeNull();
      else expect(changes, status).toMatchObject({ cancel: false, reschedule: false, reason: "orderChange.pickedUp" });
    }
  });
});

describe("slotRefusal", () => {
  it("refuses the current slot and slots that start within the cutoff", () => {
    expect(slotRefusal(SLOT, "7", 120, BEFORE)).toBe("orderChange.slotIsCurrent");
    expect(slotRefusal(SLOT, "8", 120, DEADLINE)).toBe("orderChange.slotTooSoon");
    expect(slotRefusal(SLOT, "8", 120, BEFORE)).toBeNull();
    expect(slotRefusal(SLOT, undefined, 120, BEFORE)).toBeNull();
  });
});

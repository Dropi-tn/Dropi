import { describe, expect, it } from "vitest";
import type { OrderStatus } from "@workspace/api-client-react/fetch";
import { HOUSE_DOOR, journeyFor, journeyShape, SHOP_DOOR } from "./journey";

const ALL: OrderStatus[] = [
  "booked",
  "assigned",
  "picked_up",
  "in_transit",
  "failed_attempt",
  "delivered",
  "returned",
  "cancelled",
];

describe("tracking journey (#648)", () => {
  it("places the parcel and the courier by status", () => {
    expect(journeyFor("booked")).toMatchObject({ rider: null, parcel: "shop", badge: null });
    expect(journeyFor("assigned").rider).toBeLessThan(SHOP_DOOR); // still on the way to the shop
    expect(journeyFor("picked_up")).toMatchObject({ parcel: null, riding: false });
    expect(journeyFor("in_transit")).toMatchObject({ riding: true, parcel: null });
    const failed = journeyFor("failed_attempt");
    expect(failed.badge).toBe("alert");
    expect(Math.abs((failed.rider ?? 0) - HOUSE_DOOR)).toBeLessThan(1.5); // at the recipient's door
    expect(journeyFor("delivered")).toMatchObject({ parcel: "house", badge: "check", rider: null });
    expect(journeyFor("returned")).toMatchObject({ parcel: "shop", badge: "return" });
    expect(journeyFor("cancelled")).toMatchObject({ parcel: "shop", badge: "cross" });
  });

  it("draws every status without words, and animates only the ride", () => {
    const words = (s: { tag: string; children?: unknown[] }): boolean =>
      s.tag === "text" || (s.children ?? []).some((c) => words(c as { tag: string; children?: unknown[] }));
    for (const status of ALL) {
      const scene = journeyShape(status);
      expect(scene.tag).toBe("svg");
      expect(scene.attrs["aria-hidden"]).toBe("true");
      expect(words(scene)).toBe(false);
      const riding = JSON.stringify(scene).includes("street-journey");
      expect(riding).toBe(status === "in_transit");
    }
  });
});

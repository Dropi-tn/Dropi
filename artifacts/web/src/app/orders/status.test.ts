import { OrderStatus } from "@workspace/api-client-react";
import fr from "@workspace/i18n/catalogs/fr.json";
import { describe, expect, it } from "vitest";
import { FINAL_STATUSES, isFinal, statusMessage, statusTone } from "./status";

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
});

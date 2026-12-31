import { describe, expect, it } from "vitest";
import { needsProfile, readNext, withNext } from "./return-to";

const origin = "https://dropi.example";
const read = (next: string) => readNext(`?next=${encodeURIComponent(next)}`, origin);

describe("the page to come back to after sign-in (#633)", () => {
  it("keeps the app's and the console's pages, with their query", () => {
    for (const page of ["/app/orders/1f0c", "/app/courier", "/ops", "/ops/orders?date=2030-01-01&status=booked"]) {
      expect(read(page)).toBe(page);
      expect(readNext(new URL(withNext("/app/sign-in", page), origin).search, origin)).toBe(page);
    }
  });
  it("refuses other sites, other pages and scripts", () => {
    for (const bad of [
      "https://evil.example/app/orders",
      "//evil.example/app",
      "/\\evil.example/app",
      "\\\\evil.example/ops",
      "javascript:alert(1)",
      "data:text/html,/app/",
      "/app/../t/abc",
      "/application",
      "/opsy",
      "/",
      "",
      "https://",
    ]) {
      expect(read(bad), bad).toBeNull();
    }
    expect(readNext("", origin)).toBeNull();
    expect(readNext("?reason=session_revoked", origin)).toBeNull();
  });
  it("never comes back to the sign-in pages", () => {
    expect(read("/app/sign-in?next=/ops")).toBeNull();
    expect(read("/app/verify-phone")).toBeNull();
  });
  it("adds nothing without a page", () => {
    expect(withNext("/verify-phone", null)).toBe("/verify-phone");
  });
  it("knows the pages that need the profile first", () => {
    expect(needsProfile("/app/book/addresses")).toBe(true);
    expect(needsProfile("/app/orders?x=1")).toBe(true);
    expect(needsProfile("/app/courier")).toBe(false);
    expect(needsProfile("/ops/orders")).toBe(false);
  });
});

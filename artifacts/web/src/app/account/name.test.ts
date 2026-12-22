import { describe, expect, it } from "vitest";
import { cleanName } from "./name";

describe("account name (#496)", () => {
  it("trims, and accepts 1 to 120 characters", () => {
    expect(cleanName("  Amel Ben Salah ")).toBe("Amel Ben Salah");
    expect(cleanName("   ")).toBeNull();
    expect(cleanName("x".repeat(120))).toHaveLength(120);
    expect(cleanName("x".repeat(121))).toBeNull();
  });
  it("refuses control characters: the name is shown on one line", () => {
    expect(cleanName("Amel\tBen Salah")).toBeNull();
    expect(cleanName("Amel\nBen Salah")).toBeNull();
  });
});

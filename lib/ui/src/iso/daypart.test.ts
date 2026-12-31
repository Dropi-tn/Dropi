import { describe, expect, it } from "vitest";
import { daypart } from "./daypart";

// Tunis is UTC+1 all year (no summer time).
const at = (iso: string) => daypart(new Date(iso));

describe("daypart (#679)", () => {
  it("follows the hour in Tunis, not the device's zone", () => {
    expect(at("2027-01-15T11:00:00Z")).toBe("day"); // 12:00 in Tunis
    expect(at("2027-01-15T17:30:00Z")).toBe("night"); // 18:30 in Tunis, winter
    expect(at("2027-01-15T05:30:00Z")).toBe("night"); // 06:30, before a winter sunrise
    expect(at("2027-01-15T06:00:00Z")).toBe("day"); // 07:00
  });

  it("keeps summer evenings light longer", () => {
    expect(at("2027-06-20T17:30:00Z")).toBe("day"); // 18:30 in June
    expect(at("2027-06-20T19:00:00Z")).toBe("night"); // 20:00
    expect(at("2027-06-20T04:30:00Z")).toBe("day"); // 05:30
    expect(at("2027-06-20T03:30:00Z")).toBe("night"); // 04:30
  });

  it("changes at midnight in Tunis, whatever the month boundary in UTC", () => {
    expect(at("2026-12-31T23:30:00Z")).toBe("night"); // 00:30 on 1 January in Tunis
  });
});

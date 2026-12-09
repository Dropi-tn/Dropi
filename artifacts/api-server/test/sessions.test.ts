import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {}, usersTable: {}, userRolesTable: {}, auditEventsTable: {} }));
const { isRevoked } = await import("../src/lib/auth/sessions");

describe("isRevoked (#97)", () => {
  const cutoff = new Date("2026-12-09T12:00:05Z");
  const at = (iso: string) => Date.parse(iso) / 1000;

  it("accepts every token when nothing was revoked", () => {
    expect(isRevoked(at("2020-01-01T00:00:00Z"), null)).toBe(false);
  });

  it("refuses sign-ins before and in the same second as the cutoff", () => {
    expect(isRevoked(at("2026-12-09T12:00:04Z"), cutoff)).toBe(true);
    expect(isRevoked(at("2026-12-09T12:00:05Z"), cutoff)).toBe(true);
  });

  it("accepts sign-ins after the cutoff", () => {
    expect(isRevoked(at("2026-12-09T12:00:06Z"), cutoff)).toBe(false);
  });
});

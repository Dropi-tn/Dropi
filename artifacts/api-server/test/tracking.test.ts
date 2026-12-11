import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({}));
const tracking = await import("../src/lib/tracking");

// Tracking tokens and delivery codes (#103), without a database.
describe("tracking tokens (#103)", () => {
  it("are 128-bit random, URL-safe, and never repeat", () => {
    const tokens = Array.from({ length: 10_000 }, () => tracking.newTrackingToken());
    for (const t of tokens.slice(0, 100)) {
      expect(t).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(Buffer.from(t, "base64url")).toHaveLength(16);
    }
    expect(new Set(tokens).size).toBe(tokens.length);
    // Every bit position varies across tokens (no stuck bits from a bad source).
    const bytes = tokens.slice(0, 1000).map((t) => Buffer.from(t, "base64url"));
    for (let bit = 0; bit < 128; bit++) {
      const ones = bytes.filter((b) => (b[bit >> 3] >> (bit & 7)) & 1).length;
      expect(ones).toBeGreaterThan(400);
      expect(ones).toBeLessThan(600);
    }
  });

  it("are stored as a SHA-256 hex digest, never in clear", () => {
    const token = tracking.newTrackingToken();
    const hash = tracking.hashTrackingToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token);
    expect(tracking.hashTrackingToken(token)).toBe(hash);
  });
});

describe("delivery codes (#103)", () => {
  it("are 6 digits, zero-padded", () => {
    for (let i = 0; i < 1000; i++) expect(tracking.newDeliveryCode()).toMatch(/^\d{6}$/);
  });

  it("are hashed with a fresh salt and verified in constant time", async () => {
    const a = await tracking.hashDeliveryCode("042917");
    const b = await tracking.hashDeliveryCode("042917");
    expect(a).toMatch(/^scrypt:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    expect(a).not.toContain("042917");
    expect(a).not.toBe(b); // salted
    expect(await tracking.verifyDeliveryCodeHash("042917", a)).toBe(true);
    expect(await tracking.verifyDeliveryCodeHash("042918", a)).toBe(false);
    expect(await tracking.verifyDeliveryCodeHash("042917", "sha1:x:y")).toBe(false);
    expect(await tracking.verifyDeliveryCodeHash("042917", "garbage")).toBe(false);
  });
});

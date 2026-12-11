import { describe, expect, it } from "vitest";
import type { WebhookSubscription } from "@workspace/db";
import { activeSecrets, backoffMs, deriveSecret, signatureHeader, signingKey } from "../src/lib/webhooks";

// Signing and secrets for shop webhooks (#194, ADR 0021 §2–3, §7). No database.
describe("webhook signatures (Standard Webhooks)", () => {
  it("matches the Standard Webhooks reference test vector", () => {
    // From the Standard Webhooks specification's reference libraries.
    const header = signatureHeader(
      ["whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"],
      "msg_p5jXN8AQM9LWM0D4loKWxJek",
      1614265330,
      '{"test": 2432232314}',
    );
    expect(header).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("puts one space-separated v1 signature per secret", () => {
    const header = signatureHeader(
      [deriveSecret(Buffer.alloc(32, 1), "a", 1), deriveSecret(Buffer.alloc(32, 1), "a", 2)],
      "evt_1",
      1,
      "{}",
    );
    expect(header.split(" ")).toHaveLength(2);
    expect(header).toMatch(/^v1,\S+ v1,\S+$/);
  });
});

describe("webhook secrets", () => {
  const key = Buffer.alloc(32, 7);
  const sub = (over: Partial<WebhookSubscription>) =>
    ({
      id: "11111111-1111-4111-8111-111111111111",
      secretVersion: 1,
      previousSecretValidUntil: null,
      ...over,
    }) as WebhookSubscription;

  it("derives a stable secret per subscription and version", () => {
    const s1 = deriveSecret(key, "sub-a", 1);
    expect(s1).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(deriveSecret(key, "sub-a", 1)).toBe(s1);
    expect(deriveSecret(key, "sub-a", 2)).not.toBe(s1);
    expect(deriveSecret(key, "sub-b", 1)).not.toBe(s1);
    expect(deriveSecret(Buffer.alloc(32, 8), "sub-a", 1)).not.toBe(s1);
  });

  it("signs with the previous secret only during the rotation window", () => {
    const now = new Date("2026-12-11T12:00:00Z");
    expect(activeSecrets(key, sub({}), now)).toHaveLength(1);
    const rotating = sub({ secretVersion: 2, previousSecretValidUntil: new Date(now.getTime() + 1000) });
    expect(activeSecrets(key, rotating, now)).toEqual([deriveSecret(key, rotating.id, 2), deriveSecret(key, rotating.id, 1)]);
    expect(activeSecrets(key, { ...rotating, previousSecretValidUntil: new Date(now.getTime() - 1) }, now)).toHaveLength(1);
  });

  it("needs a master key of at least 32 bytes", () => {
    expect(signingKey({})).toBeNull();
    expect(signingKey({ WEBHOOK_SIGNING_KEY: Buffer.alloc(16).toString("base64") })).toBeNull();
    expect(signingKey({ WEBHOOK_SIGNING_KEY: Buffer.alloc(32, 3).toString("base64") })?.length).toBe(32);
  });

  it("backs off 1 min, 5 min, 30 min, 2 h, 6 h, 12 h, 24 h", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((a) => backoffMs(a) / 60_000)).toEqual([1, 5, 30, 120, 360, 720, 1440]);
  });
});

import type { Request } from "express";
import { describe, expect, it } from "vitest";
import { tokenSha256 } from "../src/lib/email";
import { unsubscribeLimitKey } from "../src/routes/email";

// The key of the unsubscribe POST's per-token rate limit (#510 review): the stored SHA-256 of
// the token, from the JSON body (the page) or from `t` (a mail provider's one-click POST).

const req = (r: { query?: Record<string, unknown>; body?: unknown; json?: boolean }) =>
  ({
    query: r.query ?? {},
    body: r.body,
    is: (type: string) => (r.json && type === "application/json" ? "application/json" : false),
  }) as unknown as Request;

const token = "A".repeat(20) + "b-_" + "9".repeat(20); // 43 base64url characters

describe("unsubscribeLimitKey (#510)", () => {
  it("keys a one-click POST on the hash of its `t` token, never the token", () => {
    const key = unsubscribeLimitKey(req({ query: { t: token } }));
    expect(key).toBe(tokenSha256(token));
    expect(key).not.toContain(token);
  });

  it("keys the page's POST on the hash of the token in the body", () => {
    expect(unsubscribeLimitKey(req({ json: true, body: { token } }))).toBe(tokenSha256(token));
  });

  it.each([
    ["no token", req({})],
    ["a malformed token", req({ query: { t: "short" } })],
    ["a token in both places", req({ json: true, query: { t: token }, body: { token } })],
    ["an empty `t`", req({ query: { t: "" } })],
  ])("has no per-token key for %s (the IP backstop still applies)", (_name, r) => {
    expect(unsubscribeLimitKey(r)).toBeNull();
  });
});

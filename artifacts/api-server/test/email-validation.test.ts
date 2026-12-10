import { describe, it, expect } from "vitest";
import { CreateWaitlistSignupBody } from "@workspace/api-zod";
const ok = (email: string) => CreateWaitlistSignupBody.safeParse({ email, tag: "waitlist" }).success;
describe("waitlist email validation (generated schema, zod 4 — #246)", () => {
  it.each(["sami@exemple.tn", "first.last+tag@gmail.com", "a_b-c@sub.domain.co", "x@y.tn"])("accepts %s", (e) =>
    expect(ok(e)).toBe(true),
  );
  it.each(["not-an-email", "a@", "@b.tn", "a b@c.tn", "a@b"])("rejects %s", (e) => expect(ok(e)).toBe(false));
});

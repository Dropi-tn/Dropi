import { describe, expect, it } from "vitest";
import { canShare, trackingLink, whatsappLink } from "./share";

describe("share helpers (ADR 0024)", () => {
  it.each([
    ["booked", true],
    ["assigned", true],
    ["picked_up", true],
    ["in_transit", true],
    ["failed_attempt", true],
    ["delivered", false],
    ["returned", false],
    ["cancelled", false],
  ] as const)("canShare(%s) = %s", (status, expected) => expect(canShare(status)).toBe(expected));

  it("builds the tracking link on this site", () => {
    expect(trackingLink("https://dropi-tn.web.app/", "abc_DEF-1")).toBe("https://dropi-tn.web.app/t/abc_DEF-1");
  });

  it("opens WhatsApp on the recipient's number with the message, encoded", () => {
    const url = new URL(whatsappLink("+216 98 765 432", "Code : 123456 & lien https://x/t/a?b"));
    expect(url.origin + url.pathname).toBe("https://wa.me/21698765432");
    expect(url.searchParams.get("text")).toBe("Code : 123456 & lien https://x/t/a?b");
  });
});

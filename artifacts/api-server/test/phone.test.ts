import { describe, expect, it } from "vitest";
import { normalizeTunisianPhone } from "../src/lib/auth/phone";

// Recipient phone normalisation (#136): typed numbers become E.164, Tunisia only.
describe("normalizeTunisianPhone", () => {
  it.each([
    ["20123456", "+21620123456"],
    ["20 123 456", "+21620123456"],
    ["20.123.456", "+21620123456"],
    ["20-123-456", "+21620123456"],
    ["+216 20 123 456", "+21620123456"],
    ["(+216) 20-123-456", "+21620123456"],
    ["00216 20123456", "+21620123456"],
    ["21620123456", "+21620123456"],
    ["  +21698765432  ", "+21698765432"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizeTunisianPhone(input)).toBe(expected);
  });

  it.each([
    "",
    "2012345", // 7 digits
    "201234567", // 9 digits
    "+33612345678", // France
    "0033612345678",
    "+2162012345",
    "20 123 45a",
    "+216 20 123 456 ext 2",
    "++21620123456",
    "00 000 000", // Tunisian numbers start with 2-9
    "11 111 111",
    "+216 01 234 567",
  ])("rejects %j", (input) => {
    expect(normalizeTunisianPhone(input)).toBeNull();
  });
});

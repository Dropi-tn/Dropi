import { describe, expect, it } from "vitest";
import { normaliseTotpCode } from "./mfa";

describe("normaliseTotpCode (#104)", () => {
  it("accepts six digits, with spaces typed in between", () => {
    expect(normaliseTotpCode("123456")).toBe("123456");
    expect(normaliseTotpCode(" 123 456 ")).toBe("123456");
  });
  it("refuses anything else", () => {
    for (const text of ["", "12345", "1234567", "12345a", "١٢٣٤٥٦"]) expect(normaliseTotpCode(text)).toBeNull();
  });
});

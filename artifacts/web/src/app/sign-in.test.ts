import { readFileSync } from "node:fs";
import fr from "@workspace/i18n/catalogs/fr.json";
import { describe, expect, it } from "vitest";
import { errorMessageId } from "./messages";
import { formatPhone, ltr, nationalDigits } from "./phone";

describe("nationalDigits (#133)", () => {
  it.each([
    ["20123456", "20123456"],
    ["20 123 456", "20123456"],
    ["+216 20 123 456", "20123456"],
    ["21620123456", "20123456"],
    ["0021620123456", null],
    ["2012345", null],
    ["201234567", null],
    ["+33612345678", null],
    ["", null],
  ])("%j -> %j", (input, expected) => expect(nationalDigits(input)).toBe(expected));
});

it("formats numbers for display inside an LTR isolate", () => {
  expect(formatPhone("20123456")).toBe("+216 20 123 456");
  expect(ltr("+216")).toBe("⁦+216⁩");
});

describe("errorMessageId", () => {
  it.each([
    ["auth/invalid-phone-number", "phoneInvalid"],
    ["auth/too-many-requests", "tooManyRequests"],
    ["auth/invalid-verification-code", "codeInvalid"],
    ["auth/code-expired", "codeExpired"],
    ["auth/timeout", "network"],
    ["auth/operation-not-allowed", "phoneNotSupported"],
    ["phone_country_not_supported", "phoneNotSupported"],
    ["app_check_required", "appCheck"],
    ["account_suspended", "suspended"],
    ["session_revoked", "sessionEnded"],
    ["something-new", "genericError"],
    [null, "genericError"],
  ])("%s -> %s", (code, id) => expect(errorMessageId(code)).toBe(id));
});

it("every error maps to a message that exists in the catalogs", () => {
  const codes = [...readFileSync(new URL("./messages.ts", import.meta.url), "utf8").matchAll(/case "([^"]+)"/g)].map((m) => m[1]);
  for (const code of [...codes, null]) expect(Object.keys(fr), String(code)).toContain(`app.${errorMessageId(code)}`);
});

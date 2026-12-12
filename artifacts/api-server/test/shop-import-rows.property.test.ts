import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EXTERNAL_REF, validateRow, type RawRow, type RowContext } from "../src/lib/shops/import-rows";

// Row validation of the shop CSV import (#190): unit cases and fuzzing. Whatever a
// browser sends for a row, validation never throws, and a row it accepts satisfies
// every rule the database and the order snapshot need.
const ctx: RowContext = {
  zones: new Map([
    ["tunis", { id: "z-tunis", served: true }],
    ["closed", { id: "z-closed", served: false }],
  ]),
  prices: new Map([
    ["z-tunis:small", 7000],
    ["z-tunis:medium", 9000],
  ]),
  maxCodMillimes: 500_000,
  shopCod: true,
};
const good: RawRow = {
  externalRef: "WC-1001",
  recipientName: " Leila Ben Ali ",
  recipientPhone: "98 765 432",
  governorate: "Ariana",
  landmark: "Pharmacie",
  zoneCode: "TUNIS",
  size: "Small",
  codMillimes: "45000",
};

describe("validateRow", () => {
  it("accepts a good row, trims text, normalises the phone, prices it", () => {
    const { row, errors } = validateRow(good, ctx);
    expect(errors).toEqual([]);
    expect(row).toMatchObject({
      externalRef: "WC-1001",
      zoneId: "z-tunis",
      size: "small",
      codMillimes: 45000,
      priceMillimes: 7000,
      dropoff: { recipientName: "Leila Ben Ali", recipientPhoneE164: "+21698765432", delegation: null, street: null },
    });
  });

  it.each([
    [{ externalRef: null }, "externalRef", "required"],
    [{ externalRef: "a b" }, "externalRef", "invalid_format"],
    [{ externalRef: "x".repeat(65) }, "externalRef", "too_long"],
    [{ recipientPhone: "+33 6 12 34 56 78" }, "recipientPhone", "invalid_phone"],
    [{ zoneCode: "mars" }, "zoneCode", "unknown_zone"],
    [{ zoneCode: "closed" }, "zoneCode", "zone_not_served"],
    [{ size: "large" }, "zoneCode", "route_not_served"],
    [{ size: "xl" }, "size", "invalid_size"],
    [{ codMillimes: "1e3" }, "codMillimes", "invalid_amount"],
    [{ codMillimes: 1.5 }, "codMillimes", "invalid_amount"],
    [{ codMillimes: 500_001 }, "codMillimes", "cod_too_high"],
  ])("%j → %s %s", (patch, field, code) => {
    const { row, errors } = validateRow({ ...good, ...(patch as RawRow) }, ctx);
    expect(row).toBeNull();
    expect(errors).toContainEqual({ field, code });
  });

  it("refuses cash on delivery when shop_cod is off, but not an empty or zero amount", () => {
    expect(validateRow(good, { ...ctx, shopCod: false }).errors).toEqual([{ field: "codMillimes", code: "cod_not_enabled" }]);
    for (const codMillimes of ["", "  ", null, undefined, 0, "0"]) {
      expect(validateRow({ ...good, codMillimes }, { ...ctx, shopCod: false }).errors).toEqual([]);
    }
  });

  const anyValue = fc.oneof(fc.string({ maxLength: 300 }), fc.constant(null), fc.constant(undefined), fc.constant(""));
  const fuzzRow = fc.record(
    {
      externalRef: fc.oneof(anyValue, fc.stringMatching(/^[A-Za-z0-9._:/#-]{1,70}$/)),
      recipientName: anyValue,
      recipientPhone: fc.oneof(anyValue, fc.stringMatching(/^(\+216 ?)?[0-9 ]{6,14}$/)),
      governorate: anyValue,
      delegation: anyValue,
      area: anyValue,
      landmark: anyValue,
      street: anyValue,
      zoneCode: fc.oneof(anyValue, fc.constantFrom("tunis", "TUNIS", "closed", "nope")),
      size: fc.oneof(anyValue, fc.constantFrom("small", "MEDIUM", "large")),
      codMillimes: fc.oneof(fc.integer({ min: -1e9, max: 1e9 }), fc.double(), anyValue),
    },
    { requiredKeys: [] },
  );

  it("never throws, and an accepted row always meets the order rules (fuzz)", () => {
    fc.assert(
      fc.property(fuzzRow, (raw) => {
        const { row, errors } = validateRow(raw as RawRow, ctx);
        expect(row === null).toBe(errors.length > 0);
        if (!row) return;
        expect(row.externalRef).toMatch(EXTERNAL_REF);
        expect(row.dropoff.recipientPhoneE164).toMatch(/^\+216[2-9]\d{7}$/);
        expect(row.dropoff.recipientName.length).toBeGreaterThan(0);
        expect(row.dropoff.recipientName.length).toBeLessThanOrEqual(120);
        expect(row.dropoff.landmark.trim()).toBe(row.dropoff.landmark);
        expect(["small", "medium"]).toContain(row.size);
        expect(Number.isSafeInteger(row.codMillimes) && row.codMillimes >= 0 && row.codMillimes <= 500_000).toBe(true);
        expect(row.priceMillimes).toBe(row.size === "small" ? 7000 : 9000);
      }),
      { numRuns: 2000 },
    );
  });
});

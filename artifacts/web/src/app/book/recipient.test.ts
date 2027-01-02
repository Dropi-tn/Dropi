import { describe, expect, it } from "vitest";
import {
  EMPTY_RECIPIENT,
  recipientOf,
  recipientServerErrors,
  toDropoff,
  validateRecipient,
  withGovernorate,
  withoutServerError,
  zonesFor,
} from "./recipient";

// The recipient typed in the booking flow (#463, ADR 0025).
const filled = {
  ...EMPTY_RECIPIENT,
  name: " Sami Trabelsi ",
  phone: "98 765 432",
  governorate: "Ariana",
  area: "Ennasr 2",
  landmark: "Derrière la pharmacie",
  zoneCode: "ariana",
};

describe("recipient form (#463)", () => {
  it("accepts a complete recipient", () => {
    expect(validateRecipient(filled)).toEqual({});
    expect(validateRecipient({ ...filled, phone: "+216 98 765 432" })).toEqual({});
  });

  it("requires the name, phone, governorate, landmark and zone", () => {
    expect(validateRecipient(EMPTY_RECIPIENT)).toEqual({
      name: "fieldRequired",
      phone: "fieldRequired",
      governorate: "fieldRequired",
      landmark: "fieldRequired",
      zoneCode: "fieldRequired",
    });
  });

  it("refuses a number that is not 8 Tunisian digits, and text over the API limits", () => {
    expect(validateRecipient({ ...filled, phone: "1234" })).toEqual({ phone: "addressPhoneInvalid" });
    expect(validateRecipient({ ...filled, phone: "+33 6 12 34 56 78" })).toEqual({ phone: "addressPhoneInvalid" });
    expect(validateRecipient({ ...filled, landmark: "x".repeat(201) })).toEqual({ landmark: "fieldTooLong" });
  });

  it("builds the API dropoff: trimmed, blank optional fields as null, no zone (the quote carries it)", () => {
    expect(toDropoff(filled)).toEqual({
      governorate: "Ariana",
      delegation: null,
      area: "Ennasr 2",
      street: null,
      landmark: "Derrière la pharmacie",
      recipientName: "Sami Trabelsi",
      recipientPhone: "98 765 432",
    });
  });

  it("maps the API's dropoff paths to fields", () => {
    expect(recipientServerErrors(["dropoff.recipientPhone", "dropoff.landmark", "slotId", "dropoff"])).toEqual({
      phone: "addressPhoneInvalid",
      landmark: "fieldInvalid",
    });
    expect(recipientServerErrors(undefined)).toEqual({});
  });
});

describe("zone and governorate (#490)", () => {
  const zones = [
    { code: "tunis-centre", governorates: ["Tunis"] },
    { code: "ariana", governorates: ["Ariana"] },
    { code: "unlisted", governorates: [] },
  ];

  it("offers the zones covering the governorate, plus unlisted ones; all without a governorate", () => {
    expect(zonesFor(zones, "Tunis").map((z) => z.code)).toEqual(["tunis-centre", "unlisted"]);
    expect(zonesFor(zones, "Sfax").map((z) => z.code)).toEqual(["unlisted"]);
    expect(zonesFor(zones, "")).toHaveLength(3);
  });

  it("fills the form from an earlier order, without a zone no longer offered (#622)", () => {
    const delivery = {
      governorate: "Ariana",
      delegation: null,
      area: "Ennasr 2",
      landmark: "Derrière la pharmacie",
      street: null,
      lat: null,
      lng: null,
      recipientName: "Sami Trabelsi",
      recipientPhoneE164: "+21698765432",
    };
    const again = recipientOf({ delivery, deliveryZoneCode: "ariana" }, zones);
    expect(again).toMatchObject({ name: "Sami Trabelsi", phone: "98 765 432", governorate: "Ariana", zoneCode: "ariana" });
    expect(validateRecipient(again)).toEqual({});
    expect(recipientOf({ delivery: { ...delivery, governorate: "Sfax" }, deliveryZoneCode: "closed" }, []).zoneCode).toBe("");
  });

  it("clears a zone that no longer covers the governorate and picks the only covering one", () => {
    const start = { ...EMPTY_RECIPIENT, zoneCode: "tunis-centre", governorate: "Tunis" };
    expect(withGovernorate(start, "Ariana", zones)).toMatchObject({ governorate: "Ariana", zoneCode: "ariana" });
    expect(withGovernorate(start, "Sfax", zones)).toMatchObject({ governorate: "Sfax", zoneCode: "" });
    // Still offered: kept.
    expect(withGovernorate({ ...start, zoneCode: "unlisted" }, "Ariana", zones).zoneCode).toBe("unlisted");
  });

  it("maps the API's dropoff.governorate refusal to its own message", () => {
    expect(recipientServerErrors(["dropoff.governorate"])).toEqual({ governorate: "book.recipient.outsideZone" });
  });

  it("clears the zone/governorate refusal when either one changes, and only that field otherwise", () => {
    const errors = recipientServerErrors(["dropoff.governorate", "dropoff.recipientPhone"]);
    expect(withoutServerError(errors, "zoneCode")).toEqual({ phone: "addressPhoneInvalid" });
    expect(withoutServerError(errors, "governorate")).toEqual({ phone: "addressPhoneInvalid" });
    expect(withoutServerError(errors, "phone")).toEqual({ governorate: "book.recipient.outsideZone" });
  });
});

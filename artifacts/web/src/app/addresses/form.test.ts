import { describe, expect, it } from "vitest";
import { EMPTY, fromAddress, serverErrors, toPayload, validate } from "./form";
import { GOVERNORATES, governorateMessage } from "./governorates";

const filled = {
  ...EMPTY,
  label: " Maison ",
  governorate: "Ariana",
  landmark: " Près de la station Total ",
  recipientName: "Amira",
  recipientPhone: "20 123 456",
};

describe("address form (#138)", () => {
  it("trims text and sends blank optional fields as null", () => {
    expect(toPayload({ ...filled, street: "   ", zoneCode: "" })).toEqual({
      label: "Maison",
      governorate: "Ariana",
      delegation: null,
      area: null,
      street: null,
      landmark: "Près de la station Total",
      zoneCode: null,
      recipientName: "Amira",
      recipientPhone: "20 123 456",
    });
  });

  it("accepts a complete form", () => {
    expect(validate(filled)).toEqual({});
    expect(validate({ ...filled, recipientPhone: "+216 20 123 456" })).toEqual({});
  });

  it("requires governorate and landmark; the contact is optional (ADR 0025)", () => {
    expect(validate({ ...EMPTY, label: "x" })).toEqual({
      governorate: "fieldRequired",
      landmark: "fieldRequired",
    });
    expect(validate({ ...filled, recipientName: "", recipientPhone: "" })).toEqual({});
    expect(toPayload({ ...filled, recipientName: " ", recipientPhone: "" })).toMatchObject({
      recipientName: null,
      recipientPhone: null,
    });
    expect(validate({ ...filled, landmark: "   " })).toEqual({ landmark: "fieldRequired" });
  });

  it("refuses a number that is not 8 Tunisian digits, and text over the API limits", () => {
    expect(validate({ ...filled, recipientPhone: "1234" })).toEqual({ recipientPhone: "addressPhoneInvalid" });
    expect(validate({ ...filled, recipientPhone: "+33 6 12 34 56 78" })).toEqual({ recipientPhone: "addressPhoneInvalid" });
    expect(validate({ ...filled, recipientPhone: "11 111 111" })).toEqual({ recipientPhone: "addressPhoneInvalid" }); // starts 2-9
    expect(validate({ ...filled, landmark: "x".repeat(201) })).toEqual({ landmark: "fieldTooLong" });
  });

  it("maps the API's invalid paths to fields", () => {
    expect(serverErrors(["recipientPhone", "zoneCode", "pin.lat", "unknown"])).toEqual({
      recipientPhone: "addressPhoneInvalid",
      zoneCode: "fieldInvalid",
    });
    expect(serverErrors(undefined)).toEqual({});
  });

  it("fills the form from an address, phone as 8 digits", () => {
    const values = fromAddress({
      id: "a",
      label: null,
      governorate: "Sfax",
      delegation: null,
      area: "Sakiet Ezzit",
      landmark: "Face à la poste",
      street: null,
      pin: null,
      zoneCode: null,
      recipientName: "Sami",
      recipientPhoneE164: "+21698765432",
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    });
    expect(values).toMatchObject({ label: "", area: "Sakiet Ezzit", zoneCode: "", recipientPhone: "98765432" });
    expect(validate(values)).toEqual({});
  });

  it("lists the 24 governorates once, with a message for each", () => {
    expect(GOVERNORATES).toHaveLength(24);
    expect(new Set(GOVERNORATES.map(([, name]) => name)).size).toBe(24);
    expect(governorateMessage("Béja")).toBe("gov.beja");
    expect(governorateMessage("Somewhere")).toBeNull();
  });
});

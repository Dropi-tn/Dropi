import { describe, expect, it } from "vitest";
import { EMPTY, fromAddress, serverErrors, toPayload, validate } from "./form";
import { GOVERNORATES, governorateMessage } from "./governorates";

const filled = {
  ...EMPTY,
  label: " Maison ",
  governorate: "Ariana",
  landmark: " Près de la station Total ",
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
    });
  });

  it("accepts a complete form", () => {
    expect(validate(filled)).toEqual({});
  });

  it("requires governorate and landmark; an own address has no contact fields (ADR 0025)", () => {
    expect(validate({ ...EMPTY, label: "x" })).toEqual({
      governorate: "fieldRequired",
      landmark: "fieldRequired",
    });
    expect(Object.keys(toPayload(filled))).not.toContain("recipientName");
    expect(Object.keys(toPayload(filled))).not.toContain("recipientPhone");
    expect(validate({ ...filled, landmark: "   " })).toEqual({ landmark: "fieldRequired" });
  });

  it("refuses text over the API limits", () => {
    expect(validate({ ...filled, landmark: "x".repeat(201) })).toEqual({ landmark: "fieldTooLong" });
  });

  it("maps the API's invalid paths to fields", () => {
    expect(serverErrors(["landmark", "zoneCode", "pin.lat", "unknown"])).toEqual({
      landmark: "fieldInvalid",
      zoneCode: "fieldInvalid",
    });
    expect(serverErrors(undefined)).toEqual({});
  });

  it("fills the form from an address; an old address's contact is not shown", () => {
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
    expect(values).toMatchObject({ label: "", area: "Sakiet Ezzit", zoneCode: "" });
    expect(Object.keys(values)).not.toContain("recipientPhone");
    expect(validate(values)).toEqual({});
  });

  it("lists the 24 governorates once, with a message for each", () => {
    expect(GOVERNORATES).toHaveLength(24);
    expect(new Set(GOVERNORATES.map(([, name]) => name)).size).toBe(24);
    expect(governorateMessage("Béja")).toBe("gov.beja");
    expect(governorateMessage("Somewhere")).toBeNull();
  });
});

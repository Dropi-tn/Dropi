import { describe, expect, it } from "vitest";
import { EMPTY_RECIPIENT, recipientServerErrors, toDropoff, validateRecipient } from "./recipient";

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

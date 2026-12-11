import { describe, expect, it } from "vitest";
import { maskAddress, maskName, maskPhone } from "../src/lib/privacy/mask";

// Masked personal data for staff screens (#104).
describe("masking (#104)", () => {
  it("keeps the Tunisian country code and the last 3 digits of a phone", () => {
    expect(maskPhone("+21698765432")).toBe("+216 •• ••• 432");
    expect(maskPhone("+33612345678")).toBe("+••• •• ••• 678");
    expect(maskPhone("12")).toBe("•••");
  });

  it("keeps initials only", () => {
    expect(maskName("Leila Ben Ali")).toBe("L. B. A.");
    expect(maskName("  sami  ")).toBe("S.");
    expect(maskName("ليلى بن علي")).toBe("ل. ب. ع.");
    expect(maskName("")).toBe("•");
  });

  it("drops street, landmark and coordinates from an address", () => {
    const masked = maskAddress({
      governorate: "Ariana",
      delegation: "Ariana Ville",
      area: "Ennasr 2",
      landmark: "En face de la pharmacie",
      street: "Rue 12",
      lat: 36.86,
      lng: 10.19,
      recipientName: "Leila Ben Ali",
      recipientPhoneE164: "+21698765432",
    });
    expect(masked).toEqual({
      governorate: "Ariana",
      delegation: "Ariana Ville",
      area: "Ennasr 2",
      recipientName: "L. B. A.",
      recipientPhone: "+216 •• ••• 432",
    });
    expect(JSON.stringify(masked)).not.toMatch(/pharmacie|Rue 12|36\.86|98765/);
  });
});

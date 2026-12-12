import { deviceLang } from "../i18n";
import { messages as ar } from "../i18n/messages.ar";
import { messages as en } from "../i18n/messages.en";
import { messages as fr } from "../i18n/messages.fr";

jest.mock("react-native/Libraries/ReactNative/I18nManager", () => ({ allowRTL: jest.fn(), forceRTL: jest.fn(), isRTL: false }));

describe("deviceLang", () => {
  it("picks the first supported language of the phone", () => {
    expect(deviceLang(["de-DE", "ar-TN", "fr-FR"])).toBe("ar");
    expect(deviceLang(["en-GB"])).toBe("en");
  });
  it("falls back to French", () => expect(deviceLang(["de-DE", null])).toBe("fr"));
});

describe("courier catalogs", () => {
  it("have the same message ids in FR, AR and EN", () => {
    const ids = Object.keys(fr).sort();
    expect(ids.length).toBeGreaterThan(20);
    expect(Object.keys(ar).sort()).toEqual(ids);
    expect(Object.keys(en).sort()).toEqual(ids);
  });
});

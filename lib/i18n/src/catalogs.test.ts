import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dirOf, formatDateTime, formatMillimes, isLang, isolate, LANGS, ltr } from "./index";
import { compileCatalog, pickNamespace } from "./vite-plugin";

const catalog = (lang: string) =>
  JSON.parse(readFileSync(new URL(`../catalogs/${lang}.json`, import.meta.url), "utf8")) as Record<string, string>;
const placeholders = (message: string) => [...message.matchAll(/\{(\w+)/g)].map((m) => m[1]).sort();

describe("catalogs (#134)", () => {
  const fr = catalog("fr");

  it.each(LANGS)("%s has exactly the same ids as fr (key parity)", (lang) => {
    expect(Object.keys(catalog(lang)).sort()).toEqual(Object.keys(fr).sort());
  });

  it.each(LANGS)("%s: every message is non-empty, valid ICU and uses the same placeholders as fr", (lang) => {
    const messages = catalog(lang);
    expect(() => compileCatalog(messages, lang)).not.toThrow();
    for (const [id, message] of Object.entries(messages)) {
      expect(message.trim(), id).not.toBe("");
      expect(placeholders(message), id).toEqual(placeholders(fr[id]));
    }
  });

  it("ids are namespaced by surface (app., landing., t., u., ops.); segments may mirror API snake_case codes", () => {
    for (const id of Object.keys(fr)) expect(id).toMatch(/^(app|landing|t|u|ops|common|courier)\.[A-Za-z0-9_.]+$/);
  });

  it("?lingui=t keeps one namespace only (#162)", () => {
    expect(pickNamespace({ "t.a": "A", "app.b": "B", "tx.c": "C" }, "t")).toEqual({ "t.a": "A" });
    expect(pickNamespace({ "t.a": "A", "app.b": "B" })).toEqual({ "t.a": "A", "app.b": "B" });
  });

  it("every language has the tracking page's messages (#162)", () => {
    const ids = Object.keys(pickNamespace(fr, "t"));
    expect(ids.length).toBeGreaterThan(10);
    for (const lang of LANGS) expect(Object.keys(pickNamespace(catalog(lang), "t")).sort()).toEqual(ids.sort());
  });

  it("plain text survives compilation unchanged (apostrophes are not ICU escapes)", () => {
    expect(compileCatalog({ a: "We'll text you. It's fine." })).toEqual({ a: ["We'll text you. It's fine."] });
  });
});

describe("formatting", () => {
  it("formats millimes with 3 decimals and Western digits in every language", () => {
    for (const lang of LANGS) {
      const text = formatMillimes(7500, lang);
      expect(text, lang).toMatch(/7[.,]500/);
      expect(text, lang).not.toMatch(/[٠-٩]/); // no Arabic-Indic digits
    }
    expect(() => formatMillimes(1.5, "fr")).toThrow();
  });

  it("writes Arabic times on the 24-hour clock, in Tunis time (#149)", () => {
    const at = (iso: string) => formatDateTime(new Date(iso), "ar", { timeStyle: "short" });
    expect(at("2026-12-14T07:00:00Z")).toBe("08:00");
    expect(at("2026-12-14T13:30:00Z")).toBe("14:30");
    expect(at("2026-12-13T23:00:00Z")).toBe("00:00"); // not "24:00"
    expect(formatDateTime(new Date("2026-12-14T07:00:00Z"), "ar")).toMatch(/08:00$/);
    expect(formatDateTime(new Date("2026-12-14T07:00:00Z"), "ar", { dateStyle: "medium" })).not.toContain(":");
  });

  it("writes French and English times on the 24-hour clock too (#554)", () => {
    for (const lang of ["fr", "en"] as const) {
      const at = (iso: string) => formatDateTime(new Date(iso), lang, { timeStyle: "short" });
      expect(at("2026-12-14T07:00:00Z"), lang).toBe("08:00");
      expect(at("2026-12-14T13:30:00Z"), lang).toBe("14:30");
      expect(at("2026-12-13T23:00:00Z"), lang).toBe("00:00");
      expect(formatDateTime(new Date("2026-12-14T13:30:00Z"), lang), lang).not.toMatch(/AM|PM/i);
    }
  });

  it("puts no bidi marks in dates, which would scramble them inside ltr() (#558)", () => {
    const text = formatDateTime(new Date("2026-12-29T09:00:00Z"), "ar", { dateStyle: "medium" });
    expect(text).toBe("29/12/2026");
    for (const lang of LANGS) expect(formatDateTime(new Date("2026-12-29T09:00:00Z"), lang), lang).not.toMatch(/[\u200e\u200f]/);
  });

  it("isolates user text by its own first letter, unlike ltr() (#570)", () => {
    expect(isolate("A. B.")).toBe("\u2068A. B.\u2069");
    expect(isolate("س. ب.")).toBe("\u2068س. ب.\u2069");
    expect(ltr("A. B.")).not.toBe(isolate("A. B."));
  });

  it("Arabic messages isolate spaced numbers, whose groups would otherwise be laid out right to left (#595)", () => {
    for (const [id, message] of Object.entries(catalog("ar"))) {
      expect(message.replace(/\u2066[^\u2069]*\u2069/g, ""), id).not.toMatch(/\d+(?: \d{3})+/);
    }
  });

  it("direction and helpers", () => {
    expect(dirOf("ar")).toBe("rtl");
    expect(dirOf("fr")).toBe("ltr");
    expect(isLang("en")).toBe(true);
    expect(isLang("de")).toBe(false);
    expect(ltr("+216")).toBe("⁦+216⁩");
  });
});

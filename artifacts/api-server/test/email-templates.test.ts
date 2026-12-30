import Handlebars from "handlebars";
import { describe, expect, it } from "vitest";
import { USER_LANGS } from "@workspace/db";
import {
  EMAIL_TEMPLATES,
  EMAIL_TEMPLATE_NAMES,
  EmailTemplateError,
  LAYOUT_HTML,
  LAYOUT_PARTIAL,
  LAYOUT_TEXT,
  renderEmail,
  renderQueuedEmail,
  type EmailTemplateName,
  type EmailTemplateSpec,
} from "../src/lib/email/templates";

// Email templates (#227, ADR 0011 §3): every template renders in fr, ar and en (file
// snapshots under __snapshots__/email/, open the .html ones in a browser to review), uses
// only the fields it declares and built-in helpers, and its HTML is accessible and
// self-contained.

const CONFIRM_URL = "https://dropi.example/w/confirm?t=abc_DEF-123";
const UNSUBSCRIBE_URL = "https://dropi.example/u/Zm9vYmFy";

const SAMPLES: Record<EmailTemplateName, Record<string, unknown>> = {
  waitlist_confirm: { confirmUrl: CONFIRM_URL, firstName: "Sami" },
  calculator_report: { hours: "10,5", parcelsPerYear: 24, firstName: "Sami", unsubscribeUrl: UNSUBSCRIBE_URL },
};

// Hash parameters the templates pass to the layout.
const LAYOUT_PARAMS = new Set(["lang", "dir", "align", "title", "preheader", "footer", "unsubscribeLabel"]);
const HELPERS = new Set(["if", "unless"]);

type Node = { type: string; [key: string]: unknown };

/** Every variable, helper and partial a Handlebars source uses, and whether it has `{{{ }}}`. */
function scan(source: string) {
  const vars = new Set<string>();
  const helpers = new Set<string>();
  const partials = new Set<string>();
  let unescaped = false;
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    const n = node as Node;
    if (n.type === "MustacheStatement" || n.type === "BlockStatement" || n.type === "SubExpression") {
      const path = (n.path as Node & { original: string }).original;
      if ((n.params as unknown[]).length > 0 || n.type === "BlockStatement") helpers.add(path);
      else vars.add(path);
      if (n.type === "MustacheStatement" && n.escaped === false) unescaped = true;
      walk(n.params);
      walk(n.program);
      walk(n.inverse);
      return;
    }
    if (n.type === "PartialStatement" || n.type === "PartialBlockStatement") {
      partials.add((n.name as Node & { original: string }).original);
      walk(n.program);
      return;
    }
    if (n.type === "PathExpression") vars.add((n as unknown as { original: string }).original);
    if (n.type === "Program") walk(n.body);
  };
  walk(Handlebars.parse(source));
  return { vars, helpers, partials, unescaped };
}

const cases = EMAIL_TEMPLATE_NAMES.flatMap((name) => USER_LANGS.map((locale) => ({ name, locale })));

describe("email templates", () => {
  it.each(cases)("$name ($locale) matches its snapshots", async ({ name, locale }) => {
    const email = renderEmail(name, locale, SAMPLES[name]);
    await expect(email.subject).toMatchFileSnapshot(`__snapshots__/email/${name}_${locale}.subject.txt`);
    await expect(email.html).toMatchFileSnapshot(`__snapshots__/email/${name}_${locale}.html`);
    await expect(email.text).toMatchFileSnapshot(`__snapshots__/email/${name}_${locale}.txt`);
  });

  it.each(cases)("$name ($locale) uses only its declared fields, built-in helpers and the layout", ({ name, locale }) => {
    const spec: EmailTemplateSpec = EMAIL_TEMPLATES[name];
    const source = spec.source[locale];
    for (const [part, text] of Object.entries(source)) {
      const used = scan(text);
      for (const v of used.vars) expect(Object.hasOwn(spec.fields, v), `${part}: {{${v}}}`).toBe(true);
      for (const h of used.helpers) expect(HELPERS.has(h) || h === LAYOUT_PARTIAL, `${part}: helper ${h}`).toBe(true);
      expect(used.unescaped, `${part}: no {{{ }}}`).toBe(false);
      if (part === "subject") expect(used.partials.size).toBe(0);
      else expect([...used.partials]).toEqual([LAYOUT_PARTIAL]);
    }
  });

  it("the layout uses only its parameters and the email's unsubscribe link", () => {
    for (const source of [LAYOUT_HTML, LAYOUT_TEXT]) {
      const used = scan(source);
      for (const v of used.vars) expect(LAYOUT_PARAMS.has(v) || v === "unsubscribeUrl", v).toBe(true);
      expect([...used.helpers]).toEqual(["if"]);
      expect([...used.partials]).toEqual(["@partial-block"]);
      expect(used.unescaped).toBe(false);
    }
  });

  it.each(cases)("$name ($locale) HTML is accessible and self-contained", ({ name, locale }) => {
    const { html, subject, text } = renderEmail(name, locale, SAMPLES[name]);
    const dir = locale === "ar" ? "rtl" : "ltr";
    expect(html).toContain(`<html lang="${locale}" dir="${dir}">`);
    expect(html).toMatch(/<title>[^<]+<\/title>/);
    // A preview line for the inbox, hidden in the body.
    expect(html).toMatch(/<div style="display:none;[^"]*">[^<]+<\/div>/);
    // Every content cell repeats the direction (clients that drop it on <html>).
    for (const cell of html.match(/<td dir="[a-z]+"/g) ?? []) expect(cell).toBe(`<td dir="${dir}"`);
    // Images need alt text; there are none today, and nothing is loaded from elsewhere.
    for (const img of html.match(/<img\b[^>]*>/g) ?? []) expect(img).toMatch(/\balt="[^"]*"/);
    expect(html).not.toMatch(/<(img|script|link|iframe|style)\b|\bsrc=|url\(/i);
    // Layout tables are presentational for screen readers.
    for (const table of html.match(/<table\b[^>]*>/g) ?? []) expect(table).toContain('role="presentation"');
    // The only links are the URLs the server passed in.
    const urls = Object.values(EMAIL_TEMPLATES[name].fields).some((f) => f.kind === "url");
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!.replace(/&#x3D;/g, "=").replace(/&amp;/g, "&"));
    expect(hrefs.length > 0).toBe(urls);
    for (const href of hrefs) expect([CONFIRM_URL, UNSUBSCRIBE_URL]).toContain(href);
    expect(subject).not.toContain("\n");
    expect(text.trim().length).toBeGreaterThan(0);
    expect(text).not.toMatch(/<[a-z]/i);
  });

  it.each(cases)("$name ($locale): an unsubscribe link only and always in optional emails", ({ name, locale }) => {
    const spec: EmailTemplateSpec = EMAIL_TEMPLATES[name];
    const { html, text } = renderEmail(name, locale, SAMPLES[name]);
    if (spec.category === "optional") {
      expect(spec.fields.unsubscribeUrl).toEqual({ kind: "url" });
      expect(html).toContain(`href="${UNSUBSCRIBE_URL}"`);
      expect(text).toContain(UNSUBSCRIBE_URL);
      expect(spec.source[locale].html).toMatch(/unsubscribeLabel="[^"]+"/);
      expect(spec.source[locale].text).toMatch(/unsubscribeLabel="[^"]+"/);
    } else {
      expect(spec.fields).not.toHaveProperty("unsubscribeUrl");
      expect(html).not.toContain(UNSUBSCRIBE_URL);
    }
  });

  it("optional fields can be left out", () => {
    const { firstName: _omit, ...data } = SAMPLES.waitlist_confirm;
    const email = renderEmail("waitlist_confirm", "en", data);
    expect(email.text.startsWith("Hello,\n")).toBe(true);
    expect(email.html).toContain(">Hello,</p>");
  });

  it("escapes data in the HTML part, not in the subject or text", () => {
    const data = { ...SAMPLES.calculator_report, firstName: `<b>Sa"mi</b> & co` };
    const email = renderEmail("calculator_report", "fr", data);
    expect(email.html).toContain("&lt;b&gt;Sa&quot;mi&lt;/b&gt; &amp; co");
    expect(email.html).not.toContain("<b>Sa");
    expect(email.text).toContain(`Bonjour <b>Sa"mi</b> & co,`);
  });

  it("renders a queued email by its full template name", () => {
    expect(renderQueuedEmail("waitlist_confirm_ar", SAMPLES.waitlist_confirm)).toEqual(
      renderEmail("waitlist_confirm", "ar", SAMPLES.waitlist_confirm),
    );
    expect(() => renderQueuedEmail("waitlist_confirm", {})).toThrow(EmailTemplateError);
    expect(() => renderQueuedEmail("nope", {})).toThrow(EmailTemplateError);
  });

  it.each([
    ["unknown template", "welcome", "fr", {}],
    ["unknown locale", "waitlist_confirm", "de", SAMPLES.waitlist_confirm],
    ["missing field", "waitlist_confirm", "fr", { firstName: "Sami" }],
    ["unexpected field", "waitlist_confirm", "fr", { ...SAMPLES.waitlist_confirm, phone: "+21620000000" }],
    [
      "unsubscribe link on a transactional email",
      "waitlist_confirm",
      "fr",
      { ...SAMPLES.waitlist_confirm, unsubscribeUrl: UNSUBSCRIBE_URL },
    ],
    ["optional email without unsubscribe link", "calculator_report", "fr", { hours: "1", parcelsPerYear: 1 }],
    ["http URL", "waitlist_confirm", "fr", { confirmUrl: "http://dropi.example/c" }],
    ["javascript URL", "waitlist_confirm", "fr", { confirmUrl: "javascript:alert(1)" }],
    ["quote in a URL", "waitlist_confirm", "fr", { confirmUrl: 'https://dropi.example/"x' }],
    ["line break in a text field", "waitlist_confirm", "fr", { ...SAMPLES.waitlist_confirm, firstName: "Sami\nBcc: x" }],
    ["text too long", "waitlist_confirm", "fr", { ...SAMPLES.waitlist_confirm, firstName: "x".repeat(201) }],
    ["negative count", "calculator_report", "fr", { ...SAMPLES.calculator_report, parcelsPerYear: -1 }],
    ["count as a string", "calculator_report", "fr", { ...SAMPLES.calculator_report, parcelsPerYear: "24" }],
  ])("rejects %s", (_label, template, locale, data) => {
    expect(() => renderEmail(template, locale, data)).toThrow(EmailTemplateError);
  });

  it("error messages never quote the data", () => {
    try {
      renderEmail("waitlist_confirm", "fr", { confirmUrl: "https://secret.example/token-xyz", firstName: "a\nb" });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).toBe("waitlist_confirm: invalid field firstName");
    }
  });

  it("allows http URLs for a local server only", () => {
    expect(() => renderEmail("waitlist_confirm", "fr", { confirmUrl: "http://127.0.0.1:5000/c?t=1" })).not.toThrow();
  });
});

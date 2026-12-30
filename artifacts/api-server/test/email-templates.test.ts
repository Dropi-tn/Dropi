import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createEmailRenderer, type EmailRenderer } from "../src/lib/email/render";
import {
  EMAIL_TEMPLATE_LOCALES,
  EmailTemplateError,
  loadEmailTemplates,
  loadEmailTemplateSamples,
  templateBaseName,
  type MailTemplate,
} from "../src/lib/email/templates";
import { checkTemplates, syncEmailTemplates, type TemplateStore } from "../src/cli/sync-email-templates";

// Email templates as code (#227, ADR 0011 §3): every template × locale renders with
// Handlebars the way Trigger Email does, escapes data, and the sync never deletes.

let templates: MailTemplate[];
let samples: Map<string, Record<string, unknown>>;
let renderer: EmailRenderer;

beforeAll(async () => {
  templates = await loadEmailTemplates();
  samples = await loadEmailTemplateSamples();
  renderer = createEmailRenderer(templates);
});

const DIR: Record<string, string> = { fr: "ltr", en: "ltr", ar: "rtl" };
const bases = () => [...new Set(renderer.names.map(templateBaseName))];

describe("template folder", () => {
  it("has the layout partial and waitlist_confirm in every locale", () => {
    expect(templates.filter((t) => t.partial).map((t) => t.name)).toEqual(["layout"]);
    expect(renderer.names).toEqual(expect.arrayContaining(["waitlist_confirm_ar", "waitlist_confirm_en", "waitlist_confirm_fr"]));
  });

  it("every base template exists in fr, ar and en, with a sample", () => {
    for (const base of bases()) {
      for (const locale of EMAIL_TEMPLATE_LOCALES) expect(renderer.names).toContain(`${base}_${locale}`);
      expect(samples.has(base)).toBe(true);
    }
    expect(renderer.names.length).toBe(bases().length * EMAIL_TEMPLATE_LOCALES.length);
  });

  it("documents have only the mail_templates fields", () => {
    for (const t of templates) {
      expect(Object.keys(t).every((k) => ["name", "subject", "html", "text", "partial"].includes(k))).toBe(true);
    }
  });

  it("subjects are one line, non-empty and at most 78 characters", () => {
    for (const t of templates.filter((t) => !t.partial)) {
      expect(t.subject!.length).toBeGreaterThan(0);
      expect([...t.subject!].length).toBeLessThanOrEqual(78);
      expect(t.subject).not.toMatch(/[\r\n]/);
    }
  });

  it("uses {{{ }}} only inside href attributes", () => {
    for (const t of templates) {
      for (const field of ["subject", "html", "text"] as const) {
        const src = t[field] ?? "";
        const triples = [...src.matchAll(/\{\{\{/g)];
        for (const m of triples) expect(src.slice(Math.max(0, m.index - 6), m.index), `${t.name}.${field}`).toBe('href="');
      }
    }
  });

  it("loads no remote images or trackers", () => {
    for (const t of templates) expect(t.html ?? "").not.toMatch(/<img\b|<link\b|<script\b|url\(|src=/i);
  });

  it("rejects a missing locale", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "email-templates-"));
    await mkdir(path.join(dir, "only_fr"));
    for (const f of ["subject", "html", "text"]) await writeFile(path.join(dir, "only_fr", `fr.${f}.hbs`), "x");
    await expect(loadEmailTemplates(dir)).rejects.toThrow(EmailTemplateError);
    await expect(loadEmailTemplates(dir)).rejects.toThrow(/only_fr\/ar\.subject\.hbs/);
  });

  it("rejects an unexpected file", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "email-templates-"));
    await mkdir(path.join(dir, "t"));
    await writeFile(path.join(dir, "t", "de.subject.hbs"), "x");
    await expect(loadEmailTemplates(dir)).rejects.toThrow(/t\/de\.subject\.hbs/);
  });
});

describe.each(EMAIL_TEMPLATE_LOCALES)("rendering (%s)", (locale) => {
  it.each(["waitlist_confirm"])("%s renders with lang, dir and the URL", (base) => {
    const name = `${base}_${locale}`;
    const sample = samples.get(base)!;
    const out = renderer.render(name, sample);
    expect(out.html).toMatch(new RegExp(`<html lang="${locale}" dir="${DIR[locale]}">`));
    expect(out.html).toContain("Dropi");
    expect(out.subject).toBe(templates.find((t) => t.name === name)!.subject);
    if (typeof sample.confirmUrl === "string") {
      expect(out.html).toContain(`href="${sample.confirmUrl}"`);
      expect(out.text).toContain(sample.confirmUrl);
    }
    expect(out.html).not.toMatch(/\{\{|\}\}/);
    expect(out.text).not.toMatch(/\{\{|\}\}|</);
  });

  it("waitlist_confirm escapes a malicious first name in HTML", () => {
    const out = renderer.render(`waitlist_confirm_${locale}`, {
      firstName: '<script>alert("x")</script>',
      confirmUrl: "https://example.test/c?t=1",
    });
    expect(out.html).not.toContain("<script>");
    expect(out.html).toContain("&lt;script&gt;");
  });

  it("waitlist_confirm greets without a first name", () => {
    const out = renderer.render(`waitlist_confirm_${locale}`, { confirmUrl: "https://example.test/c?t=1" });
    expect(out.html).not.toMatch(/(Bonjour|Hi|عسلامة) ,/);
    expect(out.text.length).toBeGreaterThan(50);
  });
});

describe("snapshots", () => {
  it.each(["fr", "ar", "en"])("waitlist_confirm_%s", (locale) => {
    expect(renderer.render(`waitlist_confirm_${locale}`, samples.get("waitlist_confirm")!)).toMatchSnapshot();
  });
});

describe("checkTemplates", () => {
  it("passes for the repo", async () => {
    await expect(checkTemplates(templates)).resolves.toBeUndefined();
  });

  it("fails on a missing partial", async () => {
    const broken = templates.filter((t) => !t.partial);
    await expect(checkTemplates(broken)).rejects.toThrow(/layout/);
  });
});

// In-memory stand-in for `mail_templates` that records every write and offers delete
// only to prove the sync never calls it.
function fakeStore(initial: Record<string, Record<string, unknown>> = {}) {
  const docs = new Map(Object.entries(initial));
  const writes: string[] = [];
  let deletes = 0;
  const store: TemplateStore & { delete(name: string): void } = {
    async read(names) {
      return new Map(names.flatMap((n) => (docs.has(n) ? [[n, { ...docs.get(n)! }] as const] : [])));
    },
    async write(name, doc) {
      writes.push(name);
      docs.set(name, { ...doc });
    },
    delete(name) {
      deletes++;
      docs.delete(name);
    },
  };
  return { store, docs, writes, deletes: () => deletes };
}

describe("syncEmailTemplates", () => {
  it("creates everything on an empty collection, then is idempotent", async () => {
    const f = fakeStore();
    const first = await syncEmailTemplates(f.store, templates);
    expect(first.created).toEqual(templates.map((t) => t.name));
    expect(first.updated).toEqual([]);
    expect(f.docs.get("layout")).toMatchObject({ partial: true });
    expect(f.docs.get("waitlist_confirm_ar")).not.toHaveProperty("partial");

    f.writes.length = 0;
    const second = await syncEmailTemplates(f.store, templates);
    expect(second).toEqual({ created: [], updated: [], unchanged: templates.map((t) => t.name), dryRun: false });
    expect(f.writes).toEqual([]);
  });

  it("updates only changed documents and never deletes others", async () => {
    const f = fakeStore({ old_template_fr: { subject: "Old", html: "<p>old</p>", text: "old" } });
    await syncEmailTemplates(f.store, templates);
    f.docs.set("waitlist_confirm_en", { ...f.docs.get("waitlist_confirm_en"), subject: "Edited in the console" });
    f.docs.set("waitlist_confirm_fr", { ...f.docs.get("waitlist_confirm_fr"), amp: "<html amp></html>" });
    f.writes.length = 0;

    const r = await syncEmailTemplates(f.store, templates);
    expect(r.updated).toEqual(["waitlist_confirm_en", "waitlist_confirm_fr"]);
    expect(r.created).toEqual([]);
    expect(f.writes).toEqual(["waitlist_confirm_en", "waitlist_confirm_fr"]);
    expect(f.docs.get("waitlist_confirm_en")!.subject).toBe(templates.find((t) => t.name === "waitlist_confirm_en")!.subject);
    expect(f.docs.get("waitlist_confirm_fr")).not.toHaveProperty("amp");
    expect(f.docs.has("old_template_fr")).toBe(true);
    expect(f.deletes()).toBe(0);
  });

  it("--dry-run reports without writing", async () => {
    const f = fakeStore();
    const r = await syncEmailTemplates(f.store, templates, { dryRun: true });
    expect(r.dryRun).toBe(true);
    expect(r.created.length).toBe(templates.length);
    expect(f.writes).toEqual([]);
    expect(f.docs.size).toBe(0);
  });
});

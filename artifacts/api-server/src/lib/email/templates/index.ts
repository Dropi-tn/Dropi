import Handlebars from "handlebars";
import { USER_LANGS, type UserLang } from "@workspace/db";
import { calculatorReport } from "./calculator-report";
import { LAYOUT_HTML, LAYOUT_PARTIAL, LAYOUT_TEXT } from "./layout";
import type { LocalizedTemplate, TemplateSource } from "./types";
import { waitlistConfirm } from "./waitlist-confirm";

// Email templates as code (#227, ADR 0011 §3). Every email is a Handlebars template per
// language (fr, ar with dir="rtl", en) with a subject, an HTML part and a plain-text part,
// wrapped in the shared `dropi_layout` partial. `renderEmail()` renders one in process,
// wherever sending happens (the relay, a test, or the templates collection of a sender).
//
// Rendering follows Trigger Email's own rules, so a template renders the same here and in the
// extension: separate Handlebars environments for subject, HTML and text; only the HTML is
// escaped; no custom helpers (only built-ins such as `if`). Unlike the extension, the data is
// checked first: unknown templates, missing or extra fields and malformed values throw.

export type EmailField = {
  /** `text`: a short string; `count`: an integer ≥ 0; `url`: an https URL the server built. */
  kind: "text" | "count" | "url";
  optional?: boolean;
};

export type EmailTemplateSpec = {
  /** `optional` emails need `unsubscribeUrl` (#229); `transactional` ones never have it. */
  category: "transactional" | "optional";
  /** Every field the template renders, and nothing else (ADR 0011 §2: data minimisation). */
  fields: Record<string, EmailField>;
  source: LocalizedTemplate;
};

export const EMAIL_TEMPLATES = {
  waitlist_confirm: {
    category: "transactional",
    fields: { confirmUrl: { kind: "url" }, firstName: { kind: "text", optional: true } },
    source: waitlistConfirm,
  },
  calculator_report: {
    category: "optional",
    fields: {
      hours: { kind: "text" },
      parcelsPerYear: { kind: "count" },
      firstName: { kind: "text", optional: true },
      unsubscribeUrl: { kind: "url" },
    },
    source: calculatorReport,
  },
} as const satisfies Record<string, EmailTemplateSpec>;

export type EmailTemplateName = keyof typeof EMAIL_TEMPLATES;
export const EMAIL_TEMPLATE_NAMES = Object.keys(EMAIL_TEMPLATES) as EmailTemplateName[];
export { LAYOUT_HTML, LAYOUT_PARTIAL, LAYOUT_TEXT, type LocalizedTemplate, type TemplateSource };

export type RenderedEmail = { subject: string; html: string; text: string };

/** Bad template name, locale or data. The message names the field, never its value. */
export class EmailTemplateError extends Error {
  override name = "EmailTemplateError";
}

const MAX_TEXT = 200;
// Control characters (line breaks included): a subject must stay on one header line.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

function checkUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  // http only for a local server (emulators); quotes and angle brackets never.
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  return (url.protocol === "https:" || (url.protocol === "http:" && local)) && !/["'<>\s]/.test(value);
}

function checkData(name: string, spec: EmailTemplateSpec, data: Record<string, unknown>): void {
  for (const key of Object.keys(data)) {
    if (!Object.hasOwn(spec.fields, key)) throw new EmailTemplateError(`${name}: unexpected field ${key}`);
  }
  for (const [key, field] of Object.entries(spec.fields)) {
    const value = data[key];
    if (value === undefined || value === null || value === "") {
      if (field.optional) continue;
      throw new EmailTemplateError(`${name}: missing field ${key}`);
    }
    const ok =
      field.kind === "count"
        ? Number.isSafeInteger(value) && (value as number) >= 0
        : typeof value === "string" &&
          value.length <= (field.kind === "url" ? 2048 : MAX_TEXT) &&
          !CONTROL.test(value) &&
          (field.kind !== "url" || checkUrl(value));
    if (!ok) throw new EmailTemplateError(`${name}: invalid field ${key}`);
  }
}

type Compiled = { subject: HandlebarsTemplateDelegate; html: HandlebarsTemplateDelegate; text: HandlebarsTemplateDelegate };
let compiled: Map<string, Compiled> | undefined;

/** Compiles every template once, on first use (nothing runs at import: ADR 0001 cold start). */
function compiledTemplates(): Map<string, Compiled> {
  if (compiled) return compiled;
  const subject = Handlebars.create();
  const html = Handlebars.create();
  const text = Handlebars.create();
  html.registerPartial(LAYOUT_PARTIAL, LAYOUT_HTML);
  text.registerPartial(LAYOUT_PARTIAL, LAYOUT_TEXT);
  const map = new Map<string, Compiled>();
  for (const name of EMAIL_TEMPLATE_NAMES) {
    for (const locale of USER_LANGS) {
      const source: TemplateSource = EMAIL_TEMPLATES[name].source[locale];
      map.set(`${name}_${locale}`, {
        // As Trigger Email compiles them: subject and text unescaped, HTML escaped.
        subject: subject.compile(source.subject, { noEscape: true }),
        html: html.compile(source.html),
        text: text.compile(source.text, { noEscape: true }),
      });
    }
  }
  compiled = map;
  return map;
}

/**
 * Renders one email. `data` must hold exactly the template's fields (see EMAIL_TEMPLATES):
 * anything else throws an EmailTemplateError before rendering.
 */
export function renderEmail(template: string, locale: string, data: Record<string, unknown>): RenderedEmail {
  if (!Object.hasOwn(EMAIL_TEMPLATES, template)) throw new EmailTemplateError(`unknown email template ${template}`);
  if (!USER_LANGS.includes(locale as UserLang)) throw new EmailTemplateError(`${template}: unknown locale`);
  const spec: EmailTemplateSpec = EMAIL_TEMPLATES[template as EmailTemplateName];
  checkData(template, spec, data);
  const t = compiledTemplates().get(`${template}_${locale}`)!;
  return {
    subject: t.subject(data).trim(),
    html: t.html(data),
    // Blank lines left by `{{#if}}` blocks are collapsed; one final newline.
    text: `${t
      .text(data)
      .replace(/\n{3,}/g, "\n\n")
      .trim()}\n`,
  };
}

/**
 * Renders a queued email by its full template name, as `enqueueEmail()` stores it in the
 * outbox payload (`waitlist_confirm_fr`: base name, underscore, locale).
 */
export function renderQueuedEmail(fullName: string, data: Record<string, unknown>): RenderedEmail {
  const cut = fullName.lastIndexOf("_");
  if (cut <= 0) throw new EmailTemplateError("invalid queued template name");
  return renderEmail(fullName.slice(0, cut), fullName.slice(cut + 1), data);
}

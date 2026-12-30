import Handlebars from "handlebars";
import { TEMPLATE_FIELDS, type MailTemplate } from "./templates";

// Renders `mail_templates` documents the way Trigger Email 0.2.11 does
// (`firestore-send-email/functions/src/templates.ts`), so the tests and the sync check see
// what recipients get: one Handlebars environment per field; a document with `partial`
// registers each of its fields as a partial named after the document in that field's
// environment; `subject` and `text` compile with `noEscape` (plain text), `html` escapes.
// Used by the tests and `src/cli/sync-email-templates.ts` only (Handlebars is a dev
// dependency): the `api` function never imports it.

export type RenderedEmail = { subject: string; html: string; text: string };

export interface EmailRenderer {
  readonly names: readonly string[];
  render(name: string, data: Record<string, unknown>): RenderedEmail;
}

const NO_ESCAPE: Record<(typeof TEMPLATE_FIELDS)[number], boolean> = { subject: true, html: false, text: true };

export function createEmailRenderer(templates: readonly MailTemplate[]): EmailRenderer {
  const envs = Object.fromEntries(TEMPLATE_FIELDS.map((f) => [f, Handlebars.create()])) as Record<
    (typeof TEMPLATE_FIELDS)[number],
    typeof Handlebars
  >;
  for (const t of templates.filter((t) => t.partial)) {
    for (const field of TEMPLATE_FIELDS) {
      const source = t[field];
      if (source !== undefined) envs[field].registerPartial(t.name, source);
    }
  }
  // `{{#> layout}}…{{/layout}}` silently renders only its block when `layout` is missing:
  // refuse a template that names a partial nobody defines.
  const partialNames = new Set(templates.filter((t) => t.partial).map((t) => t.name));
  for (const t of templates) {
    for (const field of TEMPLATE_FIELDS) {
      for (const m of (t[field] ?? "").matchAll(/\{\{~?#?>\s*([A-Za-z0-9_-]+)/g)) {
        if (!partialNames.has(m[1]!)) throw new Error(`${t.name}.${field}: unknown partial ${m[1]}`);
      }
    }
  }
  const compiled = new Map<string, Record<(typeof TEMPLATE_FIELDS)[number], Handlebars.TemplateDelegate>>();
  for (const t of templates.filter((t) => !t.partial)) {
    const fns = {} as Record<(typeof TEMPLATE_FIELDS)[number], Handlebars.TemplateDelegate>;
    for (const field of TEMPLATE_FIELDS) {
      // Like the extension: no `strict`; a missing partial still throws when rendering.
      fns[field] = envs[field].compile(t[field] ?? "", { noEscape: NO_ESCAPE[field] });
    }
    compiled.set(t.name, fns);
  }
  return {
    names: [...compiled.keys()],
    render(name, data) {
      const fns = compiled.get(name);
      if (!fns) throw new Error(`unknown email template ${name}`);
      return { subject: fns.subject(data), html: fns.html(data), text: fns.text(data) };
    },
  };
}

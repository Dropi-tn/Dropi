import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { USER_LANGS, type UserLang } from "@workspace/db";

// Email templates as code (#227, ADR 0011 §3). The source of truth is the folder
// `artifacts/api-server/email-templates/`; the deploy job copies it into the Firestore
// `mail_templates` collection (`src/cli/sync-email-templates.ts`), where Trigger Email
// renders them with Handlebars. This module only reads the folder: no Firestore, no
// Handlebars, so nothing here is loaded by the `api` function.
//
// Layout of the folder:
//   partials/<name>.<field>.hbs        a shared partial (field: subject | html | text)
//   <base>/<locale>.<field>.hbs        one template per locale, all three fields required
//   <base>/sample.json                 sample data for the tests and the sync check
// A template is stored as `<base>_<locale>` (`waitlist_confirm_fr`), the name
// `enqueueEmail()` writes into `mail.template.name`.

/** The fields of a `mail_templates` document that this repo manages (Trigger Email 0.2.11). */
export type MailTemplateDocument = { subject?: string; html?: string; text?: string; partial?: true };
/** A `mail_templates` document plus its id (`name`). */
export type MailTemplate = MailTemplateDocument & { name: string };

export const TEMPLATE_FIELDS = ["subject", "html", "text"] as const;
type TemplateField = (typeof TEMPLATE_FIELDS)[number];

export const EMAIL_TEMPLATE_LOCALES: readonly UserLang[] = USER_LANGS;
export const PARTIALS_DIR = "partials";
const SAMPLE_FILE = "sample.json";
const NAME = /^[a-z][a-z0-9_]{0,59}$/;

/** `artifacts/api-server/email-templates/`, next to `src/`. */
export const DEFAULT_TEMPLATES_DIR = fileURLToPath(new URL("../../../email-templates/", import.meta.url));

export class EmailTemplateError extends Error {}

function parseFileName(file: string): { stem: string; field: TemplateField } | null {
  const m = /^([a-z][a-z0-9_]*)\.(subject|html|text)\.hbs$/.exec(file);
  return m ? { stem: m[1]!, field: m[2] as TemplateField } : null;
}

async function listDir(dir: string) {
  return (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
}

async function readField(file: string, field: TemplateField): Promise<string> {
  const raw = await readFile(file, "utf8");
  // A subject is one line; html and text keep their content minus the trailing newline.
  return field === "subject" ? raw.trim() : raw.replace(/\s+$/, "");
}

/**
 * Reads every partial and template of the folder, sorted by name, in the exact shape of
 * a `mail_templates` document. Throws `EmailTemplateError` on an unexpected file, a
 * missing locale or field, a multi-line or empty subject.
 */
export async function loadEmailTemplates(dir: string = DEFAULT_TEMPLATES_DIR): Promise<MailTemplate[]> {
  const out: MailTemplate[] = [];
  for (const entry of await listDir(dir)) {
    if (!entry.isDirectory()) continue; // README.md and other notes
    const sub = path.join(dir, entry.name);
    if (entry.name === PARTIALS_DIR) {
      const partials = new Map<string, MailTemplate>();
      for (const file of await listDir(sub)) {
        const parsed = parseFileName(file.name);
        if (!file.isFile() || !parsed || !NAME.test(parsed.stem)) {
          throw new EmailTemplateError(`${PARTIALS_DIR}/${file.name}: expected <name>.<subject|html|text>.hbs`);
        }
        const doc = partials.get(parsed.stem) ?? { name: parsed.stem, partial: true };
        doc[parsed.field] = await readField(path.join(sub, file.name), parsed.field);
        partials.set(parsed.stem, doc);
      }
      out.push(...partials.values());
      continue;
    }
    if (!NAME.test(entry.name)) throw new EmailTemplateError(`${entry.name}: template names are lower-case snake_case`);
    const byLocale = new Map<string, MailTemplate>();
    for (const file of await listDir(sub)) {
      if (file.name === SAMPLE_FILE) continue;
      const parsed = parseFileName(file.name);
      if (!file.isFile() || !parsed || !(EMAIL_TEMPLATE_LOCALES as readonly string[]).includes(parsed.stem)) {
        throw new EmailTemplateError(
          `${entry.name}/${file.name}: expected <${EMAIL_TEMPLATE_LOCALES.join("|")}>.<subject|html|text>.hbs`,
        );
      }
      const name = `${entry.name}_${parsed.stem}`;
      const doc = byLocale.get(name) ?? { name };
      doc[parsed.field] = await readField(path.join(sub, file.name), parsed.field);
      byLocale.set(name, doc);
    }
    for (const locale of EMAIL_TEMPLATE_LOCALES) {
      const doc = byLocale.get(`${entry.name}_${locale}`);
      for (const field of TEMPLATE_FIELDS) {
        if (!doc?.[field]) throw new EmailTemplateError(`${entry.name}/${locale}.${field}.hbs is missing or empty`);
      }
      if (/[\r\n]/.test(doc!.subject!)) throw new EmailTemplateError(`${entry.name}/${locale}.subject.hbs must be one line`);
      out.push(doc!);
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Sample data per template base name (`<base>/sample.json`), for the tests and the sync check. */
export async function loadEmailTemplateSamples(
  dir: string = DEFAULT_TEMPLATES_DIR,
): Promise<Map<string, Record<string, unknown>>> {
  const samples = new Map<string, Record<string, unknown>>();
  for (const entry of await listDir(dir)) {
    if (!entry.isDirectory() || entry.name === PARTIALS_DIR) continue;
    let raw: string;
    try {
      raw = await readFile(path.join(dir, entry.name, SAMPLE_FILE), "utf8");
    } catch {
      throw new EmailTemplateError(`${entry.name}/${SAMPLE_FILE} is missing`);
    }
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new EmailTemplateError(`${entry.name}/${SAMPLE_FILE} must be a JSON object`);
    }
    samples.set(entry.name, data as Record<string, unknown>);
  }
  return samples;
}

/** `waitlist_confirm_fr` → `waitlist_confirm`. */
export function templateBaseName(name: string): string {
  return name.replace(/_[a-z]{2}$/, "");
}

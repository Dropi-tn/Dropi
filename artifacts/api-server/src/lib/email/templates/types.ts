import type { UserLang } from "@workspace/db";

/** One email in one language: Handlebars sources for the subject, the HTML and the plain text. */
export type TemplateSource = { subject: string; html: string; text: string };

/** One email in every language (fr, ar, en). */
export type LocalizedTemplate = Record<UserLang, TemplateSource>;

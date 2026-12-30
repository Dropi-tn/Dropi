// Shared i18n for Dropi apps (ADR 0013, #134): languages, direction and
// formatting. Messages live in ../catalogs/{fr,ar,en}.json: flat
// `{ "<explicit id>": "<ICU message>" }`, compiled at build time by the Vite
// plugin in ./vite-plugin.ts and loaded lazily, one catalog per language.

export const LANGS = ["fr", "ar", "en"] as const;
export type Lang = (typeof LANGS)[number];
export const DEFAULT_LANG: Lang = "fr";

export const isLang = (value: unknown): value is Lang => (LANGS as readonly unknown[]).includes(value);

/** Arabic is right-to-left; French and English left-to-right. */
export const dirOf = (lang: Lang): "rtl" | "ltr" => (lang === "ar" ? "rtl" : "ltr");

/**
 * BCP 47 locale for `Intl`. Tunisian Arabic with **Western digits** (decided in
 * #134: Tunisians read 0-9 on prices, phone numbers and codes).
 */
export const intlLocale = (lang: Lang): string => (lang === "ar" ? "ar-TN-u-nu-latn" : lang === "en" ? "en-TN" : "fr-TN");

/**
 * Money is stored as integer **millimes** (1 TND = 1000 millimes, ADR 0006).
 * Shown with 3 decimals in the user's language: "7,500 DT", "TND 7.500", "7,500 د.ت.".
 */
export function formatMillimes(millimes: number, lang: Lang): string {
  if (!Number.isInteger(millimes)) throw new TypeError("millimes must be an integer");
  return new Intl.NumberFormat(intlLocale(lang), {
    style: "currency",
    currency: "TND",
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  }).format(millimes / 1000);
}

/**
 * Dates and times in Tunisia's time zone, whatever the device says, on the 24-hour clock in
 * every language: "08:00", never "8:00 ص" (native review, #149) nor "8:00 AM", which the
 * fr-TN and en-TN locale data would give (#554).
 */
export function formatDateTime(
  date: Date,
  lang: Lang,
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" },
): string {
  return new Intl.DateTimeFormat(intlLocale(lang), {
    timeZone: "Africa/Tunis",
    hourCycle: "h23",
    ...options,
  })
    .format(date)
    .replace(BIDI_MARKS, "");
}

// Arabic numeric dates come with right-to-left marks after the day and the month
// ("29\u200f/12\u200f/2026"). Callers wrap dates in ltr(), where those marks reverse the
// pieces ("/2026/12/ 29"), so they are removed (#558). Text direction comes from the page.
const BIDI_MARKS = /[\u200e\u200f]/g;

/** Wraps text in a left-to-right isolate so numbers, codes and emails keep their order inside Arabic text. */
export const ltr = (text: string): string => `⁦${text}⁩`;

/**
 * Isolates text whose direction depends on its own letters (a name typed by a user, initials):
 * first-strong isolate, so "A. B." keeps its period on the right in an Arabic sentence and
 * Arabic initials keep their own order in a French one (#570). Use `ltr()` for numbers and codes.
 */
export const isolate = (text: string): string => `\u2068${text}\u2069`;

/** Tunisian phone numbers (the API accepts only +216 and 8 digits, #130): "20 123 456", "+216 20123456" or "21620123456" -> "20123456"; null if not 8 digits. */
export function nationalDigits(input: string): string | null {
  let digits = input.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("216")) digits = digits.slice(3);
  return /^[0-9]{8}$/.test(digits) ? digits : null;
}

/** "20123456" -> "+216 20 123 456" */
export const formatPhone = (digits: string) => `+216 ${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5)}`;

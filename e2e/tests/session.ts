import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, type Lang } from "./fixtures";

// Shared by the signed-in specs: catalogs, phone sign-in through the Auth emulator
// (offline "demo-dropi" project), and the emulator's account lookup.
export const AUTH_EMULATOR = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "127.0.0.1:9099"}`;

export const catalogs = Object.fromEntries(
  (["fr", "ar", "en"] as const).map((lang) => [
    lang,
    JSON.parse(readFileSync(new URL(`../../lib/i18n/catalogs/${lang}.json`, import.meta.url), "utf8")) as Record<string, string>,
  ]),
) as Record<Lang, Record<string, string>>;

/** A catalog message with `{name}` placeholders filled (plain placeholders only). */
export function message(lang: Lang, id: string, values: Record<string, string | number> = {}): string {
  return catalogs[lang][id].replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]));
}

export async function smsCode(e164: string): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const res = await fetch(`${AUTH_EMULATOR}/emulator/v1/projects/demo-dropi/verificationCodes`);
    const { verificationCodes = [] } = (await res.json()) as { verificationCodes?: { phoneNumber: string; code: string }[] };
    const code = verificationCodes.filter((c) => c.phoneNumber === e164).at(-1)?.code;
    if (code) return code;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no verification code for ${e164}`);
}

/** Signs in with a new random phone number in `lang`; returns the number (E.164). */
export async function signIn(page: Page, lang: Lang): Promise<string> {
  await page.goto("/");
  await page.locator(`[data-lang="${lang}"]`).first().click(); // the app opens in this language
  await page.goto("/app/sign-in");
  const national = `2${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
  await page.locator("#phone").fill(national);
  await page.locator("form button[type=submit]").click();
  await expect(page.locator("#code")).toBeVisible();
  await page.locator("#code").fill(await smsCode(`+216${national}`)); // six digits submit by themselves
  // The signed-in home: a new account has no name yet, so the neutral greeting.
  await expect(page.getByRole("heading", { level: 1, name: catalogs[lang]["app.dashboard.greeting"] })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  return `+216${national}`;
}

/** The Firebase uid of the emulator account with this phone number. */
export async function uidOf(e164: string): Promise<string> {
  const res = await fetch(`${AUTH_EMULATOR}/identitytoolkit.googleapis.com/v1/projects/demo-dropi/accounts:query`, {
    method: "POST",
    headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
    body: JSON.stringify({ returnUserInfo: true }),
  });
  const { userInfo = [] } = (await res.json()) as { userInfo?: { localId: string; phoneNumber?: string }[] };
  const uid = userInfo.find((u) => u.phoneNumber === e164)?.localId;
  if (!uid) throw new Error(`no emulator account for ${e164}`);
  return uid;
}

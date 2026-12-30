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
/**
 * Signs in with a fresh phone number. While booking is open, a new account first sees the
 * profile setup (#562): by default it is completed here (name, then a pickup address), so the
 * test starts on the home. `{ setup: "stay" }` stops on the setup instead.
 */
export async function signIn(page: Page, lang: Lang, opts: { setup?: "complete" | "stay"; zone?: string } = {}): Promise<string> {
  await page.goto("/");
  await page.locator(`[data-lang="${lang}"]`).first().click(); // the app opens in this language
  await page.goto("/app/sign-in");
  const national = `2${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
  await page.locator("#phone").fill(national);
  await page.locator("form button[type=submit]").click();
  await expect(page.locator("#code")).toBeVisible();
  await page.locator("#code").fill(await smsCode(`+216${national}`)); // six digits submit by themselves
  // The signed-in home (a new account has no name yet, so the neutral greeting), or the setup.
  const home = page.getByRole("heading", { level: 1, name: catalogs[lang]["app.dashboard.greeting"] });
  const setup = page.getByRole("heading", { level: 1, name: catalogs[lang]["app.setup.title"] });
  await expect(home.or(setup)).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  if (opts.setup !== "stay" && (await setup.isVisible())) await completeSetup(page, lang, { zone: opts.zone });
  return `+216${national}`;
}

/** The name completeSetup() gives an account. */
export const SETUP_NAME = "Sami Ben Ali";

/**
 * Fills the profile setup's remaining steps (#562) and waits for the home. The address gets the
 * Dropi zone `zone`, or the first one listed: the setup requires one while zones exist (#574).
 */
export async function completeSetup(page: Page, lang: Lang, opts: { zone?: string } = {}): Promise<void> {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  const nameStep = page.getByRole("heading", { level: 2, name: m("setup.nameTitle") });
  const addressStep = page.getByRole("heading", { level: 2, name: m("setup.addressTitle") });
  await expect(nameStep.or(addressStep)).toBeVisible();
  if (await nameStep.isVisible()) {
    await page.getByLabel(m("account.nameLabel")).fill(SETUP_NAME);
    await page.getByRole("button", { name: m("account.nameSave") }).click();
  }
  const home = page.getByRole("heading", { level: 1, name: new RegExp(`^${m("dashboard.greeting")}`) });
  await expect(addressStep.or(home)).toBeVisible();
  if (await addressStep.isVisible()) {
    await page.getByRole("button", { name: m("addressLabelHome") }).click();
    await page.locator("#governorate").selectOption("Ariana");
    await page.locator("#landmark").fill("Près de la poste");
    const zone = page.locator("#zoneCode");
    if (opts.zone) await zone.selectOption(opts.zone);
    else if ((await zone.getAttribute("aria-required")) === "true") {
      await zone.selectOption((await zone.locator("option").nth(1).getAttribute("value"))!);
    }
    await page.getByRole("button", { name: m("addressSave"), exact: true }).click();
  }
  await expect(home).toBeVisible();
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

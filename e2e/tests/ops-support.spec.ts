import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { message, signIn, uidOf } from "./session";
import { grantRole, hasDatabase, seedOpsOrder } from "./staff";

// Support console (#186) on the real API (#185) and the throwaway Postgres: a support
// agent finds a seeded order by the recipient's phone and by its code, reads the
// timeline, reveals the contact with a reason and writes an internal note.
test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to seed orders and grant the support role");
test.describe.configure({ timeout: 120_000 });

const axeSerious = async (page: Page, include?: string) => {
  const builder = new AxeBuilder({ page });
  const result = await (include ? builder.include(include) : builder).analyze();
  return result.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id);
};

test("support: find an order by phone or code, read its history, reveal and note", async ({
  page,
  lang,
  pageErrors: _,
}, testInfo) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.${id}`, values);
  const { code, recipientPhone } = seedOpsOrder(`${testInfo.project.name}-support`);
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "support");

  // A support-only agent lands on Today with the search box first, and sees no ops pages.
  await page.goto("/ops/");
  await expect(page.getByRole("heading", { level: 1, name: m("today.title") })).toBeVisible();
  await expect(page.getByRole("link", { name: m("navOrders"), exact: true })).toHaveCount(0);
  await expect(page.getByText(m("today.privacyTitle"))).toBeVisible();

  // The number as a caller reads it out: spaces, no country code. Searched from Today, it
  // opens the support page with the results, and never travels in the URL.
  const national = recipientPhone.slice(4);
  const spoken = `${national.slice(0, 2)} ${national.slice(2, 5)} ${national.slice(5)}`;
  await page.getByLabel(m("support.searchLabel")).fill(spoken);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/ops\/support$/);
  await expect(page.getByRole("heading", { level: 1, name: m("support.title") })).toBeVisible();
  const box = page.getByLabel(m("support.searchLabel"));
  await expect(box).toHaveValue(spoken);
  const results = page.getByRole("list", { name: m("support.resultsLabel") });
  await expect(results.getByRole("button", { name: new RegExp(code) })).toBeVisible();
  await expect(page.locator("main")).not.toContainText("Trabelsi"); // masked until revealed
  expect(await axeSerious(page)).toEqual([]);

  // By code, in lower case: one order, opened at once with its timeline.
  await box.fill(code.toLowerCase());
  await page.getByRole("button", { name: m("support.searchButton") }).click();
  const panel = page.getByRole("region", { name: code });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("heading", { name: m("support.timeline") })).toBeVisible();
  await expect(panel.getByText(m("orders.status.booked"), { exact: true }).last()).toBeVisible();
  await expect(panel.getByText(m("support.shareHint"))).toBeVisible();
  // Masked initials are isolated: in Arabic "A. T." keeps its last period before the phone (#621).
  await expect(panel.getByText(/\u2068A\. T\.\u2069 · /)).toBeVisible();
  // One result in words, not "commande(s)"; the slot's end shows its time only (#589).
  await expect(
    page.getByText({ fr: "1 commande trouvée", en: "1 order found", ar: "لقينا طلب واحد" }[lang], { exact: true }),
  ).toBeVisible();
  await expect(panel.getByText(/\d{1,2}:\d{2} – \d{1,2}:\d{2}/)).toBeVisible();

  // Reveal the full contact, with a reason.
  await panel.getByRole("button", { name: m("support.reveal") }).click();
  const dialog = page.getByRole("dialog", { name: m("support.revealTitle", { code }) });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(m("support.revealReason")).selectOption({ label: m("support.revealReasons.call_recipient") });
  await dialog.getByRole("button", { name: m("support.revealButton") }).click();
  await expect(dialog.getByText("Amira Trabelsi")).toBeVisible();
  await expect(dialog.getByRole("link", { name: recipientPhone })).toHaveAttribute("href", `tel:${recipientPhone}`);
  expect(await axeSerious(page, "dialog")).toEqual([]);
  await dialog.getByRole("button", { name: m("support.close") }).click();
  await expect(dialog).toBeHidden();

  // An internal note, saved and listed with the author's role.
  await panel.getByLabel(m("support.noteLabel")).fill("Recipient asks for delivery after 17h");
  await panel.getByRole("button", { name: m("support.noteSave") }).click();
  await expect(panel.getByText(m("support.noteSaved"))).toBeVisible();
  await expect(panel.getByText("Recipient asks for delivery after 17h")).toBeVisible();
  await expect(panel.getByText(new RegExp(m("support.actor.support")))).toBeVisible();
});

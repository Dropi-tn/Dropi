import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { openConsolePage } from "./console";
import { message, signIn, uidOf } from "./session";
import { deliverForCash, grantRole, hasDatabase, seedOpsOrder } from "./staff";

// Console cash page (#449) on the real API (#169) and the throwaway Postgres: record what
// the courier handed over (a different amount asks for a confirmation), correct it with a
// reason, pay the sender, and read the day's totals.
test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to seed a delivered order and grant the ops role");
test.describe.configure({ timeout: 180_000 });

const FLAGS_TTL_MS = 60_000; // the API's settings cache (lib/flags/reader.ts)
let flagSetAt = 0;

const axeSerious = async (page: Page, include?: string) => {
  const builder = new AxeBuilder({ page });
  const result = await (include ? builder.include(include) : builder).analyze();
  return result.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id);
};

test("cash: record, correct with a reason, pay the sender, read the day", async ({ page, lang, pageErrors: _ }, testInfo) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.${id}`, values);
  const { code, courier } = seedOpsOrder(`${testInfo.project.name}-cash`, "recipient");
  deliverForCash(code, courier);
  flagSetAt ||= Date.now();
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");
  // The first run turns `pilot_cash` on: wait until every API instance has read it.
  await page.waitForTimeout(Math.max(0, flagSetAt + FLAGS_TTL_MS + 2_000 - Date.now()));

  await page.goto("/ops/orders");
  await openConsolePage(page, lang, "navCash");
  await expect(page).toHaveURL(/\/ops\/cash/);
  await expect(page.getByRole("heading", { level: 1, name: m("cash.title") })).toBeVisible();
  const row = page.getByRole("listitem", { name: code });
  await expect(row).toContainText(courier);
  await expect(row).toContainText(m("cash.state.to_record"));
  expect(await axeSerious(page)).toEqual([]);

  // The recipient pays the delivery: one total to collect, goods 40 + delivery 7.5.
  await expect(row).toContainText(/47[.,]500/);

  // Record less than that: the dialog asks to confirm the difference.
  await row.getByRole("button", { name: `${m("cash.record")} ${code}` }).click();
  const record = page.getByRole("dialog", { name: m("cash.dialog.collectTitle", { code }) });
  await record.getByLabel(m("cash.dialog.amount")).fill("35");
  await record.getByRole("button", { name: m("cash.dialog.collectSave") }).click();
  await expect(record.getByText(m("cash.dialog.invalid"))).toBeVisible();
  await record.getByRole("checkbox").check();
  expect(await axeSerious(page, "dialog")).toEqual([]);
  await record.getByRole("button", { name: m("cash.dialog.collectSave") }).click();
  await expect(record).toBeHidden();
  await expect(page.getByText(m("cash.saved", { code }))).toBeVisible();
  await expect(row).toContainText(m("cash.state.recorded"));

  // Correct it to the full amount: a reason is required.
  await row.getByRole("button", { name: `${m("cash.correct")} ${code}` }).click();
  const correct = page.getByRole("dialog", { name: m("cash.dialog.correctTitle", { code }) });
  await correct.getByLabel(m("cash.dialog.amount")).fill("47,5");
  await correct.getByRole("button", { name: m("cash.dialog.correctSave") }).click();
  await expect(correct.getByText(m("cash.dialog.invalid"))).toBeVisible();
  await correct.getByLabel(m("cash.dialog.reason")).selectOption({ label: m("cash.reasons.courier_miscounted") });
  await correct.getByRole("button", { name: m("cash.dialog.correctSave") }).click();
  await expect(correct).toBeHidden();

  // Pay the sender with a transfer reference: final, no more actions on the row.
  await row.getByRole("button", { name: `${m("cash.remit")} ${code}` }).click();
  const remit = page.getByRole("dialog", { name: m("cash.dialog.remitTitle", { code }) });
  await remit.getByLabel(m("cash.dialog.reference")).fill(`VIR-${code}`);
  await remit.getByRole("button", { name: m("cash.dialog.remitSave") }).click();
  await expect(remit).toBeHidden();
  await expect(row).toContainText(m("cash.state.paid"));
  await expect(row.getByRole("button")).toHaveCount(0);

  // The day's report counts this courier's collection.
  const perCourier = page.getByRole("table", { name: m("cash.byCourier") });
  await expect(perCourier.getByRole("row", { name: new RegExp(courier) })).toBeVisible();
});

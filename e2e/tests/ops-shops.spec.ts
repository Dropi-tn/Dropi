import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { openConsolePage } from "./console";
import { message, signIn, uidOf } from "./session";
import { grantRole, hasDatabase } from "./staff";

// Console shop payouts (#605, API #192): the shops by amount owed, one shop's statement and
// its CSV, and recording a payout (checked here, then by the API). The sign-in and the ops
// role are real (throwaway Postgres); the shop endpoints are stubbed, so no money moves.
test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to grant the ops role");

const KAF = { id: "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f", name: "Kaf Shop", active: true, owedMillimes: 90_000 };
const AMEL = { id: "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a", name: "Amel Bio", active: false, owedMillimes: 0 };

async function stubShops(page: Page) {
  const calls = { payouts: [] as { key: string | undefined; body: unknown }[], exports: 0 };
  let owed = KAF.owedMillimes;
  await page.route("**/api/v1/ops/shops", (route) => route.fulfill({ json: { items: [AMEL, { ...KAF, owedMillimes: owed }] } }));
  await page.route("**/api/v1/ops/shop-statement?*", (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({
      json: {
        shopId: KAF.id,
        from: url.searchParams.get("from"),
        to: url.searchParams.get("to"),
        openingMillimes: 20_000,
        lines: [
          {
            journalId: "j1",
            businessDate: "2026-12-02",
            kind: "cod_collected",
            orderId: "o1",
            orderCode: "DRP-7K2M9Q",
            amountMillimes: 80_000,
          },
          {
            journalId: "j2",
            businessDate: "2026-12-05",
            kind: "shop_payout",
            orderId: null,
            orderCode: null,
            amountMillimes: -10_000,
          },
        ],
        creditedMillimes: 80_000,
        paidMillimes: 10_000,
        closingMillimes: 90_000,
      },
    });
  });
  await page.route("**/api/v1/ops/shop-statement/export?*", (route) => {
    calls.exports++;
    return route.fulfill({ contentType: "text/csv", body: "business_date,kind,order_code,amount_tnd,owed_tnd\n" });
  });
  await page.route(`**/api/v1/ops/shops/${KAF.id}/payouts`, (route) => {
    calls.payouts.push({ key: route.request().headers()["idempotency-key"], body: route.request().postDataJSON() });
    if (calls.payouts.length === 1)
      return route.fulfill({ status: 503, json: { code: "unavailable", message: "x", details: { reason: "payouts_disabled" } } });
    owed -= 25_500;
    return route.fulfill({
      status: 201,
      json: { journalId: "j3", shopId: KAF.id, amountMillimes: 25_500, businessDate: "2026-12-30", owedAfterMillimes: owed },
    });
  });
  return calls;
}

test("shops: owed first, a statement with its CSV, a payout checked then recorded", async ({ page, lang, pageErrors: _ }) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.shops.${id}`, values);
  const calls = await stubShops(page);
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");

  await page.goto("/ops/orders");
  await openConsolePage(page, lang, "navShops");
  await expect(page).toHaveURL(/\/ops\/shops$/);
  await expect(page.getByRole("heading", { level: 1, name: m("title") })).toBeVisible();
  // The shop owed money comes first, whatever the API's order.
  await expect(page.getByRole("row").nth(1)).toContainText(KAF.name);
  await expect(page.getByRole("row").nth(2)).toContainText(m("inactive"));
  let overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page wider than the viewport").toBeLessThanOrEqual(0);
  let axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // The statement: four totals and the lines, signed.
  await page.getByRole("row").nth(1).getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/ops/shops/${KAF.id}$`));
  await expect(page.getByRole("heading", { level: 1, name: KAF.name })).toBeVisible();
  await expect(page.getByText(m("total.closing"))).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "DRP-7K2M9Q" })).toContainText(m("kind.cod_collected"));
  await expect(page.getByRole("row").filter({ hasText: m("kind.shop_payout") })).toContainText("−");
  overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page wider than the viewport").toBeLessThanOrEqual(0);
  axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // The CSV is fetched with the token, then downloaded.
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: m("csv") }).click();
  expect((await download).suggestedFilename()).toMatch(/^dropi-Kaf-Shop-\d{4}-\d{2}-01-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(calls.exports).toBe(1);

  // The payout: above what is owed and a reference with a name are refused here.
  await page.getByRole("button", { name: m("recordPayout") }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(m("amountLabel")).fill("100");
  await dialog.getByLabel(m("referenceLabel")).fill("Ahmed Ben Salah");
  await dialog.getByRole("button", { name: m("payoutConfirm") }).click();
  await expect(dialog.getByLabel(m("amountLabel"))).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByLabel(m("referenceLabel"))).toHaveAttribute("aria-invalid", "true");
  expect(calls.payouts).toHaveLength(0);
  // Valid: while payouts are off, the API's reason is said in plain words.
  await dialog.getByLabel(m("amountLabel")).fill("25,5");
  await dialog.getByLabel(m("referenceLabel")).fill("VIR-2026-0042");
  await dialog.getByRole("button", { name: m("payoutConfirm") }).click();
  await expect(dialog.getByRole("alert")).toHaveText(m("payoutsDisabled"));
  // Once open, the same payout (same Idempotency-Key) goes through.
  await dialog.getByRole("button", { name: m("payoutConfirm") }).click();
  await expect(dialog).toHaveCount(0);
  expect(calls.payouts.map((p) => p.body)).toEqual([
    { amountMillimes: 25_500, reference: "VIR-2026-0042" },
    { amountMillimes: 25_500, reference: "VIR-2026-0042" },
  ]);
  expect(calls.payouts[0].key).toMatch(/^[0-9a-f-]{36}$/);
  expect(calls.payouts[1].key).toBe(calls.payouts[0].key);
  await expect(page.getByRole("status")).toContainText("64");
});

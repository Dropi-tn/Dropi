import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { message, signIn, uidOf } from "./session";
import { grantRole, hasDatabase, seedOpsOrder } from "./staff";

// Ops console orders (#159), on the real API (#156, #158) and the throwaway Postgres:
// a staff member finds a seeded order, assigns a seeded courier and records pickup,
// transit and delivery on the courier's behalf. A second test stubs the list to check
// that live refreshes update rows in place without reordering them.
test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to seed orders and grant the ops role");
test.describe.configure({ timeout: 120_000 });

const axeSerious = async (page: Page, include?: string) => {
  const builder = new AxeBuilder({ page });
  const result = await (include ? builder.include(include) : builder).analyze();
  return result.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id);
};

test("ops orders: find, assign, then record pickup to delivery", async ({ page, lang, pageErrors: _ }, testInfo) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.${id}`, values);
  const { code, courier, day } = seedOpsOrder(testInfo.project.name, "recipient");
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");

  // The console opens on Today; filter orders on the seeded day and zone through the URL.
  await page.goto("/ops/");
  await expect(page.getByRole("heading", { level: 1, name: m("today.title") })).toBeVisible();
  await page.goto(`/ops/orders?date=${day}&zone=e2e-nord`);
  await expect(page.getByRole("heading", { level: 1, name: m("orders.title") })).toBeVisible();
  const row = page.getByRole("row", { name: new RegExp(code) });
  await expect(row).toBeVisible();
  await expect(row.getByText(m("orders.status.booked"), { exact: true })).toBeVisible();
  await expect(row.getByText(m("orders.noCourier"))).toBeVisible();
  // What was booked, for the size check at pickup (#540).
  await expect(row.getByText(`${m("sizeSmall")} · ${m("weightW2")}`)).toBeVisible();
  await expect(row).not.toContainText("Ben Ali"); // contacts are masked (#156)
  // One short row on every screen: on a phone the table scrolls sideways instead of wrapping each cell (#568).
  expect((await row.boundingBox())!.height).toBeLessThan(100); // three short lines in the route cell
  expect((await page.locator("thead tr").boundingBox())!.height).toBeLessThan(80); // headers on at most two lines
  if ((page.viewportSize()?.width ?? 1280) < 768) {
    const box = page.locator("table").locator("..");
    expect(await box.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  }
  // Who pays (ADR 0025): a column and a filter, kept in the URL.
  const payer = page.getByLabel(m("orders.colPayer"));
  await expect(row.getByRole("cell", { name: m("orders.payer.recipient"), exact: true })).toBeVisible();
  await expect(row).toContainText(/47[.,]500/); // one total: 40 + 7.5
  await payer.selectOption("sender");
  await expect(page).toHaveURL(/payer=sender/);
  await expect(row).toHaveCount(0);
  await payer.selectOption("recipient");
  await expect(row).toBeVisible();
  expect(await axeSerious(page)).toEqual([]);

  // Sorting is announced with aria-sort.
  const slotHeader = page.getByRole("columnheader", { name: m("orders.colSlot") });
  await slotHeader.getByRole("button").click();
  await expect(slotHeader).toHaveAttribute("aria-sort", "ascending");
  await slotHeader.getByRole("button").click();
  await expect(slotHeader).toHaveAttribute("aria-sort", "descending");

  // Assign the seeded courier, with the keyboard.
  await row.getByRole("button", { name: m("orders.actionsFor", { code }) }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: m("orders.dialogTitle", { code }) });
  await expect(dialog).toBeVisible();
  expect(await axeSerious(page, "dialog")).toEqual([]);
  await dialog.getByLabel(m("orders.courier")).selectOption({ label: `${courier} (e2e-nord)` });
  // While it saves, only the pressed button turns (#695).
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/v1\/ops\/orders\//, async (route) => {
    if (route.request().method() !== "GET") await held;
    await route.continue();
  });
  await dialog.getByRole("button", { name: m("orders.assignButton") }).click();
  await expect(dialog.locator('button[aria-busy="true"]')).toHaveText(m("orders.assignButton"));
  release();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status")).toContainText(m("orders.done.assigned", { code, name: `\u2068${courier}\u2069` }));
  await expect(row.getByText(m("orders.status.assigned"), { exact: true })).toBeVisible();
  await expect(row.getByText(courier)).toBeVisible();

  // Pickup, transit, delivery: each step offers only what the lifecycle allows next.
  for (const [to, reasonLabel] of [
    ["picked_up", "orders.reasons.courier_called"],
    ["in_transit", "orders.reasons.courier_called"],
    ["delivered", "orders.reasons.recipient_confirmed"],
  ] as const) {
    await row.getByRole("button", { name: m("orders.actionsFor", { code }) }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByLabel(m("orders.newStatus")).selectOption({ label: m(`orders.status.${to}`) });
    await dialog.getByLabel(m("orders.reason"), { exact: true }).selectOption({ label: m(reasonLabel) });
    if (to === "delivered") await expect(dialog.getByText(m("orders.deliveredNote"))).toBeVisible();
    await dialog.getByRole("button", { name: m("orders.record") }).click();
    await expect(dialog).toBeHidden();
    await expect(row.getByText(m(`orders.status.${to}`), { exact: true })).toBeVisible();
  }

  // Delivered is final: nothing left to do.
  await row.getByRole("button", { name: m("orders.actionsFor", { code }) }).click();
  await expect(dialog.getByText(m("orders.final"))).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("ops orders: live refresh updates rows in place, a stale change is explained", async ({
  page,
  lang,
  pageErrors: _,
}, testInfo) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.${id}`, values);
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");

  const order = (n: number, status: string, version: number, startsAt: string) => ({
    id: `eeeeeeee-0000-4000-8000-00000000000${n}`,
    publicCode: `DRP-LIVE${n}${testInfo.project.name.length}`,
    status,
    version,
    courierId: null,
    pickupZoneCode: "e2e-nord",
    deliveryZoneCode: "e2e-sud",
    pickup: { governorate: "Tunis", delegation: null, area: null, recipientName: "S. B.", recipientPhone: "+216 ••• 123" },
    delivery: { governorate: "Sousse", delegation: null, area: null, recipientName: "A. T.", recipientPhone: "+216 ••• 456" },
    slot: { id: `${n}`, startsAt, endsAt: startsAt },
    size: "small",
    weightBracket: "w2",
    priceMillimes: 7500,
    codMillimes: 0,
    payer: "sender",
    deliveryAttempts: 0,
    maxDeliveryAttempts: 3,
    returnFeeMillimes: null,
    collectAtReturnMillimes: 0,
    amountDueMillimes: 0,
    createdAt: "2030-01-01T08:00:00Z",
    updatedAt: "2030-01-01T08:00:00Z",
  });
  const A = order(1, "booked", 1, "2030-01-01T08:00:00Z");
  const B = order(2, "booked", 1, "2030-01-01T09:00:00Z");
  let refreshes = 0;
  await page.route(/\/api\/v1\/ops\/orders\?/, (route) => {
    const since = new URL(route.request().url()).searchParams.get("updatedSince");
    if (!since) return route.fulfill({ json: { items: [A, B], nextCursor: null, asOf: "2030-01-01T08:00:00Z" } });
    refreshes++;
    // B moved on, and a new order C appeared: both after A in the API's order.
    const C = order(3, "booked", 1, "2030-01-01T07:00:00Z");
    return route.fulfill({
      json: { items: [{ ...B, status: "assigned", version: 2 }, C], nextCursor: null, asOf: "2030-01-01T08:01:00Z" },
    });
  });
  await page.route(/\/api\/v1\/ops\/orders\/[^/]+\/status$/, (route) =>
    route.fulfill({ status: 409, json: { code: "conflict", message: "Changed.", details: { reason: "stale_version" } } }),
  );

  await page.clock.install();
  await page.goto("/ops/orders?date=2030-01-01");
  // The code cell also holds a screen-reader "(changed)" marker: keep the code only.
  const codes = async () => (await page.getByRole("row").locator("th[scope=row]").allTextContents()).map((c) => c.split(" ")[0]);
  await expect.poll(codes).toEqual([A.publicCode, B.publicCode]);

  await page.clock.fastForward(21_000);
  await expect.poll(() => refreshes).toBeGreaterThan(0);
  // C starts earliest, but rows never jump: B is updated in place and C is appended.
  await expect.poll(codes).toEqual([A.publicCode, B.publicCode, `${order(3, "", 0, "").publicCode}`]);
  await expect(
    page.getByRole("row", { name: new RegExp(B.publicCode) }).getByText(m("orders.status.assigned"), { exact: true }),
  ).toBeVisible();
  // A plural message (#589): the app picks the form; Arabic uses its dual, with no digit.
  await expect(page.getByRole("status")).toContainText(
    { fr: "2 commandes modifiées", en: "2 orders changed", ar: "طلبين تبدّلو" }[lang],
  );

  // Turning live off stops refreshing.
  await page.getByRole("checkbox", { name: m("orders.live") }).uncheck();
  const before = refreshes;
  await page.clock.fastForward(60_000);
  expect(refreshes).toBe(before);

  // A change refused as stale says why and refreshes the table.
  await page.getByRole("button", { name: m("orders.actionsFor", { code: A.publicCode }) }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: m("orders.record") }).click();
  await expect(dialog.getByText(m("orders.err.stale"))).toBeVisible();
  await expect.poll(() => refreshes).toBe(before + 1);
});

test("ops orders: with a status filter, an order that moved on is updated, not left behind (#632)", async ({
  page,
  lang,
  pageErrors: _,
}, testInfo) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.${id}`, values);
  const { code, day } = seedOpsOrder(testInfo.project.name, "recipient");
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");

  await page.goto(`/ops/orders?date=${day}&zone=e2e-nord&status=booked`);
  const row = page.getByRole("row", { name: new RegExp(code) });
  await expect(row.getByText(m("orders.status.booked"), { exact: true })).toBeVisible();

  // A colleague cancels it in another tab (real API); this list then refreshes.
  const other = await page.context().newPage();
  await other.goto(`/ops/orders?date=${day}&zone=e2e-nord`);
  await other.getByRole("button", { name: m("orders.actionsFor", { code }) }).click();
  const dialog = other.getByRole("dialog", { name: m("orders.dialogTitle", { code }) });
  await dialog.getByLabel(m("orders.newStatus")).selectOption({ label: m("orders.status.cancelled") });
  await dialog.getByRole("button", { name: m("orders.record") }).click();
  await expect(dialog).toBeHidden();
  await other.close();

  await page.getByRole("button", { name: m("orders.refreshNow") }).click();
  await expect(row.getByText(m("orders.status.cancelled"), { exact: true })).toBeVisible();
});

test("ops orders: find an order by its code, whatever its day (#636)", async ({ page, lang, pageErrors: _ }, testInfo) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.${id}`, values);
  const { code } = seedOpsOrder(testInfo.project.name, "recipient"); // tomorrow's pickup: not in today's list
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");

  await page.goto("/ops/orders");
  const box = page.getByLabel(m("orders.codeLabel"));
  const row = page.getByRole("row", { name: new RegExp(code) });
  await expect(page.getByLabel(m("orders.filterDate"))).toBeVisible();
  await expect(row).toHaveCount(0);

  await box.fill("DRP 1");
  await box.press("Enter");
  await expect(page.getByRole("alert")).toHaveText(m("orders.codeInvalid"));

  await box.fill(` ${code.toLowerCase()} `);
  await box.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/ops/orders\\?code=${code}$`));
  await expect(row).toBeVisible();
  await expect(box).toBeFocused(); // the search keeps the focus, ready for the next code
  await expect(box).toHaveValue(code);
  await expect(page.getByLabel(m("orders.filterDate"))).toBeHidden();
  await expect(row.getByRole("button", { name: m("orders.actionsFor", { code }) })).toBeVisible();
  expect(await axeSerious(page)).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page wider than the viewport").toBeLessThanOrEqual(0);

  // An unknown code says so; then back to the day's orders.
  await page.goto("/ops/orders?code=DRP-NOSUCH1");
  await expect(page.getByText(/DRP-NOSUCH1/)).toBeVisible();
  await page.getByRole("link", { name: m("orders.codeClear") }).click();
  await expect(page).toHaveURL(/\/ops\/orders$/);
  await expect(page.getByLabel(m("orders.filterDate"))).toBeVisible();
});

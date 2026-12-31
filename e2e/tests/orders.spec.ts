import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { catalogs, signIn } from "./session";

// My orders (#152): list with status chips, order timeline, polling every 30 s while
// the tab is visible and never while it is hidden. The orders API answers are
// stubbed here (booking itself is #151); sign-in and the app are real. Time is
// Playwright's fake clock, so 30-second polls take no real time.

const snapshot = (governorate: string, recipientName: string) => ({
  governorate,
  delegation: null,
  area: "Ennasr 2",
  landmark: "En face de la pharmacie",
  street: null,
  lat: null,
  lng: null,
  recipientName,
  recipientPhoneE164: "+21620123456",
});
const order = (id: string, publicCode: string, status: string, extra: object = {}) => ({
  id,
  publicCode,
  status,
  version: 2,
  pickupZoneCode: "tun-ariana",
  deliveryZoneCode: "sousse",
  pickup: snapshot("Ariana", "Moi"),
  delivery: snapshot("Sousse", "Amira"),
  slot: { id: "11111111-1111-4111-8111-111111111111", startsAt: "2026-12-12T08:00:00Z", endsAt: "2026-12-12T10:00:00Z" },
  size: "medium",
  weightBracket: "w2",
  priceMillimes: 9000,
  codMillimes: 85000,
  deliveryAttempts: 0,
  maxDeliveryAttempts: 3,
  returnFeeMillimes: null,
  payer: "recipient",
  amountDueMillimes: 94000,
  pickupFeeMillimes: 0,
  createdAt: "2026-12-11T09:00:00Z",
  updatedAt: "2026-12-11T10:00:00Z",
  ...extra,
});
const MOVING = order("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "DRP-7K2M9Q", "in_transit");
const DONE = order("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "DRP-3XW8PL", "delivered", {
  codMillimes: 0,
  payer: "sender",
  amountDueMillimes: 0,
  pickupFeeMillimes: 9000,
});
const events = (last: string) => ({
  items: [
    { seq: 1, fromStatus: null, toStatus: "booked", actorRole: "customer", reason: null, at: "2026-12-11T09:00:00Z" },
    { seq: 2, fromStatus: "booked", toStatus: "assigned", actorRole: "ops", reason: null, at: "2026-12-11T09:30:00Z" },
    { seq: 3, fromStatus: "assigned", toStatus: last, actorRole: "courier", reason: null, at: "2026-12-12T08:20:00Z" },
  ],
});

/** Stubs config (booking on) and the orders API; returns live request counters. */
async function stubOrders(page: Page) {
  const calls = { list: 0, moving: 0, done: 0 };
  await page.route("**/api/v1/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), booking: true } });
  });
  await page.route(/\/api\/v1\/orders(\?.*)?$/, (route) => {
    calls.list++;
    return route.fulfill({ json: { items: [MOVING, DONE], nextCursor: null } });
  });
  await page.route(/\/api\/v1\/orders\/[^/?]+(\/events)?$/, (route) => {
    const url = route.request().url();
    const id = url.split("/orders/")[1].split("/")[0];
    const found = id === MOVING.id ? MOVING : id === DONE.id ? DONE : null;
    if (!url.endsWith("/events")) {
      if (found === MOVING) calls.moving++;
      if (found === DONE) calls.done++;
    }
    if (!found) return route.fulfill({ status: 404, json: { code: "not_found", message: "Not found." } });
    return route.fulfill({ json: url.endsWith("/events") ? events(found.status) : found });
  });
  // Registered last, so it wins over the `/orders/{id}` stub above (#645).
  await page.route(/\/api\/v1\/orders\/summary$/, (route) =>
    route.fulfill({
      json: {
        inProgress: 1,
        needsAttention: 0,
        deliveredLast30Days: 1,
        codInProgressMillimes: 25_000,
        codDeliveredLast30DaysMillimes: 40_000,
      },
    }),
  );
  return calls;
}

/** Simulates switching tabs: TanStack Query listens to `visibilitychange`. */
const setVisible = (page: Page, visible: boolean) =>
  page.evaluate((v) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (v ? "visible" : "hidden") });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => !v });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);

test("my orders: list, timeline, polling only while visible", async ({ page, lang, isMobile, pageErrors: _ }, testInfo) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  const calls = await stubOrders(page);
  await signIn(page, lang);
  // On Home once booking is open: the order still moving, not the delivered one (#152).
  // Phones: cards; from `md` a table with one row per order still moving (#645).
  if (isMobile) {
    const active = page.getByRole("list", { name: m("dashboard.activeTitle") });
    await expect(active.getByRole("listitem")).toHaveCount(1);
    await expect(active.getByRole("listitem").filter({ hasText: "DRP-7K2M9Q" })).toContainText(m("orderStatusInTransit"));
    await expect(active.getByRole("listitem")).toContainText("Amira"); // who it is for (#620)
  } else {
    const table = page.getByRole("table", { name: m("dashboard.activeTitle") });
    await expect(table.getByRole("row")).toHaveCount(2); // header + one order
    await expect(table.getByRole("row").filter({ hasText: "DRP-7K2M9Q" })).toContainText(m("orderStatusInTransit"));
    await expect(table.getByRole("row").filter({ hasText: "DRP-7K2M9Q" })).toContainText("Amira"); // who it is for (#620)
  }
  // The figures strip (#645): counts and the cash still to collect.
  const figures = page.getByRole("region", { name: m("dashboard.figures.title") });
  await expect(figures.getByRole("definition").first()).toHaveText("1");
  await expect(figures).toContainText(m("dashboard.figures.codOut"));

  // Fake clock from here: a reload runs the app under it.
  await page.clock.install();
  await page.goto("/app/orders");
  const list = page.getByRole("list", { name: m("orders") });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  const moving = list.getByRole("listitem").filter({ hasText: "DRP-7K2M9Q" });
  await expect(moving).toContainText(m("orderStatusInTransit"));
  await expect(moving).toContainText(m("gov.ariana"));
  await expect(moving).toContainText(m("gov.sousse"));
  await expect(list.getByRole("listitem").filter({ hasText: "DRP-3XW8PL" })).toContainText(m("orderStatusDelivered"));

  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await testInfo.attach(`axe-orders-${lang}.json`, { body: JSON.stringify(results.violations, null, 2) });
  expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // Polls every 30 s while visible...
  const before = calls.list;
  await page.clock.runFor(31_000);
  await expect.poll(() => calls.list).toBe(before + 1);
  // ...not at all while the tab is hidden...
  await setVisible(page, false);
  const hidden = calls.list;
  await page.clock.runFor(95_000);
  expect(calls.list).toBe(hidden);
  // ...and again once it is visible.
  await setVisible(page, true);
  await page.clock.runFor(31_000);
  await expect.poll(() => calls.list).toBeGreaterThan(hidden);

  // Detail and timeline: newest first, the current step marked.
  await moving.getByRole("link").click();
  await expect(page).toHaveURL(/\/app\/orders\/aaaaaaaa-/);
  const timeline = page.getByRole("list").filter({ hasText: m("orderStatusBooked") });
  await expect(timeline.getByRole("listitem")).toHaveCount(3);
  await expect(timeline.getByRole("listitem").first()).toContainText(m("orderStatusInTransit"));
  await expect(timeline.getByRole("listitem").first()).toHaveAttribute("aria-current", "step");
  // The journey street (#662): the courier riding, the drawing hidden from assistive tech.
  await expect(page.locator('[data-journey="in_transit"] svg[aria-hidden="true"] .street-journey')).toBeAttached();
  await expect(page.getByText("Amira")).toBeVisible();
  await expect(page.getByText("+216 20 123 456").first()).toBeVisible();
  // The recipient's one total (9 + 85), never the parts.
  // Shown in the order details and in the "what happens next" card (#544).
  await expect(page.locator("dd", { hasText: /94[.,]000/ })).toBeVisible();
  await expect(page.getByText(/94[.,]000/)).toHaveCount(2);
  await expect(page.getByText(/85[.,]000/)).toHaveCount(0);
  const detailCalls = calls.moving;
  await page.clock.runFor(31_000);
  await expect.poll(() => calls.moving).toBe(detailCalls + 1);

  // A delivered order no longer changes: no polling.
  await page.getByRole("link", { name: m("ordersBack") }).click();
  await list.getByRole("listitem").filter({ hasText: "DRP-3XW8PL" }).getByRole("link").click();
  await expect(page.getByText(m("book.pay.sender"))).toBeVisible(); // the sender paid: nothing for the recipient
  await expect(page.getByText(m("book.pay.nothing"))).toBeVisible();
  await expect(page.locator('[data-journey="delivered"] svg')).toBeAttached(); // the parcel at the house
  const doneCalls = calls.done;
  await page.clock.runFor(95_000);
  expect(calls.done).toBe(doneCalls);

  // Someone else's (or no) order: the same "not found".
  await page.goto("/app/orders/cccccccc-cccc-4ccc-8ccc-cccccccccccc");
  await expect(page.getByRole("alert")).toHaveText(m("orderNotFound"));
});

test("order cards name their recipient, and a long name wraps on a 320 px phone (#620)", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  const long = "Mohamed-Abderrahmane-Ben-Abdelkader-Trabelsi-Bouzguenda";
  await stubOrders(page);
  await page.route(/\/api\/v1\/orders(\?.*)?$/, (route) =>
    route.fulfill({ json: { items: [MOVING, { ...DONE, delivery: snapshot("Sousse", long) }], nextCursor: null } }),
  );
  await signIn(page, lang);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/app/orders");
  const cards = page.getByRole("list", { name: m("orders") }).getByRole("listitem");
  const nameOf = (name: string) => m("orderRecipient").replace("{name}", `\u2068${name}\u2069`);
  await expect(cards.filter({ hasText: "DRP-7K2M9Q" }).getByText(nameOf("Amira"), { exact: true })).toBeVisible();
  const wrapped = cards.filter({ hasText: "DRP-3XW8PL" }).getByText(nameOf(long), { exact: true });
  await expect(wrapped).toBeVisible();
  expect(await wrapped.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("tell the recipient: link and code by WhatsApp, none for a finished order (ADR 0024)", async ({
  page,
  lang,
  pageErrors: _,
}, testInfo) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  await stubOrders(page);
  let shares = 0;
  await page.route(/\/api\/v1\/orders\/[^/?]+\/share$/, (route) => {
    shares++;
    return route.fulfill({
      headers: { "cache-control": "no-store" },
      json: { trackingToken: "tok_e2e-123", deliveryCode: shares === 1 ? "482915" : "730164" },
    });
  });
  await signIn(page, lang);

  await page.goto(`/app/orders/${MOVING.id}`);
  const panel = page.getByRole("region", { name: m("share.title") });
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: m("share.create") }).click();
  await expect(panel.getByTestId("share-message")).toContainText("482915");
  await expect(panel.getByTestId("share-message")).toContainText("/t/tok_e2e-123");
  const href = await panel.getByRole("link", { name: m("share.whatsapp") }).getAttribute("href");
  const wa = new URL(href!);
  expect(wa.origin + wa.pathname).toBe("https://wa.me/21620123456");
  expect(wa.searchParams.get("text")).toContain("482915");

  const results = await new AxeBuilder({ page }).include("#share-title").withTags(["wcag2a", "wcag2aa"]).analyze();
  await testInfo.attach(`axe-share-${lang}.json`, { body: JSON.stringify(results.violations, null, 2) });
  expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // A new message replaces the code.
  await panel.getByRole("button", { name: m("share.again") }).click();
  await expect(panel.getByTestId("share-message")).toContainText("730164");
  expect(shares).toBe(2);

  // Nothing to share once delivered.
  await page.goto(`/app/orders/${DONE.id}`);
  await expect(page.getByText("DRP-3XW8PL")).toBeVisible();
  await expect(page.getByRole("region", { name: m("share.title") })).toHaveCount(0);
});

test("orders: a message that can't be prepared or copied, or a next page that fails, says so (#673)", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  await stubOrders(page);
  let down = true;
  await page.route(/\/api\/v1\/orders(\?.*)?$/, (route) => {
    if (!new URL(route.request().url()).searchParams.has("cursor"))
      return route.fulfill({ json: { items: [MOVING], nextCursor: "page-2" } });
    if (down) return route.fulfill({ status: 503, json: { code: "unavailable", message: "x" } });
    return route.fulfill({ json: { items: [DONE], nextCursor: null } });
  });
  await page.route(/\/api\/v1\/orders\/[^/?]+\/share$/, (route) =>
    down
      ? route.abort("internetdisconnected")
      : route.fulfill({ json: { trackingToken: "tok_e2e-123", deliveryCode: "482915" } }),
  );
  await signIn(page, lang);

  await page.goto("/app/orders");
  const cards = page.getByRole("list", { name: m("orders") }).getByRole("listitem");
  const more = page.getByRole("button", { name: m("loadMore") });
  await more.click();
  await expect(page.getByRole("alert")).toHaveText(m("genericError"));
  await expect(cards).toHaveCount(1);
  down = false;
  await more.click();
  await expect(cards).toHaveCount(2);
  await expect(page.getByRole("alert")).toHaveCount(0);

  down = true;
  await page.goto(`/app/orders/${MOVING.id}`);
  const panel = page.getByRole("region", { name: m("share.title") });
  await panel.getByRole("button", { name: m("share.create") }).click();
  await expect(panel.getByRole("alert")).toHaveText(m("network"));
  down = false;
  await panel.getByRole("button", { name: m("share.create") }).click();
  await expect(panel.getByTestId("share-message")).toContainText("482915");
  await expect(panel.getByRole("alert")).toHaveCount(0);

  // The browser refuses the clipboard, then accepts it.
  await page.evaluate(() => {
    let calls = 0;
    const writeText = () => (calls++ === 0 ? Promise.reject(new DOMException("no", "NotAllowedError")) : Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  });
  await panel.getByRole("button", { name: m("share.copy") }).click();
  await expect(panel.getByRole("alert")).toHaveText(m("share.copyFailed"));
  await expect(panel.getByText(m("share.copied"))).toHaveCount(0);
  await panel.getByRole("button", { name: m("share.copy") }).click();
  await expect(panel.getByText(m("share.copied"))).toBeVisible();
  await expect(panel.getByRole("alert")).toHaveCount(0);
});

test("my orders: the home finds an old parcel still moving, and its missed deliveries open filtered (#684)", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  await stubOrders(page);
  const MISSED = order("cccccccc-cccc-4ccc-8ccc-cccccccccccc", "DRP-5M1SSD", "failed_attempt", { deliveryAttempts: 1 });
  // The newest page is all finished: only the filtered lists hold what still moves.
  const views: Record<string, object[]> = { all: [DONE], active: [MISSED, MOVING], attention: [MISSED] };
  await page.route(/\/api\/v1\/orders(\?.*)?$/, (route) => {
    const view = new URL(route.request().url()).searchParams.get("view") ?? "all";
    return route.fulfill({ json: { items: views[view], nextCursor: null } });
  });
  await page.route(/\/api\/v1\/orders\/summary$/, (route) =>
    route.fulfill({
      json: {
        inProgress: 1,
        needsAttention: 1,
        deliveredLast30Days: 1,
        codInProgressMillimes: 170_000,
        codDeliveredLast30DaysMillimes: 0,
      },
    }),
  );
  await signIn(page, lang);
  const active = page.getByRole("region", { name: m("dashboard.activeTitle") });
  await expect(active.getByRole("link", { name: /DRP-7K2M9Q/ }).filter({ visible: true })).toHaveCount(1);
  await expect(active.getByText("DRP-3XW8PL")).toHaveCount(0);

  await page.getByRole("link", { name: m("dashboard.figures.needsAttentionCta") }).click();
  await expect(page).toHaveURL(/\/app\/orders\?view=attention$/);
  const tab = (id: string) => page.getByRole("tab", { name: m(`ordersView.${id}`), exact: true });
  await expect(tab("attention")).toHaveAttribute("aria-selected", "true");
  const cards = page.getByRole("list", { name: m("orders") }).getByRole("listitem");
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("DRP-5M1SSD");
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  await tab("active").click();
  await expect(page).toHaveURL(/view=active$/);
  await expect(cards).toHaveCount(2);
  await tab("all").click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("DRP-3XW8PL");

  // An empty tab says so, without the "first parcel" link.
  views.attention = [];
  await page.goto("/app/orders?view=attention");
  await expect(page.getByText(m("ordersView.attentionEmpty"))).toBeVisible();
  await expect(page.getByRole("link", { name: m("dashboard.firstOrderCta") })).toHaveCount(0);

  // 320 px: the tabs wrap inside the page.
  await page.setViewportSize({ width: 320, height: 640 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page wider than the viewport").toBeLessThanOrEqual(0);

  // The tabs replaced each other: Back leaves My orders for the home.
  await page.goBack();
  await page.goBack();
  await expect(page).toHaveURL(/\/app\/?$/);
});

test("home: large amounts are never cut off, and each order code stays on one line (#687)", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  await stubOrders(page);
  await page.route(/\/api\/v1\/orders\/summary$/, (route) =>
    route.fulfill({
      json: {
        inProgress: 128,
        needsAttention: 12,
        deliveredLast30Days: 1204,
        codInProgressMillimes: 125_400_000,
        codDeliveredLast30DaysMillimes: 340_500_000,
      },
    }),
  );
  await signIn(page, lang);
  const figures = page.getByRole("region", { name: m("dashboard.figures.title") });
  await expect(figures.getByRole("definition").first()).toHaveText("128");
  for (const width of [320, 360, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    // Every figure's text, measured on its own box, stays inside its cell.
    const spills = await figures.locator("dl > div").evaluateAll((cells) =>
      cells.flatMap((cell) => {
        const box = cell.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(cell);
        return [...text.getClientRects()]
          .filter((r) => r.left < box.left - 0.5 || r.right > box.right + 0.5)
          .map(() => cell.textContent);
      }),
    );
    expect(spills, `figures cut off at ${width} px`).toEqual([]);
  }
  // 1280 px: the table.
  const table = page.getByRole("table");
  const code = table.getByRole("link", { name: "DRP-7K2M9Q" });
  expect(await code.evaluate((el) => el.getClientRects().length)).toBe(1);
  const scroll = await table.evaluate((el) => el.parentElement!.scrollWidth - el.parentElement!.clientWidth);
  expect(scroll, "the table scrolls sideways").toBeLessThanOrEqual(0);
});

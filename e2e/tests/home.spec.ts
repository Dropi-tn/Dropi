import AxeBuilder from "@axe-core/playwright";
import { expect, setBookingFlag, test } from "./fixtures";
import { catalogs, completeSetup, message, SETUP_NAME, signIn } from "./session";
import { E2E_ZONES, hasDatabase, seedZones } from "./staff";

// The signed-in home (customer dashboard): the "send a parcel" card first, the orders
// still in progress (none here: the orders API is stubbed empty), shortcuts, and the
// app navigation: a bottom tab bar on phones, a header nav from `md:`, with the current
// page marked. The booking flow hides the tab bar so its own button stays in reach.
// A new account first sets up its name and pickup address (#562); signIn() completes it.

// One order still moving, enough for the home to show its header button instead of the first-parcel banner.
const place = (governorate: string) => ({
  governorate,
  delegation: null,
  area: "Ennasr 2",
  landmark: "En face de la pharmacie",
  street: null,
  lat: null,
  lng: null,
  recipientName: "Amira",
  recipientPhoneE164: "+21620123456",
});
const ORDER = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  publicCode: "DRP-7K2M9Q",
  status: "in_transit",
  version: 2,
  pickupZoneCode: "tun-ariana",
  deliveryZoneCode: "sousse",
  pickup: place("Ariana"),
  delivery: place("Sousse"),
  slot: null,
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
};

test("home: send card, empty state, navigation with the current page marked", async ({
  page,
  lang,
  isMobile,
  pageErrors: _,
}, testInfo) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  await setBookingFlag(page, true);
  await page.route(/\/api\/v1\/orders(\?.*)?$/, (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  await signIn(page, lang);

  const hero = page.getByRole("link", { name: m("book.cta") });
  await expect(hero).toBeVisible();
  await expect(hero).toHaveAttribute("href", "/app/book/addresses");
  await expect(page.getByText(m("dashboard.noOrdersTitle"))).toBeVisible();
  await expect(page.getByRole("link", { name: m("dashboard.firstOrderCta") })).toBeVisible();
  await expect(page.getByRole("button", { name: m("signOut") })).toHaveCount(0); // on the account page now

  // One navigation is visible at a time: the tab bar on phones, the header nav otherwise.
  const nav = page.getByRole("navigation", { name: m("nav.label") });
  await expect(nav).toHaveCount(1);
  if (isMobile) {
    const box = await nav.boundingBox();
    const viewport = page.viewportSize();
    expect(box && viewport && Math.round(box.y + box.height)).toBe(viewport?.height); // fixed at the bottom
  }
  await expect(nav.getByRole("link", { name: m("nav.home") })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: m("nav.orders") })).not.toHaveAttribute("aria-current", "page");

  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await testInfo.attach(`axe-home-${lang}.json`, { body: JSON.stringify(results.violations, null, 2) });
  expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // The smallest phones: every shortcut's words stay inside its card (#610).
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  const shortcuts = page.getByRole("navigation", { name: m("dashboard.shortcuts") }).getByRole("link");
  await expect(shortcuts).toHaveCount(3);
  for (const card of await shortcuts.all()) {
    const spill = await card.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(spill, `${await card.innerText()} spills out of its card`).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize(viewport);

  await nav.getByRole("link", { name: m("nav.orders") }).click();
  await expect(page).toHaveURL(/\/app\/orders$/);
  await expect(nav.getByRole("link", { name: m("nav.orders") })).toHaveAttribute("aria-current", "page");

  // Inside the booking flow, phones get no tab bar.
  await page.goto("/app/book/addresses");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  if (isMobile) await expect(nav).toHaveCount(0);
});

test("home: a malformed figures answer shows its error and Retry, and the rest of the home stays (#645)", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  await setBookingFlag(page, true);
  await page.route(/\/api\/v1\/orders(\?.*)?$/, (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  let healthy = false;
  await page.route(/\/api\/v1\/orders\/summary$/, (route) =>
    route.fulfill({
      json: healthy
        ? {
            inProgress: 3,
            needsAttention: 0,
            deliveredLast30Days: 0,
            codInProgressMillimes: 0,
            codDeliveredLast30DaysMillimes: 0,
          }
        : { id: "not-a-summary" },
    }),
  );
  await signIn(page, lang);
  await expect(page.getByRole("link", { name: m("book.cta") })).toBeVisible();
  await expect(page.getByText(m("dashboard.noOrdersTitle"))).toBeVisible();
  const retry = page.getByRole("button", { name: m("retry") });
  await expect(retry).toBeVisible();
  healthy = true;
  await retry.click();
  const figures = page.getByRole("region", { name: m("dashboard.figures.title") });
  await expect(figures.getByRole("definition").first()).toHaveText("3");
});

test("home: closed state while booking is off, no booking or orders links", async ({ page, lang, pageErrors: _ }) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  await setBookingFlag(page, false);
  await signIn(page, lang);
  await expect(page.getByText(m("comingSoon"))).toBeVisible();
  await expect(page.getByRole("link", { name: m("book.cta") })).toHaveCount(0);
  await expect(page.locator('a[href="/app/orders"]')).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: m("nav.label") })).toHaveCount(0);
  await expect(page.getByRole("link", { name: m("account.title") })).toBeVisible();
});

test("home: a new account sets up its name and pickup address once, and booking starts from it (#562)", async ({
  page,
  lang,
  pageErrors: _,
}, testInfo) => {
  test.skip(!hasDatabase, "needs DATABASE_URL to seed the E2E zones");
  const m = (id: string) => catalogs[lang][`app.${id}`];
  const axeClean = async (name: string) => {
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    await testInfo.attach(`axe-${name}-${lang}.json`, { body: JSON.stringify(results.violations, null, 2) });
    expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
  };
  seedZones();
  await setBookingFlag(page, true);
  await page.route(/\/api\/v1\/orders(\?.*)?$/, (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  await signIn(page, lang, { setup: "stay" });

  // Step 1 of 2, the name; nothing else to do from here (no "send" card yet).
  await expect(page.getByText(message(lang, "app.setup.step", { n: 1, total: 2 }))).toBeVisible();
  await expect(page.getByRole("link", { name: m("book.cta") })).toHaveCount(0);
  await axeClean("setup-name");
  await page.getByLabel(m("account.nameLabel")).fill(SETUP_NAME);
  await page.getByRole("button", { name: m("account.nameSave") }).click();

  // Step 2 of 2, the pickup address, with no Cancel: the courier needs it.
  await expect(page.getByRole("heading", { level: 2, name: m("setup.addressTitle") })).toBeVisible();
  await expect(page.getByText(message(lang, "app.setup.step", { n: 2, total: 2 }))).toBeVisible();
  await expect(page.getByRole("button", { name: m("addressCancel") })).toHaveCount(0);
  await axeClean("setup-address");

  // The zone is required here, or the booking couldn't use this address (#574).
  const zone = page.locator("#zoneCode");
  await expect(zone.locator("option").first()).toHaveText(m("addressZoneChoose"));
  await page.getByRole("button", { name: m("addressLabelHome") }).click();
  await page.locator("#governorate").selectOption("Ariana");
  await page.locator("#landmark").fill("Près de la poste");
  await page.getByRole("button", { name: m("addressSave"), exact: true }).click();
  await expect(zone).toBeFocused();
  await expect(zone).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#zoneCode-error")).toHaveText(m("fieldRequired"));
  await completeSetup(page, lang, { zone: E2E_ZONES[0].code });

  // The home, greeting by name; a reload doesn't bring the setup back.
  const greeting = page.getByRole("heading", {
    level: 1,
    name: message(lang, "app.dashboard.greetingName", { name: SETUP_NAME.split(" ")[0] }),
  });
  await expect(greeting).toBeVisible();
  await page.reload();
  await expect(greeting).toBeVisible();

  // The booking starts from that address, already chosen.
  await page.getByRole("link", { name: m("book.cta") }).click();
  await expect(page.locator('input[name="from"]')).toHaveCount(1);
  await expect(page.locator('input[name="from"]')).toBeChecked();
  await expect(page.getByText(m("book.needName"))).toHaveCount(0);
});

test("navigation: back buttons, the current tab on sub-pages, a booking way out, pages open at the top (#564)", async ({
  page,
  lang,
  pageErrors: _,
}, testInfo) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  await setBookingFlag(page, true);
  await page.route(/\/api\/v1\/orders(\?.*)?$/, (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.setViewportSize({ width: 390, height: 640 }); // a phone, so the account page scrolls
  await signIn(page, lang);
  const nav = page.getByRole("navigation", { name: m("nav.label") });

  // The account is a tab: no "Home" link above its title.
  await page.goto("/app/account");
  await expect(page.getByRole("heading", { level: 1, name: m("account.title") })).toBeVisible();
  // (In the page itself: the Home tab has the same name.)
  await expect(page.getByRole("main").getByRole("link", { name: m("account.back"), exact: true })).toHaveCount(0);

  // A page opened from far down another one starts at the top.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await page.locator('a[href="/app/addresses"]').click();
  await expect(page).toHaveURL(/\/app\/addresses$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  // The address book lights the Account tab, and its back button leads there.
  await expect(nav.getByRole("link", { name: m("nav.account") })).toHaveAttribute("aria-current", "page");
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await testInfo.attach(`axe-addresses-nav-${lang}.json`, { body: JSON.stringify(results.violations, null, 2) });
  expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // Address form -> address book -> account, each by its back button.
  await page.locator('a[href="/app/addresses/new"]').click();
  await expect(nav.getByRole("link", { name: m("nav.account") })).toHaveAttribute("aria-current", "page");
  await page.getByRole("link", { name: m("addresses"), exact: true }).click();
  await expect(page).toHaveURL(/\/app\/addresses$/);
  await page.getByRole("link", { name: m("account.title"), exact: true }).click();
  await expect(page).toHaveURL(/\/app\/account$/);

  // The booking hides the tab bar on phones but keeps a way out, and says which step this is.
  await page.goto("/app/book/addresses");
  const counter = page.getByText(message(lang, "app.book.progress", { n: 1, total: 5 }), { exact: true });
  await expect(counter).toBeVisible();
  // Above the progress bar, not on it.
  const bar = page.getByRole("list", { name: message(lang, "app.book.progress", { n: 1, total: 5 }) });
  expect((await counter.boundingBox())!.y + (await counter.boundingBox())!.height).toBeLessThanOrEqual(
    (await bar.boundingBox())!.y,
  );
  await page.getByRole("link", { name: m("book.leave") }).click();
  await expect(page).toHaveURL(/\/app\/?$/);
});

test("signed in, the landing page sends you to your account; signed out, it shows again (#653)", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  await signIn(page, lang);
  await page.goto("/");
  await expect(page).toHaveURL(/\/app\/?$/);
  await page.goto("/?home");
  await expect(page.locator("#waitlist-form")).toBeAttached(); // the landing, on request
  // The app's logo stays in the app.
  await page.goto("/app/account");
  await page
    .getByRole("link", { name: m("home") })
    .first()
    .click();
  await expect(page).toHaveURL(/\/app\/?$/);
  // Signed out: the landing page again.
  await page.goto("/app/account");
  await page.getByRole("button", { name: m("signOut") }).click();
  // Sign-out is asynchronous: wait until the hint is gone before opening the landing page.
  await expect.poll(() => page.evaluate(() => localStorage.getItem("dropi.session"))).toBeNull();
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("#waitlist-form")).toBeAttached();
});

test("an unknown app address shows the dead-end sign and the way home (#693)", async ({ page, lang, pageErrors: _ }) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  await signIn(page, lang);
  await page.goto("/app/no-such-page");
  await expect(page.getByText(m("notFound"))).toBeVisible();
  await expect(page.locator('svg[data-vignette="deadEnd"][aria-hidden="true"]')).toBeAttached();
  await page.getByRole("link", { name: m("backHome") }).click();
  await expect(page).toHaveURL(/\/app\/$/);
});

test("home: an upright tablet does not scroll sideways, and the send button sits beside the greeting (#689)", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  await setBookingFlag(page, true);
  await page.route(/\/api\/v1\/orders(\?.*)?$/, (route) => route.fulfill({ json: { items: [ORDER], nextCursor: null } }));
  await signIn(page, lang);
  const send = page.getByRole("main").getByRole("link", { name: m("book.cta") });
  await expect(send).toBeVisible();

  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.getByRole("banner").getByRole("navigation", { name: m("nav.label") })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page wider than the tablet").toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 1280, height: 800 });
  const title = (await page.getByRole("heading", { level: 1 }).boundingBox())!;
  const button = (await send.boundingBox())!;
  expect(button.width).toBeLessThan(400);
  expect(button.y, "the button is under the greeting").toBeLessThan(title.y + title.height + 40);
  expect(lang === "ar" ? button.x + button.width < title.x : button.x > title.x + title.width).toBe(true);
});

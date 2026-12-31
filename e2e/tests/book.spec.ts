import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page, Route, TestInfo } from "@playwright/test";
import { expect, setBookingFlag, test } from "./fixtures";
import { catalogs, message, signIn } from "./session";

// Booking flow (#151, #465): addresses -> weight and size (#467) -> slot -> who pays -> confirm.
// The pickup is one of the sender's own addresses; the recipient is typed (#463, ADR 0025). Sign-in
// and the app are real; the booking API answers are stubbed (prices and slots are
// ops data, and other specs activate price tables in parallel). The order endpoint
// answers slowly so a double tap lands while the first request is in flight.

const ADDR = (id: string, label: string, zoneCode: string | null) => ({
  id,
  label,
  governorate: "Tunis",
  delegation: null,
  area: "Lac 2",
  landmark: "Près de la mosquée",
  street: null,
  pin: null,
  zoneCode,
  recipientName: label === "Maison" ? "Moi" : "Amira",
  recipientPhoneE164: "+21620123456",
  createdAt: "2026-12-01T09:00:00Z",
  updatedAt: "2026-12-01T09:00:00Z",
});
const HOME = ADDR("aaaaaaaa-0000-4000-8000-000000000001", "Maison", "e2e-nord");
const SHOP = ADDR("aaaaaaaa-0000-4000-8000-000000000002", "Boutique", "e2e-sud");
const FAR = ADDR("aaaaaaaa-0000-4000-8000-000000000003", "Loin", null);
const PRICES = { small: 7000, medium: 9000, large: 12000 } as const;
// Extra by weight bracket (#466), so the size cards change with the weight.
const WEIGHT_EXTRA = { w2: 0, w5: 1000, w10: 3000, w20: 6000 } as const;
const SLOT_FREE = {
  id: "bbbbbbbb-0000-4000-8000-000000000001",
  startsAt: "2030-01-01T08:00:00Z",
  endsAt: "2030-01-01T10:00:00Z",
  remaining: 2,
};
const SLOT_FULL = {
  id: "bbbbbbbb-0000-4000-8000-000000000002",
  startsAt: "2030-01-01T10:00:00Z",
  endsAt: "2030-01-01T12:00:00Z",
  remaining: 0,
};
const ORDER_ID = "cccccccc-0000-4000-8000-000000000001";

/** Users tap the card (the label); the radio itself is visually hidden. */
async function pick(radio: Locator) {
  await radio.locator("xpath=ancestor::label[1]").click();
  await expect(radio).toBeChecked();
}

const RECIPIENT = { name: "Amira Trabelsi", phone: "98 765 432", governorate: "Sousse", landmark: "En face de la pharmacie" };

/** Types the recipient of this booking (#463): never one of the saved addresses. */
async function fillRecipient(page: Page) {
  await page.locator("#recipient-name").fill(RECIPIENT.name);
  await page.locator("#recipient-phone").fill(RECIPIENT.phone);
  await page.locator("#recipient-governorate").selectOption(RECIPIENT.governorate);
  // The only zone covering Sousse is picked by itself (#490).
  await expect(page.locator("#recipient-zoneCode")).toHaveValue("e2e-sud");
  await page.locator("#recipient-landmark").fill(RECIPIENT.landmark);
}

/** The weight choices and the size cards of the size step (#467). */
function sizeStep(page: Page, t: (id: string) => string) {
  return {
    weights: page.getByRole("group", { name: t("book.weight.legend") }).getByRole("radio"),
    sizes: page.getByRole("group", { name: t("book.step.size") }).getByRole("radio"),
  };
}

/** The "who pays?" step: no default, so every journey has to choose. */
async function choosePayer(page: Page, question: string, payer: "sender" | "recipient") {
  const radios = page.getByRole("radiogroup", { name: question }).getByRole("radio");
  await pick(radios.nth(payer === "sender" ? 0 : 1));
}

async function stubBooking(page: Page, opts: { name?: string | null } = {}) {
  const posted: { key: string | null; body: Record<string, unknown> }[] = [];
  // The account's name (#496): given already unless a test asks otherwise; a PATCH sets it.
  let name = opts.name === undefined ? "E2E Sender" : opts.name;
  await page.route(/\/api\/v1\/me$/, async (route) => {
    const method = route.request().method();
    if (method === "PATCH") {
      const body = route.request().postDataJSON() as { name?: string | null };
      if (body.name !== undefined) name = body.name;
    }
    // POST too: the sign-in puts its answer in the cache as the account (finish-sign-in.ts).
    if (method !== "GET" && method !== "PATCH" && method !== "POST") return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), name } });
  });
  await page.route("**/api/v1/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), booking: true, maxCodMillimes: 500000 } });
  });
  await page.route(/\/api\/v1\/zones$/, (route) =>
    route.fulfill({
      json: {
        // Each zone lists the governorates it covers (#490): the recipient's zone follows the governorate.
        items: [
          ["e2e-nord", ["Tunis"]],
          ["e2e-sud", ["Sousse"]],
        ].map(([code, governorates]) => ({ code, name: { fr: code, ar: code, en: code }, governorates })),
      },
    }),
  );
  await page.route(/\/api\/v1\/addresses(\?.*)?$/, (route) =>
    route.fulfill({ json: { items: [HOME, SHOP, FAR], nextCursor: null } }),
  );
  await page.route("**/api/v1/quotes", (route) => {
    const body = route.request().postDataJSON() as {
      size: keyof typeof PRICES;
      weightBracket: keyof typeof WEIGHT_EXTRA;
      pickupAddressId: string;
      deliveryZoneCode: string;
    };
    // The route has no large price at 10–20 kg: that card is unavailable (#466 out_of_area).
    if (body.size === "large" && body.weightBracket === "w20") {
      return route.fulfill({ status: 400, json: { error: "Not served", code: "out_of_area", details: { side: "route" } } });
    }
    return route.fulfill({
      status: 201,
      json: {
        id: `q-${body.size}${body.weightBracket === "w2" ? "" : `-${body.weightBracket}`}`,
        pickupZoneCode: "e2e-nord",
        deliveryZoneCode: "e2e-sud",
        pickupAddressId: body.pickupAddressId,
        deliveryAddressId: null,
        size: body.size,
        weightBracket: body.weightBracket,
        slotId: null,
        lines: [{ kind: "base", amountMillimes: PRICES[body.size] + WEIGHT_EXTRA[body.weightBracket] }],
        totalMillimes: PRICES[body.size] + WEIGHT_EXTRA[body.weightBracket],
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        createdAt: new Date().toISOString(),
      },
    });
  });
  await page.route(/\/api\/v1\/slots\?/, (route) => route.fulfill({ json: { items: [SLOT_FREE, SLOT_FULL] } }));
  const order = {
    id: ORDER_ID,
    publicCode: "DRP-BOOK01",
    status: "booked",
    version: 1,
    pickupZoneCode: "e2e-nord",
    deliveryZoneCode: "e2e-sud",
    pickup: { ...HOME, lat: null, lng: null },
    delivery: { ...SHOP, lat: null, lng: null },
    slot: { id: SLOT_FREE.id, startsAt: SLOT_FREE.startsAt, endsAt: SLOT_FREE.endsAt },
    size: "medium",
    weightBracket: "w2",
    priceMillimes: PRICES.medium,
    codMillimes: 85500,
    deliveryAttempts: 0,
    maxDeliveryAttempts: 3,
    returnFeeMillimes: null,
    payer: "recipient",
    amountDueMillimes: 94500,
    pickupFeeMillimes: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await page.route(/\/api\/v1\/orders(\?.*)?$/, async (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ json: { items: [order], nextCursor: null } });
    posted.push({ key: route.request().headers()["idempotency-key"] ?? null, body: route.request().postDataJSON() });
    await new Promise((r) => setTimeout(r, 800));
    return route.fulfill({ status: 201, json: order });
  });
  await page.route(/\/api\/v1\/orders\/[^/?]+(\/events)?$/, (route) =>
    route.fulfill({
      json: route.request().url().endsWith("/events")
        ? { items: [{ seq: 1, fromStatus: null, toStatus: "booked", actorRole: "customer", reason: null, at: order.createdAt }] }
        : order,
    }),
  );
  // Registered last, so it wins over the `/orders/{id}` stub above (#645).
  await page.route(/\/api\/v1\/orders\/summary$/, (route) =>
    route.fulfill({
      json: {
        inProgress: 1,
        needsAttention: 0,
        deliveredLast30Days: 0,
        codInProgressMillimes: 85_500,
        codDeliveredLast30DaysMillimes: 0,
      },
    }),
  );
  return posted;
}

test("booking: full journey, one order on a double tap", async ({ page, lang, pageErrors: _ }, testInfo) => {
  const t = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  const posted = await stubBooking(page);
  const addressWrites: string[] = [];
  page.on("request", (r) => {
    if (/\/api\/v1\/addresses/.test(r.url()) && r.method() !== "GET") addressWrites.push(`${r.method()} ${r.url()}`);
  });
  await signIn(page, lang);
  await page.getByRole("link", { name: t("book.cta") }).click();
  await expect(page).toHaveURL(/\/app\/book\/addresses$/);
  const next = page.getByRole("button", { name: t("book.next") });

  // Addresses: the pickup is one of my addresses (one without a zone can't be chosen);
  // the recipient is typed, and its errors show on the first "Next".
  await expect(page.getByRole("heading", { name: t("book.from") })).toBeFocused();
  // Each step has its scene beside the title (#664), hidden from assistive tech.
  await expect(page.locator('svg[data-vignette="houses"][aria-hidden="true"]')).toBeAttached();
  const from = page.getByRole("radiogroup", { name: t("book.from") });
  await expect(from.getByRole("radio")).toHaveCount(3);
  await expect(from.getByRole("radio").nth(2)).toBeDisabled();
  // It starts from my own address: the oldest one Dropi serves (#562). Another is one tap away.
  await expect(from.getByRole("radio").nth(1)).toBeChecked();
  await pick(from.getByRole("radio").nth(0));
  await expect(page.getByText(t("book.recipient.notSaved"))).toBeVisible();
  await next.click();
  await expect(page.locator("#recipient-name")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#recipient-name")).toBeFocused();
  // The recipient step with its errors showing passes axe, in each language.
  const recipientAxe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await testInfo.attach(`axe-book-recipient-${lang}.json`, { body: JSON.stringify(recipientAxe.violations, null, 2) });
  expect(recipientAxe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
  await fillRecipient(page);
  // Only the zone covering the typed governorate (Sousse) is offered (#490).
  await expect(page.locator("#recipient-zoneCode option")).toHaveCount(2); // placeholder + e2e-sud
  await page.locator("#recipient-phone").fill("1234");
  await next.click();
  await expect(page.locator("#recipient-phone")).toHaveAttribute("aria-invalid", "true");
  await page.locator("#recipient-phone").fill(RECIPIENT.phone);
  await next.click();

  // Weight, then size: no price before a weight; over 20 kg is refused; every card
  // shows its server price for the chosen weight, and changes with it.
  const { weights, sizes } = sizeStep(page, t);
  await expect(page.getByRole("heading", { name: t("book.weight.legend") })).toBeFocused();
  await expect(page.locator('svg[data-vignette="parcels"]')).toBeAttached();
  await expect(page.locator('svg[data-vignette="houses"]')).toHaveCount(0);
  await expect(weights).toHaveCount(5);
  await expect(sizes).toHaveCount(0);
  await expect(page.getByText(t("book.weight.first"))).toBeVisible();
  await expect(next).toBeDisabled();
  await pick(weights.nth(4));
  await expect(page.getByRole("alert")).toHaveText(t("book.weight.overNotice"));
  await expect(sizes).toHaveCount(0);
  await expect(next).toBeDisabled();
  await pick(weights.nth(1));
  await expect(sizes).toHaveCount(3);
  await expect(page.getByText(/10[.,]000/)).toBeVisible(); // medium, 2 to 5 kg
  await pick(weights.nth(3));
  await expect(sizes.nth(2)).toBeDisabled(); // large is not priced at 10–20 kg on this route
  // Said under the description, which keeps the card's width even on a 320 px phone (#614).
  const largeCard = sizes.nth(2).locator("xpath=ancestor::label[1]");
  await expect(largeCard).toContainText(t("book.size.unavailable"));
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  const [card, hint] = await Promise.all([largeCard.boundingBox(), largeCard.getByText(t("book.size.largeHint")).boundingBox()]);
  expect(hint!.width, "the description keeps most of the card").toBeGreaterThan(card!.width * 0.5);
  await page.setViewportSize(viewport);
  await expect(sizes.nth(1)).toBeEnabled();
  await pick(weights.nth(0));
  await expect(page.getByText(/9[.,]000/)).toBeVisible(); // medium, up to 2 kg
  // Each card leads with one familiar object, in each language (#503).
  for (const size of ["small", "medium", "large"]) await expect(page.getByText(t(`book.size.${size}Hint`))).toBeVisible();
  // The confirmed limits as a hint under each object (#508); digits stay left-to-right in Arabic.
  for (const dims of ["30 × 20 × 10", "40 × 30 × 20", "60 × 40 × 40"]) await expect(page.getByText(dims)).toBeVisible();
  const sizeAxe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await testInfo.attach(`axe-book-size-${lang}.json`, { body: JSON.stringify(sizeAxe.violations, null, 2) });
  expect(sizeAxe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
  await pick(sizes.nth(1));
  await next.click();

  // Slot: the full one is disabled; the free one shows how few places are left.
  await expect(page.getByRole("radio")).toHaveCount(2);
  await expect(page.getByRole("radio").nth(1)).toBeDisabled();
  await expect(page.getByText(t("book.slot.fewLeft", { n: 2 }))).toBeVisible();
  await expect(page.locator('svg[data-vignette="clock"]')).toBeAttached();
  // All 7 pickup days are visible at 360 px with no horizontal scroll (#504), also in RTL.
  await page.setViewportSize({ width: 360, height: 780 });
  const days = page.getByRole("group", { name: t("book.day") });
  await expect(days.getByRole("button")).toHaveCount(7);
  for (const day of await days.getByRole("button").all()) await expect(day).toBeInViewport();
  expect(await days.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const slotAxe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await testInfo.attach(`axe-book-slot-${lang}.json`, { body: JSON.stringify(slotAxe.violations, null, 2) });
  expect(slotAxe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
  await expect(next).toBeDisabled();
  await pick(page.getByRole("radio").nth(0));
  await next.click();

  // Who pays (ADR 0025): required, nothing chosen for the sender; the price is shown.
  await expect(page.getByRole("heading", { name: t("book.step.payer") })).toBeFocused();
  await expect(page.getByText(/9[.,]000/)).toBeVisible();
  const payers = page.getByRole("radiogroup", { name: t("book.step.payer") }).getByRole("radio");
  await expect(payers).toHaveCount(2);
  await expect(payers.nth(0)).not.toBeChecked();
  await expect(payers.nth(1)).not.toBeChecked();
  await expect(next).toBeDisabled();
  // I pay: my amount at pickup, nothing for the recipient.
  const amount = (id: string) => page.locator("dl > div").filter({ hasText: t(id) });
  await pick(payers.nth(0));
  await expect(amount("book.pay.sender")).toContainText(/9[.,]000/);
  await expect(amount("book.pay.recipient")).toContainText(t("book.pay.nothing"));
  await expect(next).toBeEnabled();
  // The recipient pays, and the goods too: one total (9 + 85.5), nothing at pickup. A bad amount blocks.
  await pick(payers.nth(1));
  await expect(amount("book.pay.sender")).toHaveCount(0);
  await page.getByRole("checkbox", { name: t("book.value.on") }).check();
  await page.getByLabel(t("book.value.amount")).fill("abc");
  await expect(next).toBeDisabled();
  await page.getByLabel(t("book.value.amount")).fill("85,5");
  await expect(amount("book.pay.recipient")).toContainText(/94[.,]500/);
  await expect(page.locator('svg[data-vignette="cash"]')).toBeAttached();
  const payerAxe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await testInfo.attach(`axe-book-payer-${lang}.json`, { body: JSON.stringify(payerAxe.violations, null, 2) });
  expect(payerAxe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
  await next.click();

  // Confirm: the recipient's name, phone and landmark are shown before booking.
  await expect(page.getByText(new RegExp(`${RECIPIENT.name} · \\W*\\+216 98 765 432`))).toBeVisible(); // the phone is an LTR isolate
  await expect(page.getByText(RECIPIENT.landmark)).toBeVisible();
  // The privacy notice is linked next to the terms, in the app's language (#84).
  await expect(page.getByRole("link", { name: t("privacyLink") })).toHaveAttribute("href", `/privacy#${lang}`);
  // The weight is in the summary; the recipient's one total, never split; terms required; a double tap posts once.
  await expect(page.getByText(t("orderWeightW2"))).toBeVisible();
  await expect(amount("book.pay.recipient")).toContainText(/94[.,]500/);
  await expect(page.getByText(/85[.,]500/)).toHaveCount(0);
  const confirm = page.getByRole("button", { name: t("book.confirm") });
  await expect(page.locator('svg[data-vignette="home"]')).toBeAttached();
  await expect(confirm).toBeDisabled();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await testInfo.attach(`axe-book-${lang}.json`, { body: JSON.stringify(results.violations, null, 2) });
  const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id);
  expect(blocking).toEqual([]);
  await page.getByRole("checkbox", { name: t("book.terms") }).check(); // by name: the previous step may still show (#652)
  // Booked: the order grows as a circle from the tap (#651); this notes whether the reveal ran.
  await page.evaluate(() => {
    const root = document.documentElement;
    new MutationObserver(() => {
      if (root.classList.contains("reveal")) root.dataset.revealed = "1";
    }).observe(root, { attributes: true, attributeFilter: ["class"] });
  });
  await confirm.dblclick();
  // While it books, the button closes in to a turning ring; its name stays for screen readers (#651).
  const busy = page.getByRole("button", { name: t("book.confirming") });
  await expect(busy).toHaveAttribute("aria-busy", "true");
  expect(await busy.evaluate((el) => getComputedStyle(el, "::after").animationName)).toBe("spin");
  await expect(page).toHaveURL(new RegExp(`/app/orders/${ORDER_ID}\\?booked=1$`));
  await expect(page.getByText(t("book.done.title"))).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-revealed", "1");
  // The "what happens next" card (#544) says what to do before the courier comes.
  await expect(page.getByText(t("next.booked.title"))).toBeVisible();
  // The card's text sits inside it, clear of the accent border (#614).
  const nextCard = page.locator('section[aria-labelledby="next-step"]');
  const inset = await nextCard.evaluate((el) => parseFloat(getComputedStyle(el).paddingInlineStart));
  expect(inset).toBeGreaterThanOrEqual(12);
  await expect(page.getByText(t("next.pickup.share"))).toBeVisible();
  expect(posted).toHaveLength(1);
  expect(posted[0].key).toMatch(/^[0-9a-f-]{36}$/);
  expect(posted[0].body).toMatchObject({
    quoteId: "q-medium",
    pickupAddressId: HOME.id,
    dropoff: {
      governorate: RECIPIENT.governorate,
      landmark: RECIPIENT.landmark,
      recipientName: RECIPIENT.name,
      recipientPhone: RECIPIENT.phone,
    },
    slotId: SLOT_FREE.id,
    payer: "recipient",
    codMillimes: 85500,
  });
  expect(posted[0].body).not.toHaveProperty("deliveryAddressId");
  // Booking saves nothing to my addresses (#463).
  expect(addressWrites).toEqual([]);
  expect(typeof posted[0].body.termsVersion).toBe("string");
});

test("booking: adding a pickup address keeps the recipient typed so far (#491)", async ({
  page,
  lang,
  pageErrors: _,
}, testInfo) => {
  const t = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  await stubBooking(page);
  // A first-time sender: no saved address at all; the inline form adds the first one.
  const saved: Record<string, unknown>[] = [];
  await page.route(/\/api\/v1\/addresses(\?.*)?$/, async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { governorate: string; landmark: string; zoneCode: string | null };
      const created = { ...ADDR("aaaaaaaa-0000-4000-8000-000000000009", "", body.zoneCode), ...body, label: null };
      saved.unshift(created);
      return route.fulfill({ status: 201, json: created });
    }
    return route.fulfill({ json: { items: saved, nextCursor: null } });
  });
  // An account from before the profile setup (#562): the booking still adds the first address.
  await signIn(page, lang, { setup: "stay" });
  await page.goto("/app/book/addresses");
  await expect(page.getByText(t("book.needAddress"))).toBeVisible();
  await fillRecipient(page);

  // The form opens in place; focus moves to it.
  const add = page.getByRole("button", { name: t("book.newAddress") });
  await add.click();
  await expect(page.getByRole("heading", { name: t("addressNewTitle") })).toBeFocused();
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await testInfo.attach(`axe-book-inline-address-${lang}.json`, { body: JSON.stringify(axe.violations, null, 2) });
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // Cancel closes it and gives the focus back.
  await page.getByRole("button", { name: t("addressCancel") }).click();
  await expect(add).toBeFocused();
  await add.click();
  await page.locator("#governorate").selectOption("Ariana");
  await page.locator("#landmark").fill("Près du lycée");
  await page.locator("#zoneCode").selectOption("e2e-nord");
  await page.getByRole("button", { name: t("addressSave") }).click();

  // Still on the booking, the new address picked, the recipient untouched.
  await expect(page).toHaveURL(/\/app\/book\/addresses$/);
  const from = page.getByRole("radiogroup", { name: t("book.from") });
  await expect(from.getByRole("radio")).toHaveCount(1);
  await expect(from.getByRole("radio").first()).toBeChecked();
  await expect(page.getByText(t("book.needAddress"))).toHaveCount(0);
  // With a pickup picked, opening the form again holds "Next" until it is saved or cancelled.
  const next = page.getByRole("button", { name: t("book.next") });
  await expect(next).toBeEnabled();
  await add.click();
  await expect(next).toBeDisabled();
  await page.getByRole("button", { name: t("addressCancel") }).click();
  await expect(next).toBeEnabled();
  await expect(page.locator("#recipient-name")).toHaveValue(RECIPIENT.name);
  await expect(page.locator("#recipient-landmark")).toHaveValue(RECIPIENT.landmark);
  await next.click();
  // The size step starts with the weight (#467): focus goes to its question.
  await expect(page.getByRole("heading", { name: t("book.weight.legend") })).toBeFocused();
});

test("booking: asks the sender's name once before the first booking (#496)", async ({ page, lang, pageErrors: _ }, testInfo) => {
  const t = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  await stubBooking(page, { name: null });
  // An account from before the profile setup (#562): the booking still asks for the name.
  await signIn(page, lang, { setup: "stay" });
  await page.goto("/app/book/addresses");
  await expect(page.getByText(t("book.needName"))).toBeVisible();
  const next = page.getByRole("button", { name: t("book.next") });
  await pick(
    page
      .getByRole("radiogroup", { name: t("book.from") })
      .getByRole("radio")
      .nth(0),
  );
  await fillRecipient(page);
  await expect(next).toBeDisabled(); // no name yet
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await testInfo.attach(`axe-book-name-${lang}.json`, { body: JSON.stringify(axe.violations, null, 2) });
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  const field = page.getByLabel(t("account.nameLabel"));
  await page.getByRole("button", { name: t("account.nameSave") }).click();
  await expect(field).toHaveAttribute("aria-invalid", "true"); // blank is refused
  await field.fill("  Amel Ben Salah ");
  await page.getByRole("button", { name: t("account.nameSave") }).click();
  // Saved: the prompt goes away and the booking continues.
  await expect(page.getByText(t("book.needName"))).toHaveCount(0);
  await expect(next).toBeEnabled();
  await next.click();
  // The size step starts with the weight (#467): focus goes to its question.
  await expect(page.getByRole("heading", { name: t("book.weight.legend") })).toBeFocused();
});

test("booking: addresses or slots that fail to load can be retried in place (#640)", async ({ page, lang, pageErrors: _ }) => {
  const t = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  await stubBooking(page);
  await signIn(page, lang);
  // The API is down for a moment: every load fails until `down` is false.
  let down = true;
  const failing = async (route: Route) =>
    down ? route.fulfill({ status: 503, json: { error: "Unavailable.", code: "unavailable" } }) : route.fallback();
  await page.route(/\/api\/v1\/addresses(\?.*)?$/, failing);
  await page.route(/\/api\/v1\/slots\?/, failing);
  await page.goto("/app/book");

  const retry = page.getByRole("button", { name: t("retry"), exact: true });
  const from = page.getByRole("radiogroup", { name: t("book.from") }).getByRole("radio");
  await expect(retry).toBeVisible();
  await expect(from).toHaveCount(0);
  down = false;
  await retry.click();
  await pick(from.nth(0));
  await expect(retry).toHaveCount(0);

  await fillRecipient(page);
  const next = page.getByRole("button", { name: t("book.next") });
  await next.click();
  await pick(sizeStep(page, t).weights.nth(0));
  await pick(sizeStep(page, t).sizes.nth(0));
  down = true;
  await next.click();
  await expect(page.getByRole("heading", { name: t("book.step.slot") })).toBeVisible();
  await expect(retry).toBeVisible();
  down = false;
  await retry.click();
  await expect(page.getByRole("radio").nth(0)).toBeVisible();
  await expect(retry).toHaveCount(0);
});

test("booking: a full slot sends back to the slots", async ({ page, lang, pageErrors: _ }) => {
  const t = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  const posted = await stubBooking(page);
  await page.route(/\/api\/v1\/orders$/, (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 409, json: { code: "conflict", message: "Full.", details: { reason: "slot_full" } } })
      : route.fallback(),
  );
  await signIn(page, lang);
  await page.goto("/app/book");
  const next = page.getByRole("button", { name: t("book.next") });
  await pick(
    page
      .getByRole("radiogroup", { name: t("book.from") })
      .getByRole("radio")
      .nth(0),
  );
  await fillRecipient(page);
  await next.click();
  await pick(sizeStep(page, t).weights.nth(0));
  await pick(sizeStep(page, t).sizes.nth(0));
  await next.click();
  await pick(page.getByRole("radio").nth(0));
  await next.click();
  await choosePayer(page, t("book.step.payer"), "sender");
  await next.click();
  await page.getByRole("checkbox", { name: t("book.terms") }).check(); // by name: the previous step may still show (#652)
  await page.getByRole("button", { name: t("book.confirm") }).click();
  await expect(page.getByRole("alert")).toHaveText(t("book.slot.justFull"));
  await expect(page.getByRole("heading", { name: t("book.step.slot") })).toBeFocused();
  expect(posted).toHaveLength(0);
});

test("booking: an expired quote at a new price asks before booking", async ({ page, lang, pageErrors: _ }) => {
  const t = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  const posted = await stubBooking(page);
  // The first booking finds the quote expired; the new quote for the medium size costs more.
  let quotes = 0;
  await page.route("**/api/v1/quotes", async (route) => {
    const body = route.request().postDataJSON() as { size: string };
    if (body.size !== "medium" || ++quotes < 2) return route.fallback();
    return route.fulfill({
      status: 201,
      json: {
        id: "q-medium-2",
        pickupZoneCode: "e2e-nord",
        deliveryZoneCode: "e2e-sud",
        pickupAddressId: HOME.id,
        deliveryAddressId: SHOP.id,
        size: "medium",
        weightBracket: "w2",
        slotId: null,
        lines: [{ kind: "base", amountMillimes: 9500 }],
        totalMillimes: 9500,
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        createdAt: new Date().toISOString(),
      },
    });
  });
  let refused = false;
  await page.route(/\/api\/v1\/orders$/, (route) => {
    if (route.request().method() !== "POST" || refused) return route.fallback();
    refused = true;
    return route.fulfill({ status: 409, json: { code: "conflict", message: "Expired.", details: { reason: "quote_expired" } } });
  });
  await signIn(page, lang);
  await page.goto("/app/book");
  const next = page.getByRole("button", { name: t("book.next") });
  await pick(
    page
      .getByRole("radiogroup", { name: t("book.from") })
      .getByRole("radio")
      .nth(0),
  );
  await fillRecipient(page);
  await next.click();
  await pick(sizeStep(page, t).weights.nth(0));
  await pick(sizeStep(page, t).sizes.nth(1));
  await next.click();
  await pick(page.getByRole("radio").nth(0));
  await next.click();
  await choosePayer(page, t("book.step.payer"), "sender");
  await next.click();
  await page.getByRole("checkbox", { name: t("book.terms") }).check(); // by name: the previous step may still show (#652)
  await page.getByRole("button", { name: t("book.confirm") }).click();
  await expect(page.getByRole("alert")).toContainText(/9[.,]500/);
  expect(posted).toHaveLength(0); // nothing booked at the new price yet
  await page.getByRole("button", { name: t("book.confirmNewPrice") }).click();
  await expect(page).toHaveURL(new RegExp(`/app/orders/${ORDER_ID}\\?booked=1$`));
  expect(posted).toHaveLength(1);
  expect(posted[0].body).toMatchObject({ quoteId: "q-medium-2" });
});

/** Axe on the current screen: no serious or critical violation. */
async function expectAxeClean(page: Page, testInfo: TestInfo, name: string) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await testInfo.attach(`axe-${name}.json`, { body: JSON.stringify(results.violations, null, 2) });
  expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
}

test("booking: Back goes one step back and keeps the draft (#502)", async ({ page, lang, pageErrors: _ }, testInfo) => {
  const t = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  await stubBooking(page);
  await signIn(page, lang);
  const urls: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) urls.push(frame.url());
  });
  await page.getByRole("link", { name: t("book.cta") }).click();
  const at = (step: string) => expect(page).toHaveURL(new RegExp(`/app/book/${step}$`));
  const heading = (id: string) => expect(page.getByRole("heading", { name: t(id) })).toBeFocused();
  const next = page.getByRole("button", { name: t("book.next") });
  const from = page.getByRole("radiogroup", { name: t("book.from") }).getByRole("radio");
  const payers = page.getByRole("radiogroup", { name: t("book.step.payer") }).getByRole("radio");

  // Forward through every step, one route each.
  await at("addresses");
  await pick(from.nth(0));
  await fillRecipient(page);
  await next.click();
  await at("size");
  const { weights, sizes } = sizeStep(page, t);
  await pick(weights.nth(0));
  await pick(sizes.nth(1));
  await next.click();
  await at("slot");
  await pick(page.getByRole("radio").nth(0));
  await next.click();
  await at("payer");
  await pick(payers.nth(1));
  await page.getByRole("checkbox", { name: t("book.value.on") }).check();
  await page.getByLabel(t("book.value.amount")).fill("85,5");
  await next.click();
  await at("confirm");
  await expect(page.getByText(RECIPIENT.landmark)).toBeVisible();

  // The browser's Back: the previous step, its choices kept, focus on its heading.
  await page.goBack();
  await at("payer");
  await heading("book.step.payer");
  await expect(payers.nth(1)).toBeChecked();
  await expect(page.getByLabel(t("book.value.amount"))).toHaveValue("85,5");
  await expectAxeClean(page, testInfo, `book-back-payer-${lang}`);
  await page.goBack();
  await at("slot");
  await heading("book.step.slot");
  await expect(page.getByRole("radio").nth(0)).toBeChecked();
  await expectAxeClean(page, testInfo, `book-back-slot-${lang}`);
  await page.goBack();
  await at("size");
  await heading("book.weight.legend");
  await expect(weights.nth(0)).toBeChecked();
  await expect(sizes.nth(1)).toBeChecked();
  await expectAxeClean(page, testInfo, `book-back-size-${lang}`);
  await page.goBack();
  await at("addresses");
  await heading("book.from");
  await expect(from.nth(0)).toBeChecked();
  await expect(page.locator("#recipient-name")).toHaveValue(RECIPIENT.name);
  await expect(page.locator("#recipient-phone")).toHaveValue(RECIPIENT.phone);
  await expect(page.locator("#recipient-landmark")).toHaveValue(RECIPIENT.landmark);
  await expectAxeClean(page, testInfo, `book-back-addresses-${lang}`);

  // Forward again, then the page's own "Back" button: the same history entry as the browser's.
  await page.goForward();
  await at("size");
  await page.getByRole("button", { name: t("book.back") }).click();
  await at("addresses");
  await page.goBack();
  await expect(page).toHaveURL(/\/app\/?$/);

  // The draft is never in the URL, the history state or browser storage.
  expect(urls.some((url) => url.endsWith("/app/book/confirm"))).toBe(true);
  const personal = [RECIPIENT.name, RECIPIENT.landmark, "98765432", "98 765 432"];
  for (const url of urls) {
    expect(new URL(url).search).toBe("");
    expect(new URL(url).hash).toBe("");
    for (const value of personal) expect(decodeURIComponent(url)).not.toContain(value);
  }
  const kept = await page.evaluate(() => JSON.stringify([history.state, { ...localStorage }, { ...sessionStorage }]));
  for (const value of personal) expect(kept).not.toContain(value);
});

test("booking: Forward stops at the size step when the new weight has no price (#467)", async ({ page, lang, pageErrors: _ }) => {
  const t = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  await stubBooking(page);
  await signIn(page, lang);
  await page.getByRole("link", { name: t("book.cta") }).click();
  const at = (step: string) => expect(page).toHaveURL(new RegExp(`/app/book/${step}$`));
  const next = page.getByRole("button", { name: t("book.next") });
  await pick(
    page
      .getByRole("radiogroup", { name: t("book.from") })
      .getByRole("radio")
      .nth(0),
  );
  await fillRecipient(page);
  await next.click();
  const { weights, sizes } = sizeStep(page, t);
  // Books a large parcel up to 2 kg as far as the slot, then comes back to the weight.
  const toSlotAndBack = async () => {
    await pick(weights.nth(0));
    await pick(sizes.nth(2));
    await next.click();
    await at("slot");
    await page.goBack();
    await at("size");
    await expect(sizes.nth(2)).toBeChecked();
  };
  // Forward passes through /book/slot, so wait for the redirect before looking at the page.
  const forwardStopsHere = async () => {
    await page.goForward();
    await expect(page.getByRole("heading", { name: t("book.weight.legend") })).toBeVisible();
    await at("size");
    await expect(page.getByRole("heading", { name: t("book.step.slot") })).toHaveCount(0);
    await expect(next).toBeDisabled();
  };

  // Over 20 kg: no bracket, so no quote.
  await toSlotAndBack();
  await pick(weights.nth(4));
  await forwardStopsHere();

  // 10 to 20 kg: this route has no price for a large parcel, so its card is unchecked too.
  await toSlotAndBack();
  await pick(weights.nth(3));
  await expect(sizes.nth(2)).toBeDisabled();
  await expect(sizes.nth(2)).not.toBeChecked();
  await forwardStopsHere();

  // A size that has a price at this weight opens the way again.
  await pick(sizes.nth(1));
  await next.click();
  await at("slot");
});

test("booking: a reload or a link to a later step lands on the first incomplete step (#502)", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const t = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  await stubBooking(page);
  await signIn(page, lang);
  // A pasted link to a later step, with no draft yet.
  await page.goto("/app/book/confirm");
  await expect(page).toHaveURL(/\/app\/book\/addresses$/);
  await expect(page.getByRole("heading", { name: t("book.from") })).toBeFocused();
  await pick(
    page
      .getByRole("radiogroup", { name: t("book.from") })
      .getByRole("radio")
      .nth(0),
  );
  await fillRecipient(page);
  await page.getByRole("button", { name: t("book.next") }).click();
  await expect(page).toHaveURL(/\/app\/book\/size$/);
  // Jumping ahead in the app (no size yet) stops at the size.
  await page.evaluate(() => {
    history.pushState(null, "", "/app/book/payer");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page).toHaveURL(/\/app\/book\/size$/);
  await expect(page.getByRole("heading", { name: t("book.step.size") })).toBeVisible();
  // A reload keeps nothing: back to the first step, empty.
  await page.reload();
  await expect(page).toHaveURL(/\/app\/book\/addresses$/);
  await expect(page.locator("#recipient-name")).toHaveValue("");
});

test("booking: send again to the recipient of a finished order (#622)", async ({ page, lang, pageErrors: _ }) => {
  const t = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  await stubBooking(page);
  let status = "in_transit";
  await page.route(/\/api\/v1\/orders\/(?!summary$)[^/?]+$/, async (route) =>
    route.fulfill({
      json: {
        id: ORDER_ID,
        publicCode: "DRP-BOOK01",
        status,
        version: 3,
        pickupZoneCode: "e2e-nord",
        deliveryZoneCode: "e2e-sud",
        pickup: { ...HOME, lat: null, lng: null },
        delivery: {
          governorate: "Sousse",
          delegation: null,
          area: "Khezama",
          landmark: RECIPIENT.landmark,
          street: null,
          lat: null,
          lng: null,
          recipientName: RECIPIENT.name,
          recipientPhoneE164: "+21698765432",
        },
        slot: null,
        size: "medium",
        weightBracket: "w2",
        priceMillimes: 9000,
        codMillimes: 0,
        deliveryAttempts: 1,
        maxDeliveryAttempts: 3,
        returnFeeMillimes: null,
        payer: "sender",
        amountDueMillimes: 0,
        pickupFeeMillimes: 9000,
        createdAt: "2026-12-11T09:00:00Z",
        updatedAt: "2026-12-11T10:00:00Z",
      },
    }),
  );
  await signIn(page, lang);
  const again = page.getByRole("link", { name: t("orderSendAgain") });
  await page.goto(`/app/orders/${ORDER_ID}`);
  await expect(page.getByText(RECIPIENT.name)).toBeVisible();
  await expect(again).toHaveCount(0); // still moving
  for (status of ["cancelled", "returned", "delivered"]) {
    await page.reload();
    await expect(again).toBeVisible();
  }

  await again.click();
  await expect(page).toHaveURL(/\/app\/book\/addresses$/); // no recipient detail, no order id
  await expect(page.getByText(/DRP-BOOK01/)).toBeVisible();
  await expect(page.locator("#recipient-name")).toHaveValue(RECIPIENT.name);
  await expect(page.locator("#recipient-phone")).toHaveValue(RECIPIENT.phone);
  await expect(page.locator("#recipient-governorate")).toHaveValue("Sousse");
  await expect(page.locator("#recipient-zoneCode")).toHaveValue("e2e-sud");
  await expect(page.locator("#recipient-landmark")).toHaveValue(RECIPIENT.landmark);
  // Still the sender's to change, and complete: the next step opens.
  await page.locator("#recipient-name").fill("Leila");
  await page.getByRole("button", { name: t("book.next") }).click();
  await expect(page).toHaveURL(/\/app\/book\/size$/);
  await page.goBack();
  await expect(page.locator("#recipient-name")).toHaveValue("Leila"); // filled once, never again
});

test("booking: hidden while the booking flag is off", async ({ page, lang, pageErrors: _ }) => {
  await setBookingFlag(page, false);
  await signIn(page, lang);
  await expect(page.getByRole("link", { name: catalogs[lang]["app.book.cta"] })).toHaveCount(0);
  await page.goto("/app/book");
  await expect(page).toHaveURL(/\/app\/?$/);
});

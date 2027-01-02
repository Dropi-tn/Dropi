import AxeBuilder from "@axe-core/playwright";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test, type Lang } from "./fixtures";
import { catalogs, signIn } from "./session";

// Cancel and reschedule on the order page (#154): the cutoff is shown, each action asks
// for confirmation, a disabled one says why. Sign-in and the app are real, the orders
// and slots answers are stubbed; booking-journey.spec.ts runs both on the real API.

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CUTOFF = 2 * 24 * 60; // two days: tomorrow's slot is always too soon

/** 10:00 in Tunis (UTC+1), `days` days from today's Tunis date. */
const at = (days: number, hour = 10) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tunis" }).format(new Date());
  return new Date(Date.parse(`${today}T00:00:00+01:00`) + days * 86_400_000 + hour * 3_600_000).toISOString();
};
const slot = (id: string, days: number, hour: number, remaining = 10) => ({
  id,
  startsAt: at(days, hour),
  endsAt: at(days, hour + 2),
  remaining,
});
const CURRENT = slot("1", 4, 8);
const FULL = slot("2", 4, 10, 0);
const FILLS_UP = slot("3", 4, 12);
const FREE = slot("4", 4, 14);
const SOON = slot("5", 1, 10);

const snapshot = {
  governorate: "Ariana",
  delegation: null,
  area: "Ennasr 2",
  landmark: "En face de la pharmacie",
  street: null,
  lat: null,
  lng: null,
  recipientName: "Amira",
  recipientPhoneE164: "+21620123456",
};
type Post = { action: string; key: string | undefined; body: Record<string, unknown> };
type Answer = { status: number; json: object } | "offline" | null;

/** One order kept in memory; `answer` can refuse a change instead of applying it. */
async function stubOrder(page: Page, status: string, startsIn = CURRENT, answer: (post: Post, n: number) => Answer = () => null) {
  const order = {
    id: ID,
    publicCode: "DRP-7K2M9Q",
    status,
    version: 2,
    pickupZoneCode: "tun-ariana",
    deliveryZoneCode: "sousse",
    pickup: snapshot,
    delivery: snapshot,
    slot: { id: startsIn.id, startsAt: startsIn.startsAt, endsAt: startsIn.endsAt },
    size: "small",
    weightBracket: "w2",
    priceMillimes: 7500,
    codMillimes: 0,
    deliveryAttempts: 0,
    maxDeliveryAttempts: 3,
    returnFeeMillimes: null,
    payer: "sender",
    amountDueMillimes: 0,
    pickupFeeMillimes: 9000,
    createdAt: at(-1),
    updatedAt: at(-1),
  };
  const posts: Post[] = [];
  await page.route("**/api/v1/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), booking: true, changeCutoffMinutes: CUTOFF } });
  });
  await page.route(/\/api\/v1\/slots\?/, (route) => {
    const date = new URL(route.request().url()).searchParams.get("date");
    const day = (s: typeof FREE) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tunis" }).format(new Date(s.startsAt));
    return route.fulfill({ json: { items: [SOON, CURRENT, FULL, FILLS_UP, FREE].filter((s) => day(s) === date) } });
  });
  await page.route(new RegExp(`/api/v1/orders/${ID}(/\\w+)?$`), async (route) => {
    const action = route.request().url().split(ID)[1].slice(1);
    if (action === "events") {
      const items = [{ seq: 1, fromStatus: null, toStatus: "booked", actorRole: "customer", reason: null, at: at(-1) }];
      return route.fulfill({ json: { items } });
    }
    if (action === "") return route.fulfill({ json: order });
    const post = {
      action,
      key: route.request().headers()["idempotency-key"],
      body: route.request().postDataJSON() as Record<string, unknown>,
    };
    posts.push(post);
    await new Promise((r) => setTimeout(r, 300)); // a double tap lands while this one is in flight
    const refusal = answer(post, posts.length);
    if (refusal === "offline") return route.abort("internetdisconnected");
    if (refusal) return route.fulfill(refusal);
    order.version++;
    if (action === "cancel") order.status = "cancelled";
    else {
      const next = [FILLS_UP, FREE].find((s) => s.id === post.body.slotId)!;
      order.slot = { id: next.id, startsAt: next.startsAt, endsAt: next.endsAt };
    }
    return route.fulfill({ json: order });
  });
  return { posts, order };
}

const conflict = (reason: string) => ({ status: 409, json: { code: "conflict", message: "No.", details: { reason } } });
const texts = (lang: Lang) => (id: string) => catalogs[lang][`app.${id}`];
/** The text of a message up to its first placeholder. */
const start = (message: string) => message.split("{")[0].trim();

async function expectAccessible(page: Page, testInfo: TestInfo, name: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await testInfo.attach(`axe-${name}.json`, { body: JSON.stringify(violations, null, 2) });
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
}

test("cancel: cutoff shown, confirmation asked, one request", async ({ page, lang, pageErrors: _ }, testInfo) => {
  const m = texts(lang);
  const { posts } = await stubOrder(page, "booked");
  await signIn(page, lang);
  await page.goto(`/app/orders/${ID}`);

  await expect(page.getByText(start(m("orderChange.until")))).toBeVisible();
  const cancel = page.getByRole("button", { name: m("orderChange.cancel"), exact: true });

  // Leaving the question, with the button or Esc, changes nothing and gives focus back.
  const dialog = page.getByRole("dialog", { name: m("orderChange.cancelTitle") });
  await cancel.click();
  await expect(dialog).toContainText(m("orderChange.cancelBody"));
  await expectAccessible(page, testInfo, `cancel-${lang}`);
  await dialog.getByRole("button", { name: m("orderChange.cancelKeep") }).click();
  await expect(dialog).toBeHidden();
  await expect(cancel).toBeFocused();
  await cancel.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(posts).toEqual([]);

  // Confirmed, with a double tap: one request.
  await cancel.click();
  await dialog.getByRole("button", { name: m("orderChange.cancelConfirm") }).dblclick();
  await expect(page.getByRole("status").filter({ hasText: m("orderChange.cancelled") })).toBeVisible();
  await expect(page.getByText(m("orderStatusCancelled")).first()).toBeVisible();
  await expect(cancel).toHaveCount(0); // nothing left to change
  expect(posts).toEqual([{ action: "cancel", key: expect.stringMatching(/^[0-9a-f-]{36}$/), body: { version: 2 } }]);
});

test("reschedule: only possible slots, a slot that fills up, then the new slot", async ({
  page,
  lang,
  pageErrors: _,
}, testInfo) => {
  const m = texts(lang);
  const { posts } = await stubOrder(page, "booked", CURRENT, (p) =>
    p.body.slotId === FILLS_UP.id ? conflict("slot_full") : null,
  );
  await signIn(page, lang);
  await page.goto(`/app/orders/${ID}`);
  await page.getByRole("button", { name: m("orderChange.reschedule"), exact: true }).click();
  const dialog = page.getByRole("dialog", { name: m("orderChange.rescheduleTitle") });
  // By position (the stub's order), so the test doesn't depend on how a language writes the time.
  const option = (s: typeof FREE) => dialog.locator("label").nth(s === SOON ? 0 : [CURRENT, FULL, FILLS_UP, FREE].indexOf(s));
  const confirm = dialog.getByRole("button", { name: m("orderChange.rescheduleConfirm") });

  // Opens on the current slot's day; each slot that can't be chosen says why.
  await expect(option(CURRENT)).toContainText(m("orderChange.slotIsCurrent"));
  await expect(option(CURRENT).getByRole("radio")).toBeDisabled();
  await expect(option(FULL)).toContainText(m("book.slot.full"));
  await expect(option(FULL).getByRole("radio")).toBeDisabled();
  await expect(confirm).toBeDisabled();
  await expectAccessible(page, testInfo, `reschedule-${lang}`);
  const days = dialog.getByRole("group", { name: m("book.day") }).getByRole("button");
  await expect(days.nth(4)).toHaveAttribute("aria-pressed", "true");
  await expect(days.nth(4)).toBeInViewport({ ratio: 0.9 }); // the row of days scrolls
  await days.nth(1).click();
  await expect(option(SOON)).toContainText(m("orderChange.slotTooSoon"));
  await expect(option(SOON).getByRole("radio")).toBeDisabled();
  await days.nth(4).click();

  // Filled up meanwhile: says so, marks it full, the choice starts again.
  await option(FILLS_UP).click();
  await confirm.click();
  await expect(dialog.getByRole("alert")).toHaveText(m("book.slot.justFull"));
  await expect(option(FILLS_UP)).toContainText(m("book.slot.full"));
  await expect(confirm).toBeDisabled();

  await option(FREE).click();
  const promised = dialog.getByText(start(m("orderChange.newSlot")));
  await expect(promised).toBeVisible();
  const newSlot = (await promised.textContent())!.replace(start(m("orderChange.newSlot")), "").trim();
  await confirm.click();
  await expect(page.getByRole("status").filter({ hasText: m("orderChange.rescheduled") })).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(page.locator("dl")).toContainText(newSlot);
  expect(posts.map((p) => p.body)).toEqual([
    { version: 2, slotId: FILLS_UP.id },
    { version: 2, slotId: FREE.id },
  ]);
  expect(posts[0].key).not.toBe(posts[1].key);
});

test("disabled actions explain why, and no dead buttons once nothing can change (#566)", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = texts(lang);
  const cancel = page.getByRole("button", { name: m("orderChange.cancel"), exact: true });
  const reschedule = page.getByRole("button", { name: m("orderChange.reschedule"), exact: true });
  await signIn(page, lang);

  const cases = [
    { status: "assigned", slot: CURRENT, canCancel: true, why: "orderChange.assigned" },
    { status: "booked", slot: SOON, canCancel: false, why: "orderChange.tooLate" }, // inside the cutoff
    { status: "in_transit", slot: CURRENT, canCancel: false, why: "orderChange.pickedUp" },
  ];
  for (const c of cases) {
    await page.unrouteAll({ behavior: "wait" });
    await stubOrder(page, c.status, c.slot);
    await page.goto(`/app/orders/${ID}`);
    await expect(page.getByText(start(m(c.why)))).toBeVisible();
    if (c.canCancel) {
      await expect(reschedule).toBeDisabled();
      await expect(reschedule).toHaveAccessibleDescription(new RegExp(start(m(c.why)).slice(0, 20)));
      await expect(cancel).toBeEnabled();
    } else {
      // The reason alone: neither button.
      await expect(reschedule).toHaveCount(0);
      await expect(cancel).toHaveCount(0);
    }
  }

  // A finished order has nothing to change.
  await page.unrouteAll({ behavior: "wait" });
  await stubOrder(page, "delivered");
  await page.goto(`/app/orders/${ID}`);
  await expect(page.getByText(m("orderStatusDelivered")).first()).toBeVisible();
  await expect(cancel).toHaveCount(0);
});

test("the server's refusal closes the actions; a lost request is retried with the same key", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = texts(lang);
  const { posts } = await stubOrder(page, "booked", CURRENT, (_post, n) => (n === 1 ? "offline" : conflict("cutoff_passed")));
  await signIn(page, lang);
  await page.goto(`/app/orders/${ID}`);
  const cancel = page.getByRole("button", { name: m("orderChange.cancel"), exact: true });
  await cancel.click();
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: m("orderChange.cancelConfirm") });
  await confirm.click();
  await expect(dialog.getByRole("alert")).toHaveText(m("network"));

  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("alert")).toContainText(start(m("orderChange.tooLate")));
  await expect(cancel).toHaveCount(0); // nothing left to change: the alert says why (#566)
  expect(posts).toHaveLength(2);
  expect(posts[1].key).toBe(posts[0].key);
});

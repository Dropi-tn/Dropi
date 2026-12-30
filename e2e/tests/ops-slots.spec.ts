import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { openConsolePage } from "./console";
import { message, signIn, uidOf } from "./session";
import { grantRole, hasDatabase } from "./staff";

// Console slots page (#492): generate the next 14 days, read a day per zone, change a
// slot's capacity (refused below the places booked) and close a slot. The sign-in and the
// ops role are real (throwaway Postgres); the slot endpoints are stubbed, so this spec
// never changes the slots that the booking specs use in parallel.
test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to grant the ops role");

type Slot = {
  id: string;
  zoneCode: string;
  startsAt: string;
  endsAt: string;
  capacity: number;
  booked: number;
  closed: boolean;
  closedAt: string | null;
  full: boolean;
};

async function stubSlots(page: Page) {
  const slots: Slot[] = [
    {
      id: "101",
      zoneCode: "e2e-nord",
      startsAt: "2030-01-07T08:00:00Z",
      endsAt: "2030-01-07T11:00:00Z",
      capacity: 20,
      booked: 3,
      closed: false,
      closedAt: null,
      full: false,
    },
    {
      id: "102",
      zoneCode: "e2e-nord",
      startsAt: "2030-01-07T11:00:00Z",
      endsAt: "2030-01-07T14:00:00Z",
      capacity: 20,
      booked: 0,
      closed: false,
      closedAt: null,
      full: false,
    },
  ];
  const calls = {
    generate: [] as { key: string | null; body: unknown }[],
    patches: [] as { id: string; body: unknown }[],
    lists: [] as string[],
  };
  await page.route(/\/api\/v1\/zones$/, (route) =>
    route.fulfill({ json: { items: [{ code: "e2e-nord", name: { fr: "Nord E2E", ar: "الشمال E2E", en: "North E2E" } }] } }),
  );
  await page.route(/\/api\/v1\/ops\/slots\/generate$/, (route) => {
    calls.generate.push({ key: route.request().headers()["idempotency-key"] ?? null, body: route.request().postDataJSON() });
    return route.fulfill({ json: { created: 42, closed: 2, removed: 3, adjusted: 1, zones: 2, days: 14 } });
  });
  await page.route(/\/api\/v1\/ops\/slots\/\d+$/, (route) => {
    const id = route.request().url().split("/").pop()!;
    const body = route.request().postDataJSON() as { capacity?: number; closed?: boolean };
    calls.patches.push({ id, body });
    const slot = slots.find((s) => s.id === id)!;
    if (body.capacity !== undefined && body.capacity < slot.booked) {
      return route.fulfill({
        status: 409,
        json: {
          code: "conflict",
          message: "below",
          requestId: "r",
          details: { reason: "capacity_below_booked", booked: slot.booked },
        },
      });
    }
    if (body.capacity !== undefined) slot.capacity = body.capacity;
    if (body.closed !== undefined)
      Object.assign(slot, { closed: body.closed, closedAt: body.closed ? "2030-01-01T00:00:00Z" : null });
    slot.full = slot.booked >= slot.capacity;
    return route.fulfill({ json: slot });
  });
  await page.route(/\/api\/v1\/ops\/slots\?/, (route) => {
    calls.lists.push(new URL(route.request().url()).search);
    return route.fulfill({ json: { items: slots } });
  });
  return calls;
}

test("slots: generate, read a day, change capacity, close a slot", async ({ page, lang, pageErrors: _ }) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.${id}`, values);
  const calls = await stubSlots(page);
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");

  await page.goto("/ops/orders");
  await openConsolePage(page, lang, "navSlots");
  await expect(page).toHaveURL(/\/ops\/slots/);
  await expect(page.getByRole("heading", { level: 1, name: m("slots.title") })).toBeVisible();
  const table = page.getByRole("table");
  await expect(table.getByRole("row")).toHaveCount(3); // header + 2 slots
  // The page itself never gets wider than the screen.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page wider than the viewport").toBeLessThanOrEqual(0);
  // Every control of a slot is on screen, without scrolling the table sideways (#596).
  const width = page.viewportSize()!.width;
  for (const control of await table.locator("tbody").locator("input, button").all()) {
    const box = (await control.boundingBox())!;
    expect(box.x, "control cut off on the left").toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, "control cut off on the right").toBeLessThanOrEqual(width);
  }
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // Generate: one request for 14 days, with an Idempotency-Key; the counts are announced.
  const generate = page.getByRole("button", { name: m("slots.generate", { days: 14 }) });
  // It fits its text instead of stretching across the page (#600).
  expect((await generate.boundingBox())!.width).toBeLessThan(400);
  await generate.click();
  // The counts are announced (plural forms compiled by the app: check the numbers).
  const announced = page.getByRole("status").filter({ hasText: /42/ });
  await expect(announced).toBeVisible();
  for (const n of ["2", "3"]) await expect(announced).toContainText(n); // "1" is spelled out in Arabic
  expect(calls.generate).toHaveLength(1);
  expect(calls.generate[0]).toMatchObject({ body: { days: 14 }, key: expect.stringMatching(/^[0-9a-f-]{36}$/) });

  // Capacity below the 3 places booked: refused in the form, nothing sent.
  const first = table.getByRole("row").nth(1);
  const capacity = first.getByRole("spinbutton");
  await capacity.fill("2");
  await expect(capacity).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#capacity-101-error")).toContainText("3");
  await expect(capacity).toHaveAttribute("aria-describedby", "capacity-101-error");
  await expect(first.getByRole("button", { name: new RegExp(m("save")) })).toBeDisabled();
  // Not a whole number: its own message. Above the old 500 cap is fine (the API allows 10 000).
  await capacity.fill("2.5");
  await expect(page.locator("#capacity-101-error")).toHaveText(m("slots.capacityInvalid", { max: 10000 }));
  await capacity.fill("600");
  await first.getByRole("button", { name: new RegExp(m("save")) }).click();
  await expect.poll(() => calls.patches.at(-1)).toEqual({ id: "101", body: { capacity: 600 } });

  // Close the second slot, then reopen it (#492, ADR 0025 §6).
  const second = table.getByRole("row").nth(2);
  await second.getByRole("button", { name: new RegExp(m("slots.close")) }).click();
  await expect.poll(() => calls.patches.at(-1)).toEqual({ id: "102", body: { closed: true } });
  await expect(second).toContainText(m("slots.closedState"));
  await second.getByRole("button", { name: new RegExp(m("slots.reopen")) }).click();
  await expect.poll(() => calls.patches.at(-1)).toEqual({ id: "102", body: { closed: false } });
  await expect(second).toContainText(m("slots.open"));

  // Day and zone are in the URL and the request.
  await page.getByLabel(m("slots.zone")).selectOption("e2e-nord");
  await expect(page).toHaveURL(/zone=e2e-nord/);
  await expect.poll(() => calls.lists.at(-1)).toContain("zone=e2e-nord");
});

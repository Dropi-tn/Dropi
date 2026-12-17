import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { message, signIn, uidOf } from "./session";
import { grantRole, hasDatabase } from "./staff";

// Console slots page (#492): generate the next 14 days, read a day per zone, change a
// slot's capacity (refused below the places booked) and close a slot. The sign-in and the
// ops role are real (throwaway Postgres); the slot endpoints are stubbed, so this spec
// never changes the slots that the booking specs use in parallel.
test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to grant the ops role");

type Slot = { id: string; zoneCode: string; startsAt: string; endsAt: string; capacity: number; booked: number; closed: boolean };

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
    },
    {
      id: "102",
      zoneCode: "e2e-nord",
      startsAt: "2030-01-07T11:00:00Z",
      endsAt: "2030-01-07T14:00:00Z",
      capacity: 20,
      booked: 0,
      closed: false,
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
    return route.fulfill({ json: { created: 42, closed: 2, adjusted: 1, zones: 2, days: 14 } });
  });
  await page.route(/\/api\/v1\/ops\/slots\/\d+$/, (route) => {
    const id = route.request().url().split("/").pop()!;
    const body = route.request().postDataJSON() as { capacity: number };
    calls.patches.push({ id, body });
    const slot = slots.find((s) => s.id === id)!;
    if (body.capacity < slot.booked) {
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
    Object.assign(slot, { capacity: body.capacity, closed: body.capacity <= slot.booked });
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
  await page.getByRole("link", { name: m("navSlots") }).click();
  await expect(page).toHaveURL(/\/ops\/slots/);
  await expect(page.getByRole("heading", { level: 1, name: m("slots.title") })).toBeVisible();
  const table = page.getByRole("table");
  await expect(table.getByRole("row")).toHaveCount(3); // header + 2 slots
  // On a phone the table scrolls inside its box; the page itself never gets wider.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page wider than the viewport").toBeLessThanOrEqual(0);
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // Generate: one request for 14 days, with an Idempotency-Key; the counts are announced.
  await page.getByRole("button", { name: m("slots.generate", { days: 14 }) }).click();
  await expect(
    page.getByRole("status").filter({ hasText: m("slots.generated", { created: 42, closed: 2, adjusted: 1 }) }),
  ).toBeVisible();
  expect(calls.generate).toHaveLength(1);
  expect(calls.generate[0]).toMatchObject({ body: { days: 14 }, key: expect.stringMatching(/^[0-9a-f-]{36}$/) });

  // Capacity below the 3 places booked: refused in the form, nothing sent.
  const first = table.getByRole("row").nth(1);
  const capacity = first.getByRole("spinbutton");
  await capacity.fill("2");
  await expect(capacity).toHaveAttribute("aria-invalid", "true");
  await expect(first.getByText(m("slots.belowBooked", { booked: 3 }))).toBeVisible();
  await expect(first.getByRole("button", { name: new RegExp(m("save")) })).toBeDisabled();
  await capacity.fill("25");
  await first.getByRole("button", { name: new RegExp(m("save")) }).click();
  await expect.poll(() => calls.patches.at(-1)).toEqual({ id: "101", body: { capacity: 25 } });

  // Close the second slot: capacity set to its places booked (0).
  const second = table.getByRole("row").nth(2);
  await second.getByRole("button", { name: new RegExp(m("slots.close")) }).click();
  await expect.poll(() => calls.patches.at(-1)).toEqual({ id: "102", body: { capacity: 0 } });
  await expect(second).toContainText(m("slots.closedState"));

  // Day and zone are in the URL and the request.
  await page.getByLabel(m("slots.zone")).selectOption("e2e-nord");
  await expect(page).toHaveURL(/zone=e2e-nord/);
  await expect.poll(() => calls.lists.at(-1)).toContain("zone=e2e-nord");
});

import type { Page } from "@playwright/test";
import { expect, test, type Lang } from "./fixtures";
import { message, signIn } from "./session";
import { E2E_ZONES, hasDatabase, seedBooking } from "./staff";

// End-to-end booking journey (#155), nothing stubbed: phone sign-in (Auth emulator),
// my own address through the address book, the recipient typed in the booking (#463), a server quote from the seeded price table,
// a pickup slot, the recipient pays (#465), terms, booking (POST /v1/orders on the throwaway
// Postgres), the order in "My orders", then moving it to another slot and cancelling it
// (#154). Needs DATABASE_URL (CI or local Docker).

test.skip(!hasDatabase, "needs the emulators' throwaway Postgres (DATABASE_URL)");
test.describe.configure({ timeout: 150_000 });
// The API caches its settings for 60 s per instance (FLAGS_TTL_MS), and the emulator
// may run several instances: only after that long does every one see booking open.
const FLAGS_TTL_MS = 60_000;
let seededAt = 0;
test.beforeAll(() => {
  seedBooking();
  seededAt = Date.now();
});

async function addAddress(page: Page, lang: Lang, a: { governorate: string; area: string; zone: string }) {
  const m = (id: string) => message(lang, `app.${id}`);
  await page.goto("/app/addresses/new");
  await page.locator("#governorate").selectOption(a.governorate);
  await page.locator("#area").fill(a.area);
  await page.locator("#landmark").fill("En face de la pharmacie");
  await page.locator("#zoneCode").selectOption(a.zone);
  await page.getByRole("button", { name: m("addressSave") }).click();
  await expect(page).toHaveURL(/\/app\/addresses\?done=saved$/);
}

test("booking journey: sign in, addresses, quote, slot, book, my orders, move, cancel", async ({ page, lang, pageErrors: _ }) => {
  const t = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  // Booking open everywhere first: signing in while an instance still says closed skips the
  // profile setup (#562), which the home then shows in place of the booking link.
  await page.waitForTimeout(Math.max(0, seededAt + FLAGS_TTL_MS + 2_000 - Date.now()));
  await signIn(page, lang);
  const cta = page.getByRole("link", { name: t("book.cta") });
  await expect(cta).toBeVisible();

  const [north, south] = E2E_ZONES.map((z) => z.code);
  await addAddress(page, lang, { governorate: "Ariana", area: "Ennasr 2", zone: north });

  await page.goto("/app");
  await cta.click();
  const next = page.getByRole("button", { name: t("book.next") });
  // The name was given in the profile setup at sign-in (#562): the booking doesn't ask again.
  await expect(page.getByText(t("book.needName"))).toHaveCount(0);

  // My own address (the only one of this user).
  const own = page
    .getByRole("radiogroup", { name: t("book.from") })
    .getByRole("radio")
    .first();
  await own.locator("xpath=ancestor::label[1]").click();
  await expect(own).toBeChecked();
  await page.locator("#recipient-name").fill("Amira E2E");
  await page.locator("#recipient-phone").fill("98 765 432");
  await page.locator("#recipient-governorate").selectOption("Sousse");
  await page.locator("#recipient-area").fill("Sahloul");
  await page.locator("#recipient-landmark").fill("En face de la pharmacie");
  await page.locator("#recipient-zoneCode").selectOption(south);
  await next.click();

  // Weight, then size: the seeded route prices small parcels up to 2 kg (7.500 DT, from the server).
  // Other sizes may be priced too: the ops price-table test activates a full grid on the same
  // E2E zones in parallel projects (#467). An unpriced size being disabled is in book.spec.ts.
  const weight = page
    .getByRole("group", { name: t("book.weight.legend") })
    .getByRole("radio")
    .nth(0);
  await weight.locator("xpath=ancestor::label[1]").click();
  await expect(weight).toBeChecked();
  const sizes = page.getByRole("group", { name: t("book.step.size") }).getByRole("radio");
  const small = sizes.nth(0);
  await expect(page.getByText(/7[.,]500/)).toBeVisible();
  await small.locator("xpath=ancestor::label[1]").click();
  await expect(small).toBeChecked();
  await next.click();

  // Slot: tomorrow, the seeded 09:00 slot.
  await page
    .getByRole("group", { name: t("book.day") })
    .getByRole("button")
    .nth(1)
    .click();
  const slot = page.getByRole("radio").first();
  await slot.locator("xpath=ancestor::label[1]").click();
  await expect(slot).toBeChecked();
  await next.click();

  // Who pays: the recipient, who also pays 85.500 DT for what is sent.
  await expect(page.getByRole("heading", { name: t("book.step.payer") })).toBeFocused();
  await expect(next).toBeDisabled();
  const recipientPays = page
    .getByRole("radiogroup", { name: t("book.step.payer") })
    .getByRole("radio")
    .nth(1);
  await recipientPays.locator("xpath=ancestor::label[1]").click();
  await page.getByRole("checkbox", { name: t("book.value.on") }).check();
  await page.getByLabel(t("book.value.amount")).fill("85,5");
  await next.click();

  // Confirm with the terms. By name: right after "Next" the page transition (#652) may still show
  // the previous step, whose only checkbox (the declared value) is already ticked.
  await page.getByRole("checkbox", { name: t("book.terms") }).check();
  // On a phone: the main action keeps the room beside Back, on one line, and the recipient's number
  // doesn't break between its digit groups (#572).
  await page.setViewportSize({ width: 390, height: 844 });
  const confirm = page.getByRole("button", { name: t("book.confirm") });
  const backBox = (await page.getByRole("button", { name: t("book.back") }).boundingBox())!;
  const confirmBox = (await confirm.boundingBox())!;
  expect(confirmBox.width).toBeGreaterThan(backBox.width);
  expect(confirmBox.height).toBeLessThanOrEqual(backBox.height + 1);
  const number = page.getByText(/98 765 432/);
  expect((await number.boundingBox())!.height).toBeLessThan(30);
  await confirm.click();
  await expect(page).toHaveURL(/\/app\/orders\/[0-9a-f-]{36}\?booked=1$/);
  await expect(page.getByText(t("book.done.title"))).toBeVisible();
  await expect(page.getByText(t("orderStatusBooked")).first()).toBeVisible();
  // The server's one total for the recipient: 7.500 + 85.500.
  await expect(page.locator("dl > div").filter({ hasText: t("book.pay.recipient") })).toContainText(/93[.,]000/);
  const code = (
    await page
      .getByText(/DRP-[A-Z0-9]+/)
      .first()
      .textContent()
  )?.match(/DRP-[A-Z0-9]+/)?.[0];
  expect(code).toBeTruthy();

  // The typed recipient was not saved: my addresses still hold only my own two (#463), the
  // profile setup's (#562) and the one added above.
  await page.goto("/app/addresses");
  await expect(page.getByRole("listitem")).toHaveCount(2);
  await expect(page.getByText("Sahloul")).toHaveCount(0);

  // My orders lists it.
  await page.goto("/app/orders");
  await page.getByRole("link", { name: new RegExp(code!) }).click();

  // Move it to the day after tomorrow, then cancel it.
  await page.getByRole("button", { name: t("orderChange.reschedule"), exact: true }).click();
  const move = page.getByRole("dialog", { name: t("orderChange.rescheduleTitle") });
  await expect(move.getByText(t("orderChange.slotIsCurrent"), { exact: true })).toBeVisible();
  await move
    .getByRole("group", { name: t("book.day") })
    .getByRole("button")
    .nth(2)
    .click();
  await move.getByRole("radio").first().locator("xpath=ancestor::label[1]").click();
  await move.getByRole("button", { name: t("orderChange.rescheduleConfirm") }).click();
  await expect(page.getByText(t("orderChange.rescheduled"))).toBeVisible();

  await page.getByRole("button", { name: t("orderChange.cancel"), exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: t("orderChange.cancelConfirm") })
    .click();
  await expect(page.getByText(t("orderChange.cancelled"))).toBeVisible();
  await page.reload(); // from the server, not from memory
  await expect(page.getByText(t("orderStatusCancelled")).first()).toBeVisible();
});

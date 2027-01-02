import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { message, signIn } from "./session";
import { enableSetting, hasDatabase, seedBooking } from "./staff";

// Becoming a courier from the customer web app (#588): the form and the application go
// through the real API. The emulators have no Storage bucket, so the document PUT alone is
// intercepted, which still checks what the browser sends: a JPEG under 2 MB, made from a
// photo far larger than that.
test.skip(!hasDatabase, "needs the emulators' throwaway Postgres");
test.describe.configure({ timeout: 180_000 });

const FLAGS_TTL_MS = 60_000;
let enabledAt = 0;

/**
 * Turns booking and the applications on once, then waits until the API's settings cache has seen it.
 * Call it before signIn(): the account gets its name from the profile setup, which is shown only
 * while booking is on (#665).
 */
async function bookingSeen(page: Page): Promise<void> {
  if (!enabledAt) {
    seedBooking();
    enableSetting("courier_applications");
    enabledAt = Date.now();
  }
  await page.waitForTimeout(Math.max(0, enabledAt + FLAGS_TTL_MS + 2_000 - Date.now()));
}

const axeSerious = async (page: Page) =>
  (await new AxeBuilder({ page }).include("main").analyze()).violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);

/** A noisy 3000×2000 PNG (several MB): the page must shrink it to a JPEG under 2 MB. */
async function bigPhoto(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 3000;
    canvas.height = 2000;
    const context = canvas.getContext("2d")!;
    const image = context.createImageData(3000, 2000);
    for (let i = 0; i < image.data.length; i++) image.data[i] = i % 4 === 3 ? 255 : (Math.random() * 256) | 0;
    context.putImageData(image, 0, 0);
    return canvas.toDataURL("image/png");
  });
  return Buffer.from(dataUrl.split(",")[1]!, "base64");
}

test("courier application: apply from the account page, then send a document photo (#588)", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  await bookingSeen(page);
  await signIn(page, lang, { setup: "complete" });

  await page.goto("/app/account");
  await page.getByRole("link", { name: m("account.courierLink") }).click();
  await expect(page.getByRole("heading", { level: 1, name: m("courier.title") })).toBeVisible();
  await expect(page.locator('svg[data-vignette="scooters"][aria-hidden="true"]')).toBeAttached(); // the title's scene (#681)
  expect(await axeSerious(page)).toEqual([]);

  // Nothing chosen: the vehicle is required. The name and phone come from the account.
  await page.getByRole("button", { name: m("courier.apply") }).click();
  await expect(page.getByText(m("courier.vehicleRequired"))).toBeVisible();
  await expect(page.getByLabel(m("courier.name"))).not.toHaveValue("");
  await page.getByLabel(m("courier.vehicles.motorbike")).check();
  await page.getByRole("button", { name: m("courier.apply") }).click();

  await expect(page.getByRole("status").getByText(m("courier.status.submitted"))).toBeVisible();
  await expect(page.getByText(m("courier.waitDocuments"))).toBeVisible();
  const idCard = page.getByRole("listitem", { name: m("courier.document.national_id") });
  await expect(idCard).toContainText(m("courier.documentState.missing"));
  expect(await axeSerious(page)).toEqual([]);

  // The upload: intercepted (no bucket here), checked, answered like the API.
  let sent: { type: string | null; size: number; magic: string } | null = null;
  await page.route(/\/api\/v1\/courier-applications\/me\/documents\/national_id$/, async (route) => {
    const body = route.request().postDataBuffer() ?? Buffer.alloc(0);
    sent = {
      type: route.request().headers()["content-type"] ?? null,
      size: body.length,
      magic: body.subarray(0, 3).toString("hex"),
    };
    await route.fulfill({
      json: {
        id: "00000000-0000-4000-8000-000000000001",
        type: "national_id",
        status: "pending",
        contentType: "image/jpeg",
        sizeBytes: body.length,
        createdAt: new Date().toISOString(),
        replacedAt: null,
        deletedAt: null,
      },
    });
  });
  const photo = await bigPhoto(page);
  expect(photo.length).toBeGreaterThan(2 * 1024 * 1024);
  await idCard.locator('input[type="file"]').setInputFiles({ name: "id.png", mimeType: "image/png", buffer: photo });
  await expect.poll(() => sent).not.toBeNull();
  expect(sent!.type).toBe("image/jpeg");
  expect(sent!.magic).toBe("ffd8ff");
  expect(sent!.size).toBeLessThanOrEqual(2 * 1024 * 1024);
  await expect(idCard.getByRole("alert")).toHaveCount(0);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page wider than the viewport").toBeLessThanOrEqual(0);
});

test("courier application: a refusal shows its reason and allows a new application (#588)", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  await bookingSeen(page);
  await signIn(page, lang, { setup: "complete" });
  await page.route(/\/api\/v1\/courier-applications\/me$/, (route) =>
    route.fulfill({
      json: {
        id: "00000000-0000-4000-8000-000000000002",
        status: "rejected",
        name: "Sami Ben Ali",
        phoneE164: "+21620123456",
        vehicle: "car",
        zoneCode: null,
        rejectionReason: "documents_unreadable",
        createdAt: "2026-12-20T09:00:00Z",
        reviewedAt: "2026-12-21T09:00:00Z",
        documents: [],
      },
    }),
  );
  await page.goto("/app/courier");
  await expect(page.getByText(m("courier.rejectedBecause", { reason: m("courier.reason.documents_unreadable") }))).toBeVisible();
  expect(await axeSerious(page)).toEqual([]);
  await page.getByRole("button", { name: m("courier.applyAgain") }).click();
  await expect(page.getByRole("button", { name: m("courier.apply") })).toBeVisible();
});

test("courier application: settings that fail to load can be retried, errors take the focus, photo buttons show it (#672)", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  // Everything about applications is stubbed here, so this test doesn't wait for the flags cache.
  let down = false;
  await page.route("**/api/v1/config", async (route) => {
    if (down) return route.fulfill({ status: 503, json: { code: "unavailable", message: "x" } });
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), courierApplications: true } });
  });
  let applied = false;
  await page.route(/\/api\/v1\/courier-applications\/me$/, (route) =>
    applied
      ? route.fulfill({
          json: {
            id: "00000000-0000-4000-8000-000000000003",
            status: "submitted",
            name: "Sami Ben Ali",
            phoneE164: "+21620123456",
            vehicle: "car",
            zoneCode: null,
            rejectionReason: null,
            createdAt: "2026-12-20T09:00:00Z",
            reviewedAt: null,
            documents: [],
          },
        })
      : route.fulfill({ status: 404, json: { code: "not_found", message: "x" } }),
  );
  await signIn(page, lang);

  down = true;
  await page.goto("/app/courier");
  const retry = page.getByRole("button", { name: m("retry"), exact: true });
  await expect(retry).toBeVisible();
  await expect(page.getByText(m("courier.closed"))).toHaveCount(0);
  down = false;
  await retry.click();

  // The first wrong field gets the focus and is on screen: the name, then the phone, then the vehicle.
  const name = page.getByLabel(m("courier.name"));
  const phone = page.getByLabel(m("courier.phone"));
  const apply = page.getByRole("button", { name: m("courier.apply") });
  await name.fill("S");
  await phone.fill("123");
  await apply.click();
  await expect(name).toBeFocused();
  await expect(name).toBeInViewport();
  await expect(name).toHaveAccessibleDescription(m("courier.nameInvalid"));
  await name.fill("Sami Ben Ali");
  await apply.click();
  await expect(phone).toBeFocused();
  await phone.fill("20 123 456");
  await apply.click();
  await expect(page.getByRole("radio").first()).toBeFocused();
  await expect(page.getByText(m("courier.vehicleRequired"))).toBeVisible();

  // Reached with the keyboard, a photo button is outlined like every other control.
  applied = true;
  await page.reload();
  const card = page.getByRole("listitem", { name: m("courier.document.national_id") });
  const button = card.locator("label");
  await expect(button).toHaveCSS("outline-style", "none");
  for (let i = 0; i < 30 && !(await card.locator("input").evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press("Tab");
  await expect(card.locator("input")).toBeFocused();
  await expect(button).toHaveCSS("outline-style", "solid");
  await expect(button).toHaveCSS("outline-width", "3px");
});

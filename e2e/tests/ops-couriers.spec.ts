import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { openConsolePage } from "./console";
import { message, signIn, uidOf } from "./session";
import { grantRole, hasDatabase } from "./staff";

// Console courier applications (#176, ADR 0019): the review queue, one application with its
// documents, and the decision. The sign-in and the ops role are real (throwaway Postgres);
// the application endpoints are stubbed, so no courier is created.
test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to grant the ops role");

const APP_ID = "5f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b";
const DOC_ID = { national_id: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d", driving_licence: "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e" };
// A 1×1 PNG: the page shows whatever image the API streams.
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQAY3Y2wAAAAAElFTkSuQmCC",
  "base64",
);

const doc = (type: keyof typeof DOC_ID) => ({
  id: DOC_ID[type],
  type,
  status: "pending",
  contentType: "image/jpeg",
  sizeBytes: 1000,
  createdAt: "2030-01-06T08:00:00Z",
  replacedAt: null,
  deletedAt: null,
});

async function stubApplications(page: Page, documents: ReturnType<typeof doc>[]) {
  const application = {
    id: APP_ID,
    status: "submitted",
    name: "Sami Trabelsi",
    phoneE164: "+21655123456",
    vehicle: "motorbike",
    zoneCode: "e2e-nord",
    rejectionReason: null as string | null,
    createdAt: "2030-01-06T08:00:00Z",
    reviewedAt: null as string | null,
    documents,
    userId: "7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f",
    reviewedBy: null,
    courierId: null,
  };
  const calls = { decisions: [] as { key: string | null; body: unknown }[], images: 0 };
  await page.route(/\/api\/v1\/ops\/courier-applications(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: APP_ID,
            status: application.status,
            nameMasked: "S. T.",
            phoneMasked: "+216 •• ••• 456",
            vehicle: "motorbike",
            zoneCode: "e2e-nord",
            documentTypes: documents.map((d) => d.type),
            createdAt: application.createdAt,
            reviewedAt: null,
          },
        ],
        nextCursor: null,
      },
    }),
  );
  await page.route(/\/api\/v1\/ops\/courier-applications\/[^/]+\/documents\/[^/]+$/, (route) => {
    calls.images++;
    return route.fulfill({ body: PIXEL, contentType: "image/png" });
  });
  await page.route(/\/api\/v1\/ops\/courier-applications\/[^/]+\/decision$/, (route) => {
    const body = route.request().postDataJSON() as { decision: string; reason?: string };
    calls.decisions.push({ key: route.request().headers()["idempotency-key"] ?? null, body });
    Object.assign(application, {
      status: body.decision === "approve" ? "approved" : "rejected",
      rejectionReason: body.reason ?? null,
      reviewedAt: "2030-01-06T09:00:00Z",
    });
    return route.fulfill({ json: application });
  });
  await page.route(/\/api\/v1\/ops\/courier-applications\/[^/?]+$/, (route) => route.fulfill({ json: application }));
  return calls;
}

test("courier applications: the queue, one application with its documents, a rejection with a reason", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.${id}`, values);
  const calls = await stubApplications(page, [doc("national_id")]);
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");

  await page.goto("/ops/orders");
  await openConsolePage(page, lang, "navCouriers");
  await expect(page).toHaveURL(/\/ops\/couriers$/);
  await expect(page.getByRole("heading", { level: 1, name: m("couriers.title") })).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: "S. T." });
  // Isolated (FSI…PDI), so the trailing period stays at the end in Arabic: never ".S. T" (#616).
  await expect(row.getByRole("rowheader")).toContainText("\u2068S. T.\u2069");
  await expect(row).toContainText(m("couriers.documentsMissing", { list: m("couriers.document.driving_licence") }));
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page wider than the viewport").toBeLessThanOrEqual(0);
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // The application: full name, the number to call, the ID card shown, the licence missing.
  await row.getByRole("link", { name: new RegExp(m("couriers.review")) }).click();
  await expect(page).toHaveURL(new RegExp(`/ops/couriers/${APP_ID}$`));
  await expect(page.getByRole("heading", { level: 1, name: "Sami Trabelsi" })).toBeVisible();
  await expect(page.getByRole("link", { name: "\u2066+216 55 123 456\u2069" })).toHaveAttribute("href", "tel:+21655123456");
  await expect(page.getByRole("img", { name: m("couriers.document.national_id") })).toBeVisible();
  expect(calls.images).toBe(1);
  await expect(page.getByText(m("couriers.documentNone"))).toBeVisible();
  // Approving needs both documents: the button is off and says why.
  await expect(page.getByRole("button", { name: m("couriers.approve"), exact: true })).toBeDisabled();
  const axeDetail = await new AxeBuilder({ page }).analyze();
  expect(axeDetail.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // Reject: a reason is required, then one request with an Idempotency-Key.
  await page.getByRole("button", { name: m("couriers.reject"), exact: true }).click();
  const dialog = page.getByRole("dialog", { name: m("couriers.rejectTitle", { name: "Sami Trabelsi" }) });
  await dialog.getByRole("button", { name: m("couriers.rejectConfirm") }).click();
  await expect(dialog.getByLabel(m("couriers.reasonLabel"))).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.locator("#reject-reason-error")).toHaveText(m("couriers.reasonRequired"));
  expect(calls.decisions).toHaveLength(0);
  await dialog.getByLabel(m("couriers.reasonLabel")).selectOption("documents_missing");
  await dialog.getByRole("button", { name: m("couriers.rejectConfirm") }).click();
  await expect(dialog).toHaveCount(0);
  expect(calls.decisions).toEqual([
    { key: expect.stringMatching(/^[0-9a-f-]{36}$/), body: { decision: "reject", reason: "documents_missing" } },
  ]);
  await expect(page.getByText(m("couriers.status.rejected"), { exact: true })).toBeVisible();
  await expect(page.getByText(m("couriers.reason.documents_missing"))).toBeVisible();
  await expect(page.getByRole("button", { name: m("couriers.reject"), exact: true })).toHaveCount(0);
});

test("courier applications: approving a complete application", async ({ page, lang, pageErrors: _ }) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.${id}`, values);
  const calls = await stubApplications(page, [doc("national_id"), doc("driving_licence")]);
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");

  await page.goto(`/ops/couriers/${APP_ID}`);
  await expect(page.getByRole("img", { name: m("couriers.document.national_id") })).toBeVisible();
  await expect(page.getByRole("img", { name: m("couriers.document.driving_licence") })).toBeVisible();
  await page.getByRole("button", { name: m("couriers.approve"), exact: true }).click();
  const dialog = page.getByRole("dialog", { name: m("couriers.approveTitle", { name: "Sami Trabelsi" }) });
  await dialog.getByRole("button", { name: m("couriers.approveConfirm") }).click();
  await expect(dialog).toHaveCount(0);
  expect(calls.decisions.map((d) => d.body)).toEqual([{ decision: "approve" }]);
  await expect(page.getByText(m("couriers.status.approved"), { exact: true })).toBeVisible();
});

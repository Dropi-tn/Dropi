import { Router, type IRouter } from "express";
import { CreateWaitlistSignupBody, CreateWaitlistSignupResponse } from "@workspace/api-zod";
import { db, waitlistSignupsTable } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ApiHttpError, sendApiError } from "../../lib/api-error";
import { buildSellerGuidePdf } from "../../lib/seller-guide-pdf";
import { rateLimit } from "../../middlewares/rate-limit";

const router: IRouter = Router();

const HOUR = 60 * 60 * 1000;
const bodyOf = (body: unknown): Record<string, unknown> =>
  body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};

// Abuse protection (#120): per IP address and per email, shared across instances
// (#119). `req.ip` is the client address (trust proxy, #78).
export const WAITLIST_LIMITS = {
  perIp: { limit: 10, windowMs: HOUR },
  perEmail: { limit: 5, windowMs: 24 * HOUR },
};
const perIp = rateLimit({ name: "waitlist-ip", ...WAITLIST_LIMITS.perIp, key: (req) => req.ip });
const perEmail = rateLimit({
  name: "waitlist-email",
  ...WAITLIST_LIMITS.perEmail,
  key: (req) => {
    const email = bodyOf(req.body).email;
    return typeof email === "string" && email.trim() ? email.trim().toLowerCase() : null;
  },
});

// Time calculator (#122): the report must have exactly the documented shape
// (unknown keys -> 400), and the hours are computed here, never taken from the client.
const CalculatorReport = CreateWaitlistSignupBody.shape.report.unwrap().strict();
type CalculatorReportInput = NonNullable<typeof CreateWaitlistSignupBody._output.report>;

/** Hours a year spent sending parcels today (sender trip + waiting + recipient trip), 1 decimal. */
export function calculatorHours(r: CalculatorReportInput): number {
  const minutes =
    r.parcelsPerYear * (r.senderTripMinutes + r.waitingMinutes + (r.recipientMoves ? (r.recipientTripMinutes ?? 0) : 0));
  return Math.round((minutes / 60) * 10) / 10;
}

// The seller guide is deprecated (#126, step 1 of its E1 removal in epic #7): count
// what still uses it before removing anything. One structured line per use, no
// personal data; in Cloud Logging: jsonPayload.event="deprecated_use" and
// jsonPayload.feature="seller_guide" (group by jsonPayload.via: pdf | signup).
export const DEPRECATED_SELLER_GUIDE = { event: "deprecated_use", feature: "seller_guide" } as const;

const saved = () => CreateWaitlistSignupResponse.parse({ success: true, message: "Signup saved." });

router.post("/waitlist", perIp, perEmail, async (req, res): Promise<void> => {
  const body = bodyOf(req.body);

  // Honeypot: people never see this field. Answer like a success, store nothing.
  if (typeof body.website === "string" && body.website.trim() !== "") {
    req.log.info("waitlist: honeypot filled; not stored");
    res.status(201).json(saved());
    return;
  }
  const parsed = CreateWaitlistSignupBody.safeParse({
    ...body,
    email: typeof body.email === "string" ? body.email.trim().toLowerCase() : body.email,
    firstName: typeof body.firstName === "string" ? body.firstName.trim() : body.firstName,
  });

  if (!parsed.success) {
    sendApiError(req, res, new ApiHttpError(400, "validation_failed", "Please check your signup details."));
    return;
  }

  const signup = parsed.data;
  const firstName = signup.firstName?.trim() || null;
  // Calculator fields are stored only for calculator signups; other forms keep them NULL.
  // The report is checked before the first name, so a calculator body without a report
  // keeps the generic message pinned by the contract tests.
  let calculator: { lang: string | null; sendReport: boolean; report: Record<string, unknown> } | null = null;
  if (signup.tag === "time-calculator") {
    const report = CalculatorReport.safeParse(body.report);
    if (!report.success) {
      sendApiError(req, res, new ApiHttpError(400, "validation_failed", "Please check your signup details."));
      return;
    }
    const { hoursPerYear: _ignored, city, ...answers } = report.data;
    calculator = {
      lang: signup.lang ?? null,
      sendReport: signup.sendReport ?? false,
      report: { ...answers, ...(city?.trim() ? { city: city.trim() } : {}), hoursPerYear: calculatorHours(report.data) },
    };
  }

  if ((signup.tag === "seller-guide" || signup.tag === "time-calculator") && !firstName) {
    sendApiError(req, res, new ApiHttpError(400, "validation_failed", "Please enter your first name."));
    return;
  }

  try {
    await db
      .insert(waitlistSignupsTable)
      .values({
        email: signup.email,
        firstName,
        tag: signup.tag,
        monthlyOrders: signup.monthlyOrders ?? null,
        ...(calculator ?? {}),
      })
      .onConflictDoUpdate({
        target: [waitlistSignupsTable.email, waitlistSignupsTable.tag],
        set: {
          // An anonymous request never replaces a first name already given (#118): anyone
          // can submit any address, so the first name stays the one its owner gave. An empty
          // one can still be filled in.
          firstName: sql`coalesce(${waitlistSignupsTable.firstName}, excluded.first_name)`,
          monthlyOrders: signup.monthlyOrders ?? null,
          ...(calculator ?? {}),
          updatedAt: new Date(),
        },
      });

    if (signup.tag === "seller-guide")
      req.log.info({ ...DEPRECATED_SELLER_GUIDE, via: "signup" }, "deprecated: seller-guide signup");
    res.status(201).json(saved());
  } catch (error) {
    req.log.error({ err: error }, "Failed to save waitlist signup");
    sendApiError(req, res, new ApiHttpError(500, "internal", "Signup could not be saved."));
  }
});

router.get("/seller-guide.pdf", (req, res): void => {
  req.log.info({ ...DEPRECATED_SELLER_GUIDE, via: "pdf" }, "deprecated: seller-guide PDF");
  const pdf = buildSellerGuidePdf();
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", 'attachment; filename="guide-anti-retours.pdf"');
  res.setHeader("Content-Length", pdf.length);
  res.send(pdf);
});

export default router;

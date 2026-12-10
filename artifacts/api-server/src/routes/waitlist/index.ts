import { Router, type IRouter } from "express";
import { CreateWaitlistSignupBody, CreateWaitlistSignupResponse } from "@workspace/api-zod";
import { db, waitlistSignupsTable } from "@workspace/db";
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
    res.status(400).json({ error: "Please check your signup details." });
    return;
  }

  const signup = parsed.data;
  const firstName = signup.firstName?.trim() || null;
  if (signup.tag === "seller-guide" && !firstName) {
    res.status(400).json({ error: "Please enter your first name." });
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
      })
      .onConflictDoUpdate({
        target: [waitlistSignupsTable.email, waitlistSignupsTable.tag],
        set: {
          firstName,
          monthlyOrders: signup.monthlyOrders ?? null,
          updatedAt: new Date(),
        },
      });

    res.status(201).json(saved());
  } catch (error) {
    req.log.error({ err: error }, "Failed to save waitlist signup");
    res.status(500).json({ error: "Signup could not be saved." });
  }
});

router.get("/seller-guide.pdf", (_req, res): void => {
  const pdf = buildSellerGuidePdf();
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="guide-anti-retours.pdf"',
  );
  res.setHeader("Content-Length", pdf.length);
  res.send(pdf);
});

export default router;

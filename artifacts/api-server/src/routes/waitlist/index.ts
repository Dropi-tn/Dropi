import { Router, type IRouter } from "express";
import { CreateWaitlistSignupBody, CreateWaitlistSignupResponse } from "@workspace/api-zod";
import { db, waitlistSignupsTable } from "@workspace/db";
import { buildSellerGuidePdf } from "../../lib/seller-guide-pdf";

const router: IRouter = Router();

router.post("/waitlist", async (req, res): Promise<void> => {
  const body =
    req.body && typeof req.body === "object" && !Array.isArray(req.body)
      ? req.body
      : {};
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
  if ((signup.tag === "seller-guide" || signup.tag === "calculator") && !firstName) {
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
        city: signup.city ?? null,
      })
      .onConflictDoUpdate({
        target: [waitlistSignupsTable.email, waitlistSignupsTable.tag],
        set: {
          firstName,
          monthlyOrders: signup.monthlyOrders ?? null,
          city: signup.city ?? null,
          updatedAt: new Date(),
        },
      });

    res.status(201).json(
      CreateWaitlistSignupResponse.parse({
        success: true,
        message: "Signup saved.",
      }),
    );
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

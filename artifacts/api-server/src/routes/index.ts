import { Router, type IRouter } from "express";
import healthRouter from "./health";
import waitlistRouter from "./waitlist";
import clientErrorsRouter from "./client-errors";
import emailRouter from "./email";
import { createV1Router } from "./v1";
import { createShopApiRouter } from "./shop-api";

const router: IRouter = Router();

router.use(healthRouter);
router.use(waitlistRouter);
// Browser error reports (#197): outside /v1, no App Check (the landing page has none).
router.use(clientErrorsRouter);
// Unsubscribe links of optional emails (#229): outside /v1, no App Check, because mail
// providers send the one-click unsubscribe themselves (RFC 8058). The token is the credential.
router.use(emailRouter);
// Versioned API (ADR 0006): private by default, see routes/v1/index.ts.
router.use("/v1", createV1Router());
// Shop API (ADR 0020, #193): API keys only, no Firebase token, no App Check. Never mixed with /v1.
router.use("/shop-api/v1", createShopApiRouter());

export default router;

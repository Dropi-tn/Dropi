import { Router, type IRouter } from "express";
import healthRouter from "./health";
import waitlistRouter from "./waitlist";
import clientErrorsRouter from "./client-errors";
import { createV1Router } from "./v1";

const router: IRouter = Router();

router.use(healthRouter);
router.use(waitlistRouter);
// Browser error reports (#197): outside /v1, no App Check (the landing page has none).
router.use(clientErrorsRouter);
// Versioned API (ADR 0006): private by default, see routes/v1/index.ts.
router.use("/v1", createV1Router());

export default router;

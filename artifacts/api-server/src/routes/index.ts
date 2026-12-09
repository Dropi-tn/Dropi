import { Router, type IRouter } from "express";
import healthRouter from "./health";
import waitlistRouter from "./waitlist";
import { createV1Router } from "./v1";

const router: IRouter = Router();

router.use(healthRouter);
router.use(waitlistRouter);
// Versioned API (ADR 0006): private by default, see routes/v1/index.ts.
router.use("/v1", createV1Router());

export default router;

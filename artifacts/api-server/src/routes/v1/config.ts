import { Router, type IRouter } from "express";
import { GetConfigResponse } from "@workspace/api-zod";
import { clientConfig, flags } from "../../lib/flags";
import { TERMS_VERSION } from "../../lib/terms";

// GET /api/v1/config (ADR 0012 §6, #75): the client-visible flags only. Public by
// design (the apps need it before sign-in); App Check still applies in production.
// Also carries the current terms of service version the booking flow must send (#150).
const router: IRouter = Router();

router.get("/config", async (_req, res) => {
  res.json(GetConfigResponse.parse({ ...clientConfig(await flags.get()), termsVersion: TERMS_VERSION }));
});

export default router;

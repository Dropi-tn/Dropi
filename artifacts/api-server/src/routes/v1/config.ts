import { Router, type IRouter } from "express";
import { GetConfigResponse } from "@workspace/api-zod";
import { clientConfig, flags } from "../../lib/flags";

// GET /api/v1/config (ADR 0012 §6, #75): the client-visible flags only. Public by
// design (the apps need it before sign-in); App Check still applies in production.
const router: IRouter = Router();

router.get("/config", async (_req, res) => {
  res.json(GetConfigResponse.parse(clientConfig(await flags.get())));
});

export default router;

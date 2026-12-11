import { Router, type IRouter } from "express";
import { HealthCheckResponse, ReadinessCheckResponse } from "@workspace/api-zod";
import { pool } from "@workspace/db";
import { ApiHttpError, sendApiError } from "../lib/api-error";

const router: IRouter = Router();

// Liveness: never touches the database (uptime checks must not keep Neon awake).
router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

// Readiness: proves credentials, network and database all work.
router.get("/readyz", async (req, res): Promise<void> => {
  res.set("Cache-Control", "no-store");
  try {
    await pool.query("select 1");
    res.json(ReadinessCheckResponse.parse({ status: "ok" }));
  } catch (error) {
    req.log.error({ err: error }, "Readiness check failed");
    sendApiError(req, res, new ApiHttpError(503, "unavailable", "Datastore unavailable."));
  }
});

export default router;

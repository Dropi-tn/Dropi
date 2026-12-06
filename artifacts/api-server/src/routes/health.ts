import { Router, type IRouter } from "express";
import { HealthCheckResponse, ReadinessCheckResponse } from "@workspace/api-zod";
import { pool } from "@workspace/db";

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
    res.status(503).json({ error: "Datastore unavailable." });
  }
});

// TEMPORARY (#78): measure how Firebase Hosting / Google Front End build
// X-Forwarded-For, to configure `trust proxy`. Removed by #78.
router.get("/_diagnostics/request-chain", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    socket: req.socket.remoteAddress ?? null,
    xForwardedFor: req.headers["x-forwarded-for"] ?? null,
    forwardedHeaders: Object.keys(req.headers).filter((h) => /forward|client-ip|fastly|via|cdn|real-ip/i.test(h)),
    ip: req.ip,
    ips: req.ips,
  });
});

export default router;

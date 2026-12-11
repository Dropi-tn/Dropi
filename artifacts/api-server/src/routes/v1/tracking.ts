import { Router, type IRouter } from "express";
import { TrackParcelBody, TrackParcelResponse } from "@workspace/api-zod";
import { ApiHttpError } from "../../lib/api-error";
import { trackParcel } from "../../lib/tracking";
import { rateLimit } from "../../middlewares/rate-limit";

// POST /api/v1/tracking (#103): recipients follow a parcel from the SMS link,
// without an account. Mounted in `publicRoutes` (the link is the credential).
// The token is in the body so request logs never hold it; tokens are 128-bit
// random and stored hashed, and lookups are rate-limited per IP.
const router: IRouter = Router();

export const TRACKING_LIMIT = { limit: 30, windowMs: 10 * 60_000 };
const perIp = rateLimit({ name: "tracking-ip", ...TRACKING_LIMIT, key: (req) => req.ip });

router.post("/tracking", perIp, async (req, res) => {
  const parsed = TrackParcelBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    throw new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["token"] });
  }
  res.json(TrackParcelResponse.parse(await trackParcel(parsed.data.token)));
});

export default router;

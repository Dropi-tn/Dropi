import { createHash } from "node:crypto";
import { Router, type IRouter } from "express";
import { TrackParcelBody, TrackParcelResponse } from "@workspace/api-zod";
import { ApiHttpError } from "../../lib/api-error";
import { trackParcel } from "../../lib/tracking";
import { rateLimit } from "../../middlewares/rate-limit";

// POST /api/v1/tracking (#103): recipients follow a parcel from the SMS link,
// without an account. Mounted in `publicRoutes` (the link is the credential).
// The token is in the body so request logs never hold it; tokens are 128-bit
// random and stored hashed, and lookups are rate-limited per IP. The tracking page
// polls: the answer carries an ETag, and a lookup sending it back in If-None-Match
// gets 304 with no body while nothing changed (#161).
const router: IRouter = Router();

export const TRACKING_LIMIT = { limit: 30, windowMs: 10 * 60_000 };
const perIp = rateLimit({ name: "tracking-ip", ...TRACKING_LIMIT, key: (req) => req.ip });

/**
 * If-None-Match with weak comparison (RFC 9110 §13.1.2): `*`, or a comma-separated
 * list of tags, each possibly `W/`-prefixed. True when one names this ETag.
 */
export function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const opaque = (tag: string) => tag.trim().replace(/^W\//, "");
  return header.split(",").some((tag) => tag.trim() === "*" || opaque(tag) === opaque(etag));
}

router.post("/tracking", perIp, async (req, res) => {
  const parsed = TrackParcelBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    throw new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["token"] });
  }
  const parcel = TrackParcelResponse.parse(await trackParcel(parsed.data.token));
  const body = JSON.stringify(parcel);
  const etag = `W/"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;
  res.setHeader("ETag", etag);
  if (matchesIfNoneMatch(req.get("If-None-Match"), etag)) {
    res.status(304).end();
    return;
  }
  res.type("application/json").send(body);
});

export default router;

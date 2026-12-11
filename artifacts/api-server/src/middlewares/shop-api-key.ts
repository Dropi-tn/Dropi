import type { RequestHandler } from "express";
import type { ShopApiScope } from "@workspace/db";
import { ApiHttpError, forbidden, unauthenticated } from "../lib/api-error";
import { logger } from "../lib/logger";
import { consume } from "../lib/rate-limit";
import { authenticateKey, type ShopKeyCaller } from "../lib/shop-api-keys";

// Shop API authentication (#193, ADR 0020). Only for the /api/shop-api/v1 router: it
// accepts `Authorization: Bearer dsk_live_…` and nothing else (no Firebase token, no App
// Check). Every failure is the same 401, so keys can't be probed; failures are counted
// per IP and successful calls per key (shared Postgres counters, #119).

declare global {
  // Express's own typings are a global namespace; augmenting it is the only way.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      shopCaller?: ShopKeyCaller;
    }
  }
}

export const SHOP_API_LIMITS = {
  perKey: { limit: 120, windowMs: 60_000 },
  failuresPerIp: { limit: 20, windowMs: 10 * 60_000 },
};

const BEARER = /^Bearer (\S+)$/;
const invalidKey = () => unauthenticated("Invalid or revoked API key.");

const tooMany = (retryAfterSeconds: number) =>
  new ApiHttpError(429, "rate_limited", "Too many requests. Please try again later.", { retryAfterSeconds });

/** Count against a limit; a counter failure lets the request through (as rateLimit() does). */
async function overLimit(key: string, limit: { limit: number; windowMs: number }, res: Parameters<RequestHandler>[1]) {
  try {
    const result = await consume(key, limit.limit, limit.windowMs);
    if (result.allowed) return null;
    res.setHeader("Retry-After", String(result.retryAfterSeconds));
    return tooMany(result.retryAfterSeconds);
  } catch (err) {
    logger.warn({ err, limit: key.split(":")[0] }, "rate-limit: check failed; request allowed");
    return null;
  }
}

export const requireShopApiKey: RequestHandler = async (req, res, next) => {
  const match = BEARER.exec(req.headers.authorization ?? "");
  const caller = match ? await authenticateKey(match[1]) : null;
  if (!caller) {
    next((await overLimit(`shop-api-fail:${req.ip}`, SHOP_API_LIMITS.failuresPerIp, res)) ?? invalidKey());
    return;
  }
  const limited = await overLimit(`shop-api-key:${caller.keyId}`, SHOP_API_LIMITS.perKey, res);
  if (limited) {
    next(limited);
    return;
  }
  req.shopCaller = caller;
  next();
};

/** The key must carry `scope` (403 otherwise). Use on every shop-API operation that needs one. */
export function requireScope(scope: ShopApiScope): RequestHandler {
  return (req, _res, next) => {
    next(req.shopCaller?.scopes.includes(scope) ? undefined : forbidden("This API key lacks the required scope.", { scope }));
  };
}

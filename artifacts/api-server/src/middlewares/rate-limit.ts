import type { Request, RequestHandler } from "express";
import { ApiHttpError } from "../lib/api-error";
import { logger } from "../lib/logger";
import { consume } from "../lib/rate-limit";

// Express wrapper around consume() (#119). Answers 429 `rate_limited` with
// Retry-After (ADR 0006). Several limits can be stacked on one route.
//
//   router.post("/waitlist",
//     rateLimit({ name: "waitlist-ip", limit: 10, windowMs: HOUR, key: (req) => req.ip }),
//     handler);
//
// `key` returning null skips the limit (e.g. no email in the body). If the
// database can't be reached the request is let through (logged): a limiter must
// not take the endpoint down on its own; the handler fails anyway without a DB.

export type RateLimitOptions = {
  /** Stable name, part of the stored key ("waitlist-ip"). */
  name: string;
  limit: number;
  windowMs: number;
  key: (req: Request) => string | null | undefined;
};

export function rateLimit({ name, limit, windowMs, key }: RateLimitOptions): RequestHandler {
  return async (req, res, next) => {
    const value = key(req);
    if (!value) {
      next();
      return;
    }
    let result;
    try {
      result = await consume(`${name}:${value}`, limit, windowMs);
    } catch (err) {
      logger.warn({ err, limit: name }, "rate-limit: check failed; request allowed");
      next();
      return;
    }
    res.setHeader("RateLimit-Policy", `${limit};w=${Math.round(windowMs / 1000)}`);
    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      next(
        new ApiHttpError(429, "rate_limited", "Too many requests. Please try again later.", {
          retryAfterSeconds: result.retryAfterSeconds,
        }),
      );
      return;
    }
    next();
  };
}

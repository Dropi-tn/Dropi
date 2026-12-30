import { Router, type IRouter, type Request } from "express";
import {
  GetEmailUnsubscribeStatusBody,
  GetEmailUnsubscribeStatusResponse,
  UnsubscribeEmailBody,
  UnsubscribeEmailQueryParams,
  UnsubscribeEmailResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { tokenSha256, UNSUBSCRIBE_TOKEN, unsubscribe, unsubscribeStatus } from "../../lib/email";
import { rateLimit } from "../../middlewares/rate-limit";

// Unsubscribing from optional emails (#229), without signing in: the random token from
// the email is the credential (`lib/email/unsubscribe.ts` says where it is kept).
//
// Outside /v1 on purpose, like /client-errors: mail providers send the one-click unsubscribe
// themselves (RFC 8058, the email's `List-Unsubscribe` header) and can't carry an App Check
// token, while App Check stays complete on /v1. The page `/u/<token>` sends the token in the
// body; a mail provider sends it in `?t=` with the form body `List-Unsubscribe=One-Click`,
// which isn't parsed. The app's logs keep the path only (app.ts); Cloud Run's and Hosting's
// request logs keep the full URL, so a one-click token can appear there (30 days).
// A client that opens the `List-Unsubscribe` URL with GET is redirected to the page.

const router: IRouter = Router();

// Rate limits. `req.ip` is the real client behind Hosting and the direct function URL
// (`trust proxy` in lib/http-config.ts, measured on production in #78). The page's status
// check comes from the person's browser: per IP. The unsubscribe POST also comes from mail
// providers (RFC 8058 one-click), whose few shared servers send it for many recipients, so
// a tight per-IP limit would refuse legitimate unsubscribes during a large send (#510
// review). It is limited per token instead, with a generous per-IP cap as a backstop
// against floods of guessed tokens (each guess is a 256-bit token: guessing is hopeless
// anyway, the cap only bounds the database work).
const WINDOW_MS = 10 * 60_000;
export const UNSUBSCRIBE_LIMIT = { limit: 30, windowMs: WINDOW_MS };
export const UNSUBSCRIBE_TOKEN_LIMIT = { limit: 10, windowMs: WINDOW_MS };
export const UNSUBSCRIBE_IP_BACKSTOP = { limit: 600, windowMs: WINDOW_MS };
const perIp = rateLimit({ name: "email-unsubscribe-ip", ...UNSUBSCRIBE_LIMIT, key: (req) => req.ip });
const perIpBackstop = rateLimit({ name: "email-unsubscribe-post-ip", ...UNSUBSCRIBE_IP_BACKSTOP, key: (req) => req.ip });
const perToken = rateLimit({ name: "email-unsubscribe-token", ...UNSUBSCRIBE_TOKEN_LIMIT, key: unsubscribeLimitKey });

const invalidToken = () => new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["token"] });

/** The token from the JSON body (the page) or from `t` (one-click); never both. */
function tokenOf(req: Request): string {
  const query = UnsubscribeEmailQueryParams.safeParse(req.query);
  const fromQuery = query.success ? query.data.t : undefined;
  const isJson = req.is("application/json") === "application/json";
  if (isJson) {
    const body = UnsubscribeEmailBody.safeParse(req.body ?? {});
    if (!body.success || !body.data || fromQuery !== undefined) throw invalidToken();
    return body.data.token;
  }
  if (!query.success || fromQuery === undefined || fromQuery === "") throw invalidToken();
  return fromQuery;
}

/**
 * Rate-limit key of an unsubscribe POST: the SHA-256 of its token (body or `t`), as stored,
 * never the token itself. Null (no per-token limit) when there is no well-formed token: the
 * handler then answers 400 or 404 without a database lookup.
 */
export function unsubscribeLimitKey(req: Request): string | null {
  let token: string;
  try {
    token = tokenOf(req);
  } catch {
    return null;
  }
  return UNSUBSCRIBE_TOKEN.test(token) ? tokenSha256(token) : null;
}

router.use("/email/unsubscribe", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

// GET of the one-click URL (a client without RFC 8058): 303 to the page, which asks first.
// A malformed token goes to the page without it, which says the link is not valid.
router.get("/email/unsubscribe", (req, res) => {
  const query = UnsubscribeEmailQueryParams.safeParse(req.query);
  const token = query.success ? query.data.t : undefined;
  res.redirect(303, token && UNSUBSCRIBE_TOKEN.test(token) ? `/u/${token}` : "/u/");
});

router.post("/email/unsubscribe/status", perIp, async (req, res) => {
  const parsed = GetEmailUnsubscribeStatusBody.safeParse(req.body ?? {});
  if (!parsed.success) throw invalidToken();
  const status = await unsubscribeStatus(parsed.data.token);
  if (!status) throw notFound("This link is not valid.");
  res.json(GetEmailUnsubscribeStatusResponse.parse({ status }));
});

router.post("/email/unsubscribe", perIpBackstop, perToken, async (req, res) => {
  const status = await unsubscribe(tokenOf(req));
  if (!status) throw notFound("This link is not valid.");
  res.json(UnsubscribeEmailResponse.parse({ status }));
});

export default router;

import { Router, type IRouter, type Request } from "express";
import {
  GetEmailUnsubscribeStatusBody,
  GetEmailUnsubscribeStatusResponse,
  UnsubscribeEmailBody,
  UnsubscribeEmailQueryParams,
  UnsubscribeEmailResponse,
} from "@workspace/api-zod";
import { ApiHttpError, notFound } from "../../lib/api-error";
import { unsubscribe, unsubscribeStatus } from "../../lib/email";
import { rateLimit } from "../../middlewares/rate-limit";

// Unsubscribing from optional emails (#229), without signing in: the random token from
// the email is the credential (stored only as a SHA-256, `lib/email/unsubscribe.ts`).
//
// Outside /v1 on purpose, like /client-errors: mail providers send the one-click unsubscribe
// themselves (RFC 8058, the email's `List-Unsubscribe` header) and can't carry an App Check
// token, while App Check stays complete on /v1. The page `/u/<token>` sends the token in the
// body; a mail provider sends it in `?t=` with the form body `List-Unsubscribe=One-Click`,
// which isn't parsed. Request logs keep the path only (app.ts), so neither logs the token.

const router: IRouter = Router();

export const UNSUBSCRIBE_LIMIT = { limit: 30, windowMs: 10 * 60_000 };
const perIp = rateLimit({ name: "email-unsubscribe-ip", ...UNSUBSCRIBE_LIMIT, key: (req) => req.ip });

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

router.use("/email/unsubscribe", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

router.post("/email/unsubscribe/status", perIp, async (req, res) => {
  const parsed = GetEmailUnsubscribeStatusBody.safeParse(req.body ?? {});
  if (!parsed.success) throw invalidToken();
  const status = await unsubscribeStatus(parsed.data.token);
  if (!status) throw notFound("This link is not valid.");
  res.json(GetEmailUnsubscribeStatusResponse.parse({ status }));
});

router.post("/email/unsubscribe", perIp, async (req, res) => {
  const status = await unsubscribe(tokenOf(req));
  if (!status) throw notFound("This link is not valid.");
  res.json(UnsubscribeEmailResponse.parse({ status }));
});

export default router;

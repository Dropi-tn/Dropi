import { Router, type IRouter } from "express";
import { ReportClientErrorBody } from "@workspace/api-zod";
import { ApiHttpError, sendApiError } from "../../lib/api-error";
import { rateLimit } from "../../middlewares/rate-limit";

// Browser error reports (#197). Outside /v1 on purpose: the landing page has no App
// Check, and App Check stays complete on /v1 (decision of 2026-12-11 in #197). Log-only:
// one ERROR line per report, which the log-based alert (#61) picks up. Nothing stored.

const router: IRouter = Router();

export const CLIENT_ERROR_LIMIT = { limit: 30, windowMs: 60 * 60 * 1000 };
const perIp = rateLimit({ name: "client-errors-ip", ...CLIENT_ERROR_LIMIT, key: (req) => req.ip });

const Report = ReportClientErrorBody.strict();

/**
 * Error text without personal data: emails, runs of 6+ digits (phones, codes, amounts
 * with ids) and long token-like strings are replaced. Error messages can quote values
 * ("invalid email a@b.tn"), so this runs on every report.
 */
export function scrubMessage(message: string): string {
  return message
    .replace(/[^\s@"'<>()]+@[^\s@"'<>()]+\.[a-z]{2,}/gi, "[email]")
    .replace(/[A-Za-z0-9_-]{24,}/g, "[token]")
    .replace(/\+?\d[\d\s.-]{4,}\d/g, (m) => (m.replace(/\D/g, "").length >= 6 ? "[number]" : m))
    .slice(0, 500);
}

/**
 * Only errors thrown by our own bundles are worth an alert: a source that isn't a path on
 * this site (browser extensions, other origins) or the opaque cross-origin "Script error."
 * are dropped.
 */
export function isOwnError(report: { message: string; source?: string }): boolean {
  if (/^script error\.?$/i.test(report.message.trim())) return false;
  if (report.source === undefined || report.source === "") return true; // unhandled rejections often have none
  return /^\/(?!\/)[\w./~-]*$/.test(report.source);
}

/** Coarse browser family from the User-Agent; the header itself is never logged. */
export function browserFamily(ua: string | undefined): string {
  const s = ua ?? "";
  const mobile = /Mobile|Android|iPhone|iPad/.test(s) ? "/mobile" : "";
  if (/Edg\//.test(s)) return `edge${mobile}`;
  if (/Firefox\//.test(s)) return `firefox${mobile}`;
  if (/Chrome\//.test(s)) return `chrome${mobile}`;
  if (/Safari\//.test(s)) return `safari${mobile}`;
  return `other${mobile}`;
}

router.post("/client-errors", perIp, (req, res): void => {
  const parsed = Report.safeParse(req.body);
  if (!parsed.success) {
    sendApiError(req, res, new ApiHttpError(400, "validation_failed", "Invalid error report."));
    return;
  }
  const report = parsed.data;
  if (isOwnError(report)) {
    req.log.error(
      {
        event: "client_error",
        surface: report.surface,
        kind: report.kind,
        source: report.source ?? null,
        line: report.line ?? null,
        column: report.column ?? null,
        lang: report.lang ?? null,
        browser: browserFamily(req.headers["user-agent"]),
      },
      `client error (${report.surface}): ${scrubMessage(report.message)}`,
    );
  }
  res.status(204).end();
});

export default router;

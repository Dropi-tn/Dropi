import type { ErrorRequestHandler, Request, RequestHandler } from "express";
import { ApiHttpError, sendApiError } from "../lib/api-error";

// /api/v1 errors always carry a `code` (ADR 0006); legacy routes keep their exact bodies.
const isV1 = (req: Request) => req.originalUrl.startsWith("/api/v1/") || req.originalUrl === "/api/v1";

// JSON responses for requests that never reach a route handler, so API clients
// always get JSON (never Express' default HTML pages or stack traces).

/** Unknown path under /api → 404 JSON. Mount after the API router. */
export const apiNotFound: RequestHandler = (_req, res) => {
  res.status(404).json({ error: "Not found." });
};

/** Last-resort error handler. Mount after every router and middleware. */
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof ApiHttpError) {
    sendApiError(req, res, err);
    return;
  }

  // body-parser (express.json) sets `type` on the errors it throws.
  const type = typeof err === "object" && err !== null ? (err as { type?: unknown }).type : undefined;
  if (type === "entity.parse.failed") {
    res
      .status(400)
      .json(
        isV1(req)
          ? { error: "Invalid JSON body.", code: "invalid_json", requestId: String(req.id) }
          : { error: "Invalid JSON body." },
      );
    return;
  }
  if (type === "entity.too.large") {
    res
      .status(413)
      .json(
        isV1(req)
          ? { error: "Request body too large.", code: "payload_too_large", requestId: String(req.id) }
          : { error: "Request body too large." },
      );
    return;
  }

  // Unexpected: log with the stack, answer without it.
  req.log.error({ err }, "Unhandled error");
  res
    .status(500)
    .json({ error: "Internal server error.", ...(isV1(req) ? { code: "internal" } : {}), requestId: String(req.id) });
};

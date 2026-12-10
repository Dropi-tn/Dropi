import type { ErrorRequestHandler, RequestHandler } from "express";
import { ApiHttpError, sendApiError } from "../lib/api-error";

// Every error body is an ApiError `{ error, code, requestId }` (ADR 0006, #77). Legacy
// routes keep their exact `error` strings; `code` and `requestId` were added to them
// additively (clients translate with `code`, support finds the logs with `requestId`).

// JSON responses for requests that never reach a route handler, so API clients
// always get JSON (never Express' default HTML pages or stack traces).

/** Unknown path under /api → 404 JSON. Mount after the API router. */
export const apiNotFound: RequestHandler = (req, res) => {
  sendApiError(req, res, new ApiHttpError(404, "not_found", "Not found."));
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
    sendApiError(req, res, new ApiHttpError(400, "invalid_json", "Invalid JSON body."));
    return;
  }
  if (type === "entity.too.large") {
    sendApiError(req, res, new ApiHttpError(413, "payload_too_large", "Request body too large."));
    return;
  }

  // Unexpected: log with the stack, answer without it.
  req.log.error({ err }, "Unhandled error");
  sendApiError(req, res, new ApiHttpError(500, "internal", "Internal server error."));
};

import type { ErrorRequestHandler, RequestHandler } from "express";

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

  // body-parser (express.json) sets `type` on the errors it throws.
  const type = typeof err === "object" && err !== null ? (err as { type?: unknown }).type : undefined;
  if (type === "entity.parse.failed") {
    res.status(400).json({ error: "Invalid JSON body." });
    return;
  }
  if (type === "entity.too.large") {
    res.status(413).json({ error: "Request body too large." });
    return;
  }

  // Unexpected: log with the stack, answer without it.
  req.log.error({ err }, "Unhandled error");
  res.status(500).json({ error: "Internal server error.", requestId: String(req.id) });
};

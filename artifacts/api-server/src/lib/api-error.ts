import type { Request, Response } from "express";
import type { ErrorCode } from "@workspace/api-zod";

/**
 * An error with an HTTP status and a stable `ErrorCode` (ADR 0006). Throw it (or
 * pass it to `next`) from `/api/v1` handlers and middleware; the error handler
 * turns it into an `ApiError` body `{ error, code, details?, requestId }`.
 *
 * `message` is user-safe English; never put personal data, SQL or stack traces in
 * `message` or `details`.
 */
export class ApiHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiHttpError";
  }
}

export const unauthenticated = (message = "Sign in required.", details?: Record<string, unknown>) =>
  new ApiHttpError(401, "unauthenticated", message, details);

export const forbidden = (message = "You are not allowed to do this.", details?: Record<string, unknown>) =>
  new ApiHttpError(403, "forbidden", message, details);

/** 404 for missing objects **and** objects owned by someone else (no existence leak). */
export const notFound = (message = "Not found.") => new ApiHttpError(404, "not_found", message);

export function sendApiError(req: Request, res: Response, err: ApiHttpError): void {
  res.status(err.status).json({
    error: err.message,
    code: err.code,
    ...(err.details ? { details: err.details } : {}),
    requestId: String(req.id),
  });
}

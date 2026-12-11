import { reportClientError, type ClientErrorReport } from "@workspace/api-client-react";

// Uncaught errors in /app and /ops go to POST /api/client-errors (#197) through the
// generated client. Only the error text, script path, line/column, surface and UI
// language are sent: never form values or URLs with query strings. The server scrubs
// the message again and drops errors that aren't from our own scripts.

const MAX_REPORTS = 5; // per page load

type Surface = Exclude<ClientErrorReport["surface"], "landing">;
type Send = (report: ClientErrorReport) => Promise<unknown>;

type ErrorFields = Pick<ErrorEvent, "message" | "filename" | "lineno" | "colno">;

/** The report for an `error` event (an ErrorEvent: resource load failures are not reported). */
export function reportFromError(event: ErrorFields, surface: Surface, origin: string, lang: string): ClientErrorReport {
  return build("error", event.message, surface, lang, sourcePath(event.filename, origin), event.lineno, event.colno);
}

/** The report for an `unhandledrejection` event. */
export function reportFromRejection(reason: unknown, surface: Surface, lang: string): ClientErrorReport {
  const message =
    reason instanceof Error ? `${reason.name}: ${reason.message}` : typeof reason === "string" ? reason : "Unhandled rejection";
  return build("unhandledrejection", message, surface, lang);
}

function sourcePath(filename: string | undefined, origin: string): string | undefined {
  if (!filename) return undefined;
  try {
    const url = new URL(filename, origin);
    return url.origin === origin ? url.pathname : filename.slice(0, 300);
  } catch {
    return undefined;
  }
}

function build(
  kind: ClientErrorReport["kind"],
  message: string,
  surface: Surface,
  lang: string,
  source?: string,
  line?: number,
  column?: number,
): ClientErrorReport {
  return {
    kind,
    message: (message || "Unknown error").slice(0, 500),
    surface,
    ...(source ? { source } : {}),
    ...(line !== undefined && Number.isInteger(line) && line >= 0 ? { line } : {}),
    ...(column !== undefined && Number.isInteger(column) && column >= 0 ? { column } : {}),
    ...(lang === "fr" || lang === "ar" || lang === "en" ? { lang } : {}),
  };
}

/** Install once per entry, before rendering. */
export function installErrorReporter(surface: Surface, send: Send = (r) => reportClientError(r, { keepalive: true })): void {
  let sent = 0;
  const seen = new Set<string>();
  const submit = (report: ClientErrorReport) => {
    if (sent >= MAX_REPORTS) return;
    const key = `${report.kind}|${report.message}|${report.source}|${report.line}`;
    if (seen.has(key)) return;
    seen.add(key);
    sent += 1;
    send(report).catch(() => undefined); // reporting must never throw
  };
  window.addEventListener("error", (event) => {
    // A failed <img>/<script> load fires a plain Event, not a JS error.
    if (event instanceof ErrorEvent) submit(reportFromError(event, surface, location.origin, document.documentElement.lang));
  });
  window.addEventListener("unhandledrejection", (event) =>
    submit(reportFromRejection(event.reason, surface, document.documentElement.lang)),
  );
}

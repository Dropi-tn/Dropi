// Uncaught errors on the landing page go to POST /api/client-errors (#197), so a
// crash that loses sign-ups raises an alert (#36, #61). Imported first by landing.ts.
// Sends only the error text, the script path, line/column and the page language: never
// form values, URLs with query strings or anything typed by the visitor. The server
// scrubs the message again and drops errors that aren't from our own scripts.
// Plain fetch like the waitlist form: the landing page loads no framework or API client.

const MAX_REPORTS = 5; // per page load
let sent = 0;
const seen = new Set<string>();

/** The script path on this site, or the raw value (the server drops other origins). */
function sourcePath(filename: string | undefined): string | undefined {
  if (!filename) return undefined;
  try {
    const url = new URL(filename, location.href);
    return url.origin === location.origin ? url.pathname : filename.slice(0, 300);
  } catch {
    return undefined;
  }
}

function report(kind: "error" | "unhandledrejection", message: string, source?: string, line?: number, column?: number) {
  const text = (message || "Unknown error").slice(0, 500);
  const key = `${kind}|${text}|${source}|${line}`;
  if (sent >= MAX_REPORTS || seen.has(key)) return;
  seen.add(key);
  sent += 1;
  const lang = document.documentElement.lang;
  const body = {
    kind,
    message: text,
    ...(source ? { source } : {}),
    ...(Number.isInteger(line) && line! >= 0 ? { line } : {}),
    ...(Number.isInteger(column) && column! >= 0 ? { column } : {}),
    surface: "landing",
    ...(lang === "fr" || lang === "ar" || lang === "en" ? { lang } : {}),
  };
  // keepalive: the report survives a navigation away from the broken page.
  fetch("/api/client-errors", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => undefined); // reporting must never throw
}

window.addEventListener("error", (event) => {
  if (!(event instanceof ErrorEvent)) return; // a failed <img>/<script> load, not a JS error
  report("error", event.message, sourcePath(event.filename), event.lineno, event.colno);
});

window.addEventListener("unhandledrejection", (event) => {
  const reason: unknown = event.reason;
  const message =
    reason instanceof Error ? `${reason.name}: ${reason.message}` : typeof reason === "string" ? reason : "Unhandled rejection";
  report("unhandledrejection", message);
});

// The page to come back to after sign-in (#633): `/app/sign-in?next=/app/orders/…`, or a page of
// the ops console. The value comes from the URL, so anyone can write it: only Dropi's own signed-in
// pages are accepted, never another site (open redirect) and never the sign-in pages (a loop).

const SIGN_IN_PAGES = /^\/app\/(sign-in|verify-phone)(\/|$)/;

/** The current page, query included, as a `next` value. */
export const currentPage = () => window.location.pathname + window.location.search;

/** `path?next=…`; just `path` without a page to come back to. */
export const withNext = (path: string, next: string | null) => (next ? `${path}?next=${encodeURIComponent(next)}` : path);

/** The page to come back to, from a query string; null when absent or not one of ours. */
export function readNext(search: string, origin: string = window.location.origin): string | null {
  const next = new URLSearchParams(search).get("next");
  if (!next) return null;
  let url: URL;
  try {
    url = new URL(next, origin); // also resolves `..`, `//host` and `\`, so the checks see the real target
  } catch {
    return null;
  }
  if (url.origin !== origin || !/^\/(app|ops)(\/|$)/.test(url.pathname) || SIGN_IN_PAGES.test(url.pathname)) return null;
  return url.pathname + url.search;
}

/**
 * Pages that need the profile (name, pickup address): an account without a name goes through the
 * setup on the home first (#562) instead of coming back to them.
 */
export const needsProfile = (next: string) => /^\/app\/(book|orders|addresses)(\/|\?|$)/.test(next);

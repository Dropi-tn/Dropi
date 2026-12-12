# ADR 0023: The tracking page is a framework-free entry of `artifacts/web`

Status: Accepted (2026-12-12, @Bouchiba43, on #416)
Date: 2026-12-12
Issue: #162

## Context
ADR 0013 made the recipient tracking page (`/t/:token`) one of the HTML entries of the React app in `artifacts/web`, without the Firebase SDK. Issue #162 asks for a **separate light entry: at most 50 KB of gzipped JavaScript**, and a Lighthouse mobile score of at least 90. The page is opened from an SMS on any phone, often on a slow connection, by someone who has never used Dropi.

Measured on `main` (Vite production build, `gzip -9`, 2026-12-12):

| Tracking entry contents | JS gzip |
|---|---|
| React + React DOM only (one button) | **69 KB** |
| React + the generated client (`trackParcel` from `@workspace/api-client-react`) | **81 KB**: the client's entry also imports React Query |

So a React tracking page cannot meet the budget, however small its own code is. The budget and ADR 0013 conflict.

## Decision
1. **The tracking page is a framework-free TypeScript entry** (`artifacts/web/t/index.html` + `src/tracking/`), written like the landing page's `src/landing.ts`: plain DOM, no React, no router, no React Query. It is still an entry of the same Vite app, with the same Tailwind theme (`@workspace/ui/theme.css`), build, Hosting assembly and CSP as ADR 0013 says.
2. **The API is still called only through the generated code (ADR 0004):** `lib/api-client-react` gets a second, React-free export, `@workspace/api-client-react/fetch`, which exposes `customFetch` and the URL helpers. The page uses the generated `TrackedParcel` and `TrackingLookupInput` types. Nothing is hand-written beyond one `customFetch` call.
3. **Strings come from the same catalogs** (`lib/i18n/catalogs`, keys `track.*`) through `@lingui/core` without its React bindings. Only the visitor's language is loaded.
4. **Budget enforced in CI:** the build fails if the tracking entry's JS (all the chunks it loads) goes over 50 KB gzip. Expected size is about 15 KB.
5. **App Check, but no Firebase Auth, on `/t`.** `/v1` refuses requests without an App Check token in production (#130), public routes included. So `/t` loads only `firebase/app` + `firebase/app-check` (reCAPTCHA Enterprise), on demand and only when the site key is built in; Firebase Auth is never loaded. Measured: about 37 KB gzip in all with App Check, under the budget. (Clarified at acceptance: exempting `/v1/tracking` from App Check would weaken the scraping protection of #130.)
6. Everything else in ADR 0013 stays: React for `/app` and `/ops`, one package.

## Alternatives considered
- **React, with the budget raised to about 90 KB:** one way of writing UI everywhere, and a Lighthouse score of 90 is probably still reachable. But it is close to twice the issue's budget, on the one page meant for slow phones and first-time users. Not recommended.
- **Preact or another small framework:** a competing UI library, which `.claude/rules/architecture.md` forbids.
- **Server-rendered HTML from the API function:** no JS at all, but rendering moves into the API and the page gets the API's cold starts. Rejected.

## Consequences
- Two ways of writing UI in `artifacts/web`: React for the signed-in apps, plain DOM for `/t`. The page is small (one view, polling), so the cost is low; the landing page already works this way.
- `lib/api-client-react` exposes a subpath without React; its package `exports` changes, while the generated files don't.
- A size check is added to the build (or to the Lighthouse CI step of #45).

## References
#162, #161, ADR 0004, ADR 0013, #45.

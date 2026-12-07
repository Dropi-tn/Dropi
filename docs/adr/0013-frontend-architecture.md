# ADR 0013: Frontend architecture: static landing, one multi-entry Vite React app, Hosting layout

Status: Proposed
Date: 2026-12-07
Issue: #82 (epic #4; scaffold #131; i18n #134; design tokens #132; courier platform #86)

## Context
Phase 2 needs a customer app (sign-in, addresses, booking, orders), a recipient tracking page and an ops console. Phase 3 adds a courier app. Today:
- The deployed landing page is a **static** `artifacts/dropi/index.html` with inline CSS and script. Vite only copies and optimises it ([frontend](../architecture/frontend.md)). #124 moves its script into a Vite module without changing what users see.
- `artifacts/dropi/src` holds an **unused** React 19 + Tailwind 4 + wouter + shadcn/ui scaffold from the project template. `artifacts/mockup-sandbox` has a second copy of the same UI kit and is never deployed.
- `lib/api-client-react` provides Orval-generated React Query hooks and `setAuthTokenGetter` (ADR 0004). `lib/api-zod` provides the request schemas.
- One Firebase Hosting site (`artifacts/dropi/dist/public`). `/api/**` is rewritten to the `api` function, everything else to `/index.html` (ADR 0001).
- Auth uses the Firebase ID token as a bearer token, with no cookies (ADR 0007).
- Users are on low-end Android phones on mobile data. Every surface ships in French, Tunisian Arabic (RTL) and English (#17).
- The React version is pinned to `19.1.0` "because expo requires it", but no Expo app exists (#86).

## Decision

### 1. Packages
| Package | What | Notes |
|---|---|---|
| `artifacts/dropi` | **Landing page, static** | Stays plain HTML, CSS and a JS module (#124). **No React.** The unused `src/` React scaffold is deleted in #131, and its dependencies are removed from this package. |
| `artifacts/web` (new, #131) | **One Vite + React app with several HTML entries** | `app/index.html` (customer, `/app/*`), `t/index.html` (tracking, `/t/:token`), `ops/index.html` (ops console, `/ops/*`), and later `courier/index.html` (`/courier/*`, if #86 picks the PWA). Each entry is its own bundle, so a recipient opening `/t/…` never downloads the customer or ops code. Shared code lives in `src/shared/`. |
| `lib/ui` (new, #132) | Design tokens (Tailwind 4 `@theme`) and the shadcn/ui components the apps actually use | The single home of the UI kit. `mockup-sandbox` may import it later, and no third copy is made. |
| `lib/i18n` (new, #134) | Message catalogs (fr, ar-TN, en) and formatting helpers | Plain ICU JSON catalogs, so the static landing page can reuse messages without React. |

### 2. Hosting layout
- **Main site** (`dropi-tn.web.app`): `/` landing, `/app/**` → `/app/index.html`, `/t/**` → `/t/index.html`, later `/courier/**` → `/courier/index.html`, `/api/**` → function. The catch-all `**` → `/index.html` stays last.
- **Ops console on a separate Hosting site** (for example `dropi-tn-ops.web.app`, using Firebase Hosting targets) with its own `/api/**` rewrite to the same function. Firebase Auth keeps sessions per origin, so a separate origin keeps staff sessions isolated from any XSS in customer-facing pages. It also allows a stricter CSP and `X-Robots-Tag: noindex` for ops only, and makes the console easy to restrict later. Its authorized domain is added in #128. Both sites are built from `artifacts/web`.
- **Build output:** each package builds into its own `dist`. A small root script (`scripts/assemble-hosting.mjs`, #131) copies the landing output and the `app`, `t` (and later `courier`) entries of `artifacts/web` into one directory per Hosting site. `firebase.json` points `public` at those directories. CI and deploy run the same assembly.
- Hashed assets are cached long-term (`immutable`); each entry's `index.html` is `no-cache`, like the landing page today.

### 3. Libraries inside `artifacts/web`
These are the only libraries for these concerns; adding another needs an ADR.
- **Routing:** `wouter` (already in the scaffold, about 2 KB).
- **Server data:** only the generated `@workspace/api-client-react` hooks, with one `QueryClient` per entry (defaults set in #131). No hand-written `fetch` and no other state library. Local UI state uses React state and context.
- **Forms:** `react-hook-form` with `@hookform/resolvers/zod`, using schemas imported from `@workspace/api-zod`. Payload schemas are never written by hand.
- **Auth:** the Firebase Web SDK (modular `firebase/auth`, plus App Check from #130), loaded only by entries that sign in (`app`, `ops`, `courier`), never by `t` or the landing page. `setAuthTokenGetter` supplies the ID token (ADR 0007).
- **i18n:** **Lingui** (`@lingui/core`, `@lingui/react`) with ICU messages **compiled at build time**, so no ICU parser ships to the phone, and one lazily loaded catalog per language. Messages use explicit ids, so the same catalogs serve the landing page. `dir="rtl"` for `ar-TN`; logical CSS properties only (#134 adds the lint rule). Fallback if the team rejects Lingui: `react-intl` (same ICU format, larger runtime).
- **Styling:** Tailwind 4 with tokens from `lib/ui`.

### 4. Budgets and tests
- Initial JavaScript, gzip: `t` ≤ 90 KB; `app` and `ops` ≤ 200 KB. The landing page is unchanged (no framework). CI reports bundle sizes from #131 and fails over budget once #71 lands.
- Playwright end-to-end tests run against the Hosting emulator (#71), in FR, AR-RTL and EN for user flows.

### 5. React version
The exact `19.1.0` pin exists only for Expo. It is **kept until #86 is decided**. If #86 chooses the PWA, the catalog moves to `^19` (minor and patch updates through Dependabot). If Expo is chosen, the pin stays and the Expo app joins the workspace as `artifacts/courier`.

## Alternatives considered
- **React on the landing page.** It adds about 45 KB or more of JavaScript to the first page every lead sees on mobile data, for a page that works without it. Rejected (architecture rules already forbid it).
- **Separate packages per surface** (`artifacts/customer`, `artifacts/tracking`, `artifacts/ops`). This means duplicated Vite, Tailwind and auth setup and three lockstep upgrades. Multi-entry builds give the same bundle isolation with one package. Rejected.
- **One SPA with lazy routes for every surface.** The tracking page would still load the shared router shell and auth SDK, and it is the most performance-sensitive page. Rejected in favour of separate entries.
- **Ops console on the main site at `/ops`.** It is simpler (one site, no targets), but it shares an origin and token storage with customer pages. This is the main **open point for reviewers**; it is acceptable for the pilot if the team prefers it, provided CSP is strict.
- **Next.js / Remix / SSR.** Needs a server runtime beside the API function and contradicts the static Hosting plus single-API-function model (ADR 0001). Rejected.
- **React Router** instead of wouter. It is larger, and its features (loaders, actions) overlap with React Query. Rejected.
- **i18next with an ICU plugin, or react-intl.** They parse ICU at runtime and have bigger runtimes. react-intl is the fallback (section 3).

## Consequences
- #131 creates `artifacts/web`, deletes `artifacts/dropi/src`, adds the assembly script and Hosting rewrites, and adds the root `tsconfig.json` reference.
- #132 creates `lib/ui` from the existing shadcn copies. #134 creates `lib/i18n` with Lingui.
- The deploy workflow deploys two Hosting sites (main and ops). `infra/bootstrap.sh` (or the Firebase console) creates the ops site, and #128 adds it as an authorized domain.
- New libraries: Lingui (i18n), and `firebase` (web SDK) in `artifacts/web` only.
- The React pin is decided together with #86.

## Affected components
`artifacts/dropi` (remove `src/`), new `artifacts/web`, `lib/ui`, `lib/i18n`, `firebase.json` (rewrites, headers, Hosting targets), `scripts/` (assembly), `.github/workflows/ci.yml` and `_deploy.yml`, `pnpm-workspace.yaml` (catalog), root `tsconfig.json`, [frontend](../architecture/frontend.md), [infrastructure](../architecture/infrastructure.md).

## References
#4, #17, #71, #82, #86, #124, #128, #130, #131, #132, #133, #134, #151, #152, #159, #162, #173; ADR 0001, 0004, 0005, 0007.

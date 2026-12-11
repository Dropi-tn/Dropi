# Frontend

## Landing page (implemented) — `artifacts/dropi`
- The deployed page is `artifacts/dropi/index.html` with inline CSS. Its script is a framework-free Vite module (#124): `src/landing.ts` (language switch, waitlist form) and `src/copy.ts` (the `copy` dictionary in French, Tunisian Arabic and English). `setLanguage()` switches `lang` and `dir` (right-to-left for Arabic). The hashed bundle is served from `/assets/` (immutable). No inline script may come back: `infra/validate-firebase-config.mjs` fails on one.
- `artifacts/dropi/terms.html` is a second, script-free page: the terms of service at `/terms` (FR, AR in MSA, EN; source text [docs/legal/terms.md](../legal/terms.md), #150), styled by `src/terms.css` from `/assets/`. `infra/validate-firebase-config.mjs` fails if it is missing or gets a script or inline style.
- Vite (`vite.config.ts`) only copies/optimises it into `dist/public`. `scripts/assemble-hosting.mjs` (end of `pnpm run build`) merges it with the `artifacts/web` output into `dist/hosting`, which Firebase Hosting serves.
- The page posts the waitlist form to `/api/waitlist` with `fetch`. The calculator dialog exists in the markup but isn't wired yet (#125, #196).
- The Playwright suite `e2e/tests/landing.spec.ts` (CI, fr/ar/en and a phone, #71) fails on any uncaught JS error or Content-Security-Policy violation (#79; enforced since #359) and requires the waitlist form to POST. The CSP allows the inline script and style by hash: after editing them, update the hash in `firebase.json` (see [infrastructure.md](infrastructure.md#security-headers-firebasejson-source-)).

## Customer app (implemented: shell #131) — `artifacts/web`
One Vite + React package with one HTML entry per surface ([ADR 0013](../adr/0013-frontend-architecture.md)): `app/index.html` (customer app, `/app/*`, Hosting rewrite `/app{,/**}` → `/app/index.html`, `no-cache`) and `ops/index.html` (ops console, `/ops/*`, see below). Hashed bundles go to `/web-assets/` (`immutable`). The `t` entry is added the same way.
```
artifacts/web/
  app/index.html          entry (noindex)
  src/app/                App.tsx (QueryClient, wouter base /app, shell), messages.ts (fr/ar/en), pages/
  src/shared/firebase.ts  Firebase Web SDK, lazily: config from Hosting's /__/firebase/init.json; on localhost
                          the Auth emulator of demo-dropi; App Check (reCAPTCHA Enterprise) when VITE_APP_CHECK_SITE_KEY is set
  src/shared/api.ts       configureApi(): ID token + App Check token into every generated hook; apiReason(); QueryClient defaults
  src/shared/auth.tsx     AuthProvider/useAuth (Firebase state; roles come from GET /api/v1/me)
  src/shared/i18n.tsx     Lingui (I18nProvider) with the lib/i18n catalogs, one lazily loaded chunk per language;
                          lang + dir on <html>; choice kept in localStorage (dropi.lang); useT() for `app.*` ids
  src/shared/config.ts    useClientConfig(): GET /api/v1/config (client-visible flags, ADR 0012), cached 5 min
```
- **Sign-in (#133, [ADR 0016](../adr/0016-google-and-email-sign-in.md))**, `src/app/pages/SignIn.tsx` at `/app/sign-in`, linked from the landing header ("Se connecter"). Sign-in and sign-up are one flow. There are three ways in:
  - **Google** (popup; the popup resolver loads only with this page);
  - **email and password**, with account creation, a verification email and forgot password (`components/EmailForm.tsx`);
  - **phone**:
    1. `components/PhoneVerification.tsx`: the user enters `+216` and 8 digits (`autocomplete=tel-national`, LTR inside RTL). An invisible reCAPTCHA runs, then `signInWithPhoneNumber`. If nothing answers within 60 s, the attempt stops with a message.
    2. The code field takes 6 digits (`autocomplete=one-time-code`) and submits by itself when pasted or autofilled. There's no time limit for typing it. Resend is offered after a 30 s countdown, and the user can change the number.
- **Phone verified once** (`pages/VerifyPhone.tsx`, `/app/verify-phone`): a Google or email account without a phone links a `+216` number with one SMS code (`linkWithPhoneNumber`). A number that belongs to another account is refused. Later sign-ins need no code.
- After any sign-in, `finish-sign-in.ts` refreshes the ID token so it carries `phone_number`. `POST /api/v1/me` then creates the account or returns it. Firebase and API errors map to messages in `messages.ts`. When the API refuses the session, the app signs out.
- The home (`pages/Home.tsx`) loads `GET /api/v1/me`. If the account doesn't exist yet it provisions it. On `session_revoked` or `account_suspended` it signs out and returns to sign-in with the message. The language chosen on the landing page carries over through `localStorage` (`dropi.lang`).
- **Support contact (#167):** the footer of every screen, error states included, shows "Need help? Call …" and an optional WhatsApp link (`components/SupportContact.tsx`). Both come from the `support_phone` and `support_whatsapp` runtime settings, changed with the `set-config.yml` workflow. The footer is empty while they're unset.
- `infra/app-browser-check.mjs` (CI, under the Auth, Hosting and Functions emulators) runs the phone and email flows in headless Chrome. Phone: landing link, invalid number, wrong code, account creation, reload, Arabic RTL, sign-out. Email: weak password, the one-time phone verification (including a number already in use), wrong password, and signing in again without a code. Support contact: hidden by default; with `/api/v1/config` stubbed, shown in fr, ar and en. Google sign-in is checked by hand, because the popup can't be driven headless.
- **Address book (#138)**, `src/app/addresses/` at `/app/addresses` (list, empty state, delete with an inline confirmation), `/app/addresses/new` and `/app/addresses/:id` (create, edit). Linked from the signed-in home. **Behind the `booking` flag** (ADR 0012, default off) until the privacy notice covers addresses (#83): with the flag off the link is hidden and `/app/addresses*` redirects home. It is a lazy chunk (react-hook-form and the `@workspace/api-zod` schema load only there), so the initial `app` bundle is unchanged. The form validates with the generated `CreateAddressBody` (plus the 8-digit Tunisian number check) and maps the API's `details.invalid` to fields. Governorate is a picker of the 24 governorates (`addresses/governorates.ts`, French name stored, translated name shown); delegation, area and street are free text until a reference list of delegations and areas is chosen; landmark, recipient name and phone are required; the Dropi zone is optional, from `GET /v1/zones`. The map pin (ADR 0015) is not there yet: it waits for the tile provider and its key. Signed out → `/app/sign-in`; no verified phone → `/app/verify-phone`; account not provisioned or session ended → home. `e2e/tests/addresses.spec.ts` signs in with the Auth emulator and creates, validates, edits and deletes an address in fr, ar and en (with axe on the form), with `booking` turned on by stubbing `GET /api/v1/config`, and checks that the screens stay hidden while the flag is off.
- **My orders (#152)**, `src/app/orders/` at `/app/orders` (newest first, 20 a page with "load more", a status chip per order) and `/app/orders/:id` (code, status, route, slot, size, price, cash to collect, both address snapshots, and the timeline from `GET /v1/orders/{id}/events`, newest first with the current step marked). Linked from the signed-in home. Same gate as the address book (`app/booking-gate.tsx`: `booking` flag, signed in, verified phone). Both screens **refresh every 30 s while the tab is visible** (TanStack Query `refetchInterval`, `refetchIntervalInBackground: false`), and the order page stops once the status is final (`delivered`, `returned`, `cancelled`). Another customer's order or an unknown id shows the same "not found" (ADR 0007). Status labels and tones in `orders/status.ts`; money and dates through `formatMillimes`/`formatDateTime` (Tunis time, Western digits). `e2e/tests/orders.spec.ts` stubs the orders API, signs in for real, checks the list, the timeline, axe, and with Playwright's fake clock that polling runs while visible, stops while hidden, resumes after, and never runs for a delivered order.
- **Booking flow (#151)**, `src/app/book/` at `/app/book`, following [the UX spec](../ux/booking-flow.md): addresses → size → slot → price → cash on delivery → confirm, one step on screen at a time, focus moved to each step heading. Same gate as the address book. Prices come only from `POST /v1/quotes` (one quote per size so every size card shows its price; a quote near its 30-minute expiry is renewed), slots from `GET /v1/slots` (full ones disabled, "only n left" at 3 or fewer), the COD cap from `/v1/config` `maxCodMillimes`. `POST /v1/orders` sends one `Idempotency-Key` per request body (`book/logic.ts` `createKeyRing`: a retry or double tap reuses it, a changed body gets a new one); the confirm button is disabled while a request is in flight and a ref blocks a second tap. Each refusal maps to a state: `slot_full` back to the slots, `quote_expired`/`quote_used`/`quote_mismatch` a new quote (rebooked at once if the price is the same, otherwise "the price changed, confirm the new price"), `terms_outdated` re-accept the terms, `cod_too_high` back to payment, `booking_disabled` "booking opens soon". Success opens the order page with a "Booked!" notice. `e2e/tests/book.spec.ts` stubs the booking API and checks the journey in every language, axe, one POST on a double tap, the full-slot path, and that an expired quote at a new price is never booked without asking.
- Local development: `pnpm --filter @workspace/web run dev`, with the Auth emulator (`firebase emulators:start --only auth --project demo-dropi`) and the API (`/api` proxied to `API_ORIGIN`, default `http://127.0.0.1:8080`).
- The App Check site key is the GitHub Environment variable `APP_CHECK_SITE_KEY`, built in by the deploy as `VITE_APP_CHECK_SITE_KEY`. It's public by design.
- The former `artifacts/dropi/src` React scaffold was removed. `artifacts/mockup-sandbox` keeps its own UI-kit copy for design mockups and is never deployed. The apps use `lib/ui` (#132).

## UI kit — `lib/ui` (#132)
- **`theme.css`:** the landing page palette as Tailwind 4 `@theme` tokens (`paper`, `paper-deep`, `ink`, `muted`, `green`, `green-dark`, `lime`, `coral`, `coral-tint`, `line`, serif and sans fonts), plus base styles (body, coral focus ring). An app imports it after Tailwind and adds `@source "<path>/lib/ui/src"`, so the components' classes get generated.
- **Components** (only what the apps use): `Button` / `buttonClass(primary|secondary|link)`, `Input` / `inputClass`, `Label`, `Hint`, `Alert` (`role=alert` or `status`), `PageTitle`, `Notice`, `Loading`, `SegmentedTabs`, `Divider`, `cx()`. They use logical directions only, with touch targets of at least 44 px.
- **Contrast:** `lib/ui/src/contrast.test.ts` computes the WCAG ratio of every text/background pair the components use (AA: 4.5:1 for text, 3:1 for the focus ring and brand mark). The axe scan comes with Playwright (#71).
- Add a component only when an app needs it. `artifacts/mockup-sandbox` keeps its shadcn copy for design mockups only.

## Translations — `lib/i18n` (#134)
- **Catalogs:** `lib/i18n/catalogs/{fr,ar,en}.json`, flat `{ "<id>": "<ICU message>" }`. Ids are explicit and namespaced by surface (`app.*`, later `t.*`, `ops.*`, `landing.*`, `common.*`), so the landing page can reuse them.
- **Build:** `linguiCatalogs()` (`lib/i18n/src/vite-plugin.ts`) compiles a catalog imported as `…/fr.json?lingui` into Lingui's compiled format, so no ICU parser ships. A malformed message fails the build. Each language is its own chunk (about 1.5 KB gzip), loaded when chosen.
- **Runtime:** `@lingui/core` and `@lingui/react` (`I18nProvider`). Components call `const t = useT(); t("signInTitle", { … })`.
- **Formatting** (`@workspace/i18n`):
  - `formatMillimes()`: integer millimes shown as TND with 3 decimals;
  - `formatDateTime()`: time zone `Africa/Tunis`;
  - `intlLocale()`: Arabic uses **Western digits** (`ar-TN-u-nu-latn`);
  - `dirOf()`, `ltr()` (LTR isolate for numbers, codes, emails).
- **Tests:**
  - `lib/i18n/src/catalogs.test.ts`: same ids in every language, valid ICU, same placeholders as French, namespaced ids, formatting;
  - `artifacts/web/src/rtl.test.ts`: no physical directions (`ml-`, `pr-`, `left-`, `text-right`, `margin-left`…; use `ms-`/`pe-`/`start-`/`text-end`). It stands in for a lint rule until ESLint (#68).
- **Adding a string:** add the id to all three catalogs, with Derja for Arabic UI text per the [glossary](../i18n-glossary.md). The parity test fails if a language is missing.

## Generated API client — `lib/api-client-react`
React Query hooks and types generated by Orval from `openapi.yaml`, plus `custom-fetch.ts` (`setBaseUrl`, `setAuthTokenGetter` for the Firebase ID token, `setAppCheckTokenGetter` for `X-Firebase-AppCheck`). Frontend code must use these instead of hand-written `fetch` calls (the landing page's inline script is the only exception, because it has no build step for modules yet — #124).

## Ops console (implemented: price tables #141) — `artifacts/web/ops`, `src/ops/`
- Entry `ops/index.html` → `src/ops/main.tsx` → `App.tsx` (wouter base `/ops`, wider shell, its own lazy page chunks). Hosting rewrite `/ops{,/**}` → `/ops/index.html` with `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow` and the same CSP as `/app`; the validator fails if one is missing (ADR 0013).
- **Access:** same origin as `/app`, so the Firebase session is shared: staff sign in at `/app` and follow the *Ops console* link on the home screen, shown when `GET /v1/me` lists `ops` or `admin` (`src/shared/roles.ts`). `/ops` shows *staff only* otherwise. This only decides what to render: every `/v1/ops/*` endpoint checks the role in Postgres again (ADR 0007). Roles are granted with the *Grant or remove a role* workflow (#160).
- **Price tables** (`/ops/price-tables`, `/ops/price-tables/:id`): list, new draft (copy of the active table by default), zone × zone grid per parcel size edited in TND with up to 3 decimals (`src/ops/grid.ts`, integer millimes, unit-tested), save (`PUT …/prices`), differences with the active table, activate (#140, audited server-side). Only drafts are editable.
- Strings: `ops.*` in the catalogs (`useOpsT()`). The Arabic register for the ops console is not decided yet (glossary, #135); the current Arabic is MSA, pending the native review.
- Tests: `src/ops/grid.test.ts`; Playwright `e2e/tests/ops-price-tables.spec.ts` (staff refused without a role; create, edit, invalid price, save, review, activate, axe) in fr/ar/en/mobile, which grants the role through the grant-role CLI on the emulators' throwaway Postgres.
- **Staff MFA (#104):** when `GET /v1/me` answers `staffMfa: "required"`, the console shows *Authenticator app* instead of any page (`src/ops/StaffMfa.tsx`): enrol a TOTP app (setup key and `otpauth:` link, then a first code), or sign in again if already enrolled. `/app/sign-in` asks enrolled accounts for the code after phone, email or Google (`app/components/SecondFactorForm.tsx`); helpers in `src/shared/mfa.ts`. No QR code image yet (no QR library): the key is typed or the link opened on the phone. The Auth emulator has no TOTP, so Playwright covers the gate (`e2e/tests/ops-mfa.spec.ts`) and the API tests cover the refusal.
- Next: orders table and actions (#159), support views (#186), masked personal data with audited reveal (#104, with the first ops endpoint that returns customer data).

## Planned (decided in [ADR 0013](../adr/0013-frontend-architecture.md), not implemented yet)
- `artifacts/web` entry for the tracking page (`/t/:token`).
- Libraries: wouter, the generated `@workspace/api-client-react` hooks only, react-hook-form with `@workspace/api-zod` schemas, the Firebase web SDK only in signed-in entries; Lingui with compiled ICU catalogs in `lib/i18n` is in place (#134); UI kit and tokens in `lib/ui` are in place (#132).
- Bundle budgets: `t` ≤ 90 KB and `app`/`ops` ≤ 200 KB initial JS (gzip).
- The courier app is a separate Expo app (`artifacts/courier`, ADR 0014); the React pin follows its Expo SDK.

Do not add another router, data, form or i18n library without a new ADR.

## Rules of thumb
- Three languages for every string; RTL-safe layout; LTR for phone numbers, emails and codes. Arabic register (Derja for UI/SMS, MSA for legal and money texts), canonical terms and the native review process: [i18n-glossary.md](../i18n-glossary.md).
- Target low-end Android phones on mobile data: no heavy frameworks on the landing page, no third-party scripts without review.
- Accessibility: keep landmarks, labels, `aria-live` messages and focus management that the landing page already has.

## UX specs
- [Booking flow](../ux/booking-flow.md) (#149): steps, states and errors, copy, moderated test plan. Prototype in `artifacts/mockup-sandbox`.

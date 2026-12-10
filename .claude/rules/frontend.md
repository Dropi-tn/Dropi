---
paths:
  - "artifacts/dropi/**"
  - "artifacts/web/**"
  - "artifacts/mockup-sandbox/**"
---
# Frontend rules

Details: [docs/architecture/frontend.md](../../docs/architecture/frontend.md).

1. The landing page is the static `artifacts/dropi/index.html` (inline CSS) with a framework-free module script: `src/landing.ts` and the FR/AR/EN `copy` dictionary in `src/copy.ts`; RTL via `dir`. No inline `<script>` (the validator fails on one). Do **not** port it to React or add a framework or third-party scripts to it.
2. App structure, router, data, forms and i18n follow [ADR 0013](../../docs/adr/0013-frontend-architecture.md): the React apps live in `artifacts/web` (one HTML entry per surface), never in `artifacts/dropi`. The Firebase Web SDK is loaded only by entries that sign in. Don't add another router, state, form or i18n library.
3. All UI text exists in French, Tunisian Arabic (right-to-left) and English. App strings go into `lib/i18n/catalogs/{fr,ar,en}.json` (never inline in components); use logical CSS directions only (`ms-`/`pe-`/`start-`/`text-end`, enforced by `artifacts/web/src/rtl.test.ts`). Phone numbers, emails and codes stay left-to-right (`dir="ltr"` or `ltr()`).
4. Frontends call the API only through `@workspace/api-client-react` (generated hooks / `customFetch`), same-origin `/api/*`.
5. Every UI change must keep the Playwright suite (`e2e/`, #71) green (no JS errors, waitlist form posts) and must not break the forms when an element is removed — guard optional DOM lookups.
6. `artifacts/mockup-sandbox` is a design canvas only: never deploy it or import from it.
7. Apps take colours, fonts and shared components from `lib/ui` (`@workspace/ui`, `@workspace/ui/theme.css`). No hard-coded hex colours in app code, and no copies of shadcn components.

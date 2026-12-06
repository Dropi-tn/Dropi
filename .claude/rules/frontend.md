---
paths:
  - "artifacts/dropi/**"
  - "artifacts/mockup-sandbox/**"
---
# Frontend rules

Details: [docs/architecture/frontend.md](../../docs/architecture/frontend.md).

1. The landing page is the static `artifacts/dropi/index.html` (inline CSS/JS, FR/AR/EN `copy` dictionary, RTL via `dir`). Do **not** port it to React or add a framework or third-party scripts to it.
2. The React/Vite scaffold in `artifacts/dropi/src` is currently unused. The structure for the customer app, tracking page and ops console is pending in the frontend ADR (#82) and the app scaffold issue (#131). Don't start a new app structure, router or i18n library before those land.
3. All UI text exists in French, Tunisian Arabic (right-to-left) and English. Phone numbers, emails and codes stay left-to-right (`dir="ltr"`).
4. Frontends call the API only through `@workspace/api-client-react` (generated hooks / `customFetch`), same-origin `/api/*`.
5. Every UI change must keep `infra/landing-browser-check.mjs` green (no JS errors, waitlist form posts) and must not break the forms when an element is removed — guard optional DOM lookups.
6. `artifacts/mockup-sandbox` is a design canvas only: never deploy it or import from it.

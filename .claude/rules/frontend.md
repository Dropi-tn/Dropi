---
paths:
  - "artifacts/dropi/**"
  - "artifacts/mockup-sandbox/**"
---
# Frontend rules

Details: [docs/architecture/frontend.md](../../docs/architecture/frontend.md).

1. The landing page is the static `artifacts/dropi/index.html` (inline CSS/JS, FR/AR/EN `copy` dictionary, RTL via `dir`). Do **not** port it to React or add a framework or third-party scripts to it.
2. The React/Vite scaffold in `artifacts/dropi/src` is unused and is removed by #131. App structure, router, data, forms and i18n follow [ADR 0013](../../docs/adr/0013-frontend-architecture.md): the apps go into `artifacts/web` (#131), not into `artifacts/dropi`. Don't add another router, state, form or i18n library.
3. All UI text exists in French, Tunisian Arabic (right-to-left) and English. Phone numbers, emails and codes stay left-to-right (`dir="ltr"`).
4. Frontends call the API only through `@workspace/api-client-react` (generated hooks / `customFetch`), same-origin `/api/*`.
5. Every UI change must keep `infra/landing-browser-check.mjs` green (no JS errors, waitlist form posts) and must not break the forms when an element is removed — guard optional DOM lookups.
6. `artifacts/mockup-sandbox` is a design canvas only: never deploy it or import from it.

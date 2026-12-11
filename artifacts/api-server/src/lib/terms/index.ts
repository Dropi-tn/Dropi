// Terms of service (#150). The text is published at /terms (artifacts/dropi/terms.html,
// source docs/legal/terms.md); this is the version a customer must accept to book.
//
// Publishing a new version = change the text, the version shown on the page and this
// constant in the same PR (a test checks the page carries it). Bookings then need the
// new version: clients read it from GET /api/v1/config (`termsVersion`), and a booking
// that still sends the old one gets 409 `terms_outdated` so the app shows the new terms.
export const TERMS_VERSION = "2026-12-11";

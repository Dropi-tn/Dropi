# Email templates (#227)

Every email Dropi sends is a Handlebars template kept in this repository and reviewed like code ([ADR 0011 §3](../adr/0011-email-trigger-email-outbox-relay.md)). Code: `artifacts/api-server/src/lib/email/templates/`. Tests: `artifacts/api-server/test/email-templates.test.ts`.

## Layout
| File | What it holds |
|---|---|
| `layout.ts` | The shared base layout, partial `dropi_layout`, with an HTML and a plain-text part, and the inline styles bodies use (`STYLE`) |
| `<template>.ts` | One email: `subject`, `html` and `text` for `fr`, `ar` and `en` |
| `index.ts` | The registry `EMAIL_TEMPLATES` (category and the fields each template renders) and `renderEmail()` |

`renderEmail(template, locale, data)` returns `{ subject, html, text }`. It checks `data` first: an unknown template or locale, a missing required field, a field the template does not declare, or a malformed value throws `EmailTemplateError` (the message names the field, never its value). `renderQueuedEmail("waitlist_confirm_fr", data)` does the same from the name `enqueueEmail()` stores in the outbox. Where rendering runs in production (the relay or a Trigger Email templates collection) is #232's decision; the templates don't change either way.

## Templates
| Template | Category | Fields | Used by |
|---|---|---|---|
| `waitlist_confirm` | transactional | `confirmUrl` (url), `firstName` (optional) | waitlist double opt-in (#118) |
| `calculator_report` | optional | `hours` (text, formatted for the locale: `10,5` in French), `parcelsPerYear` (count), `firstName` (optional), `unsubscribeUrl` (url, added by `enqueueEmail()`, #229) | calculator report (#127) |

## Writing a template
1. Add `<name>.ts` with the three languages, wrap each `html` and `text` in `{{#> dropi_layout …}} … {{/dropi_layout}}`, and register it in `EMAIL_TEMPLATES` with its category and fields. The name matches what the producer passes to `enqueueEmail()`.
2. Pass the layout its parameters: `lang`, `dir` (`rtl` for Arabic), `align` (`right` for Arabic), `title`, `preheader` (the inbox preview line), `footer`, and for optional emails `unsubscribeLabel` (in the text part with its colon, `Se désinscrire\u00a0:`).
3. Data is the minimum the email shows (ADR 0011 §2). Field kinds: `text` (one line, at most 200 characters), `count` (integer ≥ 0), `url` (https, built by the server). Format numbers and dates in the producer, per locale.
4. Only built-in helpers (`if`, `unless`) and plain `{{field}}`. Never `{{{ }}}`: the HTML part escapes everything, URLs included (`&amp;` and `&#x3D;` are valid in `href`). Subject and text are not escaped (as in Trigger Email).
5. HTML for email clients: tables with `role="presentation"`, inline styles from `STYLE`, no images, external fonts, scripts or tracking. In Arabic, wrap numbers, codes and URLs in `<span dir="ltr">` or `dir="ltr"` ([glossary](../i18n-glossary.md)). The plain-text part is always written, not generated.
6. Optional emails (#229) declare `unsubscribeUrl` and pass `unsubscribeLabel`; transactional emails never have an unsubscribe link.
7. Run `pnpm --filter @workspace/api-server exec vitest run test/email-templates.test.ts -u` to write the snapshots in `test/__snapshots__/email/`, open the `.html` files in a browser (Arabic on a phone width too) and commit them with the template.

## Copy and review
- French with `vous` and a non-breaking space (`\u00a0`) before `: ; ? !`; English plain; Arabic script only, `Dropi` in Latin letters.
- Arabic register for emails is not decided yet in #135. The drafts use MSA for the confirmation email and for footers (consent and legal), and Derja for the calculator report body (it continues the landing calculator). Every Arabic string needs the native review of [the glossary](../i18n-glossary.md#native-review-process) before it is sent.

## Tests
`email-templates.test.ts` renders every template in every language against file snapshots, checks that a template uses only its declared fields, built-in helpers and the layout, checks `lang`/`dir`, `role="presentation"`, alt text on images and no external resources, that only optional emails carry the unsubscribe link, escaping in the HTML part, and that bad data is rejected.

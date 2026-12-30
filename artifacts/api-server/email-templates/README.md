# Email templates (#227)

Source of truth for the Handlebars templates that Trigger Email renders ([ADR 0011 §3](../../../docs/adr/0011-email-trigger-email-outbox-relay.md)). The deploy job copies them into the Firestore collection `mail_templates` when `EMAIL_EXTENSION=on` ([runbook](../../../docs/firebase-deployment.md#email-templates-227)). It creates and updates documents, and never deletes one.

## Layout
```
partials/layout.html.hbs      shared layout (Handlebars partial `layout`): <html lang dir>, the Dropi
partials/layout.text.hbs      wordmark as text, a footer with the sender identity; no images, no trackers
waitlist_confirm/
  fr.subject.hbs  fr.html.hbs  fr.text.hbs     -> document `waitlist_confirm_fr`
  ar.subject.hbs  ar.html.hbs  ar.text.hbs     -> document `waitlist_confirm_ar` (dir="rtl")
  en.subject.hbs  en.html.hbs  en.text.hbs     -> document `waitlist_confirm_en`
  sample.json                                  sample data for the tests and the deploy check
```
`enqueueEmail(tx, { template: "waitlist_confirm", locale, data, ... })` sends `waitlist_confirm_<locale>`.

## Templates
| Template | Data | Used by |
|---|---|---|
| `waitlist_confirm` | `{ firstName?: string, confirmUrl: string }` | waitlist double opt-in (#118) |

## Adding a template
1. Create `<name>/` (lower-case snake_case) with `fr`, `ar` and `en` versions of `subject`, `html` and `text`, and a `sample.json`. All three locales are required; the loader refuses a folder that misses one.
2. Wrap the HTML in `{{#> layout lang="<locale>" dir="<ltr|rtl>" title="…" preheader="…" footer="…"}}…{{/layout}}` and the text in `{{#> layout footer="…"}}…{{/layout}}`. Arabic uses `lang="ar" dir="rtl"`; put URLs shown as text in `dir="ltr"`.
3. **Escaping.** `{{value}}` escapes in HTML. Use `{{{value}}}` only inside an `href="…"`, and only for a URL the server builds (with `new URL()`, which percent-encodes quotes); never for user input. `subject` and `text` are plain text (Trigger Email compiles them with `noEscape`).
4. **Data minimisation** (ADR 0011 §2): only what the email shows. No phone numbers, addresses or ids in the data or the footer.
5. Subjects: one line, at most 78 characters, no data.
6. Run `pnpm --filter @workspace/api-server exec vitest run test/email-templates.test.ts` and review the snapshot diff (`-u` to accept it).

## Wording
Short and warm, in the landing page's tone (`artifacts/dropi/src/copy.ts`). Arabic is Tunisian Derja like the app catalogs and **needs native review (#135)** before the email flag is turned on.

## Renaming or removing
Never rename a template that may still be referenced by queued mail: add the new name, switch the producer, and leave the old document in Firestore (the sync never deletes). Remove it by hand in the console only after the `mail` TTL (7 days) has passed.

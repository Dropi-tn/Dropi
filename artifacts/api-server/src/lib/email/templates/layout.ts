// The shared base layout of every email (#227, ADR 0011 §3), a Handlebars partial with an
// `html` and a `text` part. A template wraps its body in it:
//
//   {{#> dropi_layout lang="ar" dir="rtl" align="right" title="…" footer="…"}} … {{/dropi_layout}}
//
// Hash parameters: `lang`, `dir`, `align` (`right` for Arabic: some clients drop `dir` on
// <html>, so every cell repeats it), `title`, `preheader` (the inbox preview line), `footer`, and `unsubscribeLabel` (optional
// emails only; in the text part it ends with its colon, "Se désinscrire :"). The unsubscribe
// line shows when the data has `unsubscribeUrl` (#229).
//
// Email-client rules: tables for layout, inline styles only, system fonts, no images,
// external fonts, scripts or tracking pixels; one link colour; 560 px wide at most.

export const LAYOUT_PARTIAL = "dropi_layout";

const font = "font-family:Arial,Helvetica,sans-serif;";

export const LAYOUT_HTML = `<!DOCTYPE html>
<html lang="{{lang}}" dir="{{dir}}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>{{title}}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f0e7;">
{{#if preheader}}<div style="display:none;max-height:0;overflow:hidden;opacity:0;">{{preheader}}</div>{{/if}}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f0e7;">
<tr>
<td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background-color:#ffffff;border-radius:8px;">
<tr>
<td dir="{{dir}}" align="{{align}}" style="padding:24px 24px 0;${font}font-size:22px;font-weight:bold;color:#1d554a;text-align:{{align}};">Dropi</td>
</tr>
<tr>
<td dir="{{dir}}" align="{{align}}" style="padding:16px 24px 24px;${font}font-size:16px;line-height:1.5;color:#183b36;text-align:{{align}};">
{{> @partial-block}}
</td>
</tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
<tr>
<td dir="{{dir}}" align="{{align}}" style="padding:16px 24px;${font}font-size:12px;line-height:1.5;color:#52645c;text-align:{{align}};">
{{footer}}{{#if unsubscribeUrl}}<br><a href="{{unsubscribeUrl}}" style="color:#52645c;text-decoration:underline;">{{unsubscribeLabel}}</a>{{/if}}
</td>
</tr>
</table>
</td>
</tr>
</table>
</body>
</html>
`;

export const LAYOUT_TEXT = `{{> @partial-block}}
--
{{footer}}
{{#if unsubscribeUrl}}
{{unsubscribeLabel}} {{unsubscribeUrl}}
{{/if}}
`;

/** Inline styles for template bodies, so every template looks the same. */
export const STYLE = {
  p: "margin:0 0 16px;",
  button:
    "display:inline-block;padding:12px 20px;background-color:#1d554a;color:#ffffff;" +
    `${font}font-size:16px;font-weight:bold;text-decoration:none;border-radius:6px;`,
  link: "color:#1d554a;text-decoration:underline;word-break:break-all;",
  figure: "margin:0 0 16px;font-size:28px;font-weight:bold;color:#1d554a;",
  small: "margin:0 0 16px;font-size:14px;color:#52645c;",
} as const;

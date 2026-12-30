import { STYLE } from "./layout";
import type { LocalizedTemplate } from "./types";

// `waitlist_confirm` (#118, double opt-in): sent once after a signup that asks for email;
// nothing optional goes to the address until it is confirmed. Transactional.
// Data: `confirmUrl` (built by the server), `firstName` (optional).
// Arabic (Derja) and the footers and preheaders come from Bouchiba43's draft in #546.
// French typography: \u00a0 is the non-breaking space before : ; ? !

export const waitlistConfirm: LocalizedTemplate = {
  fr: {
    subject: "Confirmez votre adresse e-mail pour Dropi",
    html: `{{#> dropi_layout lang="fr" dir="ltr" align="left" title="Confirmez votre adresse e-mail" preheader="Un clic pour confirmer votre place sur la liste d’attente Dropi." footer="Dropi · Envoi et livraison de colis en Tunisie"}}
<p style="${STYLE.p}">Bonjour{{#if firstName}} {{firstName}}{{/if}},</p>
<p style="${STYLE.p}">Merci de votre inscription sur la liste d’attente Dropi. Pour confirmer votre adresse e-mail, utilisez le bouton ci-dessous.</p>
<p style="${STYLE.p}"><a href="{{confirmUrl}}" style="${STYLE.button}">Confirmer mon adresse</a></p>
<p style="${STYLE.small}">Si le bouton ne fonctionne pas, copiez ce lien dans votre navigateur\u00a0:<br><a href="{{confirmUrl}}" style="${STYLE.link}">{{confirmUrl}}</a></p>
<p style="${STYLE.small}">Vous n’êtes pas à l’origine de cette inscription\u00a0? Ignorez cet e-mail\u00a0: sans confirmation, nous ne vous écrirons plus.</p>
{{/dropi_layout}}`,
    text: `{{#> dropi_layout footer="Dropi · Envoi et livraison de colis en Tunisie"}}
Bonjour{{#if firstName}} {{firstName}}{{/if}},

Merci de votre inscription sur la liste d’attente Dropi. Pour confirmer votre adresse e-mail, ouvrez ce lien\u00a0:

{{confirmUrl}}

Vous n’êtes pas à l’origine de cette inscription\u00a0? Ignorez cet e-mail\u00a0: sans confirmation, nous ne vous écrirons plus.

{{/dropi_layout}}`,
  },
  ar: {
    subject: "أكّد تسجيلك في قائمة الانتظار متاع Dropi",
    html: `{{#> dropi_layout lang="ar" dir="rtl" align="right" title="أكّد تسجيلك في Dropi" preheader="نقرة وحدة باش تأكّد بلاصتك في قائمة الانتظار متاع Dropi." footer="Dropi · هزّان وتوصيل الكوليات في تونس"}}
<p style="${STYLE.p}">عسلامة{{#if firstName}} {{firstName}}{{/if}}،</p>
<p style="${STYLE.p}">يعيشك على تسجيلك في قائمة الانتظار متاع Dropi! بقات خطوة صغيرة: أكّد الإيميل متاعك.</p>
<p style="${STYLE.p}"><a href="{{confirmUrl}}" style="${STYLE.button}">نأكّد تسجيلي</a></p>
<p style="${STYLE.small}">الزر ما يخدمش؟ انسخ الرابط هذا وحطّو في المتصفّح:<br><a href="{{confirmUrl}}" dir="ltr" style="${STYLE.link}">{{confirmUrl}}</a></p>
<p style="${STYLE.small}">ما سجّلتش إنت؟ ما تعمل شي وخلّي الإيميل هذا: كان ما أكّدتش، ما تتسجّلش.</p>
{{/dropi_layout}}`,
    text: `{{#> dropi_layout footer="Dropi · هزّان وتوصيل الكوليات في تونس"}}
عسلامة{{#if firstName}} {{firstName}}{{/if}}،

يعيشك على تسجيلك في قائمة الانتظار متاع Dropi! بقات خطوة صغيرة: أكّد الإيميل متاعك كي تحلّ الرابط هذا:

{{confirmUrl}}

ما سجّلتش إنت؟ ما تعمل شي وخلّي الإيميل هذا: كان ما أكّدتش، ما تتسجّلش.

{{/dropi_layout}}`,
  },
  en: {
    subject: "Confirm your email address for Dropi",
    html: `{{#> dropi_layout lang="en" dir="ltr" align="left" title="Confirm your email address" preheader="One click to confirm your spot on the Dropi waitlist." footer="Dropi · Parcel pickup and delivery in Tunisia"}}
<p style="${STYLE.p}">Hello{{#if firstName}} {{firstName}}{{/if}},</p>
<p style="${STYLE.p}">Thanks for joining the Dropi waitlist. Please confirm your email address with the button below.</p>
<p style="${STYLE.p}"><a href="{{confirmUrl}}" style="${STYLE.button}">Confirm my email address</a></p>
<p style="${STYLE.small}">If the button doesn’t work, copy this link into your browser:<br><a href="{{confirmUrl}}" style="${STYLE.link}">{{confirmUrl}}</a></p>
<p style="${STYLE.small}">Didn’t sign up? Ignore this email: without confirmation, we won’t write to you again.</p>
{{/dropi_layout}}`,
    text: `{{#> dropi_layout footer="Dropi · Parcel pickup and delivery in Tunisia"}}
Hello{{#if firstName}} {{firstName}}{{/if}},

Thanks for joining the Dropi waitlist. Please confirm your email address by opening this link:

{{confirmUrl}}

Didn’t sign up? Ignore this email: without confirmation, we won’t write to you again.

{{/dropi_layout}}`,
  },
};

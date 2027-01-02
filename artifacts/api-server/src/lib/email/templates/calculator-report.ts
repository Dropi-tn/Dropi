import { STYLE } from "./layout";
import type { LocalizedTemplate } from "./types";

// `calculator_report` (#127): the time-calculator result, sent only to a confirmed address
// (#118). Optional (#229): it carries an unsubscribe link.
// Data: `hours` (hours per year, already formatted for the locale, e.g. "10,5" in French),
// `parcelsPerYear`, `firstName` (optional), `unsubscribeUrl` (added by enqueueEmail, #229).
// Wording follows the landing calculator (artifacts/dropi/src/copy.ts). Numbers sit in an
// LTR span in Arabic (docs/i18n-glossary.md).

export const calculatorReport: LocalizedTemplate = {
  fr: {
    subject: "Votre calcul Dropi\u00a0: environ {{hours}} heures par an",
    html: `{{#> dropi_layout lang="fr" dir="ltr" align="left" title="Votre calcul Dropi" preheader="Le temps que vous passez à envoyer vos colis, calculé à partir de vos réponses." footer="Vous recevez cet e-mail parce que vous avez demandé votre résultat sur le calculateur Dropi." unsubscribeLabel="Se désinscrire"}}
<p style="${STYLE.p}">Bonjour{{#if firstName}} {{firstName}}{{/if}},</p>
<p style="${STYLE.p}">Voici le résultat de votre calcul\u00a0:</p>
<p style="${STYLE.figure}">{{hours}} h par an</p>
<p style="${STYLE.p}">Vous et vos proches passez environ {{hours}} heures par an à envoyer et récupérer vos colis ({{parcelsPerYear}} colis par an).</p>
<p style="${STYLE.p}">Avec Dropi, un coursier vient chercher le colis chez vous et le livre à votre proche\u00a0: plus aucun déplacement.</p>
<p style="${STYLE.small}">Ce calcul repose uniquement sur vos réponses. Nous vous écrirons dès que Dropi arrive près de chez vous.</p>
{{/dropi_layout}}`,
    text: `{{#> dropi_layout footer="Vous recevez cet e-mail parce que vous avez demandé votre résultat sur le calculateur Dropi." unsubscribeLabel="Se désinscrire\u00a0:"}}
Bonjour{{#if firstName}} {{firstName}}{{/if}},

Voici le résultat de votre calcul\u00a0: {{hours}} h par an.

Vous et vos proches passez environ {{hours}} heures par an à envoyer et récupérer vos colis ({{parcelsPerYear}} colis par an).

Avec Dropi, un coursier vient chercher le colis chez vous et le livre à votre proche\u00a0: plus aucun déplacement.

Ce calcul repose uniquement sur vos réponses. Nous vous écrirons dès que Dropi arrive près de chez vous.

{{/dropi_layout}}`,
  },
  ar: {
    subject: "حسبتك مع Dropi: قريب {{hours}} سوايع في العام",
    html: `{{#> dropi_layout lang="ar" dir="rtl" align="right" title="حسبتك مع Dropi" preheader="قدّاش من وقت تضيّع باش تبعث كولياتك، محسوب من أجوبتك." footer="تصلك هذه الرسالة لأنك طلبت نتيجتك من حاسبة Dropi." unsubscribeLabel="إلغاء الاشتراك"}}
<p style="${STYLE.p}">عسلامة{{#if firstName}} {{firstName}}{{/if}}،</p>
<p style="${STYLE.p}">هاذي نتيجة الحساب متاعك:</p>
<p style="${STYLE.figure}"><span dir="ltr">{{hours}}</span> سوايع في العام</p>
<p style="${STYLE.p}">إنت وقرايبك تضيّعو قريب <span dir="ltr">{{hours}}</span> سوايع في العام باش تبعثو وتستلمو الكوليات (<span dir="ltr">{{parcelsPerYear}}</span> كولي في العام).</p>
<p style="${STYLE.p}">مع Dropi، اللي باش يوصّلك يجي يهزّ الكولي من دارك ويوصّلو للي باش ياخذو: حتى المشي والجي.</p>
<p style="${STYLE.small}">الحساب مبني كان على أجوبتك. نعلموك كي توصل Dropi لمنطقتك.</p>
{{/dropi_layout}}`,
    text: `{{#> dropi_layout footer="تصلك هذه الرسالة لأنك طلبت نتيجتك من حاسبة Dropi." unsubscribeLabel="إلغاء الاشتراك:"}}
عسلامة{{#if firstName}} {{firstName}}{{/if}}،

هاذي نتيجة الحساب متاعك: {{hours}} سوايع في العام.

إنت وقرايبك تضيّعو قريب {{hours}} سوايع في العام باش تبعثو وتستلمو الكوليات ({{parcelsPerYear}} كولي في العام).

مع Dropi، اللي باش يوصّلك يجي يهزّ الكولي من دارك ويوصّلو للي باش ياخذو: حتى المشي والجي.

الحساب مبني كان على أجوبتك. نعلموك كي توصل Dropi لمنطقتك.

{{/dropi_layout}}`,
  },
  en: {
    subject: "Your Dropi calculation: about {{hours}} hours a year",
    html: `{{#> dropi_layout lang="en" dir="ltr" align="left" title="Your Dropi calculation" preheader="The time you spend sending parcels, worked out from your answers." footer="You are receiving this email because you asked for your result on the Dropi calculator." unsubscribeLabel="Unsubscribe"}}
<p style="${STYLE.p}">Hello{{#if firstName}} {{firstName}}{{/if}},</p>
<p style="${STYLE.p}">Here is the result of your calculation:</p>
<p style="${STYLE.figure}">{{hours}} h per year</p>
<p style="${STYLE.p}">You and your loved ones spend about {{hours}} hours a year sending and collecting parcels ({{parcelsPerYear}} parcels a year).</p>
<p style="${STYLE.p}">With Dropi, a courier picks the parcel up at your door and delivers it to your recipient: no trips at all.</p>
<p style="${STYLE.small}">This calculation is based only on your answers. We’ll let you know when Dropi arrives near you.</p>
{{/dropi_layout}}`,
    text: `{{#> dropi_layout footer="You are receiving this email because you asked for your result on the Dropi calculator." unsubscribeLabel="Unsubscribe:"}}
Hello{{#if firstName}} {{firstName}}{{/if}},

Here is the result of your calculation: {{hours}} h per year.

You and your loved ones spend about {{hours}} hours a year sending and collecting parcels ({{parcelsPerYear}} parcels a year).

With Dropi, a courier picks the parcel up at your door and delivers it to your recipient: no trips at all.

This calculation is based only on your answers. We’ll let you know when Dropi arrives near you.

{{/dropi_layout}}`,
  },
};

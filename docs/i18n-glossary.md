# Language register and glossary (fr / ar-TN / en)

Applies to every user-facing string: the landing page `copy` dictionary today, the `lib/i18n` catalogs (#134) and the courier app later. Issue: #135 (epic #17).

## Arabic register — decided 2026-12-08 (#135)
**Tunisian Derja for UI and SMS; Modern Standard Arabic (MSA) for legal and money texts; every Arabic string gets a native-speaker review.**

| Surface | Register | Examples |
|---|---|---|
| Landing page, customer app (`/app`), tracking page (`/t`), courier app — UI text | **Derja** | titles, buttons, steps, form labels, empty states, ordinary errors, success messages |
| SMS notifications | **Derja** | "your courier is on the way", pickup reminders |
| Legal texts | **MSA** | terms of service (#150), privacy notice, consent and "what we store" statements (e.g. the waitlist `formNote`), account deletion and data export confirmations |
| Money texts | **MSA** | prices, fees, totals, cash on delivery amounts, payment and refund messages, receipts, cash reconciliation |

- A screen may mix both: the button and step titles in Derja, the price line or legal notice in MSA. Decide per string, not per page.
- Not covered by the decision (ask in #135 before writing them): emails, and the ops console (#159). The first ops strings (`ops.*`, price tables #141) are in MSA until #135 decides; they are part of the native review.

## Writing rules
- **Arabic script only.** No Arabizi (Latin letters or digits like 3, 7, 9 used as Arabic letters).
- **Brand:** `Dropi` stays in Latin letters in every language and is never transliterated.
- **Direction:** `dir="rtl"` for Arabic. Phone numbers, emails, order and tracking codes, URLs and amounts are wrapped in an LTR isolate (`<bdi>` or `dir="ltr"`), as the email input already is.
- **Times:** 24-hour clock in Arabic, and a range reads left to right (`08:00 – 10:00`), never `8:00 ص` (native review, #149). `formatDateTime()` does it.
- **Digits:** the landing page uses Western digits (0–9) in all languages; final confirmation belongs to #134.
- **Gender:** address the user in the masculine singular imperative, as the landing page does (`اختار`, `حضّر`, `خلّص`), unless a native reviewer proposes a neutral form for a string.
- **French:** vouvoiement (`vous`), typographic apostrophe `’`, non-breaking space before `: ; ? !`.
- **English:** British or American spelling is not decided; keep one per string set. Use the canonical terms below.

## Glossary
One concept, one word per language. **Arabic entries marked “proposed” are drafts until the native reviewer signs them off in #135.** “current” means the word the landing page already uses.

| Concept | French | English | Arabic — Derja (UI, SMS) | Arabic — MSA (legal, money) | Notes |
|---|---|---|---|---|---|
| parcel | colis | parcel (not “package”) | كولي / كوليات (native review, #149) | طرد / طرود | the landing page and the SMS still say طرد: landing in #123; landing EN currently mixes “package” and “parcel” |
| send, shipment | envoyer, envoi | send, shipment | يبعث، بعث (current) | إرسال | |
| pickup (courier collects from the sender) | enlèvement (UI: retrait) | pickup | verb يهزّ الكولي, noun هزّان الكولي (native review, #149) | استلام الطرد من المُرسِل | the verb is conjugated to fit the sentence: وقتاش يجي يهزّ الكولي؟ (question before booking), تخلّص كي يجي يهزّ الكولي, to the courier هزّيت الكولي (button), status الكولي تهزّ. The noun is for the pickup time, shown before and after the pickup: وقت هزّان الكولي, هزّان الكولي: {date}. Never الاستلام in Derja: it stays in MSA money and legal texts (cash on delivery, terms). The landing page still says الاستلام |
| delivery | livraison | delivery | توصيل (current) | توصيل | |
| cash on delivery (COD) | contre-remboursement (paiement à la livraison) | cash on delivery | — (money text: use MSA) | الدفع عند الاستلام — proposed | money text, so MSA; the booking flow’s “who pays?” step is in Derja (`app.book.payer.*`, `app.book.value.*`, native review, #149) |
| courier | coursier | courier | اللي باش يوصّلك (native review, #149) | عون التوصيل — proposed | never “livreur” in French UI. Customer screens only: staff screens and courier app: الليفرور; past: اللي جا يوصّلك |
| sender | expéditeur | sender | اللي يبعث — proposed | المُرسِل | |
| recipient | destinataire | recipient | اللي باش ياخذو (native review, #149) | المُرسَل إليه | before the word parcel, without the pronoun: اللي باش ياخذ الكولي; landing uses “proche” for the calculator’s recipient |
| time slot | créneau | time slot | الوقت، الموعد (current) | موعد | |
| tracking | suivi | tracking | تابع، تتبّع (current) | تتبّع | |
| tracking link / page | lien de suivi | tracking link | رابط التتبّع — proposed | رابط التتبّع | |
| order | commande | order | طلب / طلبات (current) | طلب | an order is one parcel booking |
| order code | code de commande | order code | رمز الطلب — proposed | رمز الطلب | always in an LTR isolate |
| address | adresse | address | عنوان (current) | عنوان | |
| price | prix | price | — (money text: use MSA) | السعر | |
| delivery fee | frais de livraison | delivery fee | — (money text: use MSA) | معلوم التوصيل — proposed | “معلوم” is the usual Tunisian administrative term for a fee |
| cash | espèces | cash | — (money text: use MSA) | نقدًا (current) | |
| payer, “who pays?” | payeur, « Qui paie ? » | payer, “who pays?” | شكون يخلّص؟ (native review, #149) | المُرسِل أو المُرسَل إليه | options: أنا / اللي باش ياخذو |
| value of the goods | valeur de ce que vous envoyez | value of what you send | قدّاش تسوى الحاجة (native review, #149) | قيمة البضاعة — proposed | never shown to the recipient or the courier as a separate line (ADR 0025 §2) |
| weight | poids | weight | يوزن، كيلو — proposed (#149) | الوزن | brackets: up to 2, 2–5, 5–10, 10–20 kg |
| refund | remboursement | refund | — (money text: use MSA) | استرجاع المبلغ — proposed | do not confuse with COD (contre-remboursement) |
| cancel | annuler | cancel | بطّل — proposed | إلغاء | |
| reschedule | reprogrammer | reschedule | بدّل الموعد — proposed | تغيير الموعد | |
| account | compte | account | حساب — proposed | حساب | |
| sign in / sign out | se connecter / se déconnecter | sign in / sign out | ادخل / اخرج — proposed (customer app #133) | تسجيل الدخول / تسجيل الخروج | |
| phone number | numéro de téléphone | phone number | نومرو التليفون — proposed (#133) | رقم الهاتف | always in an LTR isolate |
| verification code | code de vérification | verification code | الكود — proposed (#133) | رمز التحقق | |
| waitlist | liste d’attente | waitlist | قائمة الانتظار (current) | قائمة الانتظار | |
| shop, seller | boutique, vendeur | shop, seller | حانوت، اللي يبيع — proposed | بائع | landing: “les petites boutiques qui vendent sur les réseaux sociaux” |
| terms of service | conditions d’utilisation | terms of service | — (legal text: use MSA) | شروط الاستخدام | |
| privacy notice | politique de confidentialité | privacy notice | — (legal text: use MSA) | سياسة الخصوصية | |

## Where strings live
App strings are in `lib/i18n/catalogs/{fr,ar,en}.json` (ICU messages, explicit ids such as `app.signInTitle`). The landing page still has its own `copy` dictionary inside `artifacts/dropi/index.html` until it moves to the catalogs. A reviewer edits the JSON files directly. CI checks that all three languages have the same ids and placeholders.

## Native review process
1. Any PR that adds or changes Arabic text says so in its description (“Arabic review needed”), lists the changed keys and requests the native reviewer. Machine-translated Arabic is never merged without this review.
2. The native reviewer (Tunisian Arabic speaker, **to be named in #135**) checks register (Derja or MSA, per the table above), glossary terms and RTL rendering on a phone, then approves the PR or suggests replacements.
3. A new domain term is added to this glossary in the same PR that first uses it.
4. Once the reviewer has signed off a “proposed” entry, remove the “proposed” mark.

## Known inconsistencies in the current landing page (follow-ups, not fixed here)
- The calculator texts (`calculator*`, `currentMethodLabel`, `parcelsLabel`, …) are written in MSA but are UI text, so they should be Derja. To fix with the calculator copy (#123) or when the catalogs are seeded (#134).
- English mixes “package” (hero, steps) and “parcel” (calculator).

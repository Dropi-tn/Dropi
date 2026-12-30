# Booking flow: UX spec (#149)

The customer's core journey in `/app`: send one parcel from **one of their own addresses** to a **recipient typed for this order**, in a standard pickup slot, at a known price, with a clear answer to "who pays?".
- **Target:** under **3 minutes** on a phone for a returning customer whose pickup address is saved.
- **Decisions:** [ADR 0025](../adr/0025-product-decisions-2026-12.md) (#461), points 2, 3, 4 and 6.
- **Status:** this page describes the flow the app builds, and marks what isn't built yet. On `main`: the addresses step, with the pickup from my own addresses and a recipient typed for each order (#463, #491), with the zones filtered by the governorate (#490), who pays (#465, #488), one route per step, so Back keeps the draft (#502), and the weight before the size (#467).
- **Step ids:** `addresses`, `size`, `slot`, `payer`, `confirm`: `STEPS` in `artifacts/web/src/app/book/logic.ts`, and the `step` of [`booking_step_viewed`](../architecture/analytics-events.md).
- **Prototype:** `artifacts/mockup-sandbox/src/components/mockups/booking/BookingFlow.tsx`, a design canvas that is never deployed. Open it with `pnpm --filter @workspace/mockup-sandbox run dev`, then `/preview/booking/BookingFlow`.

Arabic copy follows the [glossary](../i18n-glossary.md): Derja for UI text; terms and the price guarantee stay in MSA. New Arabic strings need the native review of #135 before they go into `lib/i18n/catalogs`.

## Principles
1. **One decision per screen, one primary button**, fixed at the bottom within thumb reach. The flow's own "Retour" button never loses what was chosen.
2. **The price is visible before the customer commits:** on the size step (for each size at the chosen weight), then on the payer and confirm steps. No surprises at the end.
3. **One amount per person.** The recipient's amount is one total, never split into "delivery" and "goods" (ADR 0025 §2).
4. **The server decides:**
   - prices, capacity and the cap on the goods value come from the API (`/v1/config` → `maxCodMillimes`);
   - the client never computes a fee;
   - every API refusal has a screen state below, so no state is a dead end.
5. **Fast on a weak connection:** skeletons, not spinners. Choices stay in memory if the network drops. Booking is retried with the **same `Idempotency-Key`**, so a double tap or a retry never books twice.
6. **Same flow in FR, AR (right-to-left) and EN:**
   - the progress bar and arrows mirror in Arabic;
   - phone numbers, amounts, order codes and times stay left-to-right inside an LTR isolate;
   - digits are Western (0–9).
7. **Accessible:** targets of at least 44 px; each step has a heading, and focus moves to it on step change; errors are announced (`role="alert"`); size pictograms have text labels; no meaning carried by colour alone.

## Entry and preconditions
| Condition | What the customer sees |
|---|---|
| Not signed in | Sign-in (#133), then back to the flow |
| Phone not verified (ADR 0016) | Verify phone (#303), then back |
| `booking` flag off (`/v1/config`) or 503 `booking_disabled` | **Closed state:** "La réservation ouvre bientôt" with a link to the waitlist; no form |
| No saved address | Step 1 asks to add one first (`app.book.needAddress`); the form opens in place (#491), and the new address is saved and selected |

The entry point is the **"Envoyer un colis"** card at the top of the home screen (also *Envoyer* in the app navigation); it opens `/app/book/addresses`. Each step has its own wouter route, `/app/book/<step>` with the step ids above (#502), so the browser and Android back buttons go to the previous step with everything chosen and typed kept; *Retour* does the same.
- A reload, or a link to a later step, lands on the first step whose data is missing.
- The draft lives in memory only. It holds the recipient's name, phone and address, so it is **never** written to the URL, to browser storage or to analytics, and it is gone after a reload (keeping it is out of scope).

## Steps
Five steps: `addresses`, `size`, `slot`, `payer`, `confirm`. The progress bar shows one segment per step and reads "Étape 2 sur 5" (`app.book.progress`). Each step's name comes from `app.book.step.addresses`, `.weightAndSize`, `.slot`, `.payment` and `.confirm`.

### 1. Addresses: `addresses`
Pickup and recipient are on **one screen** (#463), under the heading "Adresses".

**Your name, once (#496).** While the account has no name, the step starts with a notice (*"Avant de réserver, dites-nous votre nom : le coursier vous demandera au ramassage."*, `app.book.needName`) and a one-field form; *Continuer* stays disabled until it is saved. It is asked only once: later it is changed under *Mon compte*. The name becomes the pickup contact of each order (the address label is used for accounts that have none, e.g. orders made before #496).

**"D'où ?"** (`app.book.from`) is the pickup:
- one of **my own** saved addresses (label, or area and governorate), managed in the account (#463);
- **"+ Nouvelle adresse"** opens the address form (#138) **in place** (#491), so the recipient and everything else typed so far stay. Focus moves to the form; *Annuler* closes it and gives focus back. The saved address becomes the pickup when Dropi serves its zone;
- a saved address whose zone isn't served is greyed out with "Zone pas encore desservie".

**"Vers où ?"** (`app.book.to`) is a **recipient form**, typed for each order. A note says so: "Le destinataire n'est pas enregistré dans vos adresses : il sert seulement pour cet envoi." Nothing is offered from the address book.

| Field | Required | Notes |
|---|---|---|
| Name | yes | |
| Phone | yes | Tunisian, 8 digits, any usual spacing, optional +216; left-to-right |
| Governorate | yes | the 24 governorates. Target: only Tunis, Ariana, Ben Arous and Manouba (ADR 0025 §7). Today all 24 are listed, and the governorate narrows the zones (next row) |
| Dropi zone | yes | the active zones from `GET /v1/zones` that cover the governorate, plus any zone with no governorate list (#490). Changing the governorate clears a zone that doesn't cover it, and picks the zone when exactly one covers it. It decides the price (the quote uses `deliveryZoneCode`). There is no geocoding (ADR 0015) |
| Delegation, area, street and number | no | three fields; the prototype shows one |
| Landmark | yes | |
| Map pin | no | later, once the map provider of ADR 0015 is chosen |

- **Errors:** they show on the first "Continuer", and the first one gets the focus. API errors on `dropoff.*` bring the sender back here with the field marked.
- **Zone mismatch:** the API refuses a zone that doesn't cover the governorate, as an error on `dropoff.governorate`, shown on the governorate field as "Cette adresse n’est pas dans la zone choisie" (`app.book.recipient.outsideZone`).
- **Out of area:** `400 out_of_area` on the quote is the safety net.

### 2. Weight and size: `size`
**Weight first (#467, decision #461):** a required choice, "Combien pèse le colis ?", with five options: up to 2 kg, 2–5 kg, 5–10 kg, 10–20 kg (`weightBracket` `w2`, `w5`, `w10`, `w20`) and "Plus de 20 kg", which shows "not accepted yet" and keeps the size cards hidden. Until a weight is chosen the size cards are replaced by "Choisissez d’abord le poids pour voir les prix". Changing the weight re-prices the cards.

Then three size cards with an everyday example and **the price for this route and weight**: three `POST /v1/quotes` calls without `slotId`, run in parallel and loaded as skeletons. If every size answers `out_of_area`: up to 2 kg the route isn't served ("Zone pas encore desservie"); from 2 kg up the alert names the weight instead ("Pas encore disponible pour ce poids sur ce trajet."), since the route may be served at a lighter weight.

A size with no price for the chosen weight is disabled and unchecked. If the weight changes after a size was chosen, the later steps can't be reached (browser Forward included) until the chosen weight and size have a price.

| Size | Pictogram | Limit (confirmed 2026-12-30, #198) | Everyday example |
|---|---|---|---|
| `small` | envelope or small box | up to 30 × 20 × 10 cm | a phone box (shown on the card) |
| `medium` | shoebox | up to 40 × 30 × 20 cm | a shoebox (shown on the card) |
| `large` | moving box | up to 60 × 40 × 40 cm | a cabin suitcase, about 55 × 40 × 20 cm (shown on the card) |

| Weight (#467) | Label | Everyday example |
|---|---|---|
| `w2` | Jusqu'à 2 kg | a book, clothes |
| `w5` | 2 à 5 kg | two pairs of shoes |
| `w10` | 5 à 10 kg | a small suitcase |
| `w20` | 10 à 20 kg | a large suitcase |
| – | Plus de 20 kg | **not accepted yet** |

- The size no longer carries a weight limit: the weight has its own choice.
- A parcel exactly on a limit (5 kg) belongs to the lighter bracket.
- **Over 20 kg** can be tapped, so nobody is left guessing: "Les colis de plus de 20 kg ne sont pas encore acceptés." "Continuer" stays disabled.
- **Price:** each size card shows its price, from `POST /v1/quotes` with the pickup address, the delivery zone, the size and the weight bracket (#467).
- The card shows the familiar object (`app.book.size.*Hint`) first, then the limit as a small hint, "Jusqu’à 30 × 20 × 10 cm" (`app.book.size.dims`, #508). The limits in the table above were confirmed on 2026-12-30 (#198). The dimensions sit in a left-to-right isolate, so they read the same in Arabic. Each example fits its size only: a cabin suitcase fits `large` and not `medium` (#503). The Arabic wording is for native review.

### 3. Time slot: `slot`
- Date chips for **today to +6 days**, in Africa/Tunis time, wrapping onto two lines so all seven are visible without horizontal scrolling (#504).
- Standard windows only, never a typed time: **09:00 – 12:00, 12:00 – 15:00, 15:00 – 18:00**, Monday to Saturday (ADR 0025 §6, #469). They come from `GET /v1/slots`; the screen doesn't hard-code them.
- Hint (not in the app yet): "Le coursier passe à un moment de ce créneau de 3 heures."
- "Plus que 2 places" when few are left. **Full slots** are shown disabled, marked "Complet", rather than hidden.
- **No slot that day** (Sunday, for example): "Pas de créneau ce jour-là."
- The pickup happens in the slot; the delivery time is not promised in the pilot.

### 4. Who pays: `payer`
- **"Qui paie la livraison ?"** with two cards, **Moi** / **Le destinataire**. It is **required and has no default**: "Continuer" stays disabled until one is chosen.
  - **Moi:** in cash, when the courier picks up the parcel.
  - **Le destinataire:** in cash, on delivery.
- The delivery price is shown above, with "Le prix est le même dans les deux cas."
- **Optional:** "Le destinataire me paie aussi ce que j'envoie" opens one amount field, the value of what is sent (`codMillimes`). Maximum `maxCodMillimes` from `/v1/config` (500 TND today), refused inline above it. Help: "Nous vous reversons ce montant après la livraison."
- **The result, one amount per person,** updated as the customer chooses. Example with a delivery at 8 TND and goods worth 85 TND:

| Who pays the delivery | Value of the goods | "Vous payez à l'enlèvement" | "Le destinataire paie à la livraison" |
|---|---|---|---|
| Me | none | 8,000 DT | Rien à payer |
| Me | 85 DT | 8,000 DT | 85,000 DT |
| The recipient | none | (line not shown) | 8,000 DT |
| The recipient | 85 DT | (line not shown) | **93,000 DT**, one total |

- The sums come from the API (`amountDueMillimes`, `pickupFeeMillimes`, #464). Before the order exists, the screen adds the quoted price and the typed value for display only. The server computes what is collected.
- The tracking page and the courier app show the same single amount (#465), never its parts.

### 5. Confirm: `confirm`
- Summary with "Modifier" back to each step: the route (my address → the recipient's area), the recipient (name, phone and landmark, so a mistyped number is seen before booking), size, weight, slot, who pays. Then the delivery price and the same amounts as step 4.
- "Prix garanti jusqu'à <heure>". There's no visible countdown, since it creates pressure.
- Checkbox **"J'accepte les conditions d'utilisation"**, linking to `/terms` in a new tab. It sends `termsVersion` from `/v1/config` (#150).
- Button **"Confirmer la réservation"**. A fresh `Idempotency-Key` is made when this screen opens and reused for every retry from it.
- **After booking**, the app opens the order page (`/app/orders/{id}?booked=1`, #152):
  - "C'est réservé !" and the order code `DRP-XXXXXX`, in an LTR isolate;
  - who pays what, from the server's amounts (`pickupFeeMillimes`, `amountDueMillimes`);
  - **what happens next:** the sender sends the recipient the tracking link and the delivery code with **"Prévenir le destinataire"**, by WhatsApp or by copying the message. Dropi sends no SMS in the pilot ([ADR 0024](../adr/0024-zero-cost-pilot.md)).

## States and errors
Every API answer maps to a state. **Nothing is a dead end.**

| Situation | API | Where | What the customer sees and can do |
|---|---|---|---|
| Loading | – | each step | skeleton of the list or cards; buttons disabled |
| Offline / network error | fetch fails | any step | banner "Pas de connexion. Vos choix sont gardés." + "Réessayer"; booking retries with the same `Idempotency-Key` |
| Zone or route not served | `400 out_of_area` | addresses, size | pickup card greyed out or the zone field in error, "Zone pas encore desservie" + waitlist link |
| Recipient details refused | `400 validation_failed` | confirm | back to **Adresses**, the message on the field named by `details.invalid` |
| Over 20 kg | none (no request sent) | size (#467) | "Les colis de plus de 20 kg ne sont pas encore acceptés." |
| Booking closed | `503 booking_disabled` | any | closed state (see Entry) |
| Slot just filled | `409 slot_full` | confirm | back to **Créneau**, slots refreshed, "Ce créneau vient d'être complet, choisissez-en un autre" |
| Quote expired, same price | `409 quote_expired` | confirm | silent new quote, then book again |
| **Price changed** | `409 quote_expired` + new total ≠ old | confirm | **"Le prix a changé : 7,000 → 8,000 DT"**, "Confirmer au nouveau prix" or "Annuler"; the amounts of step 4 follow; never booked silently at a new price |
| Quote no longer matches (pickup address moved zone, recipient's zone changed) | `409 quote_mismatch` | confirm | new quote; if the price differs, as "Price changed" |
| Quote already used | `409 quote_used` | confirm | new quote and new key; "Votre réservation précédente est dans Mes commandes" if one exists |
| Terms changed | `409 terms_outdated` | confirm | "Les conditions ont changé": link, checkbox unticked, accept again |
| Goods value above the cap | `400 cod_too_high` | payer | inline on the amount field |
| Too many tries | `429 rate_limited` | any | "Trop d'essais. Réessayez dans N min." (`Retry-After`) |
| Unexpected | `5xx` | any | "Un problème est survenu. Réessayer"; the request id is in the console, never shown as text |

## Copy (key → FR / EN / AR)
The keys of `lib/i18n/catalogs`:
- **Where** says where each string is: `main` or **proposed** (not in a catalog yet).
- The Arabic is the wording after #483 (#501): recipient اللي باش ياخذو, courier اللي باش يوصّلك, pickup يهزّ الكولي.
- Arabic is **Derja**, or **MSA** where marked. New Arabic strings get the native review (#149) before they go into a catalog.

| Key | FR | EN | AR | Where |
|---|---|---|---|---|
| `app.book.cta` | Envoyer un colis | Send a parcel | ابعث كولي | main |
| `app.book.step.addresses` | Adresses | Addresses | العناوين | main |
| `app.book.from` | D’où ? | From where? | منين؟ | main |
| `app.book.newAddress` | + Nouvelle adresse | + New address | + عنوان جديد | main |
| `app.book.needAddress` | Ajoutez d’abord votre adresse : c’est là que le coursier vient chercher le colis. | First add your address: it’s where the courier picks up the parcel. | زيد عنوانك قبل: منّو يجي اللي باش يوصّلك يهزّ الكولي. | main |
| `app.book.notServed` | Zone pas encore desservie | Not served yet | المنطقة هذي مازلنا ما نوصلولهاش | main |
| `app.book.to` | Vers où ? | Where to? | لوين؟ | main |
| `app.book.recipient.notSaved` | Le destinataire n’est pas enregistré dans vos adresses : il sert seulement pour cet envoi. | The recipient isn’t saved to your addresses: it’s used for this delivery only. | اللي باش ياخذو ما يتسجّلش في العناوين متاعك: يستعمل كان للبعثة هذي. | main |
| `app.book.recipient.outsideZone` | Cette adresse n’est pas dans la zone choisie. Choisissez la zone de cette adresse. | This address isn’t in the chosen zone. Choose the zone of this address. | عنوان اللي باش ياخذو موش في المنطقة اللي اخترتها. اختار المنطقة متاع العنوان هذا. | main |
| `app.book.recipient.name` | Nom du destinataire | Recipient’s name | اسم اللي باش ياخذو | main |
| `app.book.recipient.phone` | Téléphone du destinataire | Recipient’s phone | نومرو اللي باش ياخذو | main |
| `app.book.recipient.zoneHint` | La zone Dropi la plus proche de l’adresse du destinataire. Le prix en dépend. | The Dropi zone closest to the recipient’s address. The price depends on it. | منطقة Dropi الأقرب لعنوان اللي باش ياخذو. السوم يتبدّل حسبها. | main |
| `app.book.recipient.zonePick` | Choisir une zone | Choose a zone | اختار منطقة | main |
| `app.book.recipient.summary` | Destinataire | Recipient | اللي باش ياخذو | main |
| `app.book.step.weightAndSize` | Poids et taille | Weight and size | الوزن والقياس | main |
| `app.book.weight.legend` | Combien pèse le colis ? | How much does the parcel weigh? | قدّاش يوزن الكولي؟ | main |
| `app.book.weight.hint` | Le prix dépend de la taille et du poids. | The price depends on the size and the weight. | السوم يتحسب على القياس والوزن. | main |
| `app.book.weight.first` | Choisissez d’abord le poids pour voir les prix. | Choose the weight first to see the prices. | اختار الوزن قبل باش تشوف الأسوام. | main |
| `app.book.weight.over` | Plus de 20 kg | Over 20 kg | أكثر من 20 كغ | main |
| `app.book.weight.overNotice` | Les colis de plus de 20 kg ne sont pas encore acceptés. | Parcels over 20 kg are not accepted yet. | الكولي اللي يفوت 20 كغ ما نقبلوهوش توّا. | main |
| `app.book.weight.notServed` | Pas encore disponible pour ce poids sur ce trajet. | Not available for this weight on this route yet. | الوزن هذا مازال موش متوفّر في الثنية هذي. | main |
| `app.book.step.size` | Quelle taille ? | What size? | قدّاش قياس الكولي؟ | main |
| `app.orderSizeSmall` / `Medium` / `Large` | Petit / Moyen / Grand | Small / Medium / Large | صغير / متوسط / كبير | main |
| `app.book.size.smallHint` | Téléphone, vêtements | Phone, clothes | تليفون، حوايج | main |
| `app.book.size.mediumHint` | Chaussures, petit appareil | Shoes, small appliance | صبابط، ماكينة صغيرة | main |
| `app.book.size.largeHint` | Couette, plusieurs articles | Duvet, several items | كوفرتة، برشا حاجات | main |
| `app.book.size.unavailable` | Indisponible sur ce trajet | Not available on this route | موش متوفّر في الثنية هذي | main |
| `app.book.price.delivery` | Prix de la livraison | Delivery price | سعر التوصيل | main |
| `app.book.price.until` | Prix garanti jusqu’à {time} | Price guaranteed until {time} | السعر مضمون حتى الساعة {time} (MSA) | main |
| `app.book.step.slot` | Quand passe le coursier ? | When should the courier come? | وقتاش يجي اللي باش يوصّلك؟ | main |
| `app.book.slot.hint` | Le coursier passe à un moment de ce créneau de 3 heures. | The courier comes at some point in this 3-hour window. | يجي في أي وقت وسط الـ 3 سوايع هاذم. | proposed |
| `app.book.slot.full` | Complet | Full | كامل | main |
| `app.book.slot.fewLeft` | Plus que {n} places | Only {n} left | مازال {n} بلايص | main |
| `app.book.slot.none` | Pas de créneau ce jour-là. | No time slot that day. | ما فماش موعد في النهار هذا. | main |
| `app.book.slot.justFull` | Ce créneau vient d’être complet, choisissez-en un autre. | This slot just filled up, please choose another one. | الموعد هذا تعمّر توّا، اختار موعد آخر. | main |
| `app.book.step.payment` | Paiement | Payment | الخلاص | main |
| `app.book.step.payer` | Qui paie la livraison ? | Who pays the delivery? | شكون يخلّص التوصيل؟ | main |
| `app.book.payer.samePrice` | Le prix est le même dans les deux cas. | The price is the same either way. | السعر هو بيدو في الحالتين. | main |
| `app.book.payer.sender` | Moi | Me | أنا | main |
| `app.book.payer.senderHint` | en espèces, quand le coursier prend le colis | in cash, when the courier picks up the parcel | كاش، كي يجي اللي باش يوصّلك يهزّ الكولي | main |
| `app.book.payer.recipient` | Le destinataire | The recipient | اللي باش ياخذو | main |
| `app.book.payer.recipientHint` | en espèces, à la livraison | in cash, on delivery | كاش، كي يوصلو الكولي | main |
| `app.book.value.on` | Le destinataire me paie aussi ce que j’envoie (facultatif) | The recipient also pays me for what I’m sending (optional) | اللي باش ياخذو يخلّصني زادة في الحاجة (اختياري) | main |
| `app.book.value.amount` | Valeur de ce que vous envoyez (DT) | Value of what you send (TND) | قدّاش تسوى الحاجة اللي باش تبعثها؟ (د.ت) | main |
| `app.book.value.help` | Nous vous reversons ce montant après la livraison. | We pay you this amount after the delivery. | المبلغ هذا يرجعلك بعد ما يوصل الكولي. | main |
| `app.book.value.invalid` | Entrez un montant, par exemple 85 ou 85,500. | Enter an amount, for example 85 or 85.500. | اكتب مبلغ، مثلا 85 ولا 85,500. | main |
| `app.book.value.max` | Maximum {max}. | Maximum {max}. | أقصى حاجة {max} | main |
| `app.book.value.tooHigh` | Le montant dépasse le maximum de {max}. | The amount is above the maximum of {max}. | المبلغ فات {max} | main |
| `app.book.pay.sender` | Vous payez à l’enlèvement | You pay at pickup | إنت تخلّص كي يجي يهزّ الكولي | main |
| `app.book.pay.recipient` | Le destinataire paie à la livraison | The recipient pays on delivery | اللي باش ياخذو يخلّص كي يوصلو الكولي | main |
| `app.book.pay.nothing` | Rien à payer | Nothing to pay | ما فمّا شي باش يتخلّص | main |
| `app.book.step.confirm` | Vérifiez et confirmez | Check and confirm | ثبّت وأكّد | main |
| `app.book.terms` | J’accepte les conditions d’utilisation. | I accept the terms of service. | أوافق على شروط الاستخدام. (MSA, legal) | main |
| `app.book.confirm` | Confirmer la réservation | Confirm booking | أكّد الحجز | main |
| `app.book.priceChanged` | Le prix a changé : {old} {arrow} {new} | The price changed: {old} {arrow} {new} | تغيّر السعر: {old} {arrow} {new} (MSA) | main |
| `app.book.offline` | Vos choix sont gardés. | Your choices are kept. | اختياراتك محفوظة. | main |
| `app.book.closed` | La réservation ouvre bientôt. | Booking opens soon. | الحجز يتحلّ قريب. | main |
| `app.book.done.title` | C’est réservé ! | Booked! | تسجّل الحجز! | main |
| `app.book.done.next` | Le coursier passe pendant le créneau. Envoyez au destinataire le lien de suivi et son code de livraison (bouton ci-dessous). | The courier comes during the slot. Send the recipient the tracking link and their delivery code (button below). | اللي باش يوصّلك يجي في الموعد. ابعث للّي باش ياخذو رابط التتبّع والكود متاع التوصيل (البوطون اللوطة). | main |

**Weight (#467):** the bracket labels are `app.orderWeightW2` … `app.orderWeightW20`, shared with the order page. The everyday examples of the weight table above are **proposed** for #467.

**No longer used:**
- `app.book.needAddresses` and `app.book.sameAddress` (#463).
- `app.book.step.price`, `app.book.step.cod`, `app.book.price.total`, `app.book.cod.*`, `app.orderCod` and `app.orderCodNone` (#465). The old help text said the whole amount collected goes to the sender, which is wrong when the recipient also pays the delivery.

## Moderated test (acceptance criterion of #149)
**Who:** 5 people, mixing senders who use social-media shops and people sending to family; at least 2 sessions in Arabic and 1 on a low-end Android phone. **This needs a person to recruit and moderate**; the full pilot plan (real app, recipients, TalkBack) is [pilot-usability-test.md](pilot-usability-test.md) (#168).

**Script** (prototype in a phone browser, think aloud, about 20 min):
1. "Envoyez une paire de chaussures (1 kg) depuis chez vous à votre sœur à La Marsa, demain matin. C'est vous qui payez la livraison." The moderator gives a card with a **made-up** name, phone and landmark. Measures **time to booked**; target under 3 min, typing the recipient included. The pickup address is already saved in the prototype.
2. "Même envoi, mais votre sœur paie la livraison, et elle vous doit aussi 85 DT pour les chaussures. Combien va-t-elle payer ? Combien allez-vous recevoir ?" Measures whether the single amount is understood.
3. The moderator switches the prototype to **Créneau complet** and **Prix changé** (state panel), then asks "Que se passe-t-il ? Que faites-vous ?"
4. Debrief:
   - "Qu'est-ce qui était le moins clair ?"
   - "Le prix vous paraît-il juste ?" (perceived price, not the price itself)
   - "Pour la taille et le poids, qu'avez-vous choisi et pourquoi ?"

**Findings template** (one comment per session in #149):

```
Session N — language, device, profile
Task 1 time: m:ss · completed: yes / with help / no
Task 2 who pays and one amount understood: yes / partly / no — quote:
Task 3 recovery: slot full ok? price change ok? — quote:
Top 3 problems (severity 1-3):
Quotes worth keeping:
```

## Open questions
- **Q1 (closed by ADR 0025 §2):** every customer may ask the recipient to pay for what they send, up to the cap.
- **Q2 (closed 2026-12-30, #198):** the size limits are the ones in the size table; they are shown on the cards (#508).
- **Q3:** whether pickup notes ("Sonner au 2e étage") belong in this flow or in the address form (#138). Proposed: the address form, since the API has no order note field.
- **Q4:** where the sender learns about the return fee (half the delivery price after three failed attempts, ADR 0025 §5). Proposed: one line on the confirm step, with a link to the terms. Not in the prototype; to decide with #468.

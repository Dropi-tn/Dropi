# Booking flow: UX spec (#149)

The customer's core journey in `/app`: send one parcel from **one of their own addresses** to a **recipient typed for this order**, in a standard pickup slot, at a known price, with a clear answer to "who pays?".
- **Target:** under **3 minutes** on a phone for a returning customer whose pickup address is saved.
- **Decisions:** [ADR 0025](../adr/0025-product-decisions-2026-12.md) (#461), points 2, 3, 4 and 6.
- **Status:** this page describes the **target** flow. The app still has the first version (#151): two saved addresses, no weight, no payer. The screens change with #463 (addresses), #465 (who pays) and #467 (weight), after the API: #462, #464, #466 and #469.
- **Prototype:** `artifacts/mockup-sandbox/src/components/mockups/booking/BookingFlow.tsx`, a design canvas that is never deployed. Open it with `pnpm --filter @workspace/mockup-sandbox run dev`, then `/preview/booking/BookingFlow`.

Arabic copy follows the [glossary](../i18n-glossary.md): Derja for UI text; terms and the price guarantee stay in MSA. New Arabic strings need the native review of #135 before they go into `lib/i18n/catalogs`.

## Principles
1. **One decision per screen, one primary button**, fixed at the bottom within thumb reach. "Back" never loses what was chosen.
2. **The price is visible before the customer commits:** on the parcel step, as soon as size and weight are chosen, then on the payer and confirm steps. No surprises at the end.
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
| No saved address | Step 1 opens directly on "Add one of my addresses" (#138); the new address is saved and selected |

The entry point is the **"Envoyer un colis"** button on the home screen. The flow uses wouter routes `/app/book/<step>`, so the browser and Android back buttons work. The draft lives in memory only. It now holds the recipient's name, phone and address, so it is **never** written to the URL, to browser storage or to analytics, and it is gone after a reload.

## Steps
Progress bar: **Départ · Destinataire · Colis · Créneau · Paiement · Confirmer** (`from`, `to`, `parcel`, `slot`, `payer`, `confirm`).

The analytics dictionary still lists the steps of the first version ([`booking_step_viewed`](../architecture/analytics-events.md)). It changes in the same PR as the screens.

### 1. Pickup: `from`
- **"D'où part le colis ?"**: the customer's **own** saved addresses (label, area and landmark), managed from their account (#463). Default: the last one used for pickup.
- **"+ Ajouter une de mes adresses"** opens the address form (#138) and comes back with the new address selected. It is saved to the account. The form no longer asks for a recipient.
- **Zone not served:** the address is greyed out with "Zone pas encore desservie" (from `GET /v1/zones`).

### 2. Recipient: `to`
**"À qui et où livrer ?"**: a form, typed for each order. The hint says so: "Pour cet envoi seulement : rien n'est ajouté à vos adresses." Nothing is offered from the address book.

| Field | Required | Notes |
|---|---|---|
| Name | yes | |
| Phone | yes | Tunisian, 8 digits, any usual spacing, optional +216; left-to-right |
| Governorate | yes | only Tunis, Ariana, Ben Arous and Manouba: "Pour l'instant, nous livrons dans le Grand Tunis." |
| Dropi zone | yes | the zones of that governorate; preselected when there is only one. There is no geocoding (ADR 0015) |
| Area, street and number | no | one field in the prototype; the API keeps `delegation`, `area` and `street` apart |
| Landmark | yes | "Par exemple : en face de la poste, porte bleue" |
| Map pin | no | later, once the map provider of ADR 0015 is chosen |

"Continuer" stays enabled. With a missing or wrong field, each one gets its message and the focus goes to the first.

### 3. Parcel: `parcel`
Size **and** weight, on one screen; both are required and neither has a default.

| Size | Pictogram | Limit (**proposed, to confirm with ops, #198**) | Everyday example |
|---|---|---|---|
| `small` | envelope or small box | up to 30 × 20 × 10 cm | phone box, clothes in a bag |
| `medium` | shoebox | up to 40 × 30 × 20 cm | shoes, small appliance |
| `large` | moving box | up to 60 × 40 × 40 cm | duvet, several items |

| Weight | Label | Everyday example |
|---|---|---|
| `w2` | Jusqu'à 2 kg | a book, clothes |
| `w5` | 2 à 5 kg | two pairs of shoes |
| `w10` | 5 à 10 kg | a small suitcase |
| `w20` | 10 à 20 kg | a large suitcase |
| – | Plus de 20 kg | **not accepted yet** |

- The size no longer carries a weight limit: the weight has its own choice.
- A parcel exactly on a limit (5 kg) belongs to the lighter bracket.
- **Over 20 kg** can be tapped, so nobody is left guessing: "Nous n'acceptons pas encore les colis de plus de 20 kg." "Continuer" stays disabled.
- **Price:** until a weight is chosen, each size card shows "dès 7,000 DT" (the `w2` price). Then it shows the exact price for that weight, and the chosen price appears at the bottom. Prices come from `POST /v1/quotes` with the pickup address, the delivery zone, the size and the weight bracket.

### 4. Time slot: `slot`
- Date chips for **today to +6 days**, in Africa/Tunis time.
- Standard windows only, never a typed time: **09:00 – 12:00, 12:00 – 15:00, 15:00 – 18:00**, Monday to Saturday (ADR 0025 §6, #469). They come from `GET /v1/slots`; the screen doesn't hard-code them.
- Hint: "Le coursier passe à un moment de ce créneau de 3 heures."
- "Plus que 2 places" when few are left. **Full slots** are shown disabled, marked "Complet", rather than hidden.
- **No slot that day** (Sunday, for example): "Pas de créneau ce jour-là."
- The pickup happens in the slot; the delivery time is not promised in the pilot.

### 5. Who pays: `payer`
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

### 6. Confirm: `confirm`
- Summary with "Modifier" back to each step: pickup, recipient (name, phone, zone, landmark), size and weight, slot, who pays. Then the delivery price and the same amounts as step 5.
- "Prix garanti jusqu'à <heure>". There's no visible countdown, since it creates pressure.
- Checkbox **"J'accepte les conditions d'utilisation"**, linking to `/terms` in a new tab. It sends `termsVersion` from `/v1/config` (#150).
- Button **"Confirmer la réservation"**. A fresh `Idempotency-Key` is made when this screen opens and reused for every retry from it.
- **Success screen:**
  - the order code `DRP-XXXXXX`, in an LTR isolate, with "Copier";
  - who pays what;
  - **what happens next:** the sender sends the recipient the tracking link and the delivery code, by WhatsApp or by copying the message. Dropi sends no SMS in the pilot ([ADR 0024](../adr/0024-zero-cost-pilot.md));
  - buttons **"Voir mes commandes"** (#152) and **"Envoyer un autre colis"**.

## States and errors
Every API answer maps to a state. **Nothing is a dead end.**

| Situation | API | Where | What the customer sees and can do |
|---|---|---|---|
| Loading | – | each step | skeleton of the list or cards; buttons disabled |
| Offline / network error | fetch fails | any step | banner "Pas de connexion. Vos choix sont gardés." + "Réessayer"; booking retries with the same `Idempotency-Key` |
| Zone or route not served | `400 out_of_area` | from, to, parcel | pickup card greyed out or the zone field in error, "Zone pas encore desservie" + waitlist link |
| Recipient details refused | `400 validation_failed` | confirm | back to **Destinataire**, the message on the field named by `details.invalid` |
| Over 20 kg | none (no request sent) | parcel | "Nous n'acceptons pas encore les colis de plus de 20 kg" |
| Booking closed | `503 booking_disabled` | any | closed state (see Entry) |
| Slot just filled | `409 slot_full` | confirm | back to **Créneau**, slots refreshed, "Ce créneau vient d'être complet, choisissez-en un autre" |
| Quote expired, same price | `409 quote_expired` | confirm | silent new quote, then book again |
| **Price changed** | `409 quote_expired` + new total ≠ old | confirm | **"Le prix a changé : 7,000 → 8,000 DT"**, "Confirmer au nouveau prix" or "Annuler"; the amounts of step 5 follow; never booked silently at a new price |
| Quote no longer matches (pickup address moved zone, recipient's zone changed) | `409 quote_mismatch` | confirm | new quote; if the price differs, as "Price changed" |
| Quote already used | `409 quote_used` | confirm | new quote and new key; "Votre réservation précédente est dans Mes commandes" if one exists |
| Terms changed | `409 terms_outdated` | confirm | "Les conditions ont changé": link, checkbox unticked, accept again |
| Goods value above the cap | `400 cod_too_high` | payer | inline on the amount field |
| Too many tries | `429 rate_limited` | any | "Trop d'essais. Réessayez dans N min." (`Retry-After`) |
| Unexpected | `5xx` | any | "Un problème est survenu. Réessayer"; the request id is in the console, never shown as text |

## Copy (key → FR / EN / AR)
Keys are proposals for `lib/i18n/catalogs`. Arabic is **Derja**, or **MSA** where marked. **New** = to be checked in the native review of this version; the other strings were already reviewed (#149).

| Key | FR | EN | AR | |
|---|---|---|---|---|
| `app.book.cta` | Envoyer un colis | Send a parcel | ابعث كولي | |
| `app.book.step.from` | D’où part le colis ? | Where do we pick it up? | منين نهزّو الكولي؟ | New |
| `app.book.from.hint` | Vos adresses uniquement. Gérez-les dans votre compte. | Your own addresses only. Manage them in your account. | عناوينك إنت برك. تنجم تبدّلهم من حسابك. | New |
| `app.book.newAddress` | + Ajouter une de mes adresses | + Add one of my addresses | + زيد عنوان متاعك | New |
| `app.book.notServed` | Zone pas encore desservie | Not served yet | المنطقة هذي مازلنا ما نوصلولهاش | |
| `app.book.step.to` | À qui et où livrer ? | Who receives it, and where? | لشكون ولوين نوصّلوه؟ | New |
| `app.book.to.hint` | Pour cet envoi seulement : rien n’est ajouté à vos adresses. | For this parcel only: nothing is added to your addresses. | للكولي هذا برك: ما يتزاد شي في عناوينك. | New |
| `app.book.to.name` | Nom du destinataire | Recipient’s name | اسم اللي باش ياخذو | New |
| `app.book.to.phone` | Téléphone du destinataire | Recipient’s phone | نومرو اللي باش ياخذو | New |
| `app.book.to.area` | Quartier, rue et numéro (facultatif) | Area, street and number (optional) | الحومة، النهج والنومرو (اختياري) | New |
| `app.book.to.landmarkHint` | Par exemple : en face de la poste, porte bleue | For example: opposite the post office, blue door | مثلا: قدّام البوسطة، الباب الأزرق | New |
| `app.book.to.onlyGrandTunis` | Pour l’instant, nous livrons dans le Grand Tunis. | For now, we deliver in Grand Tunis. | توّا نوصّلو كان في تونس الكبرى. | New |
| `app.book.to.required` | Ce champ est obligatoire. | This field is required. | لازم تعمّر هذي. | New |
| `app.book.step.size` | Quelle taille ? | What size? | قدّاش قياس الكولي؟ | |
| `app.book.size.small` | Petit | Small | صغير | |
| `app.book.size.medium` | Moyen | Medium | متوسط | |
| `app.book.size.large` | Grand | Large | كبير | |
| `app.book.size.priceFrom` | dès {price} | from {price} | من {price} | New |
| `app.book.step.weight` | Combien pèse-t-il ? | How heavy is it? | قدّاش يوزن؟ | New |
| `app.book.weight.w2` | Jusqu’à 2 kg | Up to 2 kg | حتى 2 كيلو | New |
| `app.book.weight.w2Hint` | un livre, des vêtements | a book, clothes | كتاب، حوايج | New |
| `app.book.weight.w5` | 2 à 5 kg | 2 to 5 kg | من 2 لـ 5 كيلو | New |
| `app.book.weight.w5Hint` | deux paires de chaussures | two pairs of shoes | زوز صبابط | New |
| `app.book.weight.w10` | 5 à 10 kg | 5 to 10 kg | من 5 لـ 10 كيلو | New |
| `app.book.weight.w10Hint` | une petite valise | a small suitcase | فاليجة صغيرة | |
| `app.book.weight.w20` | 10 à 20 kg | 10 to 20 kg | من 10 لـ 20 كيلو | New |
| `app.book.weight.w20Hint` | une grande valise | a large suitcase | فاليجة كبيرة | |
| `app.book.weight.over` | Plus de 20 kg | Over 20 kg | أكثر من 20 كيلو | New |
| `app.book.weight.notAccepted` | Pas encore accepté | Not accepted yet | مازلنا ما نقبلوهش | New |
| `app.book.weight.overHelp` | Nous n’acceptons pas encore les colis de plus de 20 kg. | We don’t accept parcels over 20 kg yet. | الكولي اللي يوزن أكثر من 20 كيلو مازلنا ما نقبلوهش. | New |
| `app.book.price.delivery` | Prix de la livraison | Delivery price | سعر التوصيل | New |
| `app.book.price.until` | Prix garanti jusqu’à {time} | Price guaranteed until {time} | السعر مضمون حتى الساعة {time} (MSA) | |
| `app.book.step.slot` | Quand passe le coursier ? | When should the courier come? | وقتاش يجي اللي باش يوصّلك؟ | |
| `app.book.slot.hint` | Le coursier passe à un moment de ce créneau de 3 heures. | The courier comes at some point in this 3-hour window. | يجي في أي وقت وسط الـ 3 سوايع هاذم. | New |
| `app.book.slot.full` | Complet | Full | كامل | |
| `app.book.slot.fewLeft` | Plus que {n} places | Only {n} left | مازال {n} بلايص | |
| `app.book.slot.none` | Pas de créneau ce jour-là. | No time slot that day. | ما فماش موعد في النهار هذا. | |
| `app.book.step.payer` | Qui paie la livraison ? | Who pays the delivery? | شكون يخلّص التوصيل؟ | |
| `app.book.payer.samePrice` | Le prix est le même dans les deux cas. | The price is the same either way. | السعر هو بيدو في الحالتين. | |
| `app.book.payer.sender` | Moi | Me | أنا | New |
| `app.book.payer.senderHint` | en espèces, quand le coursier prend le colis | in cash, when the courier picks up the parcel | كاش، كي يجي اللي باش يوصّلك يهزّ الكولي | New |
| `app.book.payer.recipient` | Le destinataire | The recipient | اللي باش ياخذو | New |
| `app.book.payer.recipientHint` | en espèces, à la livraison | in cash, on delivery | كاش، كي يوصلو الكولي | New |
| `app.book.value.on` | Le destinataire me paie aussi ce que j’envoie (facultatif) | The recipient also pays me for what I’m sending (optional) | اللي باش ياخذو يخلّصني زادة في السلعة (اختياري) | New |
| `app.book.value.amount` | Valeur de ce que vous envoyez (DT) | Value of what you send (TND) | قدّاش تسوى الحاجة اللي باش تبعثها؟ (د.ت) | |
| `app.book.value.help` | Nous vous reversons ce montant après la livraison. | We pay you this amount after the delivery. | المبلغ هذا يرجعلك بعد ما يوصل الكولي. | New |
| `app.book.value.invalid` | Entrez un montant, par exemple 85 ou 85,500. | Enter an amount, for example 85 or 85.500. | اكتب مبلغ، مثلا 85 ولا 85,500. | New |
| `app.book.pay.sender` | Vous payez à l’enlèvement | You pay at pickup | إنت تخلّص كي نهزّو الكولي | New |
| `app.book.pay.recipient` | Le destinataire paie à la livraison | The recipient pays on delivery | اللي باش ياخذو يخلّص كي يوصلو الكولي | New |
| `app.book.pay.nothing` | Rien à payer | Nothing to pay | ما يخلّص شي | New |
| `app.book.step.confirm` | Vérifiez et confirmez | Check and confirm | ثبّت وأكّد | |
| `app.book.terms` | J’accepte les conditions d’utilisation | I accept the terms of service | أوافق على شروط الاستخدام (MSA, legal) | |
| `app.book.confirm` | Confirmer la réservation | Confirm booking | أكّد الحجز | |
| `app.book.done.title` | C’est réservé ! | Booked! | تسجّل الحجز! | |
| `app.book.done.next` | Le coursier passe pendant le créneau. Envoyez au destinataire le lien de suivi et son code de livraison. | The courier comes during the slot. Send the recipient the tracking link and their delivery code. | اللي باش يوصّلك يجي في الموعد. ابعث للي باش ياخذو رابط التتبّع والكود متاع التوصيل. | New |
| `app.book.priceChanged` | Le prix a changé : {old} → {new} | The price changed: {old} → {new} | تغيّر السعر: {old} ← {new} (MSA) | |
| `app.book.offline` | Pas de connexion. Vos choix sont gardés. | No connection. Your choices are kept. | ما فماش كونكسيون. اختياراتك محفوظة. | |
| `app.book.closed` | La réservation ouvre bientôt | Booking opens soon | الحجز يتحلّ قريب | |

Progress bar labels:

| Step | FR | EN | AR (New, except الخلاص: reviewed) |
|---|---|---|---|
| `from` | Départ | Pickup | منين |
| `to` | Destinataire | Recipient | لشكون |
| `parcel` | Colis | Parcel | الكولي |
| `slot` | Créneau | Time slot | الموعد |
| `payer` | Paiement | Payment | الخلاص |
| `confirm` | Confirmer | Confirm | أكّد |

**No longer used:** `app.book.needAddresses`, `app.book.sameAddress`, `app.book.step.addresses`, `app.book.step.price`, `app.book.step.cod`, `app.book.cod.question`, `app.book.cod.yes`, `app.book.cod.no`, `app.book.cod.amount` and `app.book.cod.help`. The old help text said the whole amount collected goes to the sender, which is wrong when the recipient also pays the delivery.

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
- **Q2:** the size limits in the size table (ops, #198).
- **Q3:** whether pickup notes ("Sonner au 2e étage") belong in this flow or in the address form (#138). Proposed: the address form, since the API has no order note field.
- **Q4:** where the sender learns about the return fee (half the delivery price after three failed attempts, ADR 0025 §5). Proposed: one line on the confirm step, with a link to the terms. Not in the prototype; to decide with #468.

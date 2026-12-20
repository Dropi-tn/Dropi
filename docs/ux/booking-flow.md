# Booking flow: UX spec (#149)

The customer's core journey in `/app`: book the pickup of one parcel, from a saved address to a recipient's address, in a time slot, at a known price, optionally with cash on delivery (COD).
- **Target:** under **3 minutes** on a phone for a returning customer with saved addresses.
- **Build:** the screens are #151 (UI); the API exists (`/v1/addresses`, `/v1/zones`, `/v1/slots`, `/v1/quotes`, `/v1/orders`).
- **Prototype:** `artifacts/mockup-sandbox/src/components/mockups/booking/BookingFlow.tsx`, a design canvas that is never deployed. Open it with `pnpm --filter @workspace/mockup-sandbox run dev`, then `/preview/booking/BookingFlow`.

Arabic copy follows the [glossary](../i18n-glossary.md): Derja for UI text, MSA for money text. **All Arabic below needs the native review of #135** before it goes into `lib/i18n/catalogs`.

## Principles
1. **One decision per screen, one primary button**, fixed at the bottom within thumb reach. "Back" never loses what was chosen.
2. **The price is visible before the customer commits:** on the size cards (one quote per size), then as a breakdown. No surprises at the confirmation step.
3. **The server decides:**
   - prices, capacity and the COD cap come from the API (`/v1/config` → `maxCodMillimes`);
   - the client never computes a fee;
   - every API refusal has a screen state below, so no state is a dead end.
4. **Fast on a weak connection:** skeletons, not spinners. Choices stay in memory if the network drops. Booking is retried with the **same `Idempotency-Key`**, so a double tap or a retry never books twice.
5. **Same flow in FR, AR (right-to-left) and EN:**
   - the progress bar and arrows mirror in Arabic;
   - phone numbers, amounts, order codes and times stay left-to-right inside an LTR isolate;
   - digits are Western (0–9).
6. **Accessible:** targets of at least 44 px; each step has a heading, and focus moves to it on step change; errors are announced (`role="alert"`); size pictograms have text labels; no meaning carried by colour alone.

## Entry and preconditions
| Condition | What the customer sees |
|---|---|
| Not signed in | Sign-in (#133), then back to the flow |
| Phone not verified (ADR 0016) | Verify phone (#303), then back |
| `booking` flag off (`/v1/config`) or 503 `booking_disabled` | **Closed state:** "La réservation ouvre bientôt" with a link to the waitlist; no form |
| No saved address | Step 1 opens directly on "Add a pickup address" (#138) |

The entry point is the **"Envoyer un colis"** button on the home screen. The flow uses wouter routes `/app/book/<step>`, so the browser and Android back buttons work. The draft lives in memory: address ids, size, slot and COD, no personal data.

## Steps
Progress bar: **Adresses · Poids et taille · Créneau · Prix · Paiement · Confirmer** (the step is still named `size`; its size cards keep the heading "Quelle taille ?", #467). The analytics events use the same step names ([dictionary](../architecture/analytics-events.md)).

### 1. Addresses: `addresses`
Updated for ADR 0025 (#463): saved addresses are the sender's own; the recipient is typed for each booking.
- **Your name, once (#496).** While the account has no name, the step starts with a notice (*"Avant de réserver, dites-nous votre nom : le coursier vous demandera au ramassage."*, `app.book.needName`) and a one-field form; *Continuer* stays disabled until it is saved. It is asked only once: later it is changed under *Mon compte*. The name becomes the pickup contact of each order (the address label is used for accounts that have none, e.g. orders made before #496).
- **"D'où ?"** is the pickup: one of **my addresses** (label, or area and governorate), with **"+ Nouvelle adresse"** to add one: the address form (#138) opens **in place** (#491), so the recipient and everything else typed so far stay. Focus moves to the form; *Annuler* closes it and gives focus back. The saved address is picked as the pickup when Dropi serves its zone.
- **"Vers où ?"** is a **recipient form**, never saved to my addresses (a note says so):
  - name, phone (8 Tunisian digits), governorate, landmark and the Dropi zone are required;
  - delegation, area and street are optional;
  - the zone decides the price (the quote uses `deliveryZoneCode`);
  - only the zones that cover the typed governorate are offered (#490), and the only one is picked for the sender. A zone that no longer covers it is cleared. The API refuses a mismatch with `dropoff.governorate`, shown as "Cette adresse n’est pas dans la zone choisie".
- **Errors:** the recipient's errors show on the first "Suivant", and the first one gets the focus. Errors from the API on `dropoff.*` bring the sender back here with the field marked.
- **Out of area:** a saved address whose zone isn't served shows its card greyed out with "Zone pas encore desservie". The recipient's zone is picked from `GET /v1/zones` (the active zones). `400 out_of_area` on the quote is the safety net.

### 2. Weight and size: `size`
**Weight first (#467, decision #461):** a required choice, "Combien pèse le colis ?", with five options: up to 2 kg, 2–5 kg, 5–10 kg, 10–20 kg (`weightBracket` `w2`, `w5`, `w10`, `w20`) and "Plus de 20 kg", which shows "not accepted yet" and keeps the size cards hidden. Until a weight is chosen the size cards are replaced by "Choisissez d’abord le poids pour voir les prix". Changing the weight re-prices the cards.

Then three size cards with a pictogram, a plain-words limit and **the price for this route and weight**: three `POST /v1/quotes` calls without `slotId`, run in parallel and loaded as skeletons. If every size answers `out_of_area`: up to 2 kg the route isn't served ("Zone pas encore desservie"); from 2 kg up the alert names the weight instead ("Pas encore disponible pour ce poids sur ce trajet."), since the route may be served at a lighter weight.

> **To settle with #198:** the weights in the size limits below predate decision #461, which prices weight separately up to 20 kg. Until ops confirm, the app shows the size examples without their weight caps.

| Size | Pictogram | Limit (**proposed, to confirm with ops, #198**) | Everyday example |
|---|---|---|---|
| `small` | envelope or small box | up to 30 × 20 × 10 cm, up to 2 kg | phone box, cosmetics, clothes in a bag |
| `medium` | shoebox | up to 40 × 30 × 20 cm, up to 5 kg | shoes, small appliance |
| `large` | moving box | up to 60 × 40 × 40 cm, up to 15 kg | duvet, several items |

- Helper link **"Comment choisir ?"** opens a bottom sheet with the three examples.
- **Too big for large:** "Votre colis est plus grand ? Contactez-nous". The pilot has no oversize parcels.

### 3. Time slot: `slot`
- Date chips for **today to +6 days**, in Africa/Tunis time, wrapping onto two lines so all seven are visible without horizontal scrolling (#504); `GET /v1/slots` accepts up to 60 days, but a week keeps the screen short.
- For the chosen date: the pickup zone's slots, as "08:00 – 10:00" with "Plus que 2 places" when `remaining ≤ 2`.
- **Full slots** are shown disabled, marked "Complet", rather than hidden, so the customer understands why a slot is missing.
- **No slot that day:** "Pas de créneau ce jour-là" plus a **"Prochain créneau : <date>"** button.
- The pickup happens in the slot; the delivery time is not promised in the pilot.

### 4. Price: `price`
- `POST /v1/quotes` again with `slotId`; it gives the final quote, valid 30 minutes.
- The breakdown shows the API's `lines` (e.g. delivery fee) and the **total** in TND with 3 decimals ("7,000 DT" / "7.000 TND"), in MSA in Arabic.
- Line: "Prix garanti jusqu'à <heure>". There's no visible countdown, since it creates pressure.

### 5. Payment at delivery: `cod`
- Question: **"Le destinataire paie-t-il à la livraison ?"**, Non (default) / Oui.
- **Oui:** an amount field in TND, digits keyboard, maximum `maxCodMillimes` from `/v1/config` (500 TND today).
  - Helper: "Le coursier encaisse ce montant en espèces et vous le reverse" (MSA in Arabic).
  - Above the cap: the field is refused inline ("500 DT maximum"), mirroring the API's `400 cod_too_high`.
- **Open question Q1:** #149 says "COD only for shops (flag)", but the API accepts COD from any customer up to the cap, and no flag exists. **Decide in #149:** either (a) everyone (as the API is today), or (b) a client-visible flag that hides this step for non-shop customers. The prototype shows the step.

### 6. Confirm: `confirm`
- Summary card with "Modifier" links back to each step: from → to (labels and areas), **the recipient** (name, phone and landmark, so a mistyped number is seen before booking), size, weight, slot, price total, COD amount.
- Checkbox **"J'accepte les conditions d'utilisation"**, linking to `/terms` in a new tab. It sends `termsVersion` from `/v1/config` (#150).
- Button **"Confirmer la réservation"**. A fresh `Idempotency-Key` is made when this screen opens and reused for every retry from it.
- **Success screen:**
  - the order code `DRP-XXXXXX`, in an LTR isolate, with "Copier";
  - the pickup slot;
  - **what happens next:** "Le coursier passe dans le créneau. Le destinataire reçoit un SMS avec le lien de suivi.";
  - buttons **"Voir mes commandes"** (#152) and **"Envoyer un autre colis"**.

## States and errors
Every API answer maps to a state. **Nothing is a dead end.**

| Situation | API | Where | What the customer sees and can do |
|---|---|---|---|
| Loading | – | each step | skeleton of the list or cards; buttons disabled |
| Offline / network error | fetch fails | any step | banner "Pas de connexion. Vos choix sont gardés." + "Réessayer"; booking retries with the same `Idempotency-Key` |
| Zone not served | `400 out_of_area` | addresses, size | address card greyed out, "Zone pas encore desservie" + waitlist link |
| Booking closed | `503 booking_disabled` | any | closed state (see Entry) |
| Slot just filled | `409 slot_full` | confirm | back to **Créneau**, slots refreshed, "Ce créneau vient d'être complet, choisissez-en un autre" |
| Quote expired, same price | `409 quote_expired` | confirm | silent new quote, then book again |
| **Price changed** | `409 quote_expired` + new total ≠ old | confirm | **"Le prix a changé : 7,000 → 8,000 DT"**, "Confirmer au nouveau prix" or "Annuler"; never booked silently at a new price |
| Address moved zone | `409 quote_mismatch` | confirm | new quote; if the price differs, as "Price changed" |
| Quote already used | `409 quote_used` | confirm | new quote and new key; "Votre réservation précédente est dans Mes commandes" if one exists |
| Terms changed | `409 terms_outdated` | confirm | "Les conditions ont changé": link, checkbox unticked, accept again |
| COD above the cap | `400 cod_too_high` | cod | inline on the amount field |
| Too many tries | `429 rate_limited` | any | "Trop d'essais. Réessayez dans N min." (`Retry-After`) |
| Unexpected | `5xx` | any | "Un problème est survenu. Réessayer"; the request id is in the console, never shown as text |

## Copy (key → FR / EN / AR)
Keys are proposals for `lib/i18n/catalogs`. Arabic is **Derja (UI)** or **MSA (money)** as marked, and all of it is subject to the #135 review.

| Key | FR | EN | AR |
|---|---|---|---|
| `app.book.cta` | Envoyer un colis | Send a parcel | ابعث كولي |
| `app.book.step.addresses` | Adresses | Addresses | العناوين |
| `app.book.step.size` | Taille | Size | القياس |
| `app.book.step.weightAndSize` | Poids et taille | Weight and size | الوزن والقياس |
| `app.book.weight.notServed` | Pas encore disponible pour ce poids sur ce trajet. | Not available for this weight on this route yet. | الوزن هذا مازال موش متوفّر في الثنية هذي. |
| `app.book.step.slot` | Créneau | Time slot | الموعد |
| `app.book.step.price` | Prix | Price | السعر (MSA) |
| `app.book.step.cod` | Paiement | Payment | الدفع (MSA) |
| `app.book.step.confirm` | Confirmer | Confirm | أكّد |
| `app.book.from` | D’où ? | From where? | منين؟ |
| `app.book.to` | Vers où ? | Where to? | لوين؟ |
| `app.book.newAddress` | + Nouvelle adresse | + New address | + عنوان جديد |
| `app.book.notServed` | Zone pas encore desservie | Not served yet | المنطقة هذي مازلنا ما نوصلولهاش |
| `app.book.size.small` | Petit | Small | صغير |
| `app.book.size.medium` | Moyen | Medium | متوسط |
| `app.book.size.large` | Grand | Large | كبير |
| `app.book.size.help` | Comment choisir ? | How to choose? | كيفاش تختار؟ |
| `app.book.slot.full` | Complet | Full | كامل |
| `app.book.slot.fewLeft` | Plus que {n} places | Only {n} left | مازال {n} بلايص |
| `app.book.slot.none` | Pas de créneau ce jour-là | No time slot that day | ما فماش موعد في النهار هذا |
| `app.book.price.total` | Total | Total | المجموع (MSA) |
| `app.book.price.until` | Prix garanti jusqu’à {time} | Price guaranteed until {time} | السعر مضمون حتى الساعة {time} (MSA) |
| `app.book.cod.question` | Le destinataire paie-t-il à la livraison ? | Does the recipient pay on delivery? | اللي باش ياخذو يخلّص كي يوصلو الكولي؟ |
| `app.book.cod.help` | Le coursier encaisse ce montant en espèces et vous le reverse. | The courier collects this amount in cash and pays it to you. | يتسلّم عون التوصيل هذا المبلغ نقدًا ثم يُحوّله إليك. (MSA) |
| `app.book.terms` | J’accepte les conditions d’utilisation | I accept the terms of service | أوافق على شروط الاستخدام (MSA, legal) |
| `app.book.confirm` | Confirmer la réservation | Confirm booking | أكّد الحجز |
| `app.book.done.title` | C’est réservé ! | Booked! | تسجّل الحجز! |
| `app.book.done.next` | Le coursier passe dans le créneau. Le destinataire reçoit un SMS avec le lien de suivi. | The courier comes during the slot. The recipient gets an SMS with the tracking link. | اللي باش يوصّلك يجي في الموعد، واللي باش ياخذو يوصلو SMS فيه رابط التتبّع. |
| `app.book.priceChanged` | Le prix a changé : {old} → {new} | The price changed: {old} → {new} | تبدّل السعر: {old} ← {new} (MSA) |
| `app.book.offline` | Pas de connexion. Vos choix sont gardés. | No connection. Your choices are kept. | ما فماش كونكسيون. اختياراتك محفوظة. |
| `app.book.closed` | La réservation ouvre bientôt | Booking opens soon | الحجز يتحل قريب |

## Moderated test (acceptance criterion of #149)
**Who:** 5 people, mixing senders who use social-media shops and people sending to family; at least 2 sessions in Arabic and 1 on a low-end Android phone. **This needs a person to recruit and moderate**; the full pilot plan (real app, recipients, TalkBack) is [pilot-usability-test.md](pilot-usability-test.md) (#168).

**Script** (prototype in a phone browser, think aloud, about 20 min):
1. "Envoyez une paire de chaussures depuis chez vous à votre sœur à La Marsa, demain matin." Measures **time to booked**; target under 3 min, with addresses already saved in the prototype.
2. "Le destinataire doit vous payer 85 DT à la livraison." Measures COD understanding.
3. The moderator switches the prototype to **Créneau complet** and **Prix changé** (state panel), then asks "Que se passe-t-il ? Que faites-vous ?"
4. Debrief:
   - "Qu'est-ce qui était le moins clair ?"
   - "Le prix vous paraît-il juste ?" (perceived price, not the price itself)
   - "Pour la taille, qu'avez-vous choisi et pourquoi ?"

**Findings template** (one comment per session in #149):

```
Session N — language, device, profile
Task 1 time: m:ss · completed: yes / with help / no
Task 2 COD understood: yes / partly / no — quote:
Task 3 recovery: slot full ok? price change ok? — quote:
Top 3 problems (severity 1-3):
Quotes worth keeping:
```

## Open questions
- **Q1:** COD for everyone, or only shops behind a flag (see step 5).
- **Q2:** the size limits in the size table (ops, #198).
- **Q3:** whether pickup notes ("Sonner au 2e étage") belong in this flow or in the address form (#138). Proposed: the address form, since the API has no order note field.

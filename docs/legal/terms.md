# Terms of service: source text (FR / AR / EN)

**Version `2026-12-11`. Status: draft for review, not yet in force.** It becomes final only after:
1. **Legal review** by the team members acting for the operator (same reviewers as the [privacy notice](../privacy/notice.md)). They fill in the `[…]` placeholders and confirm every amount and time limit.
2. **Native Arabic review:** the Arabic text is in Modern Standard Arabic, as decided for legal and money texts ([i18n glossary](../i18n-glossary.md), #135).

This file is the single source text. The published page `artifacts/dropi/terms.html` (served at `/terms`) copies it without changing the meaning. Go-live (`booking` on, [go-live checklist](../runbooks/go-live.md)) waits for the final version.

## Versions and acceptance (#150)
- The version is the publication date `YYYY-MM-DD`. It appears at the top of this file, on the page, and in `TERMS_VERSION` (`artifacts/api-server/src/lib/terms/index.ts`).
- The booking flow shows the terms and sends the accepted version as `termsVersion` in `POST /api/v1/orders`; the current one is `termsVersion` in `GET /api/v1/config`. Booking without it is refused (400), and with an older version too (409 `terms_outdated`).
- Each order stores the version its customer accepted (`orders.terms_version`), so a dispute is judged against the right text.
- **Publishing a new version:** change this file, the page and `TERMS_VERSION` in **one PR** (a test checks the page carries the API's version). Never edit the text of a version already published: publish a new version instead. Bookings made after the release need the new version; existing orders keep theirs.

Placeholders to fill before publishing:
- `[RAISON SOCIALE]` / `[الاسم التجاري]` / `[LEGAL NAME]`, `[ADRESSE POSTALE]` / `[العنوان البريدي]` / `[POSTAL ADDRESS]`, `[E-MAIL DE CONTACT]` / `[البريد الإلكتروني للاتصال]` / `[CONTACT EMAIL]`.
- `[MONTANT]` / `[المبلغ]` / `[AMOUNT]`: the liability cap per parcel.
- `[N JOURS]` / `[عدد الأيام]` / `[N DAYS]`: the remittance period for cash on delivery and the claim period.

---

## Français

### Conditions d’utilisation de Dropi
Version 2026-12-11 · Projet, pas encore en vigueur

**1. Qui sommes-nous ?** Dropi est un service de ramassage et de livraison de colis en Tunisie, exploité par [RAISON SOCIALE], [ADRESSE POSTALE]. Contact : [E-MAIL DE CONTACT].

**2. Le service.** Vous réservez dans l’application un ramassage à une adresse et un créneau, et la livraison du colis à une autre adresse. Le service est ouvert uniquement dans les zones affichées dans l’application.

**3. Prix.** Le prix est calculé par Dropi et affiché avant la confirmation de la réservation, en dinars tunisiens. Le prix confirmé est celui qui s’applique à la commande.

**4. Contre-remboursement.** À votre demande, le coursier encaisse en espèces auprès du destinataire un montant que vous indiquez, dans la limite affichée dans l’application. Dropi vous reverse ce montant, après déduction des frais de livraison, dans un délai de [N JOURS].

**5. Vos engagements sur le colis.** Le colis doit être emballé correctement et ne contenir aucun objet interdit par la loi, dangereux, périssable, ni d’argent liquide, de bijoux ou d’objets de valeur. Le coursier peut refuser un colis qui ne respecte pas ces règles. Les informations sur les adresses et les destinataires doivent être exactes.

**6. Ramassage et livraison.** Le colis est remis au destinataire contre le code de livraison qu’il reçoit par SMS. Si le destinataire est absent, une nouvelle tentative ou un retour à l’expéditeur est organisé.

**7. Annulation et changement de créneau.** Vous pouvez annuler ou changer de créneau dans l’application tant que le colis n’a pas été ramassé, dans les délais qui y sont indiqués.

**8. Responsabilité.** En cas de perte ou de dommage d’un colis sous la garde de Dropi, la responsabilité de Dropi est limitée à [MONTANT] par colis. Toute réclamation doit être faite dans un délai de [N JOURS] après la livraison prévue.

**9. Données personnelles.** Le traitement de vos données est décrit dans la politique de confidentialité.

**10. Modification des conditions.** Une nouvelle version s’applique aux réservations faites après sa publication. Chaque commande conserve la version que vous avez acceptée.

**11. Droit applicable.** Ces conditions sont soumises au droit tunisien. À défaut d’accord amiable, les tribunaux de Tunis sont compétents.

---

## العربية

### شروط استخدام Dropi
الإصدار 2026-12-11 · مشروع، غير ساري المفعول بعد

**1. من نحن؟** Dropi خدمة لاستلام الطرود وتوصيلها في تونس، تستغلّها [الاسم التجاري]، [العنوان البريدي]. للاتصال: [البريد الإلكتروني للاتصال].

**2. الخدمة.** تحجز عبر التطبيق استلام طرد من عنوان وفي موعد تختاره، وتوصيله إلى عنوان آخر. الخدمة متاحة فقط في المناطق المعروضة في التطبيق.

**3. السعر.** تحتسب Dropi السعر وتعرضه بالدينار التونسي قبل تأكيد الحجز. السعر المؤكَّد هو المطبَّق على الطلب.

**4. الدفع عند الاستلام.** بطلب منك، يتسلّم عون التوصيل نقدًا من المُرسَل إليه مبلغًا تحدّده، في حدود السقف المعروض في التطبيق. تُحوّل Dropi إليك هذا المبلغ بعد خصم معلوم التوصيل في أجل [عدد الأيام].

**5. التزاماتك بشأن الطرد.** يجب أن يكون الطرد مُغلَّفًا تغليفًا سليمًا، وألّا يحتوي على أيّ شيء يمنعه القانون أو خطير أو سريع التلف، ولا على أموال نقدية أو مجوهرات أو أشياء ثمينة. يحقّ لعون التوصيل رفض طرد لا يحترم هذه القواعد. ويجب أن تكون المعلومات المتعلقة بالعناوين والمُرسَل إليهم صحيحة.

**6. الاستلام والتوصيل.** يُسلَّم الطرد إلى المُرسَل إليه مقابل رمز التسليم الذي يصله في رسالة قصيرة. في حال غيابه، تُنظَّم محاولة جديدة أو إرجاع الطرد إلى المُرسِل.

**7. الإلغاء وتغيير الموعد.** يمكنك إلغاء الحجز أو تغيير الموعد عبر التطبيق ما دام الطرد لم يُستلَم، في الآجال المبيّنة فيه.

**8. المسؤولية.** في حال ضياع طرد أو تضرّره أثناء وجوده في عهدة Dropi، تكون مسؤولية Dropi محدودة بمبلغ [المبلغ] عن كلّ طرد. يجب تقديم كلّ مطالبة في أجل [عدد الأيام] من تاريخ التوصيل المقرَّر.

**9. المعطيات الشخصية.** تُبيّن سياسة الخصوصية كيفية معالجة معطياتك.

**10. تعديل الشروط.** يُطبَّق كلّ إصدار جديد على الحجوزات التي تتمّ بعد نشره. ويحتفظ كلّ طلب بالإصدار الذي قبلته.

**11. القانون المنطبق.** تخضع هذه الشروط للقانون التونسي. وفي غياب حلّ ودّي، تختصّ محاكم تونس بالنظر في النزاع.

---

## English

### Dropi terms of service
Version 2026-12-11 · Draft, not yet in force

**1. Who we are.** Dropi is a parcel pickup and delivery service in Tunisia, operated by [LEGAL NAME], [POSTAL ADDRESS]. Contact: [CONTACT EMAIL].

**2. The service.** In the app, you book a pickup at an address and a time slot, and the delivery of the parcel to another address. The service is only open in the areas shown in the app.

**3. Price.** Dropi calculates the price and shows it in Tunisian dinars before you confirm the booking. The confirmed price is the price of the order.

**4. Cash on delivery.** If you ask for it, the courier collects in cash from the recipient an amount you set, up to the limit shown in the app. Dropi pays this amount to you, minus the delivery fee, within [N DAYS].

**5. Your commitments about the parcel.** The parcel must be properly packed and must not contain anything illegal, dangerous or perishable, nor cash, jewellery or valuables. The courier may refuse a parcel that does not follow these rules. Address and recipient details must be accurate.

**6. Pickup and delivery.** The parcel is handed to the recipient against the delivery code they receive by SMS. If the recipient is not there, another attempt or a return to the sender is arranged.

**7. Cancelling and changing the slot.** You can cancel or change the slot in the app until the parcel has been picked up, within the time limits shown there.

**8. Liability.** If a parcel in Dropi’s care is lost or damaged, Dropi’s liability is limited to [AMOUNT] per parcel. Claims must be made within [N DAYS] of the planned delivery.

**9. Personal data.** How your data is processed is described in the privacy notice.

**10. Changes to these terms.** A new version applies to bookings made after it is published. Each order keeps the version you accepted.

**11. Governing law.** These terms are governed by Tunisian law. Failing an amicable settlement, the courts of Tunis have jurisdiction.

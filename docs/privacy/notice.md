# Privacy notice: source text (FR / AR / EN)

**Status: draft for review.** It becomes final only after:
1. **Data controller review:** the team members named in the notice (#83 decision, 2026-12-08). They fill in the `[…]` placeholders.
2. **Native Arabic review:** the Arabic text is in Modern Standard Arabic, as decided for legal texts (#135).

This file is the single source text. It is published at `/privacy` (`artifacts/dropi/privacy.html`, #84), linked from the landing forms and footer, the app's sign-in and the booking confirmation; that page copies it without changing the meaning, so a change here means the same change there. Retention periods come from the [retention register](retention.md). A change there means a change here in the same PR.

Scope of this version (updated 2026-12-14, #83): the waitlist, seller guide and time calculator, **and the delivery service**: accounts (phone number, sign-in), the sender's own addresses, orders with the recipient's details, tracking links and delivery codes, cash on delivery, support, and couriers (ADR 0025). Online payment (Stripe) is not part of the pilot (ADR 0024) and is left out until it is.

Placeholders to fill before publishing:
- `[NOMS DU RESPONSABLE]` / `[أسماء المسؤولين]` / `[CONTROLLER NAMES]`: the team members acting as data controller.
- `[ADRESSE POSTALE]` / `[العنوان البريدي]` / `[POSTAL ADDRESS]`.
- `[E-MAIL DE CONTACT]` / `[البريد الإلكتروني للاتصال]` / `[CONTACT EMAIL]`: a monitored address. It can move to the custom domain once #199 is done.
- `[DATE]`: the publication date.

---

## Français

### Politique de confidentialité de Dropi
Dernière mise à jour : [DATE]

**Qui sommes-nous ?** Dropi est un service d'envoi de colis en Tunisie, en cours de lancement. Le responsable du traitement de vos données est : [NOMS DU RESPONSABLE], [ADRESSE POSTALE]. Contact : [E-MAIL DE CONTACT].

**Quelles données collectons-nous ?**
- **Compte :** votre numéro de téléphone (vérifié une fois par SMS), votre nom (donné une fois : le coursier le demande au ramassage), la langue choisie et l'identifiant de connexion (téléphone, Google ou e-mail, via Firebase Authentication).
- **Vos adresses :** les adresses que vous enregistrez (gouvernorat, quartier, rue, point de repère, éventuellement un contact sur place), pour l'enlèvement de vos colis.
- **Envois :** pour chaque envoi, l'adresse d'enlèvement et l'**adresse, le nom et le téléphone du destinataire** que vous saisissez, la taille et le poids du colis, le créneau, le prix, qui paie la livraison, le montant éventuel à encaisser et l'historique de l'envoi. Le code de livraison n'est conservé que sous une forme chiffrée irréversible.
- **Destinataires :** si vous recevez un colis, l'expéditeur nous a donné votre nom, votre téléphone et votre adresse. Nous les utilisons uniquement pour livrer ce colis. La page de suivi n'affiche que vos initiales.
- **Paiement à la livraison :** les montants encaissés et remis, par envoi.
- **Support :** les notes écrites par notre équipe sur un envoi.
- **Coursiers :** nom, téléphone, zone, véhicule et documents de candidature. Le **prénom** du coursier apparaît sur la page de suivi pendant qu'il transporte le colis.
- **Liste d'attente, guide vendeur et calculateur de temps :** votre adresse e-mail, votre prénom, votre ville, vos réponses au calculateur et la langue choisie.
- **Données techniques :** lorsque vous utilisez Dropi, nos serveurs enregistrent l'adresse IP, le type de navigateur, la page demandée et l'heure. Nous n'utilisons ni cookies publicitaires ni outils de suivi tiers.

**Pourquoi ?**
- Réaliser les envois que vous demandez : enlèvement, livraison, suivi, retours (exécution du service).
- Encaisser et remettre les montants payés à la livraison, et tenir notre comptabilité (obligation légale).
- Prévenir la fraude et assurer la sécurité du service (journaux techniques, actions sensibles journalisées).
- Répondre à vos demandes de support.
- Vous prévenir du lancement et vous envoyer le guide ou le résultat du calculateur demandé (sur la base de votre consentement).

Nous ne vendons pas vos données et ne les utilisons pas pour de la publicité.

**Combien de temps ?**
- Compte : jusqu'à sa suppression, puis **14 jours** pendant lesquels il peut être restauré.
- Vos adresses : jusqu'à ce que vous les supprimiez ou supprimiez votre compte.
- Envois : **10 ans** pour la comptabilité, mais les noms, téléphones et adresses sont **anonymisés après 12 mois**. Les notes du support sont supprimées à ce moment-là.
- Liens de suivi : **7 jours** après la fin de l'envoi.
- Candidatures de coursiers refusées : **12 mois**.
- Liste d'attente, guide et calculateur : jusqu'à votre désinscription, et au plus **24 mois** après notre dernier contact avec vous.
- E-mails en cours d'envoi : supprimés **7 jours** après leur création.
- Journaux techniques : **30 jours**.

**Qui reçoit vos données ?**
- **Le coursier** chargé de l'envoi voit les adresses, noms et téléphones d'enlèvement et de livraison tant que la livraison n'est pas terminée.
- **Notre équipe** (opérations, support) voit les envois avec les noms et téléphones masqués. Afficher un numéro en entier n'est possible que pour une raison précise, et c'est journalisé.
- **Nos prestataires**, liés par contrat :
  - **Neon** (base de données, Francfort, Allemagne) ;
  - **Google Cloud / Firebase** (hébergement, connexion et vérification par SMS, Belgique) ;
  - **Brevo** (envoi des e-mails).
- **WhatsApp**, seulement si vous choisissez d'y partager le lien de suivi : le message part de votre téléphone, pas de Dropi.

Vos données sont donc hébergées dans l'Union européenne. Ce transfert hors de Tunisie fait l'objet des démarches requises auprès de l'INPDP.

**Vos droits.** Conformément à la loi organique n° 2004-63 du 27 juillet 2004 portant sur la protection des données à caractère personnel, vous pouvez accéder à vos données, les faire rectifier, vous opposer à leur traitement et retirer votre consentement à tout moment. Dans les réglages de votre compte, vous pouvez **télécharger vos données** et **supprimer votre compte**. Chaque e-mail facultatif (nouvelles, rapports) contient un lien de désinscription, utilisable sans vous connecter ; les e-mails liés à vos colis ou à votre compte (reçus, sécurité) n'en ont pas, car ils sont nécessaires au service. Un destinataire peut aussi nous écrire au sujet d'un colis qu'il a reçu. Pour toute demande : [E-MAIL DE CONTACT]. Nous répondons dans un délai d'un mois. Vous pouvez aussi saisir l'Instance nationale de protection des données personnelles (INPDP).

**Sécurité.** Les échanges sont chiffrés (HTTPS), l'accès aux données est limité aux personnes qui en ont besoin, et les actions sensibles sont journalisées.

**Modifications.** Nous mettrons cette politique à jour avant de collecter de nouvelles données (par exemple pour le paiement en ligne ou les points relais) et indiquerons la date de mise à jour.

---

## العربية

<div dir="rtl" lang="ar">

### سياسة الخصوصية لـ Dropi
آخر تحديث: [DATE]

**من نحن؟** ‏Dropi خدمة لإرسال الطرود في تونس، في طور الإطلاق. المسؤول عن معالجة معطياتك الشخصية: [أسماء المسؤولين]، [العنوان البريدي]. للاتصال: [البريد الإلكتروني للاتصال].

**ما هي المعطيات التي نجمعها؟**
- **الحساب:** رقم هاتفك (يُتحقَّق منه مرة واحدة برسالة قصيرة)، واسمك (تعطيه مرة واحدة: يسأل عنك عامل التوصيل عند الاستلام)، واللغة التي اخترتها، ومعرّف تسجيل الدخول (الهاتف أو Google أو البريد الإلكتروني، عبر Firebase Authentication).
- **عناوينك:** العناوين التي تسجّلها (الولاية، الحي، النهج، علامة مميّزة، وعند الاقتضاء شخص للاتصال به في العنوان)، لاستلام طرودك منها.
- **الإرساليات:** لكل إرسالية، عنوان الاستلام، و**عنوان المُرسَل إليه واسمه ورقم هاتفه** التي تُدخلها، وحجم الطرد ووزنه، والموعد، والسعر، ومن يدفع ثمن التوصيل، والمبلغ المطلوب تحصيله إن وُجد، وتاريخ الإرسالية. لا يُحفَظ رمز التسليم إلا في صيغة مشفّرة لا يمكن عكسها.
- **المُرسَل إليهم:** إذا كنت تتلقّى طردًا، فقد زوّدنا المُرسِل باسمك ورقم هاتفك وعنوانك. لا نستعملها إلا لتسليم ذلك الطرد. لا تعرض صفحة التتبّع سوى الأحرف الأولى من اسمك.
- **الدفع عند الاستلام:** المبالغ المحصَّلة والمسلَّمة، لكل إرسالية.
- **الدعم:** الملاحظات التي يكتبها فريقنا بشأن إرسالية.
- **أعوان التوصيل:** الاسم ورقم الهاتف والمنطقة ووسيلة النقل ووثائق الترشّح. يظهر **الاسم الأول** لعون التوصيل في صفحة التتبّع أثناء نقله للطرد.
- **قائمة الانتظار ودليل البائع وحاسبة الوقت:** بريدك الإلكتروني واسمك الأول ومدينتك وإجاباتك في الحاسبة واللغة التي اخترتها.
- **المعطيات التقنية:** عند استعمالك لـ Dropi، تسجّل خوادمنا عنوان IP ونوع المتصفّح والصفحة المطلوبة والتوقيت. لا نستعمل ملفات تعريف الارتباط الإشهارية ولا أدوات تتبّع تابعة لأطراف أخرى.

**لماذا؟**
- لإنجاز الإرساليات التي تطلبها: الاستلام والتوصيل والتتبّع والإرجاع (تنفيذ الخدمة).
- لتحصيل المبالغ المدفوعة عند الاستلام وتسليمها، ومسك حساباتنا (التزام قانوني).
- للوقاية من الاحتيال وتأمين الخدمة (السجلات التقنية وتسجيل العمليات الحساسة).
- للإجابة عن طلبات الدعم.
- لإعلامك بالإطلاق وإرسال الدليل أو نتيجة الحاسبة التي طلبتها (بناءً على موافقتك).

لا نبيع معطياتك ولا نستعملها لأغراض إشهارية.

**ما هي مدة الاحتفاظ؟**
- الحساب: إلى حين حذفه، ثم **14 يومًا** يمكن خلالها استرجاعه.
- عناوينك: إلى أن تحذفها أو تحذف حسابك.
- الإرساليات: **10 سنوات** لأغراض المحاسبة، مع **إخفاء هوية** الأسماء وأرقام الهاتف والعناوين **بعد 12 شهرًا**. تُحذف ملاحظات الدعم عندئذ.
- روابط التتبّع: **7 أيام** بعد انتهاء الإرسالية.
- ترشّحات أعوان التوصيل المرفوضة: **12 شهرًا**.
- قائمة الانتظار والدليل والحاسبة: إلى حين إلغاء اشتراكك، وفي أقصى الحالات **24 شهرًا** بعد آخر اتصال بيننا.
- الرسائل الإلكترونية قيد الإرسال: تُحذف بعد **7 أيام** من إنشائها.
- السجلات التقنية: **30 يومًا**.

**من يتلقى معطياتك؟**
- **عون التوصيل** المكلّف بالإرسالية يطّلع على عناوين الاستلام والتسليم وعلى الأسماء وأرقام الهاتف إلى حين انتهاء التوصيل.
- **فريقنا** (العمليات والدعم) يطّلع على الإرساليات مع إخفاء الأسماء وأرقام الهاتف. لا يمكن عرض رقم كامل إلا لسبب محدّد، ويُسجَّل ذلك.
- **مزوّدو الخدمات** المرتبطون معنا بعقود:
  - **Neon** (قاعدة المعطيات، فرانكفورت، ألمانيا)؛
  - **Google Cloud / Firebase** (الاستضافة وتسجيل الدخول والتحقّق بالرسائل القصيرة، بلجيكا)؛
  - **Brevo** (إرسال الرسائل الإلكترونية).
- **WhatsApp**، فقط إذا اخترت مشاركة رابط التتبّع عبره: تُرسَل الرسالة من هاتفك وليس من Dropi.

وبالتالي فإن معطياتك مستضافة في الاتحاد الأوروبي. ويخضع هذا النقل خارج تونس للإجراءات المطلوبة لدى الهيئة الوطنية لحماية المعطيات الشخصية.

**حقوقك.** وفقًا للقانون الأساسي عدد 63 لسنة 2004 المؤرخ في 27 جويلية 2004 المتعلق بحماية المعطيات الشخصية، يحق لك النفاذ إلى معطياتك، وطلب تصحيحها، والاعتراض على معالجتها، وسحب موافقتك في أي وقت. يمكنك من إعدادات حسابك **تنزيل معطياتك** و**حذف حسابك**. تتضمّن كل رسالة إلكترونية اختيارية (الأخبار، التقارير) رابطًا لإلغاء الاشتراك يمكن استعماله دون تسجيل الدخول؛ أمّا الرسائل المتعلّقة بطرودك أو بحسابك (الإيصالات، الأمان) فلا تتضمّنه لأنها ضرورية للخدمة. ويمكن للمُرسَل إليه أيضًا مراسلتنا بشأن طرد تلقّاه. لأي طلب: [البريد الإلكتروني للاتصال]. نجيب في أجل لا يتجاوز شهرًا واحدًا. كما يمكنك تقديم شكوى إلى الهيئة الوطنية لحماية المعطيات الشخصية.

**الأمن.** المبادلات مشفّرة (HTTPS)، والنفاذ إلى المعطيات مقتصر على الأشخاص الذين يحتاجون إليها، وتُسجَّل العمليات الحساسة.

**التعديلات.** سنحدّث هذه السياسة قبل جمع معطيات جديدة (مثلًا للدفع عبر الإنترنت أو نقاط الاستلام)، مع ذكر تاريخ التحديث.

</div>

---

## English

### Dropi privacy notice
Last updated: [DATE]

**Who we are.** Dropi is a parcel-sending service in Tunisia that is preparing its launch. The controller of your personal data is: [CONTROLLER NAMES], [POSTAL ADDRESS]. Contact: [CONTACT EMAIL].

**What we collect.**
- **Account:** your phone number (verified once by SMS), your name (given once: the courier asks for you at the pickup), the language you chose and your sign-in identity (phone, Google or email, through Firebase Authentication).
- **Your addresses:** the addresses you save (governorate, area, street, landmark, optionally a contact there), used to pick up your parcels.
- **Deliveries:** for each delivery, the pickup address and the **recipient's address, name and phone** that you enter, the parcel's size and weight, the time slot, the price, who pays the delivery, any amount to collect and the delivery's history. The delivery code is only kept in an irreversibly encrypted form.
- **Recipients:** if you receive a parcel, the sender gave us your name, phone and address. We use them only to deliver that parcel. The tracking page shows only your initials.
- **Cash on delivery:** the amounts collected and paid out, per delivery.
- **Support:** notes our team writes about a delivery.
- **Couriers:** name, phone, zone, vehicle and application documents. The courier's **first name** appears on the tracking page while they carry the parcel.
- **Waitlist, seller guide and time calculator:** your email address, first name, city, your calculator answers and the language you chose.
- **Technical data:** when you use Dropi, our servers record your IP address, browser type, the page requested and the time. We use no advertising cookies and no third-party tracking tools.

**Why.**
- To carry out the deliveries you ask for: pickup, delivery, tracking, returns (performing the service).
- To collect and pay out cash-on-delivery amounts and keep our accounts (legal obligation).
- To prevent fraud and keep the service secure (technical logs, logged sensitive actions).
- To answer your support requests.
- To tell you about the launch and send you the guide or calculator result you asked for (based on your consent).

We do not sell your data or use it for advertising.

**How long.**
- Account: until you delete it, then **14 days** during which it can be restored.
- Your addresses: until you delete them or your account.
- Deliveries: **10 years** for accounting, but names, phone numbers and addresses are **anonymised after 12 months**. Support notes are deleted at that point.
- Tracking links: **7 days** after the delivery ends.
- Rejected courier applications: **12 months**.
- Waitlist, guide and calculator: until you unsubscribe, and at most **24 months** after our last contact with you.
- Emails being sent: deleted **7 days** after they are created.
- Technical logs: **30 days**.

**Who receives your data.**
- **The courier** doing the delivery sees the pickup and delivery addresses, names and phone numbers until the delivery is finished.
- **Our team** (operations, support) sees deliveries with names and phone numbers masked. Showing a full number needs a stated reason, and it is logged.
- **Our service providers**, bound by contract:
  - **Neon** (database, Frankfurt, Germany);
  - **Google Cloud / Firebase** (hosting, sign-in and SMS verification, Belgium);
  - **Brevo** (sending emails).
- **WhatsApp**, only if you choose to share the tracking link there: the message is sent from your phone, not by Dropi.

Your data is therefore hosted in the European Union. This transfer outside Tunisia is subject to the required steps with the INPDP.

**Your rights.** Under Organic Law No. 2004-63 of 27 July 2004 on the protection of personal data, you can access your data, have it corrected, object to its processing and withdraw your consent at any time. In your account settings you can **download your data** and **delete your account**. Every optional email (news, reports) has an unsubscribe link that works without signing in; emails about your parcels or your account (receipts, security) don't, because the service needs them. A recipient can also write to us about a parcel they received. For any request: [CONTACT EMAIL]. We reply within one month. You can also complain to the national personal data protection authority (INPDP).

**Security.** Traffic is encrypted (HTTPS), access to data is limited to the people who need it, and sensitive actions are logged.

**Changes.** We will update this notice before collecting new data (for example for online payment or relay points) and show the date of the update.

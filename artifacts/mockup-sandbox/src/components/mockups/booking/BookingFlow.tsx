import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

// Clickable prototype of the booking flow (#149) for the moderated test, after the product
// decisions of ADR 0025. Design canvas only: fake data, no API calls, never deployed.
// Spec: docs/ux/booking-flow.md. The moderator panel (bottom) switches the states of
// task 3 (slot full, price changed, offline, booking closed).

type Lang = "fr" | "ar" | "en";
type Step = "from" | "to" | "parcel" | "slot" | "payer" | "confirm" | "done";
type Scenario = "normal" | "slotFull" | "priceChanged" | "offline" | "closed";
type Size = "small" | "medium" | "large";
type Weight = "w2" | "w5" | "w10" | "w20";
type Payer = "sender" | "recipient";

const STEPS: Exclude<Step, "done">[] = ["from", "to", "parcel", "slot", "payer", "confirm"];
const SIZES: Size[] = ["small", "medium", "large"];
const WEIGHTS: Weight[] = ["w2", "w5", "w10", "w20"];
const MAX_VALUE = 500; // TND, `maxCodMillimes` of /v1/config

const T = {
  fr: {
    title: "Envoyer un colis", dt: "DT", next: "Continuer", back: "Retour", edit: "Modifier",
    steps: ["Départ", "Destinataire", "Colis", "Créneau", "Paiement", "Confirmer"],
    fromTitle: "D’où part le colis ?", fromHint: "Vos adresses uniquement. Gérez-les dans votre compte.", newAddress: "+ Ajouter une de mes adresses",
    toTitle: "À qui et où livrer ?", toHint: "Pour cet envoi seulement : rien n’est ajouté à vos adresses.",
    name: "Nom du destinataire", phone: "Téléphone du destinataire", governorate: "Gouvernorat", pick: "Choisir", zone: "Zone Dropi",
    area: "Quartier, rue et numéro (facultatif)", landmark: "Point de repère", landmarkHint: "Par exemple : en face de la poste, porte bleue",
    onlyGrandTunis: "Pour l’instant, nous livrons dans le Grand Tunis.", required: "Ce champ est obligatoire.", phoneInvalid: "Entrez un numéro tunisien de 8 chiffres.",
    sizeTitle: "Quelle taille ?", from: "dès",
    sizes: { small: ["Petit", "jusqu’à 30×20×10 cm", "boîte de téléphone, vêtements"], medium: ["Moyen", "jusqu’à 40×30×20 cm", "chaussures, petit appareil"], large: ["Grand", "jusqu’à 60×40×40 cm", "couette, plusieurs articles"] },
    weightTitle: "Combien pèse-t-il ?",
    weights: { w2: ["Jusqu’à 2 kg", "un livre, des vêtements"], w5: ["2 à 5 kg", "deux paires de chaussures"], w10: ["5 à 10 kg", "une petite valise"], w20: ["10 à 20 kg", "une grande valise"] },
    over: "Plus de 20 kg", notAccepted: "Pas encore accepté",
    overHelp: "Nous n’acceptons pas encore les colis de plus de 20 kg.",
    price: "Prix de la livraison", until: "Prix garanti jusqu’à 15:40",
    slotTitle: "Quand passe le coursier ?", slotHint: "Le coursier passe à un moment de ce créneau de 3 heures.", full: "Complet", fewLeft: (n: number) => `Plus que ${n} places`, noSlot: "Pas de créneau ce jour-là.",
    payerTitle: "Qui paie la livraison ?", samePrice: "Le prix est le même dans les deux cas.",
    me: "Moi", meHint: "en espèces, quand le coursier prend le colis", them: "Le destinataire", themHint: "en espèces, à la livraison",
    valueOn: "Le destinataire me paie aussi ce que j’envoie (facultatif)", value: "Valeur de ce que vous envoyez (DT)", valueHelp: "Nous vous reversons ce montant après la livraison.",
    valueInvalid: "Entrez un montant, par exemple 85 ou 85,500.", valueMax: "500 DT maximum",
    youPay: "Vous payez à l’enlèvement", theyPay: "Le destinataire paie à la livraison", nothing: "Rien à payer",
    confirmTitle: "Vérifiez et confirmez", terms: "J’accepte les conditions d’utilisation", confirm: "Confirmer la réservation",
    doneTitle: "C’est réservé !", doneNext: "Le coursier passe pendant le créneau. Envoyez au destinataire le lien de suivi et son code de livraison.",
    share: "Envoyer par WhatsApp", myOrders: "Voir mes commandes", another: "Envoyer un autre colis", copy: "Copier",
    slotJustFull: "Ce créneau vient d’être complet, choisissez-en un autre.",
    priceChanged: "Le prix a changé :", acceptNew: "Confirmer au nouveau prix", cancel: "Annuler",
    offline: "Pas de connexion. Vos choix sont gardés.", retry: "Réessayer",
    closed: "La réservation ouvre bientôt", closedHelp: "Inscrivez-vous pour être prévenu.", waitlist: "Rejoindre la liste d’attente",
  },
  en: {
    title: "Send a parcel", dt: "TND", next: "Continue", back: "Back", edit: "Edit",
    steps: ["Pickup", "Recipient", "Parcel", "Time slot", "Payment", "Confirm"],
    fromTitle: "Where do we pick it up?", fromHint: "Your own addresses only. Manage them in your account.", newAddress: "+ Add one of my addresses",
    toTitle: "Who receives it, and where?", toHint: "For this parcel only: nothing is added to your addresses.",
    name: "Recipient’s name", phone: "Recipient’s phone", governorate: "Governorate", pick: "Choose", zone: "Dropi zone",
    area: "Area, street and number (optional)", landmark: "Landmark", landmarkHint: "For example: opposite the post office, blue door",
    onlyGrandTunis: "For now, we deliver in Grand Tunis.", required: "This field is required.", phoneInvalid: "Enter an 8-digit Tunisian number.",
    sizeTitle: "What size?", from: "from",
    sizes: { small: ["Small", "up to 30×20×10 cm", "phone box, clothes"], medium: ["Medium", "up to 40×30×20 cm", "shoes, small appliance"], large: ["Large", "up to 60×40×40 cm", "duvet, several items"] },
    weightTitle: "How heavy is it?",
    weights: { w2: ["Up to 2 kg", "a book, clothes"], w5: ["2 to 5 kg", "two pairs of shoes"], w10: ["5 to 10 kg", "a small suitcase"], w20: ["10 to 20 kg", "a large suitcase"] },
    over: "Over 20 kg", notAccepted: "Not accepted yet",
    overHelp: "We don’t accept parcels over 20 kg yet.",
    price: "Delivery price", until: "Price guaranteed until 15:40",
    slotTitle: "When should the courier come?", slotHint: "The courier comes at some point in this 3-hour window.", full: "Full", fewLeft: (n: number) => `Only ${n} left`, noSlot: "No time slot that day.",
    payerTitle: "Who pays the delivery?", samePrice: "The price is the same either way.",
    me: "Me", meHint: "in cash, when the courier picks up the parcel", them: "The recipient", themHint: "in cash, on delivery",
    valueOn: "The recipient also pays me for what I’m sending (optional)", value: "Value of what you send (TND)", valueHelp: "We pay you this amount after the delivery.",
    valueInvalid: "Enter an amount, for example 85 or 85.500.", valueMax: "500 TND maximum",
    youPay: "You pay at pickup", theyPay: "The recipient pays on delivery", nothing: "Nothing to pay",
    confirmTitle: "Check and confirm", terms: "I accept the terms of service", confirm: "Confirm booking",
    doneTitle: "Booked!", doneNext: "The courier comes during the slot. Send the recipient the tracking link and their delivery code.",
    share: "Send by WhatsApp", myOrders: "See my orders", another: "Send another parcel", copy: "Copy",
    slotJustFull: "This slot just filled up, please choose another one.",
    priceChanged: "The price changed:", acceptNew: "Confirm at the new price", cancel: "Cancel",
    offline: "No connection. Your choices are kept.", retry: "Retry",
    closed: "Booking opens soon", closedHelp: "Sign up to be told when it opens.", waitlist: "Join the waitlist",
  },
  ar: {
    title: "ابعث كولي", dt: "د.ت", next: "كمّل", back: "ارجع", edit: "بدّل",
    steps: ["منين", "لشكون", "الكولي", "الموعد", "الخلاص", "أكّد"],
    fromTitle: "منين نهزّو الكولي؟", fromHint: "عناوينك إنت برك. تنجم تبدّلهم من حسابك.", newAddress: "+ زيد عنوان متاعك",
    toTitle: "لشكون ولوين نوصّلوه؟", toHint: "للكولي هذا برك: ما يتزاد شي في عناوينك.",
    name: "اسم اللي باش ياخذو", phone: "نومرو اللي باش ياخذو", governorate: "الولاية", pick: "اختار", zone: "منطقة Dropi",
    area: "الحومة، النهج والنومرو (اختياري)", landmark: "علامة قريبة", landmarkHint: "مثلا: قدّام البوسطة، الباب الأزرق",
    onlyGrandTunis: "توّا نوصّلو كان في تونس الكبرى.", required: "لازم تعمّر هذي.", phoneInvalid: "اكتب نومرو تونسي فيه 8 أرقام.",
    sizeTitle: "قدّاش قياس الكولي؟", from: "من",
    sizes: { small: ["صغير", "حتى 30×20×10 cm", "كرذونة تليفون، حوايج"], medium: ["متوسط", "حتى 40×30×20 cm", "صبابط، ماكينة صغيرة"], large: ["كبير", "حتى 60×40×40 cm", "كوفرتة، برشا حاجات"] },
    weightTitle: "قدّاش يوزن؟",
    weights: { w2: ["حتى 2 كيلو", "كتاب، حوايج"], w5: ["من 2 لـ 5 كيلو", "زوز صبابط"], w10: ["من 5 لـ 10 كيلو", "فاليجة صغيرة"], w20: ["من 10 لـ 20 كيلو", "فاليجة كبيرة"] },
    over: "أكثر من 20 كيلو", notAccepted: "مازلنا ما نقبلوهش",
    overHelp: "الكولي اللي يوزن أكثر من 20 كيلو مازلنا ما نقبلوهش.",
    price: "سعر التوصيل", until: "السعر مضمون حتى الساعة 15:40",
    slotTitle: "وقتاش يجي اللي باش يوصّلك؟", slotHint: "يجي في أي وقت وسط الـ 3 سوايع هاذم.", full: "كامل", fewLeft: (n: number) => `مازال ${n} بلايص`, noSlot: "ما فماش موعد في النهار هذا.",
    payerTitle: "شكون يخلّص التوصيل؟", samePrice: "السعر هو بيدو في الحالتين.",
    me: "أنا", meHint: "كاش، كي يجي اللي باش يوصّلك يهزّ الكولي", them: "اللي باش ياخذو", themHint: "كاش، كي يوصلو الكولي",
    valueOn: "اللي باش ياخذو يخلّصني زادة في السلعة (اختياري)", value: "قدّاش تسوى الحاجة اللي باش تبعثها؟ (د.ت)", valueHelp: "المبلغ هذا يرجعلك بعد ما يوصل الكولي.",
    valueInvalid: "اكتب مبلغ، مثلا 85 ولا 85,500.", valueMax: "500 د.ت كحدّ أقصى",
    youPay: "إنت تخلّص كي نهزّو الكولي", theyPay: "اللي باش ياخذو يخلّص كي يوصلو الكولي", nothing: "ما يخلّص شي",
    confirmTitle: "ثبّت وأكّد", terms: "أوافق على شروط الاستخدام", confirm: "أكّد الحجز",
    doneTitle: "تسجّل الحجز!", doneNext: "اللي باش يوصّلك يجي في الموعد. ابعث للي باش ياخذو رابط التتبّع والكود متاع التوصيل.",
    share: "ابعث بالواتساب", myOrders: "طلباتي", another: "ابعث كولي آخر", copy: "انسخ",
    slotJustFull: "الموعد هذا تعمّر توّا، اختار موعد آخر.",
    priceChanged: "تغيّر السعر:", acceptNew: "أكّد بالسعر الجديد", cancel: "بطّل",
    offline: "ما فماش كونكسيون. اختياراتك محفوظة.", retry: "عاود جرّب",
    closed: "الحجز يتحل قريب", closedHelp: "سجّل باش نعلموك.", waitlist: "سجّل في قائمة الانتظار",
  },
} as const;

type Localized = Record<Lang, string>;
// Fake data for the test (no personal data of real people).
const MY_ADDRESSES: { id: string; label: Localized; area: Localized; gov: string }[] = [
  { id: "home", label: { fr: "Maison", en: "Home", ar: "الدار" }, area: { fr: "Ariana · près de la pharmacie", en: "Ariana · near the pharmacy", ar: "أريانة · بحذا الفرمسية" }, gov: "ariana" },
  { id: "work", label: { fr: "Travail", en: "Work", ar: "الخدمة" }, area: { fr: "Tunis · Lafayette", en: "Tunis · Lafayette", ar: "تونس · لافايات" }, gov: "tunis" },
];
const GOVERNORATES: { id: string; name: Localized; zones: Localized[] }[] = [
  { id: "tunis", name: { fr: "Tunis", en: "Tunis", ar: "تونس" }, zones: [{ fr: "La Marsa", en: "La Marsa", ar: "المرسى" }, { fr: "Tunis centre", en: "Central Tunis", ar: "وسط تونس" }] },
  { id: "ariana", name: { fr: "Ariana", en: "Ariana", ar: "أريانة" }, zones: [{ fr: "Ariana ville", en: "Ariana town", ar: "أريانة المدينة" }] },
  { id: "ben-arous", name: { fr: "Ben Arous", en: "Ben Arous", ar: "بن عروس" }, zones: [{ fr: "Ezzahra", en: "Ezzahra", ar: "الزهراء" }] },
  { id: "manouba", name: { fr: "Manouba", en: "Manouba", ar: "منوبة" }, zones: [{ fr: "Manouba ville", en: "Manouba town", ar: "منوبة المدينة" }] },
];
// Starting grid of ADR 0025 §4: size, +1 to another governorate, plus the weight.
const SIZE_PRICE: Record<Size, number> = { small: 7, medium: 9, large: 12 };
const WEIGHT_PRICE: Record<Weight, number> = { w2: 0, w5: 1, w10: 3, w20: 6 };
const DAYS: Record<Lang, string[]> = {
  fr: ["Auj.", "Demain", "Sam. 14", "Dim. 15", "Lun. 16", "Mar. 17", "Mer. 18"],
  en: ["Today", "Tomorrow", "Sat 14", "Sun 15", "Mon 16", "Tue 17", "Wed 18"],
  ar: ["اليوم", "غدوة", "السبت 14", "الأحد 15", "الاثنين 16", "الثلاثاء 17", "الأربعاء 18"],
};
const SUNDAY = 3; // no standard slots on Sunday (ADR 0025 §6)
const SLOTS = [
  { id: "s1", time: "09:00 – 12:00", remaining: 5 },
  { id: "s2", time: "12:00 – 15:00", remaining: 2 },
  { id: "s3", time: "15:00 – 18:00", remaining: 0 },
];

const EMPTY_RECIPIENT = { name: "", phone: "", gov: "", zone: "", area: "", landmark: "" };
type Recipient = typeof EMPTY_RECIPIENT;
const REQUIRED = ["name", "phone", "gov", "zone", "landmark"] as const;
const phoneOk = (v: string) => /^(\+?216)?[2-9]\d{7}$/.test(v.replace(/[\s.-]/g, ""));
const parseAmount = (v: string) => (/^\d+([.,]\d{1,3})?$/.test(v.trim()) ? Number(v.trim().replace(",", ".")) : null);

// TND has 3 decimals; French and Arabic use a decimal comma, English a point (spec).
const money = (v: number, dt: string, lang: Lang) => (
  <bdi dir="ltr">
    {lang === "en" ? v.toFixed(3) : v.toFixed(3).replace(".", ",")} {dt}
  </bdi>
);

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      {children}
      {hint && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
      {error && <p id={`${id}-error`} className="text-sm text-red-700">{error}</p>}
    </div>
  );
}

export function BookingFlow() {
  const [lang, setLang] = useState<Lang>("fr");
  const [scenario, setScenario] = useState<Scenario>("normal");
  const [step, setStep] = useState<Step>("from");
  const [from, setFrom] = useState("home");
  const [to, setTo] = useState<Recipient>(EMPTY_RECIPIENT);
  const [showErrors, setShowErrors] = useState(false);
  const [size, setSize] = useState<Size | null>(null);
  const [weight, setWeight] = useState<Weight | "over" | null>(null);
  const [day, setDay] = useState(1);
  const [slot, setSlot] = useState<string | null>(null);
  const [takenSlot, setTakenSlot] = useState<string | null>(null);
  const [payer, setPayer] = useState<Payer | null>(null);
  const [valueOn, setValueOn] = useState(false);
  const [valueText, setValueText] = useState("");
  const [terms, setTerms] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [priceAsk, setPriceAsk] = useState(false);
  const [increase, setIncrease] = useState(0);
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [seconds, setSeconds] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const t = T[lang];

  const origin = MY_ADDRESSES.find((a) => a.id === from)!;
  const governorate = GOVERNORATES.find((g) => g.id === to.gov);
  const route = governorate && governorate.id !== origin.gov ? 1 : 0;
  const priceOf = (s: Size, w: Weight) => SIZE_PRICE[s] + route + WEIGHT_PRICE[w] + increase;
  const price = size && weight && weight !== "over" ? priceOf(size, weight) : null;
  const value = valueOn ? parseAmount(valueText) : 0;
  const valueError = !valueOn || valueText === "" ? undefined : !value ? t.valueInvalid : value > MAX_VALUE ? t.valueMax : undefined;
  // One amount per person, never split into delivery and goods (ADR 0025 §2).
  const senderPays = payer === "sender" ? (price ?? 0) : 0;
  const recipientPays = (value ?? 0) + (payer === "recipient" ? (price ?? 0) : 0);

  const errors: Partial<Record<keyof Recipient, string>> = {
    ...(to.name.trim() ? {} : { name: t.required }),
    ...(phoneOk(to.phone) ? {} : { phone: t.phoneInvalid }),
    ...(to.gov ? {} : { gov: t.required }),
    ...(to.zone ? {} : { zone: t.required }),
    ...(to.landmark.trim() ? {} : { landmark: t.required }),
  };
  const errorOf = (k: keyof Recipient) => (showErrors ? errors[k] : undefined);

  useEffect(() => heading.current?.focus(), [step]);

  const go = (s: Step) => {
    setNotice(null);
    setPriceAsk(false);
    setShowErrors(false);
    setStep(s);
  };
  const idx = step === "done" ? STEPS.length : STEPS.indexOf(step);
  const canNext =
    step === "from" ||
    step === "to" ||
    (step === "parcel" && price !== null) ||
    (step === "slot" && slot !== null) ||
    (step === "payer" && payer !== null && (!valueOn || (Boolean(value) && !valueError))) ||
    (step === "confirm" && terms);

  const book = () => {
    setPriceAsk(false);
    setSeconds(Math.round((Date.now() - startedAt) / 1000));
    setStep("done");
  };
  const next = () => {
    const firstError = REQUIRED.find((k) => errors[k]);
    if (step === "to" && firstError) {
      setShowErrors(true);
      document.getElementById(`to-${firstError}`)?.focus();
      return;
    }
    if (step !== "confirm") {
      go(STEPS[idx + 1]);
      return;
    }
    if (scenario === "slotFull" && takenSlot === null) {
      setTakenSlot(slot);
      setSlot(null);
      setStep("slot");
      setNotice(t.slotJustFull);
      return;
    }
    if (scenario === "priceChanged" && increase === 0) {
      setPriceAsk(true);
      return;
    }
    book();
  };
  const restart = () => {
    setTo(EMPTY_RECIPIENT);
    setSize(null);
    setWeight(null);
    setSlot(null);
    setTakenSlot(null);
    setPayer(null);
    setValueOn(false);
    setValueText("");
    setTerms(false);
    setIncrease(0);
    setStartedAt(Date.now());
    go("from");
  };

  const card = (selected: boolean, disabled = false) =>
    `w-full rounded-xl border p-4 text-start min-h-[44px] ${disabled ? "opacity-50" : ""} ${selected ? "border-primary ring-2 ring-primary" : "border-border"}`;
  const input = "w-full rounded-lg border bg-background p-3";
  const title = (text: string) => <h1 ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">{text}</h1>;
  const bound = (k: keyof Recipient, hint = false) => ({
    id: `to-${k}`,
    value: to[k],
    "aria-invalid": errorOf(k) ? true : undefined,
    "aria-describedby": [hint && `to-${k}-hint`, errorOf(k) && `to-${k}-error`].filter(Boolean).join(" ") || undefined,
    className: input,
  });
  const set = (patch: Partial<Recipient>) => setTo((r) => ({ ...r, ...patch }));

  const amounts = (
    <dl className="space-y-2 rounded-xl border bg-muted p-4" aria-live="polite">
      {payer === "sender" && (
        <div className="flex items-baseline justify-between gap-3">
          <dt>{t.youPay}</dt>
          <dd className="shrink-0 text-lg font-semibold">{money(senderPays, t.dt, lang)}</dd>
        </div>
      )}
      <div className="flex items-baseline justify-between gap-3">
        <dt>{t.theyPay}</dt>
        <dd className="shrink-0 text-lg font-semibold">{recipientPays > 0 ? money(recipientPays, t.dt, lang) : t.nothing}</dd>
      </div>
    </dl>
  );

  const summary: [string, ReactNode, Step][] =
    size && weight && weight !== "over"
      ? [
          [t.steps[0], `${origin.label[lang]} · ${origin.area[lang]}`, "from"],
          [t.steps[1], <>{to.name} · <bdi dir="ltr">{to.phone}</bdi><br />{governorate?.zones.find((z) => z.en === to.zone)?.[lang]} · {to.landmark}</>, "to"],
          [t.steps[2], `${t.sizes[size][0]} · ${t.weights[weight][0]}`, "parcel"],
          [t.steps[3], <>{DAYS[lang][day]} · <bdi dir="ltr">{SLOTS.find((s) => s.id === slot)?.time}</bdi></>, "slot"],
          [t.payerTitle, payer === "sender" ? t.me : t.them, "payer"],
        ]
      : [];

  return (
    <div dir={lang === "ar" ? "rtl" : "ltr"} lang={lang} className="mx-auto flex min-h-screen max-w-sm flex-col bg-background text-foreground">
      <header className="flex items-center justify-between border-b p-3">
        <span className="font-semibold">{t.title}</span>
        <div className="flex gap-1" role="group" aria-label="Langue">
          {(["fr", "ar", "en"] as const).map((l) => (
            <Button key={l} size="sm" variant={l === lang ? "default" : "outline"} onClick={() => setLang(l)}>
              {l.toUpperCase()}
            </Button>
          ))}
        </div>
      </header>

      {scenario === "offline" && (
        <div role="alert" className="flex items-center justify-between gap-2 bg-amber-100 p-3 text-sm text-amber-900">
          {t.offline}
          <Button size="sm" variant="outline" onClick={() => setScenario("normal")}>{t.retry}</Button>
        </div>
      )}

      {scenario === "closed" ? (
        <main className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <h1 className="text-xl font-semibold">{t.closed}</h1>
          <p className="text-muted-foreground">{t.closedHelp}</p>
          <Button>{t.waitlist}</Button>
        </main>
      ) : (
        <>
          {step !== "done" && (
            <ol className="flex gap-1 p-3" aria-label="progress">
              {STEPS.map((s, i) => (
                <li key={s} aria-current={i === idx ? "step" : undefined} className="flex-1 space-y-1 text-center">
                  <div className={`h-1.5 rounded ${i <= idx ? "bg-primary" : "bg-muted"}`} />
                  <span className={i === idx ? "text-[10px] font-semibold" : "sr-only"}>{t.steps[i]}</span>
                </li>
              ))}
            </ol>
          )}
          <main className="flex-1 space-y-3 p-4">
            {notice && <p role="alert" className="rounded-lg bg-amber-100 p-3 text-sm text-amber-900">{notice}</p>}

            {step === "from" && (
              <>
                {title(t.fromTitle)}
                <p className="text-sm text-muted-foreground">{t.fromHint}</p>
                {MY_ADDRESSES.map((a) => (
                  <button key={a.id} aria-pressed={from === a.id} className={card(from === a.id)} onClick={() => setFrom(a.id)}>
                    <div className="font-medium">{a.label[lang]}</div>
                    <div className="text-sm text-muted-foreground">{a.area[lang]}</div>
                  </button>
                ))}
                <Button variant="link" className="px-0">{t.newAddress}</Button>
              </>
            )}

            {step === "to" && (
              <>
                {title(t.toTitle)}
                <p className="text-sm text-muted-foreground">{t.toHint}</p>
                <Field id="to-name" label={t.name} error={errorOf("name")}>
                  <input type="text" autoComplete="off" {...bound("name")} onChange={(e) => set({ name: e.target.value })} />
                </Field>
                <Field id="to-phone" label={t.phone} error={errorOf("phone")}>
                  <input type="tel" inputMode="tel" autoComplete="off" dir="ltr" {...bound("phone")} onChange={(e) => set({ phone: e.target.value })} />
                </Field>
                <Field id="to-gov" label={t.governorate} hint={t.onlyGrandTunis} error={errorOf("gov")}>
                  <select
                    {...bound("gov", true)}
                    onChange={(e) => {
                      const zones = GOVERNORATES.find((g) => g.id === e.target.value)?.zones ?? [];
                      set({ gov: e.target.value, zone: zones.length === 1 ? zones[0].en : "" });
                    }}
                  >
                    <option value="">{t.pick}</option>
                    {GOVERNORATES.map((g) => (
                      <option key={g.id} value={g.id}>{g.name[lang]}</option>
                    ))}
                  </select>
                </Field>
                <Field id="to-zone" label={t.zone} error={errorOf("zone")}>
                  <select {...bound("zone")} disabled={!governorate} onChange={(e) => set({ zone: e.target.value })}>
                    <option value="">{t.pick}</option>
                    {governorate?.zones.map((z) => (
                      <option key={z.en} value={z.en}>{z[lang]}</option>
                    ))}
                  </select>
                </Field>
                <Field id="to-area" label={t.area}>
                  <input type="text" autoComplete="off" {...bound("area")} onChange={(e) => set({ area: e.target.value })} />
                </Field>
                <Field id="to-landmark" label={t.landmark} hint={t.landmarkHint} error={errorOf("landmark")}>
                  <input type="text" autoComplete="off" {...bound("landmark", true)} onChange={(e) => set({ landmark: e.target.value })} />
                </Field>
              </>
            )}

            {step === "parcel" && (
              <>
                {title(t.sizeTitle)}
                {SIZES.map((s, i) => (
                  <button key={s} aria-pressed={size === s} className={card(size === s)} onClick={() => setSize(s)}>
                    <div className="flex items-center gap-3">
                      <span aria-hidden className="text-3xl">{["✉️", "👟", "📦"][i]}</span>
                      <div className="flex-1">
                        <div className="font-medium">{t.sizes[s][0]}</div>
                        <div className="text-sm text-muted-foreground">{t.sizes[s][1]}</div>
                        <div className="text-xs text-muted-foreground">{t.sizes[s][2]}</div>
                      </div>
                      <div className="text-end font-semibold">
                        {(weight === null || weight === "over") && <span className="text-xs font-normal">{t.from} </span>}
                        {money(priceOf(s, weight === null || weight === "over" ? "w2" : weight), t.dt, lang)}
                      </div>
                    </div>
                  </button>
                ))}
                <h2 className="pt-2 text-lg font-semibold">{t.weightTitle}</h2>
                <div className="grid grid-cols-2 gap-2">
                  {WEIGHTS.map((w) => (
                    <button key={w} aria-pressed={weight === w} className={card(weight === w)} onClick={() => setWeight(w)}>
                      <div className="font-medium">{t.weights[w][0]}</div>
                      <div className="text-xs text-muted-foreground">{t.weights[w][1]}</div>
                    </button>
                  ))}
                </div>
                <button aria-pressed={weight === "over"} className={card(weight === "over")} onClick={() => setWeight("over")}>
                  <div className="flex justify-between gap-2">
                    <span className="font-medium">{t.over}</span>
                    <span className="text-sm text-muted-foreground">{t.notAccepted}</span>
                  </div>
                </button>
                {weight === "over" && <p role="alert" className="text-sm text-red-700">{t.overHelp}</p>}
                {price !== null && (
                  <p className="flex justify-between border-t pt-3 font-semibold" aria-live="polite">
                    <span>{t.price}</span>
                    {money(price, t.dt, lang)}
                  </p>
                )}
              </>
            )}

            {step === "slot" && (
              <>
                {title(t.slotTitle)}
                <p className="text-sm text-muted-foreground">{t.slotHint}</p>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {DAYS[lang].map((d, i) => (
                    <Button
                      key={d}
                      size="sm"
                      aria-pressed={i === day}
                      variant={i === day ? "default" : "outline"}
                      onClick={() => {
                        setDay(i);
                        setSlot(null);
                      }}
                    >
                      {d}
                    </Button>
                  ))}
                </div>
                {day === SUNDAY ? (
                  <p className="rounded-xl border p-4 text-muted-foreground">{t.noSlot}</p>
                ) : (
                  SLOTS.map((s) => {
                    const full = s.remaining === 0 || takenSlot === s.id;
                    return (
                      <button key={s.id} disabled={full} aria-pressed={slot === s.id} className={card(slot === s.id, full)} onClick={() => setSlot(s.id)}>
                        <div className="flex justify-between">
                          <bdi dir="ltr" className="font-medium">{s.time}</bdi>
                          <span className="text-sm text-muted-foreground">{full ? t.full : s.remaining <= 2 ? t.fewLeft(s.remaining) : ""}</span>
                        </div>
                      </button>
                    );
                  })
                )}
              </>
            )}

            {step === "payer" && price !== null && (
              <>
                {title(t.payerTitle)}
                <p className="flex justify-between font-semibold">
                  <span>{t.price}</span>
                  {money(price, t.dt, lang)}
                </p>
                <p className="text-sm text-muted-foreground">{t.samePrice}</p>
                {([["sender", t.me, t.meHint], ["recipient", t.them, t.themHint]] as const).map(([p, label, hint]) => (
                  <button key={p} aria-pressed={payer === p} className={card(payer === p)} onClick={() => setPayer(p)}>
                    <div className="font-medium">{label}</div>
                    <div className="text-sm text-muted-foreground">{hint}</div>
                  </button>
                ))}
                <label className="flex min-h-[44px] items-center gap-2 pt-2">
                  <input type="checkbox" checked={valueOn} onChange={(e) => setValueOn(e.target.checked)} />
                  <span>{t.valueOn}</span>
                </label>
                {valueOn && (
                  <Field id="value" label={t.value} hint={t.valueHelp} error={valueError}>
                    <input
                      id="value"
                      dir="ltr"
                      inputMode="decimal"
                      className={input}
                      value={valueText}
                      aria-invalid={valueError ? true : undefined}
                      aria-describedby={valueError ? "value-hint value-error" : "value-hint"}
                      onChange={(e) => setValueText(e.target.value)}
                    />
                  </Field>
                )}
                {payer !== null && !valueError && amounts}
              </>
            )}

            {step === "confirm" && price !== null && (
              <>
                {title(t.confirmTitle)}
                <dl className="space-y-2 rounded-xl border p-4 text-sm">
                  {summary.map(([k, v, s]) => (
                    <div key={s} className="flex items-center justify-between gap-2">
                      <dt className="text-muted-foreground">{k}</dt>
                      <dd className="flex flex-1 items-center justify-end gap-2 text-end">
                        <span>{v}</span>
                        <Button size="sm" variant="link" className="px-0" aria-label={`${t.edit}: ${k}`} onClick={() => go(s)}>{t.edit}</Button>
                      </dd>
                    </div>
                  ))}
                  <div className="flex justify-between border-t pt-2 font-semibold">
                    <dt>{t.price}</dt>
                    <dd>{money(price, t.dt, lang)}</dd>
                  </div>
                </dl>
                {amounts}
                <p className="text-sm text-muted-foreground">{t.until}</p>
                <label className="flex min-h-[44px] items-center gap-2">
                  <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
                  <span>{t.terms}</span>
                </label>
                {priceAsk && (
                  <div role="alert" className="space-y-2 rounded-xl bg-amber-100 p-3 text-amber-900">
                    <p>
                      {t.priceChanged} {money(price, t.dt, lang)} {lang === "ar" ? "←" : "→"} {money(price + 1, t.dt, lang)}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        onClick={() => {
                          setIncrease(1);
                          book();
                        }}
                      >
                        {t.acceptNew}
                      </Button>
                      <Button variant="outline" onClick={() => setPriceAsk(false)}>{t.cancel}</Button>
                    </div>
                  </div>
                )}
              </>
            )}

            {step === "done" && (
              <div className="space-y-4 py-6 text-center">
                <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold outline-none">{t.doneTitle}</h1>
                <p className="text-lg">
                  <bdi dir="ltr" className="font-mono">DRP-7K2M9Q</bdi> <Button size="sm" variant="outline">{t.copy}</Button>
                </p>
                <div className="text-start">{amounts}</div>
                <p className="text-muted-foreground">{t.doneNext}</p>
                <p className="text-xs text-muted-foreground">
                  ⏱ <bdi dir="ltr">{seconds} s</bdi>
                </p>
                <div className="flex flex-col gap-2">
                  <Button>{t.share}</Button>
                  <Button variant="outline">{t.myOrders}</Button>
                  <Button variant="outline" onClick={restart}>{t.another}</Button>
                </div>
              </div>
            )}
          </main>

          {step !== "done" && (
            <footer className="sticky bottom-0 flex gap-2 border-t bg-background p-3">
              {idx > 0 && <Button variant="outline" onClick={() => go(STEPS[idx - 1])}>{t.back}</Button>}
              <Button className="flex-1" disabled={!canNext || priceAsk} onClick={next}>
                {step === "confirm" ? t.confirm : t.next}
              </Button>
            </footer>
          )}
        </>
      )}

      {/* Moderator panel (task 3 of the test script): not part of the product. */}
      <details className="border-t bg-muted p-2 text-xs" dir="ltr">
        <summary>Moderator: scenario = {scenario}</summary>
        <div className="flex flex-wrap gap-1 pt-2">
          {(["normal", "slotFull", "priceChanged", "offline", "closed"] as const).map((s) => (
            <Button key={s} size="sm" variant={s === scenario ? "default" : "outline"} onClick={() => setScenario(s)}>{s}</Button>
          ))}
        </div>
      </details>
    </div>
  );
}

export default BookingFlow;

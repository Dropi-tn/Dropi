import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

// Clickable prototype of the booking flow (#149) for the moderated test. Design canvas
// only: fake data, no API calls, never deployed. Spec: docs/ux/booking-flow.md.
// The moderator panel (bottom) switches the states of task 3 (slot full, price changed,
// offline, booking closed). Arabic strings await the native review of #135.

type Lang = "fr" | "ar" | "en";
type Step = "addresses" | "size" | "slot" | "price" | "cod" | "confirm" | "done";
type Scenario = "normal" | "slotFull" | "priceChanged" | "offline" | "closed";
type Size = "small" | "medium" | "large";

const STEPS: Exclude<Step, "done">[] = ["addresses", "size", "slot", "price", "cod", "confirm"];

const T = {
  fr: {
    steps: ["Adresses", "Taille", "Créneau", "Prix", "Paiement", "Confirmer"],
    from: "D’où ?", to: "Vers où ?", newAddress: "+ Nouvelle adresse", sameAddress: "Choisissez deux adresses différentes",
    notServed: "Zone pas encore desservie", next: "Continuer", back: "Retour", edit: "Modifier",
    sizeTitle: "Quelle taille ?", sizeHelp: "Comment choisir ?",
    sizes: { small: ["Petit", "jusqu’à 30×20×10 cm · 2 kg", "boîte de téléphone, vêtements"], medium: ["Moyen", "jusqu’à 40×30×20 cm · 5 kg", "chaussures, petit appareil"], large: ["Grand", "jusqu’à 60×40×40 cm · 15 kg", "couette, plusieurs articles"] },
    slotTitle: "Quand passe le coursier ?", full: "Complet", fewLeft: (n: number) => `Plus que ${n} places`,
    priceTitle: "Votre prix", fee: "Frais de livraison", total: "Total", until: "Prix garanti jusqu’à 15:40",
    codTitle: "Le destinataire paie-t-il à la livraison ?", no: "Non", yes: "Oui", amount: "Montant (DT)",
    codHelp: "Le coursier encaisse ce montant en espèces et vous le reverse.", codMax: "500 DT maximum",
    confirmTitle: "Vérifiez et confirmez", terms: "J’accepte les conditions d’utilisation", confirm: "Confirmer la réservation",
    cod: "À encaisser", none: "Aucun",
    doneTitle: "C’est réservé !", doneNext: "Le coursier passe dans le créneau. Le destinataire reçoit un SMS avec le lien de suivi.",
    myOrders: "Voir mes commandes", another: "Envoyer un autre colis", copy: "Copier",
    slotJustFull: "Ce créneau vient d’être complet, choisissez-en un autre.",
    priceChanged: (o: string, n: string) => `Le prix a changé : ${o} → ${n}`, acceptNew: "Confirmer au nouveau prix", cancel: "Annuler",
    offline: "Pas de connexion. Vos choix sont gardés.", retry: "Réessayer",
    closed: "La réservation ouvre bientôt", closedHelp: "Inscrivez-vous pour être prévenu.", waitlist: "Rejoindre la liste d’attente",
    title: "Envoyer un colis", dt: "DT",
  },
  en: {
    steps: ["Addresses", "Size", "Time slot", "Price", "Payment", "Confirm"],
    from: "From where?", to: "Where to?", newAddress: "+ New address", sameAddress: "Choose two different addresses",
    notServed: "Not served yet", next: "Continue", back: "Back", edit: "Edit",
    sizeTitle: "What size?", sizeHelp: "How to choose?",
    sizes: { small: ["Small", "up to 30×20×10 cm · 2 kg", "phone box, clothes"], medium: ["Medium", "up to 40×30×20 cm · 5 kg", "shoes, small appliance"], large: ["Large", "up to 60×40×40 cm · 15 kg", "duvet, several items"] },
    slotTitle: "When should the courier come?", full: "Full", fewLeft: (n: number) => `Only ${n} left`,
    priceTitle: "Your price", fee: "Delivery fee", total: "Total", until: "Price guaranteed until 15:40",
    codTitle: "Does the recipient pay on delivery?", no: "No", yes: "Yes", amount: "Amount (TND)",
    codHelp: "The courier collects this amount in cash and pays it to you.", codMax: "500 TND maximum",
    confirmTitle: "Check and confirm", terms: "I accept the terms of service", confirm: "Confirm booking",
    cod: "To collect", none: "None",
    doneTitle: "Booked!", doneNext: "The courier comes during the slot. The recipient gets an SMS with the tracking link.",
    myOrders: "See my orders", another: "Send another parcel", copy: "Copy",
    slotJustFull: "This slot just filled up, please choose another one.",
    priceChanged: (o: string, n: string) => `The price changed: ${o} → ${n}`, acceptNew: "Confirm at the new price", cancel: "Cancel",
    offline: "No connection. Your choices are kept.", retry: "Retry",
    closed: "Booking opens soon", closedHelp: "Sign up to be told when it opens.", waitlist: "Join the waitlist",
    title: "Send a parcel", dt: "TND",
  },
  ar: {
    steps: ["العناوين", "القياس", "الموعد", "السعر", "الدفع", "أكّد"],
    from: "منين؟", to: "لوين؟", newAddress: "+ عنوان جديد", sameAddress: "اختار زوز عناوين مختلفين",
    notServed: "المنطقة هذي مازلنا ما نوصلولهاش", next: "كمّل", back: "ارجع", edit: "بدّل",
    sizeTitle: "قدّاش قياس الكولي؟", sizeHelp: "كيفاش تختار؟",
    sizes: { small: ["صغير", "حتى 30×20×10 cm · 2 kg", "كرذونة تليفون، حوايج"], medium: ["متوسط", "حتى 40×30×20 cm · 5 kg", "صبابط، ماكينة صغيرة"], large: ["كبير", "حتى 60×40×40 cm · 15 kg", "كوفرتة، برشا حاجات"] },
    slotTitle: "وقتاش يجي اللي باش يوصّلك؟", full: "كامل", fewLeft: (n: number) => `مازال ${n} بلايص`,
    priceTitle: "السعر", fee: "معلوم التوصيل", total: "المجموع", until: "السعر مضمون حتى الساعة 15:40",
    codTitle: "اللي باش ياخذو يخلّص كي يوصلو الكولي؟", no: "لا", yes: "إيه", amount: "المبلغ (د.ت)",
    codHelp: "يتسلّم عون التوصيل هذا المبلغ نقدًا ثم يُحوّله إليك.", codMax: "500 د.ت كحدّ أقصى",
    confirmTitle: "ثبّت وأكّد", terms: "أوافق على شروط الاستخدام", confirm: "أكّد الحجز",
    cod: "المبلغ المطلوب تحصيله", none: "لا شيء",
    doneTitle: "تسجّل الحجز!", doneNext: "اللي باش يوصّلك يجي في الموعد، واللي باش ياخذو يوصلو SMS فيه رابط التتبّع.",
    myOrders: "طلباتي", another: "ابعث كولي آخر", copy: "انسخ",
    slotJustFull: "الموعد هذا تعمّر توّا، اختار موعد آخر.",
    priceChanged: (o: string, n: string) => `تغيّر السعر: ${o} ← ${n}`, acceptNew: "أكّد بالسعر الجديد", cancel: "بطّل",
    offline: "ما فماش كونكسيون. اختياراتك محفوظة.", retry: "عاود جرّب",
    closed: "الحجز يتحل قريب", closedHelp: "سجّل باش نعلموك.", waitlist: "سجّل في قائمة الانتظار",
    title: "ابعث كولي", dt: "د.ت",
  },
} as const;

// Fake data for the test (no personal data of real people).
const ADDRESSES = [
  { id: "home", label: { fr: "Maison", en: "Home", ar: "الدار" }, area: "Ariana · près de la pharmacie", name: "Moi", served: true },
  { id: "sister", label: { fr: "Sœur", en: "Sister", ar: "أختي" }, area: "La Marsa · rue des jasmins", name: "Amira", served: true },
  { id: "aunt", label: { fr: "Tante", en: "Aunt", ar: "خالتي" }, area: "Sfax · centre", name: "Leila", served: false },
];
const PRICES: Record<Size, number> = { small: 7, medium: 9, large: 12 };
const DAYS: Record<Lang, string[]> = {
  fr: ["Auj.", "Demain", "Sam. 14", "Dim. 15", "Lun. 16", "Mar. 17", "Mer. 18"],
  en: ["Today", "Tomorrow", "Sat 14", "Sun 15", "Mon 16", "Tue 17", "Wed 18"],
  ar: ["اليوم", "غدوة", "السبت 14", "الأحد 15", "الاثنين 16", "الثلاثاء 17", "الأربعاء 18"],
};
const SLOTS = [
  { id: "s1", time: "08:00 – 10:00", remaining: 5 },
  { id: "s2", time: "10:00 – 12:00", remaining: 2 },
  { id: "s3", time: "14:00 – 16:00", remaining: 0 },
  { id: "s4", time: "16:00 – 18:00", remaining: 8 },
];

// TND has 3 decimals; French and Arabic use a decimal comma, English a point (spec).
const money = (v: number, dt: string, lang: Lang) => (
  <bdi dir="ltr">
    {lang === "en" ? v.toFixed(3) : v.toFixed(3).replace(".", ",")} {dt}
  </bdi>
);

export function BookingFlow() {
  const [lang, setLang] = useState<Lang>("fr");
  const [scenario, setScenario] = useState<Scenario>("normal");
  const [step, setStep] = useState<Step>("addresses");
  const [from, setFrom] = useState("home");
  const [to, setTo] = useState<string | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [day, setDay] = useState(1);
  const [slot, setSlot] = useState<string | null>(null);
  const [cod, setCod] = useState<number | null>(null);
  const [terms, setTerms] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [priceAsk, setPriceAsk] = useState(false);
  const [startedAt] = useState(() => Date.now());
  const heading = useRef<HTMLHeadingElement>(null);
  const t = T[lang];
  const extra = scenario === "priceChanged" && step === "done" ? 1 : 0;
  const price = size ? PRICES[size] + extra : 0;

  useEffect(() => heading.current?.focus(), [step]);

  const go = (s: Step) => {
    setNotice(null);
    setStep(s);
  };
  const idx = step === "done" ? STEPS.length : STEPS.indexOf(step);
  const canNext =
    (step === "addresses" && to !== null && to !== from) ||
    (step === "size" && size !== null) ||
    (step === "slot" && slot !== null) ||
    step === "price" ||
    (step === "cod" && (cod === null || (cod > 0 && cod <= 500))) ||
    (step === "confirm" && terms);

  const confirm = () => {
    if (scenario === "slotFull") {
      setSlot(null);
      setStep("slot");
      setNotice(t.slotJustFull);
      return;
    }
    if (scenario === "priceChanged" && !priceAsk) {
      setPriceAsk(true);
      return;
    }
    setPriceAsk(false);
    setStep("done");
  };
  const next = () => (step === "confirm" ? confirm() : go(STEPS[idx + 1]));

  const card = (selected: boolean, disabled = false) =>
    `w-full rounded-xl border p-4 text-start min-h-[44px] ${disabled ? "opacity-50" : ""} ${selected ? "border-primary ring-2 ring-primary" : "border-border"}`;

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
                <li key={s} className={`h-1.5 flex-1 rounded ${i <= idx ? "bg-primary" : "bg-muted"}`} title={t.steps[i]} />
              ))}
            </ol>
          )}
          <main className="flex-1 space-y-3 p-4">
            {notice && <p role="alert" className="rounded-lg bg-amber-100 p-3 text-sm text-amber-900">{notice}</p>}

            {step === "addresses" && (
              <>
                <h1 ref={heading} tabIndex={-1} className="text-lg font-semibold">{t.from}</h1>
                {ADDRESSES.filter((a) => a.served).map((a) => (
                  <button key={a.id} className={card(from === a.id)} onClick={() => setFrom(a.id)}>
                    <div className="font-medium">{a.label[lang]}</div>
                    <div className="text-sm text-muted-foreground">{a.area}</div>
                  </button>
                ))}
                <h2 className="pt-2 text-lg font-semibold">{t.to}</h2>
                {ADDRESSES.map((a) => (
                  <button key={a.id} disabled={!a.served} className={card(to === a.id, !a.served)} onClick={() => setTo(a.id)}>
                    <div className="font-medium">{a.label[lang]} · {a.name}</div>
                    <div className="text-sm text-muted-foreground">{a.served ? a.area : t.notServed}</div>
                  </button>
                ))}
                <Button variant="link" className="px-0">{t.newAddress}</Button>
                {to === from && <p role="alert" className="text-sm text-destructive">{t.sameAddress}</p>}
              </>
            )}

            {step === "size" && (
              <>
                <h1 ref={heading} tabIndex={-1} className="text-lg font-semibold">{t.sizeTitle}</h1>
                {(["small", "medium", "large"] as const).map((s, i) => (
                  <button key={s} className={card(size === s)} onClick={() => setSize(s)}>
                    <div className="flex items-center gap-3">
                      <span aria-hidden className="text-3xl">{["✉️", "👟", "📦"][i]}</span>
                      <div className="flex-1">
                        <div className="font-medium">{t.sizes[s][0]}</div>
                        <div className="text-sm text-muted-foreground">{t.sizes[s][1]}</div>
                        <div className="text-xs text-muted-foreground">{t.sizes[s][2]}</div>
                      </div>
                      <div className="font-semibold">{money(PRICES[s], t.dt, lang)}</div>
                    </div>
                  </button>
                ))}
                <Button variant="link" className="px-0">{t.sizeHelp}</Button>
              </>
            )}

            {step === "slot" && (
              <>
                <h1 ref={heading} tabIndex={-1} className="text-lg font-semibold">{t.slotTitle}</h1>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {DAYS[lang].map((d, i) => (
                    <Button key={d} size="sm" variant={i === day ? "default" : "outline"} onClick={() => setDay(i)}>{d}</Button>
                  ))}
                </div>
                {SLOTS.map((s) => {
                  const full = s.remaining === 0 || (notice !== null && s.id === "s1");
                  return (
                    <button key={s.id} disabled={full} className={card(slot === s.id, full)} onClick={() => setSlot(s.id)}>
                      <div className="flex justify-between">
                        <bdi dir="ltr" className="font-medium">{s.time}</bdi>
                        <span className="text-sm text-muted-foreground">{full ? t.full : s.remaining <= 2 ? t.fewLeft(s.remaining) : ""}</span>
                      </div>
                    </button>
                  );
                })}
              </>
            )}

            {step === "price" && size && (
              <>
                <h1 ref={heading} tabIndex={-1} className="text-lg font-semibold">{t.priceTitle}</h1>
                <div className="space-y-2 rounded-xl border p-4">
                  <div className="flex justify-between"><span>{t.fee}</span>{money(price, t.dt, lang)}</div>
                  <div className="flex justify-between border-t pt-2 font-semibold"><span>{t.total}</span>{money(price, t.dt, lang)}</div>
                </div>
                <p className="text-sm text-muted-foreground">{t.until}</p>
              </>
            )}

            {step === "cod" && (
              <>
                <h1 ref={heading} tabIndex={-1} className="text-lg font-semibold">{t.codTitle}</h1>
                <div className="flex gap-2">
                  <Button variant={cod === null ? "default" : "outline"} onClick={() => setCod(null)}>{t.no}</Button>
                  <Button variant={cod !== null ? "default" : "outline"} onClick={() => setCod(0)}>{t.yes}</Button>
                </div>
                {cod !== null && (
                  <label className="block space-y-1">
                    <span className="text-sm">{t.amount}</span>
                    <input
                      dir="ltr"
                      inputMode="decimal"
                      className="w-full rounded-lg border p-3"
                      value={cod || ""}
                      onChange={(e) => setCod(Number(e.target.value.replace(",", ".")) || 0)}
                    />
                    {cod > 500 && <span role="alert" className="text-sm text-destructive">{t.codMax}</span>}
                    <span className="block text-sm text-muted-foreground">{t.codHelp}</span>
                  </label>
                )}
              </>
            )}

            {step === "confirm" && size && (
              <>
                <h1 ref={heading} tabIndex={-1} className="text-lg font-semibold">{t.confirmTitle}</h1>
                <dl className="space-y-2 rounded-xl border p-4 text-sm">
                  {[
                    [t.steps[0], `${ADDRESSES.find((a) => a.id === from)?.label[lang]} ${lang === "ar" ? "←" : "→"} ${ADDRESSES.find((a) => a.id === to)?.label[lang]}`, "addresses"],
                    [t.steps[1], t.sizes[size][0], "size"],
                    [t.steps[2], `${DAYS[lang][day]} · ${SLOTS.find((s) => s.id === slot)?.time}`, "slot"],
                    [t.total, money(price, t.dt, lang), "price"],
                    [t.cod, cod ? money(cod, t.dt, lang) : t.none, "cod"],
                  ].map(([k, v, s]) => (
                    <div key={String(s)} className="flex items-center justify-between gap-2">
                      <dt className="text-muted-foreground">{k}</dt>
                      <dd className="flex-1 text-end">{v}</dd>
                      <Button size="sm" variant="link" onClick={() => go(s as Step)}>{t.edit}</Button>
                    </div>
                  ))}
                </dl>
                <label className="flex min-h-[44px] items-center gap-2">
                  <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
                  <span>{t.terms}</span>
                </label>
                {priceAsk && (
                  <div role="alert" className="space-y-2 rounded-xl bg-amber-100 p-3 text-amber-900">
                    <p>{t.priceChanged(`${price}${lang === "en" ? "." : ","}000`, `${price + 1}${lang === "en" ? "." : ","}000 ${t.dt}`)}</p>
                    <div className="flex gap-2">
                      <Button onClick={confirm}>{t.acceptNew}</Button>
                      <Button variant="outline" onClick={() => setPriceAsk(false)}>{t.cancel}</Button>
                    </div>
                  </div>
                )}
              </>
            )}

            {step === "done" && (
              <div className="space-y-4 py-6 text-center">
                <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold">{t.doneTitle}</h1>
                <p className="text-lg"><bdi dir="ltr" className="font-mono">DRP-7K2M9Q</bdi> <Button size="sm" variant="outline">{t.copy}</Button></p>
                <p className="text-muted-foreground">{t.doneNext}</p>
                <p className="text-xs text-muted-foreground">⏱ {Math.round((Date.now() - startedAt) / 1000)} s</p>
                <div className="flex flex-col gap-2">
                  <Button>{t.myOrders}</Button>
                  <Button variant="outline" onClick={() => { setStep("addresses"); setTo(null); setSize(null); setSlot(null); setCod(null); setTerms(false); }}>{t.another}</Button>
                </div>
              </div>
            )}
          </main>

          {step !== "done" && (
            <footer className="sticky bottom-0 flex gap-2 border-t bg-background p-3">
              {idx > 0 && <Button variant="outline" onClick={() => go(STEPS[idx - 1])}>{t.back}</Button>}
              <Button className="flex-1" disabled={!canNext || (step === "confirm" && priceAsk)} onClick={next}>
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

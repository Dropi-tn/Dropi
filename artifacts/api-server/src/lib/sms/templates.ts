import type { UserLang } from "@workspace/db";

// SMS texts (#164, ADR 0017). Rules, checked by test/sms.test.ts:
// - never an address, a name or the cash amount: only the order code, a time, a
//   tracking link or the delivery code;
// - one segment: 160 characters for French/English (GSM-7), 70 for Arabic (UCS-2);
//   an Arabic message carrying a link may use two segments (134 characters);
// - Arabic is Tunisian Derja (decision #52 item 10), to be reviewed with the UI copy.

export const SMS_EVENTS = ["booked", "in_transit", "delivered", "failed_attempt", "returned"] as const;
export type SmsEvent = (typeof SMS_EVENTS)[number];
export const SMS_AUDIENCES = ["customer", "recipient"] as const;
export type SmsAudience = (typeof SMS_AUDIENCES)[number];

export type SmsVars = {
  code: string; // the public order code, DRP-XXXXXX
  slot?: string; // pickup time, already formatted ("12/12 09:00")
  link?: string; // tracking link
  otp?: string; // delivery code (6 digits)
};

type Template = (v: SmsVars) => string;
type Texts = Record<UserLang, Template>;

// Which messages exist, per event and audience; anything else is not sent.
const TEMPLATES: Partial<Record<SmsEvent, Partial<Record<SmsAudience, Texts>>>> = {
  booked: {
    customer: {
      fr: (v) => `Dropi: commande ${v.code} confirmée. Enlèvement le ${v.slot}.`,
      en: (v) => `Dropi: order ${v.code} confirmed. Pickup on ${v.slot}.`,
      ar: (v) => `دروبي: الطلبية ${v.code} تأكدت. نجيو ناخذوها ${v.slot}`,
    },
    recipient: {
      fr: (v) => `Dropi: un colis ${v.code} arrive pour vous. Suivi: ${v.link}`,
      en: (v) => `Dropi: parcel ${v.code} is on its way to you. Track: ${v.link}`,
      ar: (v) => `دروبي: عندك طرد ${v.code} جاي. تتبعو: ${v.link}`,
    },
  },
  in_transit: {
    recipient: {
      fr: (v) => `Dropi: colis ${v.code} en route. Code de livraison ${v.otp}, à donner au livreur seulement.`,
      en: (v) => `Dropi: parcel ${v.code} is out for delivery. Delivery code ${v.otp}, give it to the courier only.`,
      ar: (v) => `دروبي: الطرد ${v.code} في الطريق. الكود ${v.otp} عطيه للليفرور برك`,
    },
  },
  delivered: {
    customer: {
      fr: (v) => `Dropi: colis ${v.code} livré. Merci!`,
      en: (v) => `Dropi: parcel ${v.code} delivered. Thank you!`,
      ar: (v) => `دروبي: الطرد ${v.code} وصل. يعيشك!`,
    },
  },
  failed_attempt: {
    customer: {
      fr: (v) => `Dropi: livraison du colis ${v.code} non aboutie. Nous vous appelons.`,
      en: (v) => `Dropi: delivery of parcel ${v.code} failed. We will call you.`,
      ar: (v) => `دروبي: الطرد ${v.code} ما تسلمش. باش نكلموك`,
    },
    recipient: {
      fr: (v) => `Dropi: nous sommes passés, colis ${v.code} non livré. Suivi: ${v.link}`,
      en: (v) => `Dropi: we came by, parcel ${v.code} not delivered. Track: ${v.link}`,
      ar: (v) => `دروبي: جينا والطرد ${v.code} ما تسلمش. تتبعو: ${v.link}`,
    },
  },
  returned: {
    customer: {
      fr: (v) => `Dropi: colis ${v.code} retourné à l'expéditeur.`,
      en: (v) => `Dropi: parcel ${v.code} returned to the sender.`,
      ar: (v) => `دروبي: الطرد ${v.code} رجع للباعث`,
    },
  },
};

/** The audiences that get an SMS for an event (the outbox rows to enqueue). */
export function smsAudiences(event: SmsEvent): SmsAudience[] {
  return SMS_AUDIENCES.filter((a) => TEMPLATES[event]?.[a]);
}

/** What the template needs besides the order code. */
export function smsNeeds(event: SmsEvent, audience: SmsAudience): { slot: boolean; link: boolean; otp: boolean } {
  return {
    slot: event === "booked" && audience === "customer",
    link: audience === "recipient" && (event === "booked" || event === "failed_attempt"),
    otp: event === "in_transit" && audience === "recipient",
  };
}

export function renderSms(event: SmsEvent, audience: SmsAudience, lang: UserLang, vars: SmsVars): string | null {
  const texts = TEMPLATES[event]?.[audience];
  return texts ? texts[lang](vars) : null;
}

/** Pickup time as shown in an SMS: day/month hour:minute, Tunis time. */
export function formatSlot(date: Date): string {
  const parts = new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Africa/Tunis",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}/${get("month")} ${get("hour")}:${get("minute")}`;
}

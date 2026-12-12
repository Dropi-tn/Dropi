import { USER_LANGS, type UserLang } from "@workspace/db";
import { enqueueOutbox, type EnqueueOutboxResult } from "../outbox";

export { runEmailRelay, MAX_EMAIL_ATTEMPTS, type EmailRelayOptions, type EmailRelayResult } from "./relay";
export { firestoreMailQueue, type MailDocument, type MailQueue } from "./mail-queue";

// Email enqueue (#226, ADR 0011). A producer calls `enqueueEmail()` inside the
// transaction of the business change, so the email exists if and only if the change
// committed. The relay (`runEmailRelay()`) later hands each row to the Firestore
// `mail` collection, where Trigger Email renders and sends it.
//
// `data` is what the template renders and nothing more (ADR 0011 §2: data
// minimisation). The payload holds personal data (the address): never log it.

export type EmailCategory = "transactional" | "marketing";

export type EnqueueEmailInput = {
  /** One recipient address. */
  to: string;
  /** Template base name, e.g. `waitlist_confirm`; the locale is appended (`waitlist_confirm_fr`). */
  template: string;
  /** The minimum data the template renders. */
  data: Record<string, unknown>;
  locale: UserLang;
  /** Names the logical message, e.g. `waitlist:<id>:confirm`: enqueueing it again is a no-op. */
  dedupeKey: string;
  category: EmailCategory;
};

export type EmailPayload = { to: string; template: string; data: Record<string, unknown>; category: EmailCategory };

const TEMPLATE_NAME = /^[a-z][a-z0-9_]{0,62}$/;
// Shape check only (one address, no spaces or commas); the provider does the rest.
const ADDRESS = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

type Executor = Parameters<typeof enqueueOutbox>[0];

export async function enqueueEmail(executor: Executor, input: EnqueueEmailInput): Promise<EnqueueOutboxResult> {
  if (!TEMPLATE_NAME.test(input.template)) throw new Error("enqueueEmail: invalid template name");
  if (!USER_LANGS.includes(input.locale)) throw new Error("enqueueEmail: invalid locale");
  const to = input.to.trim();
  if (!ADDRESS.test(to)) throw new Error("enqueueEmail: invalid recipient address");
  return enqueueOutbox(executor, {
    kind: "email",
    dedupeKey: input.dedupeKey,
    payload: {
      to,
      template: `${input.template}_${input.locale}`,
      data: input.data,
      category: input.category,
    } satisfies EmailPayload,
  });
}

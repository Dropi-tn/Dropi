import { emailUnsubscribeTokensTable, USER_LANGS, type UserLang } from "@workspace/db";
import { flags as runtimeFlags, type Flags } from "../flags";
import { logger } from "../logger";
import { enqueueOutbox, type EnqueueOutboxResult } from "../outbox";
import { firestoreMailQueue, type MailQueue } from "./mail-queue";
import { runEmailRelay } from "./relay";
import { newUnsubscribeToken, unsubscribeHeaders, unsubscribeLinks } from "./unsubscribe";

export {
  runEmailRelay,
  mailDocumentId,
  MAX_EMAIL_ATTEMPTS,
  MAIL_CREATE_TIMEOUT_MS,
  type EmailRelayOptions,
  type EmailRelayResult,
} from "./relay";
export { firestoreMailQueue, type MailDelivery, type MailDeliveryReader, type MailDocument, type MailQueue } from "./mail-queue";
export { addressSha256 } from "./address";
export {
  runEmailDeliverySync,
  classifySmtpError,
  decideOutcome,
  MAX_SMTP_ATTEMPTS,
  SWEEP_BUDGET_MS,
  type EmailDeliverySyncOptions,
  type EmailDeliverySyncResult,
} from "./delivery";
export {
  unsubscribe,
  unsubscribeStatus,
  publicOrigin,
  tokenSha256,
  UNSUBSCRIBE_TOKEN,
  type UnsubscribeStatus,
} from "./unsubscribe";

// Email enqueue (#226, ADR 0011). A producer calls `enqueueEmail()` inside the
// transaction of the business change, so the email exists if and only if the change
// committed. Once the transaction has committed, the producer calls
// `relayEnqueuedEmails()` with the ids it got back: that hands them to the Firestore
// `mail` collection at once, where Trigger Email renders and sends them. The 30-minute
// `outboxSweep` job retries whatever that missed (ADR 0011 amendment, 2026-12-15).
//
// `data` is what the template renders and nothing more (ADR 0011 §2: data
// minimisation). The payload holds personal data (the address): never log it.
//
// Categories (#229): a `transactional` email (receipt, security, something the person just
// asked for) always goes out. An `optional` one (reports, updates, news) needs a recipient
// that can unsubscribe: it gets its own unsubscribe link (`data.unsubscribeUrl` for the
// template, and `List-Unsubscribe` headers), and the relay drops it if the recipient has
// unsubscribed since. Optional mail goes only to confirmed addresses: the producer checks
// that (waitlist double opt-in #118, verified user emails #233) before it enqueues.

export type EmailCategory = "transactional" | "optional";

/** Who an optional email can unsubscribe. Users join with verified email addresses (#233). */
export type EmailRecipient = { waitlistSignupId: number };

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
  /** Required for `optional` emails: whom the unsubscribe link unsubscribes. */
  recipient?: EmailRecipient;
};

export type EmailPayload = {
  to: string;
  template: string;
  data: Record<string, unknown>;
  category: EmailCategory;
  recipient?: EmailRecipient;
  headers?: Record<string, string>;
};

const TEMPLATE_NAME = /^[a-z][a-z0-9_]{0,62}$/;
// Shape check only (one address, no spaces or commas); the provider does the rest.
const ADDRESS = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

type Executor = Parameters<typeof enqueueOutbox>[0];

/**
 * Enqueues one email in the caller's transaction. An `optional` email also stores the hash
 * of its unsubscribe token there, so the link works if and only if the email exists.
 */
export async function enqueueEmail(executor: Executor, input: EnqueueEmailInput): Promise<EnqueueOutboxResult> {
  if (!TEMPLATE_NAME.test(input.template)) throw new Error("enqueueEmail: invalid template name");
  if (!USER_LANGS.includes(input.locale)) throw new Error("enqueueEmail: invalid locale");
  if (input.category !== "transactional" && input.category !== "optional") throw new Error("enqueueEmail: invalid category");
  const to = input.to.trim();
  if (!ADDRESS.test(to)) throw new Error("enqueueEmail: invalid recipient address");
  const payload: EmailPayload = {
    to,
    template: `${input.template}_${input.locale}`,
    data: input.data,
    category: input.category,
  };
  if (input.category === "transactional") {
    return enqueueOutbox(executor, { kind: "email", dedupeKey: input.dedupeKey, payload });
  }

  const recipient = input.recipient;
  if (!recipient || !Number.isInteger(recipient.waitlistSignupId) || recipient.waitlistSignupId <= 0) {
    throw new Error("enqueueEmail: an optional email needs a recipient that can unsubscribe");
  }
  const { token, sha256 } = newUnsubscribeToken();
  const links = unsubscribeLinks(token);
  const result = await enqueueOutbox(executor, {
    kind: "email",
    dedupeKey: input.dedupeKey,
    payload: {
      ...payload,
      data: { ...input.data, unsubscribeUrl: links.page },
      recipient: { waitlistSignupId: recipient.waitlistSignupId },
      headers: unsubscribeHeaders(links.oneClick),
    },
  });
  // A duplicate keeps the first payload and its link: this token is never stored or sent.
  if (result.enqueued) {
    await executor.insert(emailUnsubscribeTokensTable).values({
      tokenSha256: sha256,
      waitlistSignupId: recipient.waitlistSignupId,
      outboxId: result.id,
    });
  }
  return result;
}

/** Deadline of one Firestore create() when relaying from a request. */
export const REQUEST_CREATE_TIMEOUT_MS = 2_500;

/**
 * Hands the emails a producer just enqueued to the mail queue. Call it **after** the
 * transaction committed, with the results of `enqueueEmail()`, and await it before
 * answering (a Cloud Function may lose CPU after the response). Never throws: anything
 * not relayed now stays pending and the `outboxSweep` job retries it. Does nothing while
 * the `email` setting is off.
 */
export async function relayEnqueuedEmails(
  results: EnqueueOutboxResult[],
  deps: { queue?: MailQueue; flags?: Pick<Flags, "email"> } = {},
): Promise<void> {
  const ids = results.flatMap((r) => (r.enqueued ? [r.id] : []));
  if (ids.length === 0) return;
  try {
    const flags = deps.flags ?? (await runtimeFlags.get());
    if (!flags.email) return;
    // A request has 30 s in all (the `api` function): a short deadline per create(), and the
    // first timeout stops the run; the sweep retries what is left.
    await runEmailRelay({
      queue: deps.queue ?? firestoreMailQueue(),
      flags,
      ids,
      createTimeoutMs: REQUEST_CREATE_TIMEOUT_MS,
      stopOnTimeout: true,
    });
  } catch (err) {
    logger.warn(
      { err: (err as Error)?.name ?? "unknown_error", outboxIds: ids },
      "email relay after enqueue failed; the sweep retries",
    );
  }
}

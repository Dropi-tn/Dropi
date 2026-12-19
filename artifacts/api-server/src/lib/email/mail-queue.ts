import { getFirestore, Timestamp, type DocumentSnapshot, type Firestore } from "firebase-admin/firestore";
import { adminApp } from "../auth/firebase";

// The Firestore `mail` collection read by Trigger Email (ADR 0011). Firestore is a
// delivery queue only, never a source of truth (ADR 0003).

/** A `mail` document: one recipient, the template name and its data, nothing else (ADR 0011 §2). */
export type MailDocument = {
  to: string;
  template: { name: string; data: Record<string, unknown> };
  categories?: string[];
  /** Extra message headers, e.g. `List-Unsubscribe` on optional emails (#229). */
  headers?: Record<string, string>;
};

export interface MailQueue {
  /**
   * Create `mail/<id>`. Must never overwrite: resolves `"created"`, or `"exists"` when
   * the document is already there (an earlier run wrote it, then died before
   * committing in Postgres). Any other failure rejects.
   */
  create(id: string, doc: MailDocument): Promise<"created" | "exists">;
}

/**
 * What Trigger Email recorded on a `mail` document (`delivery.*`, ADR 0011), as the
 * status sync needs it (#228). The recipient lists are reduced to counts: the sync never
 * carries addresses read from Firestore.
 */
export type MailDelivery = {
  /** `PENDING`, `PROCESSING`, `RETRY`, `SUCCESS` or `ERROR`; null before the extension saw it. */
  state: string | null;
  attempts: number;
  /** The error text as the extension wrote it. It can quote the recipient: never log or store it. */
  error: string | null;
  messageId: string | null;
  acceptedCount: number;
  rejectedCount: number;
  /** Opaque document version, passed back to `requestRetry()` as its precondition. */
  version: unknown;
};

/** Reads delivery outcomes and asks for retries (#228). */
export interface MailDeliveryReader {
  /** The delivery of each `mail/<id>`; null when the document no longer exists. */
  read(ids: string[]): Promise<Map<string, MailDelivery | null>>;
  /**
   * Sets `delivery.state` to `RETRY`, which makes Trigger Email send again, only if the
   * document is still at `version`. Resolves false when it changed or was deleted since.
   */
  requestRetry(id: string, version: unknown): Promise<boolean>;
}

export const MAIL_COLLECTION = "mail";
// gRPC status codes, as raised by the Firestore SDK.
const ALREADY_EXISTS = 6;
const NOT_FOUND = 5;
const FAILED_PRECONDITION = 9;
// Only the delivery fields are read back, never `to` or the template data (ADR 0011 §2).
const DELIVERY_FIELDS = [
  "delivery.state",
  "delivery.attempts",
  "delivery.error",
  "delivery.info.messageId",
  "delivery.info.accepted",
  "delivery.info.rejected",
];

const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);

function toDelivery(snap: DocumentSnapshot): MailDelivery {
  const d = (snap.get("delivery") ?? {}) as Record<string, unknown>;
  const info = (d.info ?? {}) as Record<string, unknown>;
  return {
    state: str(d.state),
    attempts: typeof d.attempts === "number" ? d.attempts : 0,
    error: str(d.error),
    messageId: str(info.messageId),
    acceptedCount: count(info.accepted),
    rejectedCount: count(info.rejected),
    version: snap.updateTime,
  };
}

let firestore: Firestore | undefined;

/**
 * The real queue. The client is created on first use, never at import, so the
 * bundle loads without credentials (ADR 0001). Under the emulator the SDK honours
 * FIRESTORE_EMULATOR_HOST by itself. Database `(default)` (ADR 0011 §4 note).
 */
export function firestoreMailQueue(): MailQueue & MailDeliveryReader {
  const collection = () => (firestore ??= getFirestore(adminApp())).collection(MAIL_COLLECTION);
  return {
    async create(id, doc) {
      firestore ??= getFirestore(adminApp());
      try {
        await firestore.collection(MAIL_COLLECTION).doc(id).create(doc);
        return "created";
      } catch (err) {
        if ((err as { code?: unknown })?.code === ALREADY_EXISTS) return "exists";
        throw err;
      }
    },
    async read(ids) {
      const out = new Map<string, MailDelivery | null>();
      if (ids.length === 0) return out;
      const refs = ids.map((id) => collection().doc(id));
      const snaps = await (firestore ??= getFirestore(adminApp())).getAll(...refs, { fieldMask: DELIVERY_FIELDS });
      for (const snap of snaps) out.set(snap.id, snap.exists ? toDelivery(snap) : null);
      return out;
    },
    async requestRetry(id, version) {
      // Without a version the SDK drops the precondition, and update() could then re-create a
      // deleted document: never write without one.
      if (!(version instanceof Timestamp)) return false;
      try {
        await collection().doc(id).update({ "delivery.state": "RETRY" }, { lastUpdateTime: version });
        return true;
      } catch (err) {
        const code = (err as { code?: unknown })?.code;
        if (code === FAILED_PRECONDITION || code === NOT_FOUND) return false;
        throw err;
      }
    },
  };
}

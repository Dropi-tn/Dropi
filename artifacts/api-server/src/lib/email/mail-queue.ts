import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { adminApp } from "../auth/firebase";

// The Firestore `mail` collection read by Trigger Email (ADR 0011). Firestore is a
// delivery queue only, never a source of truth (ADR 0003).

/** A `mail` document: one recipient, the template name and its data, nothing else (ADR 0011 §2). */
export type MailDocument = {
  to: string;
  template: { name: string; data: Record<string, unknown> };
  categories?: string[];
};

export interface MailQueue {
  /**
   * Create `mail/<id>`. Must never overwrite: resolves `"created"`, or `"exists"` when
   * the document is already there (an earlier run wrote it, then died before
   * committing in Postgres). Any other failure rejects.
   */
  create(id: string, doc: MailDocument): Promise<"created" | "exists">;
}

export const MAIL_COLLECTION = "mail";
// gRPC status ALREADY_EXISTS, as raised by DocumentReference.create().
const ALREADY_EXISTS = 6;

let firestore: Firestore | undefined;

/**
 * The real queue. The client is created on first use, never at import, so the
 * bundle loads without credentials (ADR 0001). Under the emulator the SDK honours
 * FIRESTORE_EMULATOR_HOST by itself. Database `(default)` (ADR 0011 §4 note).
 */
export function firestoreMailQueue(): MailQueue {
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
  };
}

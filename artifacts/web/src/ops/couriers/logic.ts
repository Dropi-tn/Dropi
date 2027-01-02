import type {
  CourierApplicationRejectionReason,
  DeactivateCourierInputReason,
  CourierApplicationStatus,
  CourierDocument,
  CourierDocumentType,
} from "@workspace/api-client-react";

// Pure rules of the courier applications pages (#176, ADR 0019): no DOM, unit-tested.

/** What an approval needs: a current national ID card and driving licence (API 409 `documents_missing`). */
export const REQUIRED_DOCUMENTS: readonly CourierDocumentType[] = ["national_id", "driving_licence"];

/** The statuses the queue can show, the review queue first. */
export const APPLICATION_STATUSES: readonly CourierApplicationStatus[] = ["submitted", "approved", "rejected", "withdrawn"];

/** The reason codes a rejection takes (never free text), in the order ops read them. */
export const REJECTION_REASONS: readonly CourierApplicationRejectionReason[] = [
  "documents_unreadable",
  "documents_invalid",
  "documents_missing",
  "not_eligible",
  "unreachable",
  "other",
];

/** The documents in force: not replaced by a newer upload, not purged by retention. */
export const currentDocuments = (docs: readonly CourierDocument[]): CourierDocument[] =>
  docs.filter((d) => d.replacedAt === null && d.deletedAt === null);

/** The required document types with no current upload: an approval would be refused. */
export function missingDocuments(docs: readonly CourierDocument[]): CourierDocumentType[] {
  const have = new Set(currentDocuments(docs).map((d) => d.type));
  return REQUIRED_DOCUMENTS.filter((type) => !have.has(type));
}

/** The queue's status from the URL (`?status=`), the review queue by default. */
export function statusFromSearch(search: string): CourierApplicationStatus {
  const value = new URLSearchParams(search).get("status");
  return (APPLICATION_STATUSES as readonly string[]).includes(value ?? "") ? (value as CourierApplicationStatus) : "submitted";
}

/** Why a courier is offboarded (#601): the API's codes, never free text (audit log). */
export const DEACTIVATION_REASONS: readonly DeactivateCourierInputReason[] = ["left", "suspected_fraud", "other"];

import type { CourierApplication, CourierDocumentType, CourierVehicle } from "@workspace/api-client-react";

// Pure rules of the courier application page (#588): no DOM, unit-tested.

export const VEHICLES: readonly CourierVehicle[] = ["motorbike", "car", "bicycle"];
export const DOCUMENTS: readonly CourierDocumentType[] = ["national_id", "driving_licence"];

export type DocumentState = "missing" | "pending" | "accepted" | "rejected";

/** The state of one required document: its current upload (not replaced, not purged), or missing. */
export function documentState(application: Pick<CourierApplication, "documents">, type: CourierDocumentType): DocumentState {
  const current = application.documents.find((d) => d.type === type && d.replacedAt === null && d.deletedAt === null);
  return current ? current.status : "missing";
}

/** A new application is possible once the last one was decided against or withdrawn. */
export const canApplyAgain = (status: CourierApplication["status"]) => status === "rejected" || status === "withdrawn";

/** Every required document uploaded: the application waits for the team. */
export const documentsComplete = (application: Pick<CourierApplication, "documents">) =>
  DOCUMENTS.every((type) => documentState(application, type) !== "missing");

import { randomUUID } from "node:crypto";
import type { Request } from "express";
import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import {
  courierApplicationsTable as applications,
  courierDocumentsTable as documents,
  couriersTable,
  db,
  zonesTable,
  type CourierApplication,
  type CourierApplicationStatus,
  type CourierDocument,
  type CourierDocumentType,
} from "@workspace/db";
import { ApiHttpError, forbidden, notFound } from "../api-error";
import { recordAuditEvent } from "../audit";
import { grantRole } from "../auth/sessions";
import { normalizeTunisianPhone } from "../auth/phone";
import { isUniqueViolation } from "../db-errors";
import { inspectImage, type InspectRejection } from "../files";
import type { FileStore } from "../files/storage";
import { logger } from "../logger";
import { decodeCursor, encodeCursor } from "../pagination";
import { maskName, maskPhone } from "../privacy/mask";

// Courier applications and identity documents (#176, ADR 0019). A signed-in user who
// is not a courier applies, uploads the national ID card and the driving licence, and
// ops review and decide. Documents never leave through a URL: ops read them through an
// audited, streamed GET. Approval creates the courier profile and grants the role in
// the same transaction as the decision and its audit event.
//
// Personal data: the application's name and phone, and the documents themselves. Never
// logged; audit summaries hold ids, types and reason codes only.

export type StaffActor = { userId: string; role: "ops" | "admin" };
export type RejectionReason =
  "documents_unreadable" | "documents_invalid" | "documents_missing" | "not_eligible" | "unreachable" | "other";

const conflict = (reason: string, message: string) => new ApiHttpError(409, "conflict", message, { reason });
const invalid = (fields: string[]) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: fields });
const EXTENSIONS = { "image/jpeg": "jpg", "image/webp": "webp" } as const;
const REQUIRED_TYPES: CourierDocumentType[] = ["national_id", "driving_licence"];

const toDocument = (d: CourierDocument) => ({
  id: d.id,
  type: d.type,
  status: d.status,
  contentType: d.contentType,
  sizeBytes: d.sizeBytes,
  createdAt: d.createdAt,
  replacedAt: d.replacedAt,
  deletedAt: d.deletedAt,
});

const toApplication = (a: CourierApplication, zoneCode: string | null, docs: CourierDocument[]) => ({
  id: a.id,
  status: a.status,
  name: a.name,
  phoneE164: a.phoneE164,
  vehicle: a.vehicle,
  zoneCode,
  rejectionReason: a.rejectionReason as RejectionReason | null,
  createdAt: a.createdAt,
  reviewedAt: a.reviewedAt,
  documents: docs.map(toDocument),
});

const toOpsApplication = (a: CourierApplication, zoneCode: string | null, docs: CourierDocument[]) => ({
  ...toApplication(a, zoneCode, docs),
  userId: a.userId,
  reviewedBy: a.reviewedBy,
  courierId: a.courierId,
});

type Executor = Pick<typeof db, "select">;

async function loadApplication(executor: Executor, where: ReturnType<typeof eq>, { allDocuments = false } = {}) {
  const [row] = await executor
    .select({ application: applications, zoneCode: zonesTable.code })
    .from(applications)
    .leftJoin(zonesTable, eq(zonesTable.id, applications.zoneId))
    .where(where)
    .orderBy(desc(applications.createdAt), desc(applications.id))
    .limit(1);
  if (!row) return null;
  const docs = await executor
    .select()
    .from(documents)
    .where(and(eq(documents.applicationId, row.application.id), allDocuments ? undefined : isNull(documents.replacedAt)))
    .orderBy(asc(documents.createdAt), asc(documents.id));
  return { ...row, docs };
}

// ---------------------------------------------------------------------------
// Applicant
// ---------------------------------------------------------------------------

export type ApplicationInput = { name: string; phone: string; vehicle: string; zoneCode?: string | null };

export async function createApplication(userId: string, input: ApplicationInput) {
  const name = input.name.trim();
  const phoneE164 = normalizeTunisianPhone(input.phone);
  const bad = [...(name ? [] : ["name"]), ...(phoneE164 ? [] : ["phone"])];
  if (bad.length > 0) throw invalid(bad);

  let zoneId: string | null = null;
  if (input.zoneCode) {
    const [zone] = await db
      .select({ id: zonesTable.id })
      .from(zonesTable)
      .where(and(eq(zonesTable.code, input.zoneCode), eq(zonesTable.active, true)));
    if (!zone) throw invalid(["zoneCode"]);
    zoneId = zone.id;
  }

  const [courier] = await db.select({ id: couriersTable.id }).from(couriersTable).where(eq(couriersTable.userId, userId));
  if (courier) throw conflict("already_courier", "This account already has a courier profile.");

  try {
    const [created] = await db
      .insert(applications)
      .values({ userId, name, phoneE164: phoneE164!, vehicle: input.vehicle, zoneId })
      .returning({ id: applications.id });
    const loaded = await loadApplication(db, eq(applications.id, created.id));
    return toApplication(loaded!.application, loaded!.zoneCode, loaded!.docs);
  } catch (err) {
    if (isUniqueViolation(err, "courier_applications_user_open_unique")) {
      throw conflict("application_open", "You already have an application being reviewed.");
    }
    throw err;
  }
}

/** The caller's latest application with its current documents, or 404. */
export async function getMyApplication(userId: string) {
  const loaded = await loadApplication(db, eq(applications.userId, userId));
  if (!loaded) throw notFound();
  return toApplication(loaded.application, loaded.zoneCode, loaded.docs);
}

const REJECTIONS: Record<InspectRejection, () => ApiHttpError> = {
  unsupported_type: () =>
    new ApiHttpError(415, "unsupported_media_type", "Send the photo as a JPEG or WebP image.", { reason: "unsupported_type" }),
  too_large: () => new ApiHttpError(413, "payload_too_large", "The photo is larger than 2 MB.", { reason: "too_large" }),
  empty: () => new ApiHttpError(400, "validation_failed", "The photo is empty.", { reason: "empty" }),
  type_mismatch: () =>
    new ApiHttpError(400, "validation_failed", "The file is not the image type it claims to be.", { reason: "type_mismatch" }),
  malformed: () => new ApiHttpError(400, "validation_failed", "The image could not be read.", { reason: "malformed" }),
};

/**
 * Stores a document for the caller's open application (ADR 0019 §1): checked and
 * stripped by inspectImage() first, then written under a new random name, then
 * recorded, replacing the current document of that type. The same image sent again
 * returns the current document (a retry stores nothing).
 */
export async function uploadDocument(
  userId: string,
  type: CourierDocumentType,
  body: Buffer,
  declaredType: string,
  store: FileStore,
) {
  const [open] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.userId, userId), eq(applications.status, "submitted")));
  if (!open) {
    const [any] = await db.select({ id: applications.id }).from(applications).where(eq(applications.userId, userId)).limit(1);
    if (!any) throw notFound();
    throw conflict("application_not_open", "This application was already decided.");
  }

  const inspected = inspectImage(body, declaredType, "document");
  if (!inspected.ok) throw REJECTIONS[inspected.reason]();

  const currentOfType = () => and(eq(documents.applicationId, open.id), eq(documents.type, type), isNull(documents.replacedAt));
  const [current] = await db.select().from(documents).where(currentOfType());
  if (current && current.sha256 === inspected.sha256 && current.deletedAt === null) return toDocument(current);

  const storagePath = `applications/${open.id}/${type}-${randomUUID()}.${EXTENSIONS[inspected.type]}`;
  await store.put(storagePath, inspected.bytes, inspected.type);

  try {
    return await db.transaction(async (tx) => {
      // Lock the application: a decision taken meanwhile wins, and two uploads of the
      // same type are serialised (one current document per type).
      const [locked] = await tx
        .select({ status: applications.status })
        .from(applications)
        .where(eq(applications.id, open.id))
        .for("update");
      if (locked?.status !== "submitted") throw conflict("application_not_open", "This application was already decided.");
      await tx
        .update(documents)
        .set({ replacedAt: sql`now()` })
        .where(currentOfType());
      const [inserted] = await tx
        .insert(documents)
        .values({
          applicationId: open.id,
          type,
          storagePath,
          contentType: inspected.type,
          sizeBytes: inspected.size,
          sha256: inspected.sha256,
        })
        .returning();
      return toDocument(inserted);
    });
  } catch (err) {
    // The object stays in the bucket without a row (the runtime can't delete). Only
    // the application id and type are logged, never the content.
    logger.warn({ applicationId: open.id, type }, "courier document stored but not recorded");
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Ops review
// ---------------------------------------------------------------------------

const createdMs = () => sql`date_trunc('milliseconds', ${applications.createdAt})`;

/** The review queue, oldest first, names and phones masked (#104). */
export async function listApplications(options: { status?: CourierApplicationStatus; limit: number; cursor?: string }) {
  const after = options.cursor === undefined ? undefined : decodeCursor(options.cursor);
  if (after === null) throw invalid(["cursor"]);
  const rows = await db
    .select({ application: applications, zoneCode: zonesTable.code })
    .from(applications)
    .leftJoin(zonesTable, eq(zonesTable.id, applications.zoneId))
    .where(
      and(
        eq(applications.status, options.status ?? "submitted"),
        after
          ? or(
              gt(createdMs(), after.createdAt.toISOString()),
              and(eq(createdMs(), after.createdAt.toISOString()), gt(applications.id, after.id)),
            )
          : undefined,
      ),
    )
    .orderBy(asc(createdMs()), asc(applications.id))
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  const ids = page.map((r) => r.application.id);
  const docs =
    ids.length === 0
      ? []
      : await db
          .select({ applicationId: documents.applicationId, type: documents.type })
          .from(documents)
          .where(and(inArray(documents.applicationId, ids), isNull(documents.replacedAt), isNull(documents.deletedAt)));
  const last = page.at(-1);
  return {
    items: page.map(({ application: a, zoneCode }) => ({
      id: a.id,
      status: a.status,
      nameMasked: maskName(a.name),
      phoneMasked: maskPhone(a.phoneE164),
      vehicle: a.vehicle,
      zoneCode,
      documentTypes: REQUIRED_TYPES.filter((t) => docs.some((d) => d.applicationId === a.id && d.type === t)),
      createdAt: a.createdAt,
      reviewedAt: a.reviewedAt,
    })),
    nextCursor: rows.length > options.limit && last ? encodeCursor(last.application.createdAt, last.application.id) : null,
  };
}

/** One application with the applicant's details and every document: a reveal, audited. */
export async function getApplicationForOps(id: string, actor: StaffActor, req?: Pick<Request, "id">) {
  return db.transaction(async (tx) => {
    const loaded = await loadApplication(tx, eq(applications.id, id), { allDocuments: true });
    if (!loaded) throw notFound();
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "courier_application.view",
        entityType: "courier_application",
        entityId: id,
      },
      req,
    );
    return toOpsApplication(loaded.application, loaded.zoneCode, loaded.docs);
  });
}

/** The bytes of one document of this application, audited; 404 once purged. */
export async function readDocument(
  applicationId: string,
  documentId: string,
  actor: StaffActor,
  store: FileStore,
  req?: Pick<Request, "id">,
) {
  const doc = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.applicationId, applicationId), isNull(documents.deletedAt)));
    if (!row) throw notFound();
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "courier_document.view",
        entityType: "courier_document",
        entityId: documentId,
        summary: { applicationId, type: row.type },
      },
      req,
    );
    return row;
  });
  const bytes = await store.get(doc.storagePath);
  return { bytes, contentType: doc.contentType ?? "application/octet-stream", type: doc.type };
}

export type Decision = { decision: "approve" } | { decision: "reject"; reason: RejectionReason };

/**
 * Approve or reject a submitted application, in one audited transaction. Approval
 * creates the active courier profile, grants the `courier` role (audited by
 * grantRole) and links the documents to the courier, whose offboarding then starts
 * their retention clock (90 days, lib/retention).
 */
export async function decideApplication(id: string, decision: Decision, actor: StaffActor, req?: Pick<Request, "id">) {
  return db.transaction(async (tx) => {
    const [application] = await tx.select().from(applications).where(eq(applications.id, id)).for("update");
    if (!application) throw notFound();
    if (application.userId === actor.userId) {
      throw forbidden("You can't decide your own application.", { reason: "own_application" });
    }
    if (application.status !== "submitted") throw conflict("already_decided", "This application was already decided.");

    const now = new Date();
    const current = await tx
      .select({ id: documents.id, type: documents.type })
      .from(documents)
      .where(and(eq(documents.applicationId, id), isNull(documents.replacedAt), isNull(documents.deletedAt)));
    const currentIds = current.map((d) => d.id);
    const review = { reviewedBy: actor.userId, reviewedAt: now };

    if (decision.decision === "approve") {
      if (!REQUIRED_TYPES.every((t) => current.some((d) => d.type === t))) {
        throw conflict("documents_missing", "Both the national ID card and the driving licence are needed.");
      }
      let courierId: string;
      try {
        const [courier] = await tx
          .insert(couriersTable)
          .values({
            userId: application.userId,
            name: application.name,
            phoneE164: application.phoneE164,
            zoneId: application.zoneId,
          })
          .returning({ id: couriersTable.id });
        courierId = courier.id;
      } catch (err) {
        if (isUniqueViolation(err, "couriers_user_id_unique")) {
          throw conflict("already_courier", "This account already has a courier profile.");
        }
        if (isUniqueViolation(err, "couriers_phone_e164_unique")) {
          throw conflict("phone_in_use", "Another courier already has this phone number.");
        }
        throw err;
      }
      await grantRole(tx, application.userId, "courier", actor, { req });
      await tx
        .update(applications)
        .set({ status: "approved", ...review, courierId, updatedAt: now })
        .where(eq(applications.id, id));
      // Every document of the application follows the courier (replaced ones too), so
      // the purge after offboarding finds them all.
      await tx.update(documents).set({ courierId }).where(eq(documents.applicationId, id));
      await tx
        .update(documents)
        .set({ status: "accepted", ...review })
        .where(inArray(documents.id, currentIds));
      await recordAuditEvent(
        tx,
        {
          actorId: actor.userId,
          actorRole: actor.role,
          action: "courier_application.approve",
          entityType: "courier_application",
          entityId: id,
          summary: { courierId, documents: currentIds.length },
        },
        req,
      );
    } else {
      await tx
        .update(applications)
        .set({ status: "rejected", ...review, rejectionReason: decision.reason, updatedAt: now })
        .where(eq(applications.id, id));
      if (currentIds.length > 0) {
        await tx
          .update(documents)
          .set({ status: "rejected", ...review })
          .where(inArray(documents.id, currentIds));
      }
      await recordAuditEvent(
        tx,
        {
          actorId: actor.userId,
          actorRole: actor.role,
          action: "courier_application.reject",
          entityType: "courier_application",
          entityId: id,
          summary: { reason: decision.reason },
        },
        req,
      );
    }

    const loaded = await loadApplication(tx, eq(applications.id, id), { allDocuments: true });
    return toOpsApplication(loaded!.application, loaded!.zoneCode, loaded!.docs);
  });
}

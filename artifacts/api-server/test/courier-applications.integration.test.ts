import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Courier applications and documents (#176, ADR 0019) on the real app and a migrated
// throwaway Postgres. Never production. Firebase token verification is faked, and Cloud
// Storage is replaced by the in-memory store, which captures the bytes actually stored.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `ca${Date.now()}`;

vi.mock("../src/lib/auth/firebase", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/firebase")>();
  return {
    ...original,
    verifyIdToken: vi.fn(async (token: string) => {
      if (!token.startsWith("tok-")) throw Object.assign(new Error("bad"), { code: "auth/argument-error" });
      return { uid: token.slice(4), auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: "phone" } };
    }),
  };
});

// A structurally valid JPEG carrying Exif with GPS and a comment (as in files.test.ts).
const bytes = (...parts: (number[] | string)[]) =>
  Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p))));
function segment(marker: number, body: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}
const jpeg = (variant: number, withExif = true) =>
  Buffer.concat([
    bytes([0xff, 0xd8]),
    segment(0xe0, bytes("JFIF\0", [1, 2, 0, 0, 72, 0, 72, 0, 0])),
    ...(withExif ? [segment(0xe1, bytes("Exif\0\0", "MM\0*", "GPSLatitude=36.8065N GPSLongitude=10.1815E"))] : []),
    segment(0xfe, bytes("taken at 12 rue de Marseille")),
    segment(0xdb, Buffer.alloc(65, 1)),
    segment(0xc0, bytes([8, 0, 16, 0, 16, 1, 1, 0x11, 0])),
    segment(0xc4, Buffer.concat([bytes([0]), Buffer.alloc(16, 0), bytes([0])])),
    segment(0xda, bytes([1, 1, 0, 0, 63, 0])),
    bytes([0x12, 0x34, variant & 0x7f, 0x56]),
    bytes([0xff, 0xd9]),
  ]);

describe.skipIf(!hasDb)("courier applications and documents (#176)", () => {
  let dbModule: typeof import("@workspace/db");
  let flagsModule: typeof import("../src/lib/flags");
  let storage: typeof import("../src/lib/files/storage");
  let retention: typeof import("../src/lib/retention");
  let app: import("express").Express;
  let store: ReturnType<typeof import("../src/lib/files/storage").createMemoryStore>;
  const userIds: Record<string, string> = {};
  let zoneCode = "";
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const auth = (who: string) => `Bearer tok-${run}-${who}`;
  const user = async (who: string, roles: string[] = []) => {
    const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${who}`]);
    for (const role of roles) await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, role]);
    userIds[who] = rows[0].id;
    return rows[0].id;
  };
  const setFlag = async (on: boolean) => {
    await q("delete from runtime_config where key = 'courier_applications'");
    await q("insert into runtime_config (key, value) values ('courier_applications', $1)", [JSON.stringify(on)]);
    flagsModule.flags.reset();
  };
  const phone = () => `2${String(Date.now() + n++).slice(-7)}`; // typed as a person would, 8 digits
  const apply = (who: string, body: object = {}) =>
    request(app)
      .post("/api/v1/courier-applications")
      .set("Authorization", auth(who))
      .send({ name: "Amine Ben Salah", phone: phone(), vehicle: "motorbike", zoneCode, ...body });
  const upload = (who: string, type: string, body: Buffer, contentType = "image/jpeg") =>
    request(app)
      .put(`/api/v1/courier-applications/me/documents/${type}`)
      .set("Authorization", auth(who))
      .set("Content-Type", contentType)
      .send(body);
  const decide = (who: string, id: string, body: object) =>
    request(app).post(`/api/v1/ops/courier-applications/${id}/decision`).set("Authorization", auth(who)).send(body);
  const audits = async (entityType: string, entityId: string) =>
    (
      await q<{ action: string; actor_role: string; summary: Record<string, unknown> }>(
        "select action, actor_role, summary from audit_events where entity_type = $1 and entity_id = $2 order by occurred_at, id",
        [entityType, entityId],
      )
    ).rows;
  /** A fresh applicant with an open application and both documents. */
  const readyApplicant = async (who: string) => {
    await user(who);
    const created = await apply(who);
    expect(created.status).toBe(201);
    expect((await upload(who, "national_id", jpeg(++n))).status).toBe(200);
    expect((await upload(who, "driving_licence", jpeg(++n))).status).toBe(200);
    return created.body.id as string;
  };

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    flagsModule = await import("../src/lib/flags");
    storage = await import("../src/lib/files/storage");
    retention = await import("../src/lib/retention");
    app = (await import("../src/app")).default;
    await user("ops", ["ops"]);
    await user("ops2", ["ops"]);
    await user("support", ["support"]);
    zoneCode = run;
    await q("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z')", [zoneCode]);
    await setFlag(true);
  });

  beforeEach(() => {
    store = storage.createMemoryStore();
    storage.setCourierDocsStore(store);
  });

  afterAll(async () => {
    storage?.setCourierDocsStore(null);
    if (dbModule) {
      await q("delete from runtime_config where key = 'courier_applications'");
      flagsModule.flags.reset();
      await q("update couriers set active = false where user_id in (select id from users where firebase_uid like $1)", [
        `${run}-%`,
      ]);
      await q("update zones set active = false where code = $1", [zoneCode]);
      await dbModule.pool.end();
    }
  });

  it("applies once, uploads both documents with the metadata stripped, and reads them back as metadata only", async () => {
    await user("amine");
    const created = await apply("amine", { phone: "+216 20 123 4" + String(n++ % 10) + "5" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: "submitted", vehicle: "motorbike", zoneCode, documents: [] });
    expect(created.body.phoneE164).toMatch(/^\+2162012/);

    const again = await apply("amine");
    expect(`${again.status}:${again.body.details?.reason}`).toBe("409:application_open");

    const dirty = jpeg(1);
    const res = await upload("amine", "national_id", dirty);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ type: "national_id", status: "pending", contentType: "image/jpeg" });

    // What was stored is the stripped image: no Exif, GPS or comment, and its hash is recorded.
    expect(store.objects.size).toBe(1);
    const [[path, object]] = [...store.objects.entries()];
    expect(path).toMatch(new RegExp(`^applications/${created.body.id}/national_id-[0-9a-f-]{36}\\.jpg$`));
    expect(object.contentType).toBe("image/jpeg");
    for (const secret of ["Exif", "GPS", "rue de Marseille"]) expect(object.bytes.includes(secret)).toBe(false);
    expect(object.bytes.length).toBeLessThan(dirty.length);
    const { rows } = await q<{ sha256: string; size_bytes: number; storage_path: string }>(
      "select sha256, size_bytes, storage_path from courier_documents where id = $1",
      [res.body.id],
    );
    expect(rows[0]).toEqual({
      sha256: createHash("sha256").update(object.bytes).digest("hex"),
      size_bytes: object.bytes.length,
      storage_path: path,
    });
    expect(res.body.sizeBytes).toBe(object.bytes.length);

    // The same image again: nothing new stored (safe retry).
    const retry = await upload("amine", "national_id", dirty);
    expect(retry.body.id).toBe(res.body.id);
    expect(store.objects.size).toBe(1);

    // Another image of the same type replaces the current one; the old row stays, marked.
    const replaced = await upload("amine", "national_id", jpeg(2));
    expect(replaced.status).toBe(200);
    expect(replaced.body.id).not.toBe(res.body.id);
    expect(store.objects.size).toBe(2);
    const old = await q<{ replaced_at: Date | null }>("select replaced_at from courier_documents where id = $1", [res.body.id]);
    expect(old.rows[0].replaced_at).not.toBeNull();

    const mine = await request(app).get("/api/v1/courier-applications/me").set("Authorization", auth("amine"));
    expect(mine.status).toBe(200);
    expect(mine.body.documents.map((d: { id: string }) => d.id)).toEqual([replaced.body.id]);
    expect(JSON.stringify(mine.body)).not.toContain("applications/"); // no storage path, no URL
  });

  it("refuses a wrong type, a mismatched or empty body, an oversized image and an unknown document type", async () => {
    await user("badfiles");
    expect((await apply("badfiles")).status).toBe(201);
    const png = upload("badfiles", "national_id", Buffer.from("\x89PNG\r\n\x1a\nxxxx", "latin1"), "image/png");
    expect(await png.then((r) => `${r.status}:${r.body.code}`)).toBe("415:unsupported_media_type");
    const mismatch = await upload("badfiles", "national_id", jpeg(3), "image/webp");
    expect(`${mismatch.status}:${mismatch.body.details?.reason}`).toBe("400:type_mismatch");
    const empty = await upload("badfiles", "national_id", Buffer.alloc(0));
    expect(`${empty.status}:${empty.body.details?.reason}`).toBe("400:empty");
    const text = await upload("badfiles", "national_id", Buffer.from("not an image at all"));
    expect(`${text.status}:${text.body.details?.reason}`).toBe("400:type_mismatch");
    const huge = Buffer.concat([jpeg(4), Buffer.alloc(2 * 1024 * 1024)]);
    const tooBig = await upload("badfiles", "national_id", huge);
    expect(`${tooBig.status}:${tooBig.body.code}`).toBe("413:payload_too_large");
    expect((await upload("badfiles", "passport", jpeg(5))).status).toBe(404);
    expect(store.objects.size).toBe(0);
  });

  it("is closed (503) while the courier_applications setting is off, and 404 without an application", async () => {
    await user("closed");
    expect((await upload("closed", "national_id", jpeg(6))).status).toBe(404);
    await setFlag(false);
    try {
      const res = await apply("closed");
      expect(`${res.status}:${res.body.details?.reason}`).toBe("503:applications_closed");
      expect((await upload("closed", "national_id", jpeg(6))).status).toBe(503);
    } finally {
      await setFlag(true);
    }
    expect((await request(app).get("/api/v1/courier-applications/me").set("Authorization", auth("closed"))).status).toBe(404);
  });

  it("keeps the ops routes to ops and admin, and another user's application out of reach", async () => {
    const id = await readyApplicant("other");
    await user("nosy");
    for (const who of ["nosy", "support", "other"]) {
      expect((await request(app).get("/api/v1/ops/courier-applications").set("Authorization", auth(who))).status).toBe(403);
      expect((await request(app).get(`/api/v1/ops/courier-applications/${id}`).set("Authorization", auth(who))).status).toBe(403);
      expect((await decide(who, id, { decision: "approve" })).status).toBe(403);
    }
    // "/me" only ever means the caller: another user can't see or upload to it.
    expect((await request(app).get("/api/v1/courier-applications/me").set("Authorization", auth("nosy"))).status).toBe(404);
    expect((await upload("nosy", "national_id", jpeg(7))).status).toBe(404);
    // An ops user has no application of their own either.
    expect((await upload("ops", "national_id", jpeg(8))).status).toBe(404);
    expect(await q("select 1 from courier_documents where application_id = $1", [id]).then((r) => r.rowCount)).toBe(2);
  });

  it("lists the queue masked, reveals one application (audited) and streams a document (audited, no-store)", async () => {
    const id = await readyApplicant("listed");
    const list = await request(app).get("/api/v1/ops/courier-applications?limit=100").set("Authorization", auth("ops"));
    expect(list.status).toBe(200);
    const item = list.body.items.find((i: { id: string }) => i.id === id);
    expect(item).toMatchObject({
      status: "submitted",
      nameMasked: "A. B. S.",
      documentTypes: ["national_id", "driving_licence"],
    });
    expect(item.phoneMasked).toMatch(/^\+216 •• ••• \d{3}$/);
    expect(JSON.stringify(list.body)).not.toContain("Amine");

    // Cursor pagination: one at a time, oldest first, no repeats.
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await request(app)
        .get(`/api/v1/ops/courier-applications?limit=1${cursor ? `&cursor=${cursor}` : ""}`)
        .set("Authorization", auth("ops"));
      expect(page.status).toBe(200);
      seen.push(...page.body.items.map((i: { id: string }) => i.id));
      cursor = page.body.nextCursor as string | null;
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toContain(id);
    expect((await request(app).get("/api/v1/ops/courier-applications?cursor=bad").set("Authorization", auth("ops"))).status).toBe(
      400,
    );

    const detail = await request(app).get(`/api/v1/ops/courier-applications/${id}`).set("Authorization", auth("ops"));
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ id, name: "Amine Ben Salah", userId: userIds.listed, courierId: null });
    expect(await audits("courier_application", id)).toEqual([
      { action: "courier_application.view", actor_role: "ops", summary: {} },
    ]);

    const doc = detail.body.documents.find((d: { type: string }) => d.type === "national_id");
    const shown = await request(app)
      .get(`/api/v1/ops/courier-applications/${id}/documents/${doc.id}`)
      .set("Authorization", auth("ops"))
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => done(null, Buffer.concat(chunks)));
      });
    expect(shown.status).toBe(200);
    expect(shown.headers["content-type"]).toBe("image/jpeg");
    expect(shown.headers["cache-control"]).toBe("private, no-store");
    expect(shown.headers["x-content-type-options"]).toBe("nosniff");
    expect(shown.headers["content-disposition"]).toBe('inline; filename="national_id.jpg"');
    const stored = [...store.objects.values()].find((o) => (shown.body as Buffer).equals(o.bytes));
    expect(stored).toBeDefined();
    expect(await audits("courier_document", doc.id)).toEqual([
      { action: "courier_document.view", actor_role: "ops", summary: { applicationId: id, type: "national_id" } },
    ]);

    // A document id under another application is a 404 (and not audited).
    const otherId = await readyApplicant("listed2");
    expect(
      (
        await request(app)
          .get(`/api/v1/ops/courier-applications/${otherId}/documents/${doc.id}`)
          .set("Authorization", auth("ops"))
      ).status,
    ).toBe(404);
    expect((await audits("courier_document", doc.id)).length).toBe(1);
  });

  it("approves: creates the courier, grants the role and accepts the documents, in one audited step", async () => {
    const id = await readyApplicant("approved");
    expect((await decide("ops", id, { decision: "approve", reason: "other" })).status).toBe(400);
    const res = await decide("ops", id, { decision: "approve" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "approved", reviewedBy: userIds.ops, rejectionReason: null });
    const courierId = res.body.courierId as string;
    const { rows } = await q<{ user_id: string; name: string; active: boolean }>(
      "select user_id, name, active from couriers where id = $1",
      [courierId],
    );
    expect(rows[0]).toEqual({ user_id: userIds.approved, name: "Amine Ben Salah", active: true });
    expect(res.body.documents.every((d: { status: string }) => d.status === "accepted")).toBe(true);
    const linked = await q("select 1 from courier_documents where application_id = $1 and courier_id = $2", [id, courierId]);
    expect(linked.rowCount).toBe(2);

    // The new courier can use the courier app at once.
    expect((await request(app).get("/api/v1/courier/jobs").set("Authorization", auth("approved"))).status).toBe(200);
    expect(await audits("courier_application", id)).toEqual([
      { action: "courier_application.approve", actor_role: "ops", summary: { courierId, documents: 2 } },
    ]);
    expect((await audits("user", userIds.approved)).map((a) => [a.action, a.summary])).toEqual([
      ["role.grant", { role: "courier", shopId: null }],
    ]);

    // Decided once; the applicant can't upload any more nor apply again as a courier.
    expect((await decide("ops2", id, { decision: "reject", reason: "other" })).body.details?.reason).toBe("already_decided");
    expect((await upload("approved", "national_id", jpeg(9))).body.details?.reason).toBe("application_not_open");
    expect((await apply("approved")).body.details?.reason).toBe("already_courier");
  });

  it("refuses an approval without both documents, and a staff member deciding their own application", async () => {
    await user("halfway");
    const created = await apply("halfway");
    await upload("halfway", "national_id", jpeg(10));
    const res = await decide("ops", created.body.id, { decision: "approve" });
    expect(`${res.status}:${res.body.details?.reason}`).toBe("409:documents_missing");

    await user("staffer", ["ops"]);
    const own = await apply("staffer");
    expect(own.status).toBe(201);
    const self = await decide("staffer", own.body.id, { decision: "reject", reason: "other" });
    expect(`${self.status}:${self.body.details?.reason}`).toBe("403:own_application");
    expect((await decide("ops", "00000000-0000-4000-8000-000000000000", { decision: "approve" })).status).toBe(404);
  });

  it("rejects with a reason code only, audited, and the documents are marked rejected", async () => {
    const id = await readyApplicant("rejected");
    expect((await decide("ops", id, { decision: "reject" })).status).toBe(400);
    expect((await decide("ops", id, { decision: "reject", reason: "he looked shady" })).status).toBe(400);
    const ok = await decide("ops", id, { decision: "reject", reason: "documents_unreadable" });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: "rejected", rejectionReason: "documents_unreadable", courierId: null });
    expect(ok.body.documents.every((d: { status: string }) => d.status === "rejected")).toBe(true);
    expect(await audits("courier_application", id)).toEqual([
      { action: "courier_application.reject", actor_role: "ops", summary: { reason: "documents_unreadable" } },
    ]);
    // A rejected applicant may apply again.
    expect((await apply("rejected")).status).toBe(201);
  });

  it("retention: deletes the objects of couriers offboarded more than 90 days ago and keeps the rows", async () => {
    const oldId = await readyApplicant("gone");
    const recentId = await readyApplicant("recent");
    const old = (await decide("ops", oldId, { decision: "approve" })).body.courierId as string;
    const recent = (await decide("ops", recentId, { decision: "approve" })).body.courierId as string;
    // Offboarded through the API (sets deactivated_at), then moved back in time for one.
    for (const courierId of [old, recent]) {
      const res = await request(app)
        .post(`/api/v1/ops/couriers/${courierId}/deactivation`)
        .set("Authorization", auth("ops"))
        .send({ reason: "left" });
      expect(res.status).toBe(200);
    }
    await q("update couriers set deactivated_at = now() - interval '91 days' where id = $1", [old]);
    // The decided rule, narrowed to this test's couriers (the database is shared).
    const rule = retention.OBJECT_RULES.filter((r) => r.name === "courier-documents-90-days-after-offboarding").map((r) => ({
      ...r,
      expired: sql`(${r.expired}) and courier_id in (${old}::uuid, ${recent}::uuid)`,
    }));
    const paths = async (courierId: string) =>
      (
        await q<{ storage_path: string; deleted_at: Date | null }>(
          "select storage_path, deleted_at from courier_documents where courier_id = $1",
          [courierId],
        )
      ).rows;
    expect(store.objects.size).toBe(4);

    const dry = await retention.runRetention({ rules: [], objectRules: rule });
    expect(dry.rules[0]).toMatchObject({ expired: 2, deleted: 0 });
    expect(store.objects.size).toBe(4);

    const applied = await retention.runRetention({ apply: true, rules: [], objectRules: rule });
    expect(applied.failed).toEqual([]);
    expect(applied.rules[0]).toMatchObject({ expired: 2, deleted: 2 });
    const gone = await paths(old);
    expect(gone).toHaveLength(2);
    expect(gone.every((d) => d.deleted_at !== null && !store.objects.has(d.storage_path))).toBe(true);
    const kept = await paths(recent);
    expect(kept.every((d) => d.deleted_at === null && store.objects.has(d.storage_path))).toBe(true);

    // A purged document can't be read any more.
    const doc = (await q<{ id: string }>("select id from courier_documents where courier_id = $1 limit 1", [old])).rows[0];
    expect(
      (await request(app).get(`/api/v1/ops/courier-applications/${oldId}/documents/${doc.id}`).set("Authorization", auth("ops")))
        .status,
    ).toBe(404);

    // A store that refuses deletes (the runtime identity today) fails the rule, marks nothing.
    await q("update couriers set deactivated_at = now() - interval '91 days' where id = $1", [recent]);
    const refusing = { ...store, delete: async () => Promise.reject(Object.assign(new Error("forbidden"), { code: 403 })) };
    const failed = await retention.runRetention({
      apply: true,
      rules: [],
      objectRules: rule.map((r) => ({ ...r, store: () => refusing })),
    });
    expect(failed.failed).toEqual(["courier-documents-90-days-after-offboarding"]);
    expect((await paths(recent)).every((d) => d.deleted_at === null)).toBe(true);
    // Leave nothing expired behind for the other retention tests.
    await q("update couriers set deactivated_at = now() where id = $1", [recent]);
  });
});

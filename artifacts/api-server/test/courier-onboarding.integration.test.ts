import { afterAll, beforeAll, describe, expect, it } from "vitest";

// courier_applications, courier_documents and shifts (#175) on a migrated throwaway
// Postgres, as the runtime role (CI's DATABASE_URL is dropi_app). Never production.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `cb${Date.now().toString(36)}`;

describe.skipIf(!hasDb)("courier onboarding schema (#175)", () => {
  let dbModule: typeof import("@workspace/db");
  const ids = { applicant: "", ops: "", courier: "" };
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  // The constraint a statement violates, or "no error".
  const violated = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (err) {
      return (err as { constraint?: string }).constraint ?? (err as Error).message;
    }
    return "no error";
  };
  const apply = (userId: string, phone = "+21622000001") =>
    q<{ id: string }>(
      "insert into courier_applications (user_id, name, phone_e164, vehicle) values ($1, 'Sami', $2, 'motorbike') returning id",
      [userId, phone],
    );

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    const user = async (s: string) =>
      (await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${s}`])).rows[0].id;
    ids.applicant = await user("applicant");
    ids.ops = await user("ops");
    ids.courier = (
      await q<{ id: string }>("insert into couriers (name, phone_e164) values ('C', $1) returning id", [
        `+2165${String(Date.now()).slice(-7)}`,
      ])
    ).rows[0].id;
  });

  afterAll(async () => {
    await q("delete from shifts where courier_id = $1", [ids.courier]);
    await q("delete from courier_documents where storage_path like $1", [`couriers/${run}/%`]);
    await q("delete from courier_applications where user_id = $1", [ids.applicant]);
    await dbModule?.pool.end();
  });

  it("allows one open application per user, and checks reviews", async () => {
    const first = (await apply(ids.applicant)).rows[0].id;
    expect(await violated(apply(ids.applicant))).toBe("courier_applications_user_open_unique");

    // Reviewing needs a reviewer and a time; approving also needs the courier.
    expect(await violated(q("update courier_applications set status = 'rejected' where id = $1", [first]))).toBe(
      "courier_applications_review_consistent",
    );
    expect(
      await violated(
        q("update courier_applications set status = 'approved', reviewed_by = $2, reviewed_at = now() where id = $1", [
          first,
          ids.ops,
        ]),
      ),
    ).toBe("courier_applications_approved_has_courier");
    expect(
      await violated(
        q(
          "update courier_applications set status = 'rejected', reviewed_by = $2, reviewed_at = now(), rejection_reason = 'Free text!' where id = $1",
          [first, ids.ops],
        ),
      ),
    ).toBe("courier_applications_rejection_reason_format");
    await q(
      "update courier_applications set status = 'rejected', reviewed_by = $2, reviewed_at = now(), rejection_reason = 'documents_unreadable' where id = $1",
      [first, ids.ops],
    );
    // Once the first is closed, the user may apply again; approval links the courier.
    const second = (await apply(ids.applicant)).rows[0].id;
    await q(
      "update courier_applications set status = 'approved', reviewed_by = $2, reviewed_at = now(), courier_id = $3 where id = $1",
      [second, ids.ops, ids.courier],
    );
    expect(await violated(apply(ids.applicant, "0612"))).toBe("courier_applications_phone_e164_format");
  });

  it("stores only safe relative object paths for documents, owned by an application or a courier", async () => {
    const doc = (path: string, owner: "courier" | "none" = "courier") =>
      q("insert into courier_documents (courier_id, type, storage_path) values ($1, 'national_id', $2)", [
        owner === "courier" ? ids.courier : null,
        path,
      ]);
    await doc(`couriers/${run}/national_id-1.jpg`);
    expect(await violated(doc(`couriers/${run}/national_id-1.jpg`))).toBe("courier_documents_storage_path_unique");
    for (const bad of [`/couriers/${run}/a.jpg`, `couriers/${run}/../x.jpg`, `couriers/${run}/A.JPG`, "gs://bucket/x", ""]) {
      expect(await violated(doc(bad))).toBe("courier_documents_storage_path_format");
    }
    expect(await violated(doc(`couriers/${run}/orphan.jpg`, "none"))).toBe("courier_documents_owner");
    expect(
      await violated(
        q("update courier_documents set status = 'accepted' where storage_path = $1", [`couriers/${run}/national_id-1.jpg`]),
      ),
    ).toBe("courier_documents_review_consistent");
    await q("update courier_documents set status = 'accepted', reviewed_by = $2, reviewed_at = now() where storage_path = $1", [
      `couriers/${run}/national_id-1.jpg`,
      ids.ops,
    ]);
  });

  it("allows one open shift per courier, ending after it starts", async () => {
    const shift = (await q<{ id: number }>("insert into shifts (courier_id) values ($1) returning id", [ids.courier])).rows[0].id;
    expect(await violated(q("insert into shifts (courier_id) values ($1)", [ids.courier]))).toBe("shifts_courier_open_unique");
    expect(await violated(q("update shifts set ended_at = started_at - interval '1 minute' where id = $1", [shift]))).toBe(
      "shifts_end_after_start",
    );
    await q("update shifts set ended_at = now() + interval '1 second' where id = $1", [shift]);
    await q("insert into shifts (courier_id) values ($1)", [ids.courier]); // a new shift once the last ended
  });
});

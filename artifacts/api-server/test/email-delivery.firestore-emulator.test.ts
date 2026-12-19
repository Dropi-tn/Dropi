import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Email delivery status against the real Firestore SDK (#228): the Firestore emulator plus
// the throwaway Postgres. The test writes `delivery.*` as Trigger Email does (ADR 0011),
// then checks what the sync reads and writes. Runs in CI under
// `firebase emulators:exec --only firestore` (FIRESTORE_EMULATOR_HOST); skipped elsewhere.
const ready = Boolean(process.env.DATABASE_URL && process.env.FIRESTORE_EMULATOR_HOST);

describe.skipIf(!ready)("email delivery sync -> Firestore emulator (#228)", () => {
  let dbModule: typeof import("@workspace/db");
  let email: typeof import("../src/lib/email");
  let mail: import("firebase-admin/firestore").CollectionReference;
  const run = `t${Date.now()}`;

  beforeAll(async () => {
    process.env.GCLOUD_PROJECT ??= "demo-dropi";
    dbModule = await import("@workspace/db");
    email = await import("../src/lib/email");
    const { getFirestore } = await import("firebase-admin/firestore");
    const { adminApp } = await import("../src/lib/auth/firebase");
    mail = getFirestore(adminApp()).collection("mail");
  });

  afterAll(async () => {
    await dbModule?.pool.query("delete from outbox where dedupe_key like $1", [`${run}%`]);
    await dbModule?.pool.end();
  });

  const handOver = async (key: string) => {
    await email.enqueueEmail(dbModule.db, {
      to: `${run}@example.test`,
      template: "waitlist_confirm",
      data: { firstName: "Amel" },
      locale: "fr",
      dedupeKey: key,
      category: "transactional",
    });
    const queue = email.firestoreMailQueue();
    expect((await email.runEmailRelay({ queue, flags: { email: true }, dedupeKeyPrefix: key })).relayed).toBe(1);
    const { rows } = await dbModule.pool.query<{ doc: string }>(
      "select id || '-' || floor(extract(epoch from created_at) * 1000)::bigint as doc from outbox where dedupe_key = $1",
      [key],
    );
    return { queue, id: rows[0]!.doc };
  };

  it("reads only the delivery fields, and asks for a retry only if the document didn't change", async () => {
    const key = `${run}:retry`;
    const { queue, id } = await handOver(key);
    // Trigger Email's first attempt fails with a transient SMTP error.
    await mail.doc(id).update({
      delivery: { state: "ERROR", attempts: 1, error: "Error: Message failed: 451 4.7.1 Try again later" },
    });

    const read = (await queue.read([id, `${id}-absent`])).get(id);
    expect(read).toMatchObject({ state: "ERROR", attempts: 1, acceptedCount: 0, rejectedCount: 0 });
    // A stale version is refused by the precondition: nothing is written.
    const stale = read!.version;
    // (A write that changes nothing keeps the version, so change a value.)
    await mail.doc(id).update({ "delivery.attempts": 2 });
    expect(await queue.requestRetry(id, stale)).toBe(false);
    expect((await mail.doc(id).get()).get("delivery.state")).toBe("ERROR");

    // The sync reads it again and writes RETRY, which makes Trigger Email send again.
    expect(await email.runEmailDeliverySync({ reader: queue, flags: { email: true }, dedupeKeyPrefix: key })).toMatchObject({
      checked: 1,
      retried: 1,
    });
    const after = await mail.doc(id).get();
    expect(after.get("delivery.state")).toBe("RETRY");
    // The rest of the document is untouched.
    expect(after.get("to")).toBe(`${run}@example.test`);
  });

  it("reports a deleted document as gone", async () => {
    const key = `${run}:gone`;
    const { queue, id } = await handOver(key);
    await mail.doc(id).delete();
    expect((await queue.read([id])).get(id)).toBeNull();
    // Without a version nothing is written: update() would otherwise re-create the document.
    expect(await queue.requestRetry(id, undefined)).toBe(false);
    expect((await mail.doc(id).get()).exists).toBe(false);
  });
});

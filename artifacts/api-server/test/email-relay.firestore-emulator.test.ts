import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Email relay against the real Firestore SDK (#226): the Firestore emulator plus the
// throwaway Postgres. Runs in CI under `firebase emulators:exec --only firestore`
// (which sets FIRESTORE_EMULATOR_HOST); skipped elsewhere. Never point at production.
const ready = Boolean(process.env.DATABASE_URL && process.env.FIRESTORE_EMULATOR_HOST);

describe.skipIf(!ready)("email relay -> Firestore emulator (#226)", () => {
  let dbModule: typeof import("@workspace/db");
  let email: typeof import("../src/lib/email");
  const run = `t${Date.now()}`;

  beforeAll(async () => {
    process.env.GCLOUD_PROJECT ??= "demo-dropi";
    dbModule = await import("@workspace/db");
    email = await import("../src/lib/email");
  });

  afterAll(async () => {
    await dbModule?.pool.query("delete from outbox where dedupe_key like $1", [`${run}%`]);
    await dbModule?.pool.end();
  });

  it("creates mail/<outboxId>-<createdAt ms> once, never overwriting it", async () => {
    const key = `${run}:mail`;
    const enqueued = await email.enqueueEmail(dbModule.db, {
      to: "someone@example.test",
      template: "waitlist_confirm",
      data: { firstName: "Amel" },
      locale: "fr",
      dedupeKey: key,
      category: "transactional",
    });
    expect(enqueued.enqueued).toBe(true);
    const { rows } = await dbModule.pool.query<{ doc: string }>(
      "select id || '-' || floor(extract(epoch from created_at) * 1000)::bigint as doc from outbox where dedupe_key = $1",
      [key],
    );
    const id = rows[0]!.doc;
    const queue = email.firestoreMailQueue();

    const first = await email.runEmailRelay({ queue, flags: { email: true }, dedupeKeyPrefix: key });
    expect(first.relayed).toBe(1);
    // A second write of the same id is refused by create(): the queue reports it, no overwrite.
    expect(await queue.create(id, { to: "other@example.test", template: { name: "x_fr", data: {} } })).toBe("exists");
    expect((await email.runEmailRelay({ queue, flags: { email: true }, dedupeKeyPrefix: key })).relayed).toBe(0);

    const { getFirestore } = await import("firebase-admin/firestore");
    const { adminApp } = await import("../src/lib/auth/firebase");
    const snap = await getFirestore(adminApp()).collection("mail").doc(id).get();
    expect(snap.data()).toEqual({
      to: "someone@example.test",
      template: { name: "waitlist_confirm_fr", data: { firstName: "Amel" } },
      categories: ["transactional"],
    });
  });
});

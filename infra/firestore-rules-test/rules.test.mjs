// Firestore security rules test (#224): no client may read or write anything,
// in particular the email queue (`mail`) and its templates (`mail_templates`),
// which hold personal data and are written only by server identities.
//
// Runs in the Firestore emulator (offline "demo-" project):
//   npm ci --prefix infra/firestore-rules-test
//   firebase emulators:exec --project demo-dropi --only firestore \
//     "npm test --prefix infra/firestore-rules-test"
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";
import {
  assertFails,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
} from "firebase/firestore";

const rules = readFileSync(
  new URL("../../firestore.rules", import.meta.url),
  "utf8",
);

let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-dropi",
    firestore: { rules },
  });
});

after(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  // Seed with rules disabled, as the server identities (runtime SA, extension) would.
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "mail/existing"), {
      to: ["someone@example.com"],
      message: { subject: "Guide", text: "Bonjour" },
    });
    await setDoc(doc(db, "mail_templates/guide"), {
      subject: "Guide",
      html: "<p>Bonjour</p>",
    });
  });
});

const clients = {
  unauthenticated: () => env.unauthenticatedContext(),
  "signed-in user": () => env.authenticatedContext("user-1"),
  "user claiming an admin role": () =>
    env.authenticatedContext("user-2", { role: "admin", admin: true }),
};

for (const [name, context] of Object.entries(clients)) {
  describe(`${name} is denied`, () => {
    for (const path of ["mail", "mail_templates", "anything_else"]) {
      test(`reads on ${path}`, async () => {
        const db = context().firestore();
        await assertFails(getDoc(doc(db, `${path}/existing`)));
        await assertFails(getDocs(collection(db, path)));
      });

      test(`writes on ${path}`, async () => {
        const db = context().firestore();
        await assertFails(addDoc(collection(db, path), { to: ["a@example.com"] }));
        await assertFails(setDoc(doc(db, `${path}/new`), { x: 1 }));
      });
    }

    test("updates and deletes of queued mail", async () => {
      const db = context().firestore();
      await assertFails(updateDoc(doc(db, "mail/existing"), { to: ["x@example.com"] }));
      await assertFails(deleteDoc(doc(db, "mail/existing")));
    });

    test("subcollections", async () => {
      const db = context().firestore();
      await assertFails(getDoc(doc(db, "mail/existing/attempts/1")));
      await assertFails(setDoc(doc(db, "mail/existing/attempts/1"), { x: 1 }));
    });
  });
}

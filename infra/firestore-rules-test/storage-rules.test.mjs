// Storage security rules test (ADR 0019, #105): no client may read, write, list or
// delete anything. Proof photos and courier documents go through the API into private
// buckets; the runtime service account bypasses rules, clients never get access.
//
// Runs in the Storage emulator (offline "demo-" project):
//   npm ci --prefix infra/firestore-rules-test
//   firebase emulators:exec --project demo-dropi --only storage \
//     "npm test --prefix infra/firestore-rules-test"
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";
import { assertFails, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { deleteObject, getBytes, listAll, ref, uploadBytes } from "firebase/storage";

const rules = readFileSync(new URL("../../storage.rules", import.meta.url), "utf8");

let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-dropi",
    storage: { rules },
  });
});

after(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearStorage();
  // Seed with rules disabled, as the runtime service account would.
  await env.withSecurityRulesDisabled(async (ctx) => {
    await uploadBytes(ref(ctx.storage(), "proofs/existing.jpg"), new Uint8Array([0xff, 0xd8, 0xff]), {
      contentType: "image/jpeg",
    });
  });
});

const clients = {
  unauthenticated: () => env.unauthenticatedContext(),
  "signed-in user": () => env.authenticatedContext("user-1"),
  "user claiming an admin role": () => env.authenticatedContext("user-2", { role: "admin", admin: true }),
};

for (const [name, context] of Object.entries(clients)) {
  describe(`${name} is denied`, () => {
    for (const path of ["proofs/existing.jpg", "courier-docs/cin.jpg", "anything/else.bin"]) {
      test(`read ${path}`, async () => {
        await assertFails(getBytes(ref(context().storage(), path)));
      });
      test(`write ${path}`, async () => {
        await assertFails(
          uploadBytes(ref(context().storage(), path), new Uint8Array([1, 2, 3]), { contentType: "image/jpeg" }),
        );
      });
      test(`delete ${path}`, async () => {
        await assertFails(deleteObject(ref(context().storage(), path)));
      });
    }
    test("list", async () => {
      await assertFails(listAll(ref(context().storage(), "proofs")));
    });
  });
}

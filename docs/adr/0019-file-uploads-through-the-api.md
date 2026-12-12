# ADR 0019: Proof photos and courier documents: uploaded through the API to private Cloud Storage buckets, deny-all Storage rules

Status: Accepted
Date: 2026-12-11
Issue: #105 (Storage infrastructure); related: #106 (upload safety), #178 (proof capture in the courier app), #177 (pickup/deliver endpoints), #85 (retention)

## Context
Couriers attach a **proof photo** at pickup and delivery (ADR 0014: compressed on the phone to ≤ 200 kB). Courier onboarding needs **identity documents** (a photo of the national ID card or licence), which are among the most sensitive data Dropi will hold. Ops and support must view both; customers may see the delivery proof of their own order.

Nothing decides yet **how files move**. #105 asks for buckets, a `storage.rules` file and deploy wiring, which implies the Firebase Storage client SDK writing straight to the bucket with access decided by Storage security rules. That collides with [ADR 0007](0007-authentication-and-roles.md):
- Storage rules can only decide from the Firebase token and the object path. Roles and ownership live in **Postgres** and must never come from client claims (ADR 0007). Rules can't ask Postgres whether this courier is assigned to this order, or whether this user is ops.
- Mirroring roles into custom claims would create a second source of truth and a revocation delay (claims live in the token for up to an hour), which ADR 0007 rejected.

Other constraints: one Cloud Function, the Express app, `europe-west1` (ADR 0001); no new secrets if avoidable; files are small; App Check already guards `/api/v1`.

## Decision
1. **Files go through the API**, like every other write:
   - Upload: `POST /api/v1/…` with the file as the request body (`image/jpeg` or `image/webp`), on routes in `userRoutes` with `requireRole()` / `assertOwns()` checks in Express (ADR 0007).
   - Per-path body limits, like the price grid (`http-config.ts`): **512 kB** for proof photos, **2 MB** for documents.
   - Validation server-side (#106): the declared type, magic bytes and size limits. Metadata (EXIF, including GPS) is stripped before storing.
2. **Reads also go through the API.** An authorized `GET` streams the object back with `Cache-Control: private, no-store`. No public URLs, no long-lived links. Short-lived V4 signed URLs are a possible later optimisation. They need the runtime service account to sign (`iam.serviceAccounts.signBlob` on itself), so they would come with their own review.
3. **Two private buckets** in `europe-west1`, created by `infra/bootstrap.sh`:
   - `<project>-proofs`;
   - `<project>-courier-docs`.

   Both have uniform access, public access prevention, and lifecycle deletion matching the retention register (#85; periods decided there, not here). Object names are random ids. The Postgres row (order event, courier document) holds the object name, type, size and SHA-256. Postgres stays the source of truth (ADR 0003); Storage only holds bytes.
4. **IAM:** the runtime service account gets `roles/storage.objectCreator` and `roles/storage.objectViewer` **on these two buckets only**. Purging is done by the lifecycle rule or by a scheduled job (#114, #115) with `objectAdmin` on the buckets, never by the request path. The deployer gets no Storage data role.
5. **`storage.rules` is deny-all** (`allow read, write: if false;`). It was to be deployed with `--only …,storage` like `firestore.rules` (#224); see the amendment below: it is not deployed while no Firebase bucket exists. This blocks the client SDK even if someone ships it by mistake. The validator rejects any rule other than `if false`, and the emulator test covers it.
6. Clients (courier app, ops console) use the **generated API client** (ADR 0004), never `firebase/storage`.

**Amendment (2026-12-12, @Bouchiba43, #105):** `storage.rules` is **not deployed**. `dropi-tn` has no Firebase Storage bucket. A `firebase deploy --only storage --dry-run` answers *Firebase Storage has not been set up*, so that target would fail every production deploy. The two buckets of §3 are plain Cloud Storage buckets that are not linked to Firebase, so the Firebase client SDK has no path to them, and there is nothing for rules to protect. The deny-all `storage.rules`, its validator check and its emulator test stay. If a Firebase-linked bucket is ever created, deploy the rules **before** it holds anything. The validator fails if `_deploy.yml` targets `storage` while this amendment stands.

## Alternatives considered
- **Client SDK + Storage security rules** (what #105 implies). Fast uploads and no function bandwidth. But authorization would come from token claims or object paths, not Postgres (conflicts with ADR 0007), and validation (#106) would have to happen after the fact.
- **Client SDK + custom claims synced from Postgres.** Two sources of truth, up to an hour of revocation delay, and claims sync code. Rejected in ADR 0007 for the same reasons.
- **Signed upload URLs issued by the API.** Authorization stays in Postgres and the bytes skip the function. But it needs the signing permission on the runtime SA and a second "confirm upload" call, and validation runs after the file is already stored. Worth revisiting if files grow; not needed at ≤ 200 kB photos.
- **Bytes in Postgres (`bytea`).** No new service, but Neon storage and backups (#57) would grow with every photo, and deletion is harder to bound. Rejected.

## Consequences
- One authorization model for everything (Express + Postgres). Upload safety (#106) runs before anything is stored.
- Function bandwidth and memory: a 200 kB photo per pickup or delivery is negligible at pilot volume. Documents are rare. The body limits cap the worst case. Function instances (`maxInstances: 5`) are shared with the API; watch latency once volume grows.
- Offline couriers: the Expo app queues uploads with an `Idempotency-Key` (ADR 0006, ADR 0014), like other courier actions.
- New personal-data stores: both buckets get rows in the retention register and the privacy notice before use (#83, #85).
- Backups (#57) don't include Storage objects. Proofs are evidence for disputes (#213): object versioning or a backup of the proofs bucket is a later decision.

## Affected components
`infra/bootstrap.sh` (buckets, lifecycle, runtime bucket-level roles, `firebasestorage.googleapis.com`), `firebase.json` (`storage` rules), `storage.rules`, `infra/validate-firebase-config.mjs`, `.github/workflows/_deploy.yml` (`--only …,storage`), the rules emulator test (`infra/firestore-rules-test`, extended rather than a new package), `artifacts/api-server` (upload/read routes, `lib/files`), `lib/api-spec`, `docs/firebase-deployment.md` §4, `docs/privacy/retention.md`.

## References
#105, #106, #177, #178, #213, #57, #85; ADR 0001, 0003, 0004, 0006, 0007, 0014.

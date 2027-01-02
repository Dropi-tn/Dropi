import { getStorage } from "firebase-admin/storage";
import { ApiHttpError } from "../api-error";
import { adminApp } from "../auth/firebase";

/**
 * Private file buckets (ADR 0019 §3): Postgres holds the object name, type, size and
 * SHA-256; the bucket only holds bytes. Created lazily on first use: the bundle must
 * load without credentials (the Firebase CLI imports it at deploy time).
 *
 * IAM (ADR 0019 §4): the runtime service account has objectCreator + objectViewer on
 * the buckets, so `put` never overwrites (every object gets a new random name, and the
 * write is conditional on the name being free) and `delete` only works for an identity
 * with objectAdmin (the retention purge, see lib/retention).
 *
 * Tests replace the store with `setCourierDocsStore(createMemoryStore())`: no real
 * Cloud Storage in tests.
 */
export type FileStore = {
  /** Writes a new object; fails if the name is taken. */
  put(path: string, bytes: Buffer, contentType: string): Promise<void>;
  /** Reads a whole object (documents are at most 2 MB). */
  get(path: string): Promise<Buffer>;
  /** Deletes an object; one already gone counts as deleted. */
  delete(path: string): Promise<void>;
};

/** `<project>-courier-docs` (infra/bootstrap.sh), or COURIER_DOCS_BUCKET when set (emulators, staging). */
export function courierDocsBucketName(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env["COURIER_DOCS_BUCKET"]?.trim();
  if (explicit) return explicit;
  const project = env["GCLOUD_PROJECT"]?.trim();
  return project ? `${project}-courier-docs` : null;
}

function cloudStorageStore(bucketName: string): FileStore {
  const bucket = () => getStorage(adminApp()).bucket(bucketName);
  return {
    async put(path, bytes, contentType) {
      // ifGenerationMatch 0: only if no object has this name (never overwrite).
      await bucket()
        .file(path)
        .save(bytes, { contentType, resumable: false, preconditionOpts: { ifGenerationMatch: 0 } });
    },
    async get(path) {
      const [bytes] = await bucket().file(path).download();
      return bytes;
    },
    async delete(path) {
      await bucket().file(path).delete({ ignoreNotFound: true });
    },
  };
}

let override: FileStore | null = null;
let cached: { bucket: string; store: FileStore } | null = null;

/** The courier documents store; 503 when no bucket is configured on this deployment. */
export function courierDocsStore(): FileStore {
  if (override) return override;
  const bucket = courierDocsBucketName();
  if (!bucket)
    throw new ApiHttpError(503, "unavailable", "Document storage is not configured.", { reason: "storage_unconfigured" });
  if (cached?.bucket !== bucket) cached = { bucket, store: cloudStorageStore(bucket) };
  return cached.store;
}

/** Tests only: replace the store (null restores Cloud Storage). */
export function setCourierDocsStore(store: FileStore | null): void {
  override = store;
}

/** An in-memory store with the same rules (no overwrite), for tests and local runs. */
export function createMemoryStore(): FileStore & { objects: Map<string, { bytes: Buffer; contentType: string }> } {
  const objects = new Map<string, { bytes: Buffer; contentType: string }>();
  return {
    objects,
    async put(path, bytes, contentType) {
      if (objects.has(path)) throw new Error("object exists");
      objects.set(path, { bytes: Buffer.from(bytes), contentType });
    },
    async get(path) {
      const object = objects.get(path);
      if (!object) throw Object.assign(new Error("no such object"), { code: 404 });
      return Buffer.from(object.bytes);
    },
    async delete(path) {
      objects.delete(path);
    },
  };
}

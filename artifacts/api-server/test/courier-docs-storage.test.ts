import { describe, expect, it } from "vitest";
import { COURIER_DOCUMENT_BODY_LIMIT, COURIER_DOCUMENT_PATH, JSON_BODY_LIMIT } from "../src/lib/http-config";
import { MAX_DOCUMENT_BYTES } from "../src/lib/files";
import { courierDocsBucketName, courierDocsStore, createMemoryStore, setCourierDocsStore } from "../src/lib/files/storage";

// Courier documents storage and body limit (#176, ADR 0019). No Cloud Storage here.

describe("courier documents bucket", () => {
  it("is <project>-courier-docs, or COURIER_DOCS_BUCKET when set, or none", () => {
    expect(courierDocsBucketName({ GCLOUD_PROJECT: "dropi-tn" })).toBe("dropi-tn-courier-docs");
    expect(courierDocsBucketName({ GCLOUD_PROJECT: "dropi-tn", COURIER_DOCS_BUCKET: "local-docs" })).toBe("local-docs");
    expect(courierDocsBucketName({})).toBeNull();
  });

  it("answers 503 at use (never at import) when no bucket is configured", () => {
    const saved = { ...process.env };
    delete process.env.GCLOUD_PROJECT;
    delete process.env.COURIER_DOCS_BUCKET;
    try {
      expect(() => courierDocsStore()).toThrow(expect.objectContaining({ status: 503, code: "unavailable" }));
    } finally {
      process.env = saved;
    }
  });

  it("can be replaced in tests; the memory store never overwrites and forgets deleted objects", async () => {
    const store = createMemoryStore();
    setCourierDocsStore(store);
    try {
      expect(courierDocsStore()).toBe(store);
      await store.put("applications/a/national_id-1.jpg", Buffer.from("x"), "image/jpeg");
      await expect(store.put("applications/a/national_id-1.jpg", Buffer.from("y"), "image/jpeg")).rejects.toThrow();
      expect((await store.get("applications/a/national_id-1.jpg")).toString()).toBe("x");
      await store.delete("applications/a/national_id-1.jpg");
      await store.delete("applications/a/national_id-1.jpg"); // already gone: still fine
      await expect(store.get("applications/a/national_id-1.jpg")).rejects.toThrow();
    } finally {
      setCourierDocsStore(null);
    }
  });
});

describe("document upload body limit", () => {
  it("applies 2 MB to the upload path only", () => {
    expect(COURIER_DOCUMENT_BODY_LIMIT).toBe("2mb");
    expect(2 * 1024 * 1024).toBe(MAX_DOCUMENT_BYTES);
    expect(JSON_BODY_LIMIT).toBe("32kb");
    expect(COURIER_DOCUMENT_PATH.test("/api/v1/courier-applications/me/documents/national_id")).toBe(true);
    expect(COURIER_DOCUMENT_PATH.test("/api/v1/courier-applications/me")).toBe(false);
    expect(COURIER_DOCUMENT_PATH.test("/api/v1/courier-applications/me/documents/national_id/x")).toBe(false);
    expect(COURIER_DOCUMENT_PATH.test("/api/v1/orders")).toBe(false);
  });
});

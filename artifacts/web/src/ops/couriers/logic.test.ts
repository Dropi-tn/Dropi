import type { CourierDocument } from "@workspace/api-client-react";
import { describe, expect, it } from "vitest";
import { currentDocuments, missingDocuments, statusFromSearch } from "./logic";

const doc = (over: Partial<CourierDocument>): CourierDocument => ({
  id: "d1",
  type: "national_id",
  status: "pending",
  contentType: "image/jpeg",
  sizeBytes: 1000,
  createdAt: "2026-12-30T08:00:00Z",
  replacedAt: null,
  deletedAt: null,
  ...over,
});

describe("courier applications (#176)", () => {
  it("keeps only the documents in force", () => {
    const docs = [
      doc({ id: "old", replacedAt: "2026-12-30T09:00:00Z" }),
      doc({ id: "new" }),
      doc({ id: "purged", type: "driving_licence", deletedAt: "2026-12-30T10:00:00Z" }),
    ];
    expect(currentDocuments(docs).map((d) => d.id)).toEqual(["new"]);
  });

  it("names the required documents still missing", () => {
    expect(missingDocuments([])).toEqual(["national_id", "driving_licence"]);
    expect(missingDocuments([doc({}), doc({ id: "l", type: "driving_licence", replacedAt: "2026-12-30T09:00:00Z" })])).toEqual([
      "driving_licence",
    ]);
    expect(missingDocuments([doc({}), doc({ id: "l", type: "driving_licence" })])).toEqual([]);
  });

  it("reads the queue's status from the URL, the review queue by default", () => {
    expect(statusFromSearch("")).toBe("submitted");
    expect(statusFromSearch("status=approved")).toBe("approved");
    expect(statusFromSearch("status=bogus")).toBe("submitted");
  });
});

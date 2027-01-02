import type { CourierApplication, CourierDocument } from "@workspace/api-client-react";
import { describe, expect, it } from "vitest";
import { canApplyAgain, documentsComplete, documentState } from "./logic";
import { fitWithin, MAX_DOCUMENT_BYTES, shrinkToLimit } from "./photo";

const doc = (over: Partial<CourierDocument>): CourierDocument => ({
  id: "d",
  type: "national_id",
  status: "pending",
  contentType: "image/jpeg",
  sizeBytes: 1000,
  createdAt: "2026-12-30T08:00:00Z",
  replacedAt: null,
  deletedAt: null,
  ...over,
});
const app = (documents: CourierDocument[]): Pick<CourierApplication, "documents"> => ({ documents });

describe("courier application (#588)", () => {
  it("reads each document's state from its current upload", () => {
    const a = app([
      doc({ status: "rejected", replacedAt: "2026-12-30T09:00:00Z" }),
      doc({ id: "new", status: "pending" }),
      doc({ type: "driving_licence", status: "accepted", deletedAt: "2026-12-30T10:00:00Z" }),
    ]);
    expect(documentState(a, "national_id")).toBe("pending");
    expect(documentState(a, "driving_licence")).toBe("missing");
    expect(documentsComplete(a)).toBe(false);
    expect(documentsComplete(app([doc({}), doc({ type: "driving_licence", status: "rejected" })]))).toBe(true);
  });

  it("allows a new application only after a rejection or a withdrawal", () => {
    expect(canApplyAgain("rejected")).toBe(true);
    expect(canApplyAgain("withdrawn")).toBe(true);
    expect(canApplyAgain("submitted")).toBe(false);
    expect(canApplyAgain("approved")).toBe(false);
  });
});

describe("document photos (#588)", () => {
  it("scales the longest side down, never up", () => {
    expect(fitWithin(4000, 3000, 2400)).toEqual({ width: 2400, height: 1800 });
    expect(fitWithin(3000, 4000, 1800)).toEqual({ width: 1350, height: 1800 });
    expect(fitWithin(800, 600, 2400)).toEqual({ width: 800, height: 600 });
  });

  it("keeps the best encoding under 2 MB, and gives up when nothing fits", async () => {
    const tried: string[] = [];
    // A fake encoder: the size falls with the side and the quality.
    const encode = async (side: number, quality: number) => {
      tried.push(`${side}@${quality}`);
      return new Blob([new Uint8Array(Math.round(side * side * quality * 0.6))]);
    };
    const blob = await shrinkToLimit(encode);
    expect(blob!.size).toBeLessThanOrEqual(MAX_DOCUMENT_BYTES);
    expect(tried[0]).toBe("2400@0.88"); // the sharpest first
    expect(tried.at(-1)).toBe("1800@0.88"); // 2400 never fits here; 1800 at the best quality does
    expect(await shrinkToLimit(async () => new Blob([new Uint8Array(MAX_DOCUMENT_BYTES + 1)]))).toBeNull();
  });
});

import { createHash } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { inspectImage, MAX_DOCUMENT_BYTES, MAX_PROOF_BYTES } from "../src/lib/files";
import { stripJpeg } from "../src/lib/files/jpeg";
import { stripWebp } from "../src/lib/files/webp";

// Upload safety (#106, ADR 0019 §1). Fixtures are built in code: structurally valid
// containers with placeholder image data, enough for a parser that never decodes pixels.
const RUNS = Number(process.env.PROPERTY_RUNS ?? 300);

const bytes = (...parts: (number[] | Buffer | string)[]) =>
  Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p))));

function segment(marker: number, body: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

// JPEG building blocks.
const SOI = bytes([0xff, 0xd8]);
const EOI = bytes([0xff, 0xd9]);
const JFIF = segment(0xe0, bytes("JFIF\0", [1, 2, 0, 0, 72, 0, 72, 0, 0]));
const EXIF = segment(0xe1, bytes("Exif\0\0", "MM\0*", "GPSLatitude=36.8065N GPSLongitude=10.1815E", [0x88, 0x25]));
const XMP = segment(0xe1, bytes("http://ns.adobe.com/xap/1.0/\0", "<x:xmpmeta>secret</x:xmpmeta>"));
const ICC = segment(0xe2, bytes("ICC_PROFILE\0", [1, 1], "fake-icc-profile"));
const IPTC = segment(0xed, bytes("Photoshop 3.0\0", "8BIM IPTC by-line: Jane Doe"));
const COMMENT = segment(0xfe, bytes("taken at 12 rue de Marseille"));
const DQT = segment(0xdb, Buffer.alloc(65, 1));
const SOF0 = segment(0xc0, bytes([8, 0, 16, 0, 16, 1, 1, 0x11, 0]));
const DHT = segment(0xc4, bytes([0x00], Buffer.alloc(16, 0), [0]));
const DRI = segment(0xdd, bytes([0, 4]));
const SOS = segment(0xda, bytes([1, 1, 0, 0, 63, 0]));
// Entropy data with a stuffed byte (FF 00) and a restart marker (FF D0).
const SCAN = bytes([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78, 0x9a]);

const IMAGE_SEGMENTS = [DQT, SOF0, DHT, DRI, SOS, SCAN];
const cleanJpeg = Buffer.concat([SOI, JFIF, ICC, ...IMAGE_SEGMENTS, EOI]);
const dirtyJpeg = Buffer.concat([SOI, JFIF, EXIF, XMP, ICC, IPTC, COMMENT, ...IMAGE_SEGMENTS, EOI]);

// WebP building blocks.
function chunk(fourcc: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(fourcc, 0, "latin1");
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}
function riff(...chunks: Buffer[]): Buffer {
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(body.length + 4, 4);
  head.write("WEBP", 8, "latin1");
  return Buffer.concat([head, body]);
}
// Flags: ICC (0x20) | EXIF (0x08) | XMP (0x04); canvas 16x16 (stored minus one, 24-bit LE).
const VP8X = (flags: number) => chunk("VP8X", bytes([flags, 0, 0, 0, 15, 0, 0, 15, 0, 0]));
const VP8 = chunk("VP8 ", bytes([0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, 16, 0, 16, 0, 0xaa, 0xbb, 0xcc]));
const ICCP = chunk("ICCP", bytes("fake-icc"));
const WEBP_EXIF = chunk("EXIF", bytes("MM\0*", "GPSLatitude=36.8065N"));
const WEBP_XMP = chunk("XMP ", bytes("<x:xmpmeta>secret</x:xmpmeta>"));
const dirtyWebp = riff(VP8X(0x20 | 0x08 | 0x04), ICCP, VP8, WEBP_EXIF, WEBP_XMP);

const includes = (haystack: Buffer, needle: string | Buffer) => haystack.includes(needle);

describe("inspectImage: JPEG", () => {
  it("strips Exif (GPS), XMP, IPTC and comments; keeps JFIF, ICC and image data in order", () => {
    const result = inspectImage(dirtyJpeg, "image/jpeg", "proof");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.type).toBe("image/jpeg");
    for (const secret of ["GPS", "Exif", "xmpmeta", "Photoshop", "Jane Doe", "rue de Marseille"])
      expect(includes(result.bytes, secret)).toBe(false);
    expect(result.bytes.equals(cleanJpeg)).toBe(true);
    expect(result.size).toBe(cleanJpeg.length);
    expect(result.sha256).toBe(createHash("sha256").update(cleanJpeg).digest("hex"));
  });

  it("returns a clean file unchanged and is idempotent", () => {
    expect(stripJpeg(cleanJpeg)?.equals(cleanJpeg)).toBe(true);
    const once = stripJpeg(dirtyJpeg)!;
    expect(stripJpeg(once)?.equals(once)).toBe(true);
  });

  it("removes the JFIF thumbnail, JFXX, MPF and data after EOI, and fill bytes before markers", () => {
    const jfifWithThumb = segment(0xe0, bytes("JFIF\0", [1, 2, 0, 0, 72, 0, 72, 1, 1], [9, 9, 9]));
    const jfxx = segment(0xe0, bytes("JFXX\0", [0x10], "thumb"));
    const mpf = segment(0xe2, bytes("MPF\0", "second-image"));
    const input = Buffer.concat([
      SOI,
      jfifWithThumb,
      jfxx,
      mpf,
      bytes([0xff, 0xff]),
      ...IMAGE_SEGMENTS,
      EOI,
      bytes("PK\x03\x04zip"),
    ]);
    const out = stripJpeg(input)!;
    expect(out.equals(Buffer.concat([SOI, JFIF, ...IMAGE_SEGMENTS, EOI]))).toBe(true);
  });

  it("keeps the Adobe APP14 colour-transform segment and a progressive file's several scans", () => {
    const adobe = segment(0xee, bytes("Adobe", [0, 100, 0, 0, 0, 0, 1]));
    const sof2 = segment(0xc2, bytes([8, 0, 16, 0, 16, 1, 1, 0x11, 0]));
    const input = Buffer.concat([SOI, adobe, DQT, sof2, DHT, SOS, SCAN, DHT, SOS, bytes([1, 2, 3]), EOI]);
    expect(stripJpeg(input)?.equals(input)).toBe(true);
  });

  it.each([
    ["no SOF", Buffer.concat([SOI, DQT, SOS, SCAN, EOI])],
    ["no scan", Buffer.concat([SOI, DQT, SOF0, EOI])],
    ["two frames", Buffer.concat([SOI, SOF0, SOF0, SOS, SCAN, EOI])],
    ["no EOI", Buffer.concat([SOI, ...IMAGE_SEGMENTS])],
    ["segment length past the end", Buffer.concat([SOI, bytes([0xff, 0xe1, 0xff, 0xff, 1, 2])])],
    ["length below 2", Buffer.concat([SOI, bytes([0xff, 0xe1, 0x00, 0x01]), ...IMAGE_SEGMENTS, EOI])],
    ["garbage between segments", Buffer.concat([SOI, JFIF, bytes([0x00]), ...IMAGE_SEGMENTS, EOI])],
    ["restart marker outside a scan", Buffer.concat([SOI, bytes([0xff, 0xd0]), ...IMAGE_SEGMENTS, EOI])],
    ["hierarchical (DHP) marker", Buffer.concat([SOI, segment(0xde, bytes([0])), ...IMAGE_SEGMENTS, EOI])],
    ["zero width", Buffer.concat([SOI, DQT, segment(0xc0, bytes([8, 0, 16, 0, 0, 1, 1, 0x11, 0])), SOS, SCAN, EOI])],
    ["only the magic bytes", bytes([0xff, 0xd8, 0xff])],
  ])("rejects %s as malformed", (_name, input) => {
    expect(inspectImage(input, "image/jpeg", "proof")).toEqual({ ok: false, reason: "malformed" });
  });
});

describe("inspectImage: WebP", () => {
  it("drops EXIF and XMP chunks, clears their VP8X flags, fixes the RIFF size, keeps ICCP and VP8", () => {
    const result = inspectImage(dirtyWebp, "image/webp", "document");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.type).toBe("image/webp");
    expect(includes(result.bytes, "GPS")).toBe(false);
    expect(includes(result.bytes, "xmpmeta")).toBe(false);
    const expected = riff(VP8X(0x20), ICCP, VP8);
    expect(result.bytes.equals(expected)).toBe(true);
    expect(result.bytes.readUInt32LE(4)).toBe(result.size - 8);
    expect(result.sha256).toBe(createHash("sha256").update(expected).digest("hex"));
  });

  it("keeps a simple lossy or lossless file as is, with odd-sized chunks padded", () => {
    const lossless = riff(chunk("VP8L", bytes([0x2f, 1, 2, 3, 4]))); // 5 bytes: padded
    expect(stripWebp(lossless)?.equals(lossless)).toBe(true);
    expect(stripWebp(riff(VP8))?.equals(riff(VP8))).toBe(true);
  });

  it("drops unknown chunks and bytes after the RIFF payload", () => {
    const input = Buffer.concat([riff(VP8X(0), VP8, chunk("ZZZZ", bytes("vendor"))), bytes("trailer")]);
    expect(stripWebp(input)?.equals(riff(VP8X(0), VP8))).toBe(true);
  });

  it.each([
    ["no image chunk", riff(VP8X(0), ICCP)],
    ["first chunk not VP8/VP8L/VP8X", riff(ICCP, VP8)],
    ["VP8X not first", riff(VP8, VP8X(0))],
    ["short VP8X", riff(chunk("VP8X", bytes([0, 0])), VP8)],
    ["bad VP8 start code", riff(chunk("VP8 ", Buffer.alloc(12)))],
    ["bad VP8L signature", riff(chunk("VP8L", bytes([0, 1, 2, 3, 4])))],
    ["RIFF size past the end", Buffer.concat([bytes("RIFF", [0xff, 0xff, 0, 0], "WEBP"), VP8])],
    ["chunk size past the end", riff(bytes("VP8 ", [0xff, 0xff, 0xff, 0x7f]))],
    ["only the header", bytes("RIFF", [4, 0, 0, 0], "WEBP")],
  ])("rejects %s as malformed", (_name, input) => {
    expect(inspectImage(input, "image/webp", "proof")).toEqual({ ok: false, reason: "malformed" });
  });
});

describe("inspectImage: animated WebP is refused (review #539)", () => {
  it("refuses the VP8X animation flag and ANIM/ANMF chunks as malformed", () => {
    const flagged = riff(VP8X(0x02), VP8);
    expect(inspectImage(flagged, "image/webp", "proof")).toEqual({ ok: false, reason: "malformed" });
    const anim = riff(VP8X(0), chunk("ANIM", bytes([0, 0, 0, 0, 0, 0])), VP8);
    expect(inspectImage(anim, "image/webp", "proof")).toEqual({ ok: false, reason: "malformed" });
    const frame = riff(VP8X(0), chunk("ANMF", Buffer.concat([bytes(new Array(16).fill(0)), VP8])));
    expect(inspectImage(frame, "image/webp", "document")).toEqual({ ok: false, reason: "malformed" });
  });
});

describe("inspectImage: type, magic bytes and size", () => {
  it.each(["image/png", "image/jpg", "image/gif", "image/svg+xml", "application/octet-stream", ""])(
    "refuses declared type %j",
    (type) => expect(inspectImage(cleanJpeg, type, "proof")).toEqual({ ok: false, reason: "unsupported_type" }),
  );

  it("accepts case and parameters in the declared type", () => {
    expect(inspectImage(cleanJpeg, "Image/JPEG; q=1", "proof").ok).toBe(true);
  });

  it("rejects bytes that don't match the declared type", () => {
    expect(inspectImage(cleanJpeg, "image/webp", "proof")).toEqual({ ok: false, reason: "type_mismatch" });
    expect(inspectImage(dirtyWebp, "image/jpeg", "proof")).toEqual({ ok: false, reason: "type_mismatch" });
    const png = bytes([0x89], "PNG\r\n\x1a\n", Buffer.alloc(32));
    expect(inspectImage(png, "image/jpeg", "proof")).toEqual({ ok: false, reason: "type_mismatch" });
    expect(inspectImage(bytes("<svg/>"), "image/webp", "document")).toEqual({ ok: false, reason: "type_mismatch" });
  });

  it("rejects an empty body", () => {
    expect(inspectImage(Buffer.alloc(0), "image/jpeg", "proof")).toEqual({ ok: false, reason: "empty" });
  });

  it("applies the ADR 0019 limits per kind, before parsing", () => {
    expect(MAX_PROOF_BYTES).toBe(512 * 1024);
    expect(MAX_DOCUMENT_BYTES).toBe(2 * 1024 * 1024);
    const padTo = (size: number) => {
      const out = Buffer.alloc(size); // FF D8 FF then zeros: would be malformed if parsed
      cleanJpeg.copy(out, 0, 0, 3);
      return out;
    };
    expect(inspectImage(padTo(MAX_PROOF_BYTES + 1), "image/jpeg", "proof")).toEqual({ ok: false, reason: "too_large" });
    expect(inspectImage(padTo(MAX_PROOF_BYTES + 1), "image/jpeg", "document")).toEqual({ ok: false, reason: "malformed" });
    expect(inspectImage(padTo(MAX_DOCUMENT_BYTES + 1), "image/jpeg", "document")).toEqual({ ok: false, reason: "too_large" });
  });
});

describe("hostile input never throws", () => {
  // Deterministic PRNG (mulberry32) so failures reproduce.
  function rng(seed: number) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it.each([
    ["image/jpeg", dirtyJpeg],
    ["image/webp", dirtyWebp],
  ] as const)("every truncation of a %s is malformed or a valid image", (type, input) => {
    for (let len = 1; len < input.length; len++) {
      const result = inspectImage(input.subarray(0, len), type, "proof");
      // A cut can't produce a complete file except inside trailing bytes; these have none.
      expect(result.ok).toBe(false);
    }
  });

  it.each([
    ["image/jpeg", dirtyJpeg, stripJpeg],
    ["image/webp", dirtyWebp, stripWebp],
  ] as const)("random corruptions of a %s don't throw (parser called directly)", (type, input, strip) => {
    const random = rng(106);
    for (let round = 0; round < 2000; round++) {
      const copy = Buffer.from(input);
      const flips = 1 + Math.floor(random() * 4);
      for (let k = 0; k < flips; k++) copy[Math.floor(random() * copy.length)] = Math.floor(random() * 256);
      const cut = copy.subarray(0, Math.floor(random() * (copy.length + 1)));
      expect(() => strip(cut)).not.toThrow();
      const result = inspectImage(cut, type, "proof");
      // A corruption can turn a metadata marker into an image one, so only the shape is checked here.
      if (result.ok) expect(result.size).toBe(result.bytes.length);
    }
  });

  it("property: inspectImage never throws on arbitrary bytes", () => {
    const prefix = fc.constantFrom(Buffer.alloc(0), bytes([0xff, 0xd8, 0xff]), bytes("RIFF", [0x40, 0, 0, 0], "WEBP"));
    fc.assert(
      fc.property(
        prefix,
        fc.uint8Array({ maxLength: 512 }),
        fc.constantFrom("image/jpeg", "image/webp", "image/png"),
        fc.constantFrom("proof" as const, "document" as const),
        (head, tail, type, kind) => {
          expect(() => inspectImage(Buffer.concat([head, Buffer.from(tail)]), type, kind)).not.toThrow();
          expect(() => stripJpeg(Buffer.concat([head, Buffer.from(tail)]))).not.toThrow();
          expect(() => stripWebp(Buffer.concat([head, Buffer.from(tail)]))).not.toThrow();
        },
      ),
      { numRuns: RUNS },
    );
  });
});

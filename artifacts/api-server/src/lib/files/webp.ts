/**
 * WebP metadata stripping (#106). Parses the RIFF container and rebuilds it with
 * only the chunks a decoder needs.
 *
 * Kept: VP8X (with the EXIF and XMP flag bits cleared), VP8, VP8L, ALPH, ICCP
 * (colour profile, so colours stay right).
 * Refused (`malformed`): animations (the VP8X animation flag, ANIM, ANMF). An ANMF
 * frame holds its own sub-chunks, which could carry metadata or appended data, and
 * proof photos and ID documents are never animated (review #539).
 * Dropped: EXIF, "XMP ", every unknown chunk (it could carry metadata), and any
 * bytes after the RIFF payload.
 *
 * Hostile input never throws: every size is bounds-checked and any structure we
 * don't understand returns `null` (the caller answers `malformed`).
 */

const KEEP = new Set(["VP8X", "VP8 ", "VP8L", "ALPH", "ICCP"]);
const IMAGE = new Set(["VP8 ", "VP8L"]);
const ANIMATION = new Set(["ANIM", "ANMF"]);

/** VP8X flag bits (first payload byte). */
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;
const VP8X_ANIMATION = 0x02;

/** Returns the stripped WebP, or `null` when the structure is invalid or truncated. */
export function stripWebp(input: Buffer): Buffer | null {
  if (input.length < 12) return null;
  if (input.toString("latin1", 0, 4) !== "RIFF" || input.toString("latin1", 8, 12) !== "WEBP") return null;
  const riffSize = input.readUInt32LE(4);
  const end = 8 + riffSize;
  if (riffSize < 4 || end > input.length) return null; // truncated; bytes after `end` are dropped

  const chunks: Buffer[] = [];
  let pos = 12;
  let first = true;
  let sawImage = false;

  while (pos < end) {
    if (pos + 8 > end) return null;
    const fourcc = input.toString("latin1", pos, pos + 4);
    const size = input.readUInt32LE(pos + 4);
    const dataStart = pos + 8;
    const dataEnd = dataStart + size;
    const padded = dataEnd + (size & 1); // odd sizes are followed by one padding byte
    if (padded > end) return null;

    if (first && fourcc !== "VP8X" && fourcc !== "VP8 " && fourcc !== "VP8L") return null;
    if (!first && fourcc === "VP8X") return null;
    first = false;

    if (fourcc === "VP8 ") {
      // Frame tag (3) + key-frame start code 9D 01 2A.
      if (size < 10 || input[dataStart + 3] !== 0x9d || input[dataStart + 4] !== 0x01 || input[dataStart + 5] !== 0x2a)
        return null;
    } else if (fourcc === "VP8L") {
      if (size < 5 || input[dataStart] !== 0x2f) return null; // lossless signature
    } else if (fourcc === "VP8X" && (size < 10 || (input[dataStart]! & VP8X_ANIMATION) !== 0)) {
      return null;
    }
    if (ANIMATION.has(fourcc)) return null;

    if (KEEP.has(fourcc)) {
      const chunk = Buffer.alloc(8 + size + (size & 1)); // padding byte written as 0
      input.copy(chunk, 0, pos, dataEnd);
      if (fourcc === "VP8X") chunk[8] &= ~(VP8X_EXIF | VP8X_XMP) & 0xff;
      chunks.push(chunk);
      if (IMAGE.has(fourcc)) sawImage = true;
    }
    pos = padded;
  }
  if (!sawImage) return null;

  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "latin1");
  header.write("WEBP", 8, "latin1");
  const body = Buffer.concat(chunks);
  header.writeUInt32LE(4 + body.length, 4);
  return Buffer.concat([header, body]);
}

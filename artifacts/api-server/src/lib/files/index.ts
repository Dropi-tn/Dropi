import { createHash } from "node:crypto";
import { stripJpeg } from "./jpeg";
import { stripWebp } from "./webp";

/**
 * Upload safety for proof photos and courier documents (#106, ADR 0019 §1): runs on
 * the raw request body before anything is stored. Pure TypeScript over a Buffer, no
 * image library: it checks the declared type, the size limit and the magic bytes,
 * then rebuilds the file without its metadata (EXIF including GPS, XMP, IPTC,
 * comments, thumbnails, trailing data). The pixels are not decoded or re-encoded.
 *
 * Orientation: stripping EXIF also drops the orientation tag, so a photo that relied
 * on it would show rotated. The courier app must send already-rotated pixels
 * (Expo ImageManipulator bakes the rotation in when it resizes/compresses).
 */

export const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/webp"] as const;
export type ImageType = (typeof ALLOWED_IMAGE_TYPES)[number];
export type UploadKind = "proof" | "document";

/** ADR 0019: 512 kB for proof photos, 2 MB for courier documents. */
export const MAX_PROOF_BYTES = 512 * 1024;
export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
export const MAX_UPLOAD_BYTES: Record<UploadKind, number> = { proof: MAX_PROOF_BYTES, document: MAX_DOCUMENT_BYTES };

export type InspectRejection = "unsupported_type" | "type_mismatch" | "too_large" | "empty" | "malformed";
export type InspectResult =
  { ok: true; type: ImageType; bytes: Buffer; sha256: string; size: number } | { ok: false; reason: InspectRejection };

/** `image/JPEG; foo=bar` → `image/jpeg`. No aliases (`image/jpg` is refused). */
function normaliseType(declared: string): string {
  return declared.split(";")[0].trim().toLowerCase();
}

function sniff(bytes: Buffer): ImageType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP")
    return "image/webp";
  return null;
}

/**
 * Validates an uploaded image and returns it without metadata, with the SHA-256 and
 * size of the stored (stripped) bytes. Never throws on hostile input.
 */
export function inspectImage(bytes: Buffer, declaredType: string, kind: UploadKind): InspectResult {
  const type = normaliseType(declaredType);
  if (!(ALLOWED_IMAGE_TYPES as readonly string[]).includes(type)) return { ok: false, reason: "unsupported_type" };
  if (bytes.length === 0) return { ok: false, reason: "empty" };
  if (bytes.length > MAX_UPLOAD_BYTES[kind]) return { ok: false, reason: "too_large" };
  if (sniff(bytes) !== type) return { ok: false, reason: "type_mismatch" };

  let stripped: Buffer | null;
  try {
    stripped = type === "image/jpeg" ? stripJpeg(bytes) : stripWebp(bytes);
  } catch {
    // Defence in depth: the parsers bounds-check every read and are fuzzed not to throw.
    stripped = null;
  }
  if (!stripped) return { ok: false, reason: "malformed" };

  return {
    ok: true,
    type: type as ImageType,
    bytes: stripped,
    sha256: createHash("sha256").update(stripped).digest("hex"),
    size: stripped.length,
  };
}

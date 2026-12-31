// Document photos for a courier application (#588, ADR 0019): the API takes JPEG or WebP of
// at most 2 MB, and phones take 4–12 MB photos (or HEIC/PNG). The browser re-encodes any image
// it can decode to a JPEG under the limit with a canvas: no library. The re-encoding also drops
// the photo's metadata (the API strips it again).

/** The API's limit (413 above it). */
export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;

/** Longest sides tried, then JPEG qualities: readable text first, size second. */
const SIDES = [2400, 1800, 1400] as const;
const QUALITIES = [0.88, 0.78, 0.68] as const;

/** `width`×`height` scaled down (never up) so the longest side is at most `maxSide`. */
export function fitWithin(width: number, height: number, maxSide: number): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * The first encoding under `limit`, trying the largest side and best quality first. `encode`
 * does the drawing (a canvas in the browser, a fake in tests). Null when nothing fits.
 */
export async function shrinkToLimit(
  encode: (maxSide: number, quality: number) => Promise<Blob>,
  limit = MAX_DOCUMENT_BYTES,
): Promise<Blob | null> {
  for (const side of SIDES) {
    for (const quality of QUALITIES) {
      const blob = await encode(side, quality);
      if (blob.size <= limit) return blob;
    }
  }
  return null;
}

export class PhotoError extends Error {
  constructor(readonly reason: "unreadable" | "too_large") {
    super(reason);
  }
}

/** A photo chosen in the file input -> a JPEG Blob the API accepts. Browser only. */
export async function prepareDocumentPhoto(file: File): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new PhotoError("unreadable"); // e.g. HEIC in a browser that can't decode it
  }
  const canvas = document.createElement("canvas");
  const encode = (maxSide: number, quality: number) => {
    const size = fitWithin(bitmap.width, bitmap.height, maxSide);
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) return Promise.reject(new PhotoError("unreadable"));
    context.fillStyle = "white"; // a transparent PNG becomes white, not black
    context.fillRect(0, 0, size.width, size.height);
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    return new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new PhotoError("unreadable"))), "image/jpeg", quality),
    );
  };
  try {
    const blob = await shrinkToLimit(encode);
    if (!blob) throw new PhotoError("too_large");
    return blob;
  } finally {
    bitmap.close();
  }
}

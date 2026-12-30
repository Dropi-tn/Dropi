/**
 * JPEG metadata stripping (#106). Walks the marker segments of a baseline or
 * progressive JPEG and rebuilds the file with only what a decoder needs.
 *
 * Kept: SOI, APP0 "JFIF" (rewritten without its thumbnail), APP2 "ICC_PROFILE"
 * (colour profile, so colours stay right), APP14 "Adobe" (colour transform flag,
 * needed to decode CMYK/YCCK files), DQT, DHT, DAC, DRI, DNL, SOFn, SOS with its
 * entropy-coded data (RSTn markers included), EOI.
 *
 * Dropped: APP1 (Exif, including GPS and the orientation tag, and XMP), APP13
 * (Photoshop/IPTC), every other APPn (MPF secondary images, FlashPix, vendor data),
 * COM comments, and anything after EOI (appended trailers or polyglot payloads).
 *
 * Hostile input never throws: every length is bounds-checked and any structure we
 * don't understand returns `null` (the caller answers `malformed`).
 */

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const DQT = 0xdb;
const DNL = 0xdc;
const DRI = 0xdd;
const DHT = 0xc4;
const DAC = 0xcc;
const APP0 = 0xe0;
const APP2 = 0xe2;
const APP14 = 0xee;
const COM = 0xfe;

const JFIF_ID = Buffer.from("JFIF\0", "latin1");
const ICC_ID = Buffer.from("ICC_PROFILE\0", "latin1");
const ADOBE_ID = Buffer.from("Adobe", "latin1");

/** SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC). */
function isSof(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== DHT && marker !== 0xc8 && marker !== DAC;
}

function isRst(marker: number): boolean {
  return marker >= 0xd0 && marker <= 0xd7;
}

function startsWith(buf: Buffer, start: number, end: number, id: Buffer): boolean {
  return end - start >= id.length && buf.subarray(start, start + id.length).equals(id);
}

/**
 * Rewrites a JFIF APP0 segment without its embedded thumbnail (it could show a
 * different, uncropped picture). `payload` is the segment body after the length.
 */
function jfifWithoutThumbnail(payload: Buffer): Buffer | null {
  // "JFIF\0" + version(2) + units(1) + Xdensity(2) + Ydensity(2) + Xthumb(1) + Ythumb(1) = 14 bytes.
  if (payload.length < 14) return null;
  const out = Buffer.alloc(2 + 2 + 14);
  out[0] = 0xff;
  out[1] = APP0;
  out.writeUInt16BE(2 + 14, 2);
  payload.copy(out, 4, 0, 12);
  out[16] = 0; // no thumbnail
  out[17] = 0;
  return out;
}

/** Returns the stripped JPEG, or `null` when the structure is invalid or truncated. */
export function stripJpeg(input: Buffer): Buffer | null {
  const n = input.length;
  if (n < 4 || input[0] !== 0xff || input[1] !== SOI) return null;

  const parts: Buffer[] = [input.subarray(0, 2)];
  let pos = 2;
  let sawSof = false;
  let sawSos = false;

  for (;;) {
    // A marker is 0xFF, optional 0xFF fill bytes, then the marker code.
    if (pos >= n || input[pos] !== 0xff) return null;
    while (pos < n && input[pos] === 0xff) pos++;
    if (pos >= n) return null;
    const marker = input[pos];
    pos++;

    if (marker === EOI) {
      if (!sawSof || !sawSos) return null;
      parts.push(Buffer.from([0xff, EOI]));
      return Buffer.concat(parts); // bytes after EOI are dropped
    }
    // Standalone markers that have no business outside a scan (or at all).
    if (marker === 0x00 || marker === SOI || marker === 0x01 || isRst(marker)) return null;

    // Every other marker has a big-endian length that counts itself.
    if (pos + 2 > n) return null;
    const length = input.readUInt16BE(pos);
    if (length < 2) return null;
    const bodyStart = pos + 2;
    const segEnd = pos + length;
    if (segEnd > n) return null;
    // Rebuilt as FF <marker> <length> <body>: fill bytes before the marker are not kept.
    const segment = Buffer.concat([Buffer.from([0xff, marker]), input.subarray(pos, segEnd)]);
    pos = segEnd;

    if (marker === APP0) {
      if (startsWith(input, bodyStart, segEnd, JFIF_ID)) {
        const jfif = jfifWithoutThumbnail(input.subarray(bodyStart, segEnd));
        if (!jfif) return null;
        parts.push(jfif);
      }
      // JFXX (thumbnail extension) and other APP0 segments are dropped.
    } else if (marker === APP2) {
      if (startsWith(input, bodyStart, segEnd, ICC_ID)) parts.push(segment);
    } else if (marker === APP14) {
      if (startsWith(input, bodyStart, segEnd, ADOBE_ID)) parts.push(segment);
    } else if ((marker >= 0xe0 && marker <= 0xef) || marker === COM) {
      // APP1 (Exif, XMP), APP13 (IPTC), other APPn and comments: dropped.
    } else if (marker === DQT || marker === DHT || marker === DAC || marker === DRI || marker === DNL) {
      parts.push(segment);
    } else if (isSof(marker)) {
      // Precision(1) + height(2) + width(2) + components(1) + 3 bytes per component.
      if (length < 8) return null;
      const components = input[bodyStart + 5];
      if (components === 0 || length !== 8 + 3 * components) return null;
      if (input.readUInt16BE(bodyStart + 3) === 0) return null; // zero width
      if (sawSof) return null; // one frame per file
      sawSof = true;
      parts.push(segment);
    } else if (marker === SOS) {
      if (!sawSof) return null;
      sawSos = true;
      parts.push(segment);
      // Entropy-coded data runs until a marker other than a stuffed 0xFF00 or RSTn.
      const dataStart = pos;
      let i = pos;
      for (;;) {
        const ff = input.indexOf(0xff, i);
        if (ff < 0) return null; // truncated: no EOI
        let j = ff + 1;
        while (j < n && input[j] === 0xff) j++;
        if (j >= n) return null;
        const next = input[j];
        if (next === 0x00 || isRst(next)) {
          i = j + 1;
          continue;
        }
        parts.push(input.subarray(dataStart, ff));
        pos = j - 1; // points at an 0xFF directly followed by the marker code
        break;
      }
    } else {
      // JPG/JPGn extensions, hierarchical (DHP, EXP), reserved codes: not for photos.
      return null;
    }
  }
}

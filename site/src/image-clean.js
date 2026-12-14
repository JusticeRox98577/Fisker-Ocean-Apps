// Removes the hidden data a photo can carry before a Nova report stores or emails it (src/report.js):
// the Exif block (with the GPS position where the photo was taken, the phone model, the time), XMP,
// comments, text chunks and anything added after the picture's end (embedded extra images, or another
// file glued to the end of the picture). Only what's needed to show the picture is kept.
//
//   JPEG: keeps SOI, APP0 (JFIF), an APP2 ICC_PROFILE (colours), APP14 (Adobe colour transform) and every
//         non-APP segment, the scans and EOI. Drops APP1 (Exif, XMP), other APP2 (MPF, FlashPix),
//         APP3 to APP13, APP15, COM, and everything after EOI.
//   PNG:  keeps the critical chunks and a short list of ancillary ones that only describe how to draw
//         the picture (PNG_KEEP). Drops eXIf, tEXt, iTXt, zTXt, tIME and any other chunk, and everything
//         after IEND.
//   WebP: drops the EXIF and XMP chunks (and clears their flags in VP8X), and anything after the RIFF.
//
// stripImage(bytes, type) returns new bytes, or null when the file isn't a well-formed picture of that
// type (the report then refuses it). Plain JS, no dependencies. Tested by tools/report.test.mjs.

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// Ancillary PNG chunks kept: colour, transparency, pixel size, and APNG animation frames.
const PNG_KEEP = new Set(["tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "bKGD", "pHYs", "acTL", "fcTL", "fdAT"]);

const ascii = (b, from, to) => String.fromCharCode(...b.subarray(from, to));

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}

export function stripJpeg(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const parts = [b.subarray(0, 2)];
  let i = 2;
  let scanned = false;
  while (i < b.length) {
    if (b[i] !== 0xff) return null;
    while (i < b.length && b[i] === 0xff) i++; // fill bytes
    if (i >= b.length) return null;
    const marker = b[i++];
    if (marker === 0xd9) {
      if (!scanned) return null;
      parts.push(new Uint8Array([0xff, 0xd9]));
      return concat(parts); // anything after the end of the picture is dropped
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { parts.push(new Uint8Array([0xff, marker])); continue; }
    if (i + 2 > b.length) return null;
    const len = (b[i] << 8) | b[i + 1];
    if (len < 2 || i + len > b.length) return null;
    const seg = b.subarray(i - 2, i + len);
    const app = marker >= 0xe0 && marker <= 0xef;
    const keep = app
      ? marker === 0xe0 || marker === 0xee || (marker === 0xe2 && ascii(b, i + 2, i + 14) === "ICC_PROFILE\0")
      : marker !== 0xfe;
    if (keep) parts.push(seg);
    i += len;
    if (marker === 0xda) {
      // Entropy-coded data runs to the next marker (an FF not followed by 00, a restart marker or another FF).
      scanned = true;
      let j = i;
      while (j < b.length - 1 && !(b[j] === 0xff && b[j + 1] !== 0x00 && !(b[j + 1] >= 0xd0 && b[j + 1] <= 0xd7) && b[j + 1] !== 0xff)) j++;
      if (j >= b.length - 1) return null; // no EOI
      // FF fill bytes before the marker belong to the marker, not the data.
      let k = j;
      while (k > i && b[k - 1] === 0xff) k--;
      parts.push(b.subarray(i, k));
      i = k;
    }
  }
  return null;
}

export function stripPng(b) {
  if (b.length < 8 || !PNG_SIG.every((x, i) => b[i] === x)) return null;
  const parts = [b.subarray(0, 8)];
  let i = 8;
  let first = true;
  while (i + 12 <= b.length) {
    const len = ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
    const type = ascii(b, i + 4, i + 8);
    const end = i + 12 + len;
    if (!/^[A-Za-z]{4}$/.test(type) || end > b.length) return null;
    if (first && type !== "IHDR") return null;
    first = false;
    const critical = type[0] >= "A" && type[0] <= "Z";
    if (critical || PNG_KEEP.has(type)) parts.push(b.subarray(i, end));
    i = end;
    if (type === "IEND") return concat(parts);
  }
  return null;
}

const u32le = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

export function stripWebp(b) {
  if (b.length < 20 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 12) !== "WEBP") return null;
  const riffEnd = 8 + u32le(b, 4);
  if (riffEnd > b.length || riffEnd < 20) return null;
  const chunks = [];
  let i = 12;
  while (i + 8 <= riffEnd) {
    const type = ascii(b, i, i + 4);
    const size = u32le(b, i + 4);
    if (i + 8 + size > riffEnd) return null;
    if (type !== "EXIF" && type !== "XMP ") {
      const chunk = new Uint8Array(8 + size + (size & 1)); // padded to an even length, as RIFF wants
      chunk.set(b.subarray(i, i + 8 + size));
      if (type === "VP8X" && size >= 1) chunk[8] &= ~(0x08 | 0x04); // no EXIF, no XMP
      chunks.push(chunk);
    }
    i += 8 + size + (size & 1);
  }
  if (!chunks.length) return null;
  const body = concat(chunks);
  const head = b.slice(0, 12);
  const size = body.byteLength + 4;
  head[4] = size & 0xff; head[5] = (size >> 8) & 0xff; head[6] = (size >> 16) & 0xff; head[7] = (size >>> 24) & 0xff;
  return concat([head, body]);
}

/** The picture without its hidden data, or null when it isn't a well-formed picture of `type`. */
export function stripImage(bytes, type) {
  if (type === "image/jpeg") return stripJpeg(bytes);
  if (type === "image/png") return stripPng(bytes);
  if (type === "image/webp") return stripWebp(bytes);
  return null;
}

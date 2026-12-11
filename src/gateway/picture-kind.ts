// What kind of picture a file's first bytes say it is (Stage 8.4), on its own so both upload paths (the apps' and a
// Shortcut's, Stage 14.3) can use it without pulling in the PC's routes. And a picture's size, read from its own header.
export function pictureKind(head: Buffer): "jpg" | "png" | "webp" | "heic" | null {
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpg";
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  if (head.subarray(4, 8).toString("latin1") === "ftyp" && /^(heic|heix|hevc|mif1|msf1|heif)$/.test(head.subarray(8, 12).toString("latin1"))) return "heic";
  return null;
}

/** A JPEG's width and height from its frame header; null when it is not a JPEG that says. */
export function jpegSize(b: Buffer): { w: number; h: number } | null {
  if (pictureKind(b.subarray(0, 16)) !== "jpg") return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

/** A PNG's width and height from its first chunk (IHDR); null when it is not a PNG that says. */
export function pngSize(b: Buffer): { w: number; h: number } | null {
  if (b.length < 24 || pictureKind(b.subarray(0, 16)) !== "png" || b.subarray(12, 16).toString("latin1") !== "IHDR") return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

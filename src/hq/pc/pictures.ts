// The pictures of his PC that a bot sends him (pc_send_screenshot, in hands/index.ts). Each is kept as a file in
// Tavi's data folder (never the code's folder) under a name nobody can guess, and goes out only to his own apps through
// /api/hq/screenshots/<name> (src/hq/api.ts: never to a bot's own browser, never to another site's page). Nothing here
// hands a picture to anything else: not to a bot, an outside service, an email or a note. The newest 100 are kept and
// none older than 14 days, tidied each time a new one is kept (an older card in the conversation then shows no picture).
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { jpegSize, pictureKind, pngSize } from "../../gateway/picture-kind.js";
import { DATA_DIR } from "../../store/db.js";

export const KEEP_PICTURES = 100;
export const KEEP_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;
const MAX_BYTES = 16 * 1024 * 1024;
/** A kept picture's file name: pcp_ and 32 random hex digits (128 bits), .jpg or .png. */
export const PICTURE_NAME = /^pcp_[a-f0-9]{32}\.(jpg|png)$/;
/** Where an image item may show one from: this route only (src/store/items.ts). */
export const PICTURE_SRC = /^\/api\/hq\/screenshots\/pcp_[a-f0-9]{32}\.(jpg|png)$/;
export const pictureFolder = () => path.join(DATA_DIR, "screenshots");

export type Kept = { name: string; src: string; w: number; h: number };

/** Keep a picture taken just now; plain words when it is not a picture that can be shown. */
export function keepPicture(bytes: Buffer): Kept | string {
  const kind = bytes.length <= MAX_BYTES ? pictureKind(bytes.subarray(0, 16)) : null;
  const size = kind === "jpg" ? jpegSize(bytes) : kind === "png" ? pngSize(bytes) : null;
  if (!kind || !size || size.w < 1 || size.h < 1 || size.w > 20_000 || size.h > 20_000) return "The picture that came back could not be read, so nothing was sent. Try again.";
  const dir = pictureFolder();
  mkdirSync(dir, { recursive: true });
  const name = `pcp_${randomBytes(16).toString("hex")}.${kind}`;
  writeFileSync(path.join(dir, name), bytes, { flag: "wx" });
  tidyPictures();
  return { name, src: `/api/hq/screenshots/${name}`, ...size };
}

/** Remove what is past the limit: older than 14 days, or beyond the newest 100. Returns how many went. */
export function tidyPictures(now = Date.now()): number {
  const dir = pictureFolder();
  let names: string[];
  try { names = readdirSync(dir); } catch { return 0; }
  const kept: { name: string; at: number }[] = [];
  for (const name of names) {
    if (!PICTURE_NAME.test(name)) continue;
    try { kept.push({ name, at: statSync(path.join(dir, name)).mtimeMs }); } catch { /* gone already */ }
  }
  kept.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
  let removed = 0;
  kept.forEach((p, i) => {
    if (i < KEEP_PICTURES && now - p.at <= KEEP_DAYS * DAY) return;
    try { unlinkSync(path.join(dir, p.name)); removed++; } catch { /* in use: next time */ }
  });
  return removed;
}

/** A kept picture for his own apps, by its file name; null when there is no such picture (or it is past keeping). */
export function readPicture(name: string, now = Date.now()): { bytes: Buffer; type: "image/jpeg" | "image/png" } | null {
  const m = PICTURE_NAME.exec(name);
  if (!m) return null;
  try {
    const file = path.join(pictureFolder(), name), st = statSync(file);
    if (!st.isFile() || now - st.mtimeMs > KEEP_DAYS * DAY) return null;
    return { bytes: readFileSync(file), type: m[1] === "png" ? "image/png" : "image/jpeg" };
  } catch { return null; }
}

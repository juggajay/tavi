// What a bot sends with put_in_tavi (18 December 2026): a folder on its own computer as one tar stream (tar -cf - .),
// read here by Tavi's own small reader rather than an archive library, so every entry is looked at before anything is
// written. Only the structure is read here; which files are kept is decided in store.ts.
//
// Refused outright, so nothing is kept: a name that climbs out (..) or starts at the top of the computer (/), a damaged
// header, and a stream that stops part-way (no end blocks). Skipped and named, so the rest still goes in: links, and
// anything that is not a plain file or a folder. Folders themselves are not kept; a file's path makes its folders.
import { Refused } from "../../drawings/bringIn.js";

export type TarFile = { name: string; data: Buffer };
export type Skipped = { name: string; why: string };
export type TarRead = { files: TarFile[]; skipped: Skipped[] };

const BLOCK = 512;
export const TAR_WORDS = {
  damaged: "What arrived is not a tar archive Tavi can read (a damaged header), so nothing was kept. Send it again with the line put_in_tavi gives, unchanged.",
  gzip: "What arrived was squeezed (gzip), so nothing was kept. Send it with tar -cf as the line says, without z.",
  early: "The sending stopped part-way (the archive ended early), so nothing was kept. Call put_in_tavi again for a new line and run it once.",
  climbs: (name: string) => `"${name}" climbs out of the folder (..), so nothing was kept. Send only the folder's own files, with the line put_in_tavi gives.`,
  absolute: (name: string) => `"${name}" is written from the top of the computer (/), so nothing was kept. Send the folder with the line put_in_tavi gives, which names its files from inside it.`,
  tooMany: (limit: number) => `That folder has more than ${limit} files, so nothing was kept. Put in only what the page needs (if it has a build step, its built folder, such as dist), then call put_in_tavi again.`,
};

/** A name as it may be said back: printable, and not too long. */
export const shown = (name: string) => name.replace(/[\u0000-\u001f\u007f]/g, "?").slice(0, 120);

/** A NUL-ended field. */
const field = (b: Buffer, from: number, len: number) => {
  const s = b.subarray(from, from + len);
  const end = s.indexOf(0);
  return (end < 0 ? s : s.subarray(0, end)).toString("utf8");
};
/** A number field: octal digits, or GNU's base-256 for large ones. -1 when it is not a number. */
function number(b: Buffer, from: number, len: number): number {
  const f = b.subarray(from, from + len);
  if (f[0] & 0x80) {
    if (f[0] !== 0x80) return -1;
    let n = 0;
    for (let i = 1; i < f.length; i++) if ((n = n * 256 + f[i]) > Number.MAX_SAFE_INTEGER) return -1;
    return n;
  }
  const s = f.toString("latin1").replace(/\0[\s\S]*$/, "").trim();
  if (!s) return 0;
  return /^[0-7]+$/.test(s) ? parseInt(s, 8) : -1;
}
/** The header's own check: the sum of its bytes with the check field read as spaces (signed, as some old tars do, too). */
function checked(h: Buffer): boolean {
  const want = number(h, 148, 8);
  let plain = 0, signed = 0;
  for (let i = 0; i < BLOCK; i++) {
    const v = i >= 148 && i < 156 ? 32 : h[i];
    plain += v;
    signed += i >= 148 && i < 156 ? 32 : (v << 24) >> 24;
  }
  return want === plain || want === signed;
}
/** pax extended header records: "<length> <key>=<value>\n". */
function pax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let at = 0;
  while (at < data.length) {
    if (data[at] === 0) break;
    const space = data.indexOf(0x20, at);
    const len = space > at ? Number(data.subarray(at, space).toString("latin1")) : NaN;
    if (!Number.isInteger(len) || len <= space - at || at + len > data.length) throw new Refused(400, TAR_WORDS.damaged);
    const record = data.subarray(space + 1, at + len - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    at += len;
  }
  return out;
}

/** Every plain file in the archive by its path inside the folder ("css/style.css"), and what was skipped and why. */
export function readTar(buf: Buffer, limits: { files: number }): TarRead {
  if (buf[0] === 0x1f && buf[1] === 0x8b) throw new Refused(415, TAR_WORDS.gzip);
  const files: TarFile[] = [], skipped: Skipped[] = [];
  let at = 0, ended = false;
  let next: { name?: string; size?: number } = {};
  while (at + BLOCK <= buf.length) {
    const h = buf.subarray(at, at + BLOCK);
    if (h.every((b) => b === 0)) {
      // the end: two empty blocks (tar always writes both)
      if (at + 2 * BLOCK <= buf.length && buf.subarray(at + BLOCK, at + 2 * BLOCK).every((b) => b === 0)) ended = true;
      break;
    }
    if (!checked(h)) throw new Refused(400, TAR_WORDS.damaged);
    const kind = String.fromCharCode(h[156]);
    const meta = kind === "L" || kind === "K" || kind === "x" || kind === "g";
    const size = !meta && next.size !== undefined ? next.size : number(h, 124, 12);
    if (size < 0) throw new Refused(400, TAR_WORDS.damaged);
    const start = at + BLOCK;
    if (start + size > buf.length) throw new Refused(400, TAR_WORDS.early);
    const data = buf.subarray(start, start + size);
    at = start + Math.ceil(size / BLOCK) * BLOCK;
    if (kind === "L") { next.name = field(data, 0, data.length); continue; } // GNU: the next entry's long name
    if (kind === "K" || kind === "g") continue; // a link's long target; settings for the whole archive
    if (kind === "x") {
      const p = pax(data);
      if (p.path !== undefined) next.name = p.path;
      if (p.size !== undefined) {
        if (!/^\d{1,15}$/.test(p.size)) throw new Refused(400, TAR_WORDS.damaged);
        next.size = Number(p.size);
      }
      continue;
    }
    // POSIX names may be split into a prefix and a name; GNU's own headers use that space for other things
    const posix = h.subarray(257, 263).toString("latin1") === "ustar\0";
    const prefix = posix ? field(h, 345, 155) : "";
    const raw = next.name ?? (prefix ? `${prefix}/${field(h, 0, 100)}` : field(h, 0, 100));
    next = {};
    if (raw.startsWith("/")) throw new Refused(400, TAR_WORDS.absolute(shown(raw)));
    const parts = raw.split("/").filter((p) => p !== "" && p !== ".");
    if (parts.includes("..")) throw new Refused(400, TAR_WORDS.climbs(shown(raw)));
    if (!parts.length) continue; // the folder itself (./)
    const name = parts.join("/");
    if (kind === "5" || raw.endsWith("/")) continue; // a folder: its files make it
    if (kind === "1" || kind === "2") { skipped.push({ name, why: "a link" }); continue; }
    if (kind !== "0" && kind !== "\0" && kind !== "7") { skipped.push({ name, why: "not a plain file" }); continue; }
    files.push({ name, data });
    if (files.length > limits.files) throw new Refused(413, TAR_WORDS.tooMany(limits.files));
  }
  if (!ended) throw new Refused(400, TAR_WORDS.early);
  return { files, skipped };
}

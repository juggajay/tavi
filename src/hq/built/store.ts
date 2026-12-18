// Things a bot built for him and put in Tavi (put_in_tavi, 18 December 2026): a small web page or tool, kept in Tavi's
// data folder and opened inside his apps (route.ts serves it, with none of Tavi's authority). One thing per bot and
// folder on its computer: putting the same folder in again makes a new copy, switches to it, and lets the old one go.
//
// Which files are kept: plain files of the kinds a page uses (BUILT_KINDS), text ones good UTF-8, each up to 10 MB.
// Hidden files, links and anything else are left out and named back to the bot, so a stray .gitignore never stops a
// send. The page's saved values (what it keeps in localStorage) are kept per thing and survive a new copy.
import { lstatSync } from "node:fs";
import { mkdir, rename, rm, writeFile, readdir } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR, db, newId, nowIso } from "../../store/db.js";
import { Refused } from "../../drawings/bringIn.js";
import { shown, type Skipped, type TarFile } from "./tar.js";

export const BUILT_DIR = path.join(DATA_DIR, "built");
/** One send, as it arrives; files in it; one file; a thing's saved values (bytes of their JSON). */
export const BUILT_LIMITS = { send: 20 * 1024 * 1024, files: 300, fileBytes: 10 * 1024 * 1024, state: 3 * 1024 * 1024, keys: 5000 };
export const BUILT_ID = /^bld_[a-f0-9]{16}$/;

/** The kinds a built thing may hold, by ending: the type it is served as, and whether it must be text. */
export const BUILT_KINDS: Record<string, { type: string; text?: true }> = {
  html: { type: "text/html; charset=utf-8", text: true },
  htm: { type: "text/html; charset=utf-8", text: true },
  css: { type: "text/css; charset=utf-8", text: true },
  js: { type: "text/javascript; charset=utf-8", text: true },
  mjs: { type: "text/javascript; charset=utf-8", text: true },
  json: { type: "application/json; charset=utf-8", text: true },
  txt: { type: "text/plain; charset=utf-8", text: true },
  md: { type: "text/plain; charset=utf-8", text: true },
  csv: { type: "text/csv; charset=utf-8", text: true },
  svg: { type: "image/svg+xml", text: true },
  png: { type: "image/png" },
  jpg: { type: "image/jpeg" },
  jpeg: { type: "image/jpeg" },
  gif: { type: "image/gif" },
  webp: { type: "image/webp" },
  avif: { type: "image/avif" },
  ico: { type: "image/x-icon" },
  woff: { type: "font/woff" },
  woff2: { type: "font/woff2" },
  ttf: { type: "font/ttf" },
  otf: { type: "font/otf" },
  mp3: { type: "audio/mpeg" },
  wav: { type: "audio/wav" },
  ogg: { type: "audio/ogg" },
  m4a: { type: "audio/mp4" },
  mp4: { type: "video/mp4" },
  webm: { type: "video/webm" },
  wasm: { type: "application/wasm" },
};
export const kindOf = (name: string) => BUILT_KINDS[path.posix.extname(name).slice(1).toLowerCase()];
const isHtml = (name: string) => /\.html?$/i.test(name);

// Windows device names, with or without an ending; characters Windows will not take; control characters.
const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const NOT_IN_NAMES = /[\u0000-\u001f\u007f\\<>:"|?*]/;
/** Why one part of a path cannot be kept as it is, or null. */
function partProblem(part: string): string | null {
  if (part.startsWith(".")) return "hidden";
  if (NOT_IN_NAMES.test(part) || DEVICE.test(part) || /[. ]$/.test(part) || part.length > 120) return "a name Tavi cannot keep";
  return null;
}
/** A path inside a built thing, as an address asks for it, split into its parts; null if it is not one Tavi serves. */
export function builtPath(rel: string): string[] | null {
  const parts = rel.split("/");
  if (!rel || parts.some((p) => !p || p === "." || p === ".." || partProblem(p))) return null;
  return parts;
}

const plainText = (data: Buffer) => {
  if (data.includes(0)) return false;
  try { new TextDecoder("utf-8", { fatal: true }).decode(data); return true; } catch { return false; }
};

export type Chosen = { files: TarFile[]; skipped: Skipped[]; entry: string; bytes: number };
export const CHOOSE_WORDS = {
  nothing: "Nothing in it could be kept (see what was left out), so nothing was put in Tavi. A page needs at least its .html file.",
  noPage: (page: string) => `"${page}" was not in what arrived, so nothing was put in Tavi. Check its name and call put_in_tavi again.`,
  noEntry: "There is no index.html at the top of that folder, and not just one page there, so Tavi would not know which page to open. Name the main page index.html, then call put_in_tavi again.",
};
/**
 * The files to keep from what arrived, what is left out and why, and the page it opens at. page: the one page asked
 * for (put_in_tavi with a page rather than a folder).
 */
export function chooseFiles(read: { files: TarFile[]; skipped: Skipped[] }, page: string | null): Chosen {
  const skipped = [...read.skipped], files: TarFile[] = [], seen = new Set<string>();
  let bytes = 0;
  for (const f of read.files) {
    const parts = f.name.split("/");
    const problem = parts.map(partProblem).find(Boolean);
    const kind = kindOf(f.name);
    const why = problem ?? (!kind ? "a kind Tavi does not hold" : f.data.length > BUILT_LIMITS.fileBytes ? "over 10 MB" : kind.text && !plainText(f.data) ? "not plain text inside" : seen.has(f.name.toLowerCase()) ? "the same name as another file but for capitals" : null);
    if (why) { skipped.push({ name: f.name, why }); continue; }
    seen.add(f.name.toLowerCase());
    files.push(f);
    bytes += f.data.length;
  }
  if (page) {
    const one = files.find((f) => f.name === page);
    if (!one) throw new Refused(400, CHOOSE_WORDS.noPage(page));
    return { files: [one], skipped, entry: one.name, bytes: one.data.length };
  }
  if (!files.length) throw new Refused(400, CHOOSE_WORDS.nothing);
  const top = files.filter((f) => !f.name.includes("/") && isHtml(f.name));
  const entry = top.find((f) => f.name === "index.html") ?? top.find((f) => f.name.toLowerCase() === "index.html") ?? (top.length === 1 ? top[0] : null);
  if (!entry) throw new Refused(400, CHOOSE_WORDS.noEntry);
  return { files, skipped, entry: entry.name, bytes };
}

/** What was left out, said in a line: the first few by name, then how many more. */
export function leftOutWords(skipped: Skipped[]): string {
  if (!skipped.length) return "";
  const named = skipped.slice(0, 8).map((s) => `${shown(s.name)} (${s.why})`).join(", ");
  return ` Left out: ${named}${skipped.length > 8 ? `, and ${skipped.length - 8} more` : ""}.`;
}

/* ---------------- what will not work in Tavi (a warning, never a refusal) ---------------- */

type Warning = { file: string; what: string; instead: string };
const CHECKS: { test: RegExp; kinds: RegExp; what: string; instead: string }[] = [
  { test: /(?<![\w$.])(?:window\.)?(?:alert|confirm|prompt)\s*\(/, kinds: /\.(html?|m?js|svg)$/i, what: "alert(), confirm() or prompt()", instead: "those boxes do not open in Tavi; show the message, or ask the question with buttons, on the page itself" },
  { test: /\bindexedDB\b/, kinds: /\.(html?|m?js|svg)$/i, what: "IndexedDB", instead: "it is not kept in Tavi; keep what it saves in localStorage, which Tavi keeps for it" },
  { test: /\bdocument\.cookie\b/, kinds: /\.(html?|m?js|svg)$/i, what: "cookies", instead: "they are not kept in Tavi; use localStorage" },
  { test: /<(?:script|link|img|audio|video|source|iframe|embed|object)\b[^>]*\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i, kinds: /\.(html?|svg)$/i, what: "a script, style, font or picture from another site", instead: "Tavi pages cannot reach other sites; copy the file into the folder and point to it by its own name" },
  { test: /<a\b[^>]*\bhref\s*=\s*["']?(?:https?:)?\/\//i, kinds: /\.(html?|svg)$/i, what: "a link to another site", instead: "links out of Tavi do not open from the page; put the address in words, or leave it out" },
  { test: /(?:@import\s+(?:url\(\s*)?|url\(\s*)["']?(?:https?:)?\/\//i, kinds: /\.(css|html?)$/i, what: "a style or font from another site", instead: "Tavi pages cannot reach other sites; copy the file into the folder and use its own name" },
  { test: /<(?:script|link|img|audio|video|source)\b[^>]*\b(?:src|href)\s*=\s*["']?\/(?!\/)|url\(\s*["']?\/(?!\/)|\bfetch\s*\(\s*["'`]\/(?!\/)/i, kinds: /\.(html?|css|m?js|svg)$/i, what: "a file named from the top of the address (/...)", instead: "in Tavi the page lives in a folder of its own, so name each file from the page, as css/style.css" },
  { test: /(?:\bfetch\s*\(|\.open\s*\(\s*["'`][A-Za-z]+["'`]\s*,|\bWebSocket\s*\(|\bEventSource\s*\(|\bimport\s*\(|\bfrom)\s*["'`](?:https?:|wss?:)?\/\//, kinds: /\.(html?|m?js)$/i, what: "fetching from another site", instead: "Tavi pages have no internet; put the data in a file in the folder and fetch it by its own name" },
];
/** Things in the kept text files that will not work inside Tavi, each with what to do instead. */
export function scanWarnings(files: TarFile[]): Warning[] {
  const out: Warning[] = [];
  for (const f of files) {
    const kind = kindOf(f.name);
    if (!kind?.text) continue;
    const text = f.data.toString("utf8");
    for (const c of CHECKS) if (c.kinds.test(f.name) && c.test.test(text)) out.push({ file: f.name, what: c.what, instead: c.instead });
  }
  return out;
}
export function warningWords(warnings: Warning[]): string {
  if (!warnings.length) return "";
  const lines = warnings.slice(0, 10).map((w) => `${shown(w.file)} uses ${w.what}: ${w.instead}.`);
  return ` Will not work in Tavi: ${lines.join(" ")}${warnings.length > 10 ? ` And ${warnings.length - 10} more like these.` : ""} Fix those and put it in again.`;
}

/* ---------------- keeping it ---------------- */

export type BuiltRow = { id: string; bot: string; source: string; title: string; item: string | null; entry: string; rev: number; files: number; bytes: number; created_at: string; updated_at: string };
export const getBuilt = (id: string) => (BUILT_ID.test(id) ? (db.prepare("SELECT * FROM built WHERE id = ?").get(id) as BuiltRow | undefined) ?? null : null);
export const builtFor = (bot: string, source: string) => (db.prepare("SELECT * FROM built WHERE bot = ? AND source = ?").get(bot, source) as BuiltRow | undefined) ?? null;
const revDir = (id: string, rev: number) => path.join(BUILT_DIR, id, `r${rev}`);

/** Sends of the same thing at once would race for its next copy: one at a time. */
const busy = new Set<string>();
/**
 * Keep the chosen files as the thing's next copy and switch to it: written beside the current copy under a name of its
 * own, switched in the database, and only then is the old copy removed. Returns the row as it now is.
 */
export async function keepBuilt(o: { bot: string; source: string; title: string; chosen: Chosen }): Promise<{ row: BuiltRow; created: boolean }> {
  const key = `${o.bot}\n${o.source}`;
  if (busy.has(key)) throw new Refused(409, "Another copy of this is being put in Tavi just now, so this one was not kept. Wait for that one's answer.");
  busy.add(key);
  try {
    const before = builtFor(o.bot, o.source);
    const id = before?.id ?? newId("bld");
    const rev = (before?.rev ?? 0) + 1;
    const dir = revDir(id, rev), part = `${dir}.part`;
    await rm(part, { recursive: true, force: true });
    await mkdir(part, { recursive: true });
    try {
      for (const f of o.chosen.files) {
        const parts = f.name.split("/");
        const file = path.join(part, ...parts);
        if (!file.startsWith(part + path.sep)) throw new Refused(400, `"${shown(f.name)}" would land outside its folder, so nothing was kept.`);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, f.data, { flag: "wx" });
      }
      await rm(dir, { recursive: true, force: true });
      await rename(part, dir);
    } catch (err) {
      await rm(part, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
    const at = nowIso();
    if (before) db.prepare("UPDATE built SET title = ?, entry = ?, rev = ?, files = ?, bytes = ?, updated_at = ? WHERE id = ?").run(o.title, o.chosen.entry, rev, o.chosen.files.length, o.chosen.bytes, at, id);
    else db.prepare("INSERT INTO built (id, bot, source, title, item, entry, rev, files, bytes, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)").run(id, o.bot, o.source, o.title, o.chosen.entry, rev, o.chosen.files.length, o.chosen.bytes, at, at);
    // every older copy goes once the new one is in use (an open page reloads onto the new one)
    for (const e of await readdir(path.join(BUILT_DIR, id)).catch(() => [] as string[]))
      if (e !== `r${rev}`) await rm(path.join(BUILT_DIR, id, e), { recursive: true, force: true }).catch(() => undefined);
    return { row: getBuilt(id)!, created: !before };
  } finally {
    busy.delete(key);
  }
}
export const setBuiltItem = (id: string, item: string) => db.prepare("UPDATE built SET item = ? WHERE id = ?").run(item, id);

/** The file an address inside a built thing names, in its current copy, with the type it is served as; null if none. */
export function builtFile(id: string, rel: string): { file: string; type: string; html: boolean; row: BuiltRow } | null {
  const row = getBuilt(id);
  if (!row) return null;
  const parts = builtPath(rel || row.entry);
  const kind = parts && kindOf(parts.at(-1)!);
  if (!parts || !kind) return null;
  const base = revDir(id, row.rev);
  const file = path.join(base, ...parts);
  if (!file.startsWith(base + path.sep)) return null;
  try {
    const st = lstatSync(file);
    if (!st.isFile()) return null;
  } catch { return null; }
  return { file, type: kind.type, html: isHtml(file), row };
}

/* ---------------- its saved values ---------------- */

export function builtState(id: string): Record<string, string> {
  const r = db.prepare("SELECT json FROM built_state WHERE built = ?").get(id) as { json: string } | undefined;
  if (!r) return {};
  try {
    const v = JSON.parse(r.json) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => typeof x === "string")) as Record<string, string> : {};
  } catch { return {}; }
}
/** Its saved values, or why not: strings only, a few thousand at most, up to 3 MB in all. Last one sent wins. */
export function saveBuiltState(id: string, items: unknown): string | null {
  if (!getBuilt(id)) return "There is no such thing in Tavi.";
  if (!items || typeof items !== "object" || Array.isArray(items)) return "The saved values must be names and words.";
  const entries = Object.entries(items as Record<string, unknown>);
  if (entries.length > BUILT_LIMITS.keys) return "That is more saved values than Tavi keeps for one thing.";
  if (entries.some(([, v]) => typeof v !== "string")) return "The saved values must be names and words.";
  const json = JSON.stringify(Object.fromEntries(entries));
  const bytes = Buffer.byteLength(json);
  if (bytes > BUILT_LIMITS.state) return "That is more than Tavi keeps for one thing.";
  db.prepare("INSERT INTO built_state (built, json, bytes, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(built) DO UPDATE SET json = excluded.json, bytes = excluded.bytes, updated_at = excluded.updated_at").run(id, json, bytes, nowIso());
  return null;
}

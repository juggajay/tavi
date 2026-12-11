// Bringing a drawing in: a PDF a bot downloaded on a site, for the owner to open from his drawings (on his phone, on
// site). A bot's file never goes straight into the library. It is held here, outside the library, until the owner taps
// Approve on a card that says exactly what will be added and where. Nothing he has not approved is written there.
//
//   data/drawings-held/held_<id>.part   while it arrives: counted, and stopped at the limit
//   data/drawings-held/held_<id>.pdf    checked, and waiting for the owner; removed when he says no, after 30 minutes
//                                       without an answer, and whenever the server starts
//
// Nothing a bot sends decides where a file is kept: the held name is made here, and the library name and the set's
// folder are plain names cleaned here, one level inside the drawings folder, and checked again on the disk when written.
// A file already in the set under the same name is never replaced: the new copy goes in a dated folder beside it, and
// the library's own revision rules show the older sheets as superseded where the new copy is a newer revision.
import { createHash, randomBytes } from "node:crypto";
import { constants, createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync } from "node:fs";
import { copyFile, rm } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { DATA_DIR, db } from "../store/db.js";
import { audit } from "../store/log.js";
import { onBrokerEvent, registerOperation, requestOperationApproval, type ApprovalView } from "../broker/broker.js";
import { formatLocal, localDay } from "../time.js";
import { insideReference } from "../reference/dir.js";
import { DRAWINGS_DIR, listProjects, processQueue, scanForNew } from "./library.js";
import { pdfCheck } from "./engine.js";

export const HOLD_DIR = path.join(DATA_DIR, "drawings-held");
/** The largest file taken (a big drawing set is well under this). */
export const BRING_IN_LIMIT = 150 * 1024 * 1024;
/** How long a held file waits for the owner's answer. */
export const OWNER_WAIT = 30 * 60_000;
/** Files one bot may have waiting at once: addresses not yet used, and files waiting for the owner. */
export const PER_BOT = 3;
/** How long the owner's tap waits for the library to read the new file before answering (it says so if it is slower). */
export const bringInTimes = { readWait: 45_000 };
const OPERATION = "drawing.bring_in";
const HELD = /^held_[a-f0-9]{24}$/;

/** A plain refusal for the bot, with the web status it goes back with. */
export class Refused extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/* ---------------- names ---------------- */

// Control characters, and invisible marks that can make words read differently from what they are (a name that seems
// to end in .pdf but does not).
const INVISIBLE = [[0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0xfeff, 0xfeff]].map(([a, b]) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`).join("");
const CONTROL = new RegExp(`[\\x00-\\x1f\\x7f-\\x9f${INVISIBLE}]`, "g");
// The characters Windows will not take in a file or folder name.
const NOT_IN_NAMES = /[<>:"/\\|?*]/g;
// Windows device names, with or without anything after a dot: "CON.pdf" is the console, not a file.
const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\xb9\xb2\xb3]|lpt[0-9\xb9\xb2\xb3])$/i;

/** One line of plain words: control and invisible characters out, spaces evened, cut to max. */
export function oneLine(text: string, max: number): string {
  let s = text.normalize("NFC").replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  if (s.length > max) s = s.slice(0, max).trim();
  return s.replace(/[\ud800-\udbff]$/, "");
}

/** A plain name for one folder or file here: odd characters out, no dots or spaces at either end, no device name. */
function plainName(text: string, max: number): string {
  let s = oneLine(text.replace(NOT_IN_NAMES, " "), max).replace(/^[\s.]+|[\s.]+$/g, "");
  if (s && DEVICE.test(s.split(".")[0].trim())) s = `Drawing ${s}`;
  return s;
}

/** The name a brought-in file gets in the library: only the last part of whatever path was given, cleaned, as .pdf. */
export function cleanFileName(text: string): string {
  const last = text.replace(/\\/g, "/").split("/").filter((p) => p.trim()).at(-1) ?? "";
  const base = plainName(last.replace(/(\.pdf)+[\s.]*$/i, ""), 100);
  return `${base || "Drawing"}.pdf`;
}

/** Folders in the drawings folder that the app keeps for itself, never a set a bot can add to. */
const KEPT = new Set(["models", "photos", "sketches", "the brain"]);

export type SetChoice = { name: string; folder: string; isNew: boolean };

/** The set a drawing goes into: an existing set by its name (any capitals), or a new one with a plain name. */
export function findSet(text: string): SetChoice {
  const wanted = plainName(text.replace(/[\\/]+/g, " "), 60);
  if (!wanted) throw new Refused(400, "Give the drawing set a name: the job's name, or a set from list_drawing_sets.");
  const lower = wanted.toLowerCase();
  const sets = listProjects().map((p) => p.project);
  // Loose files and the inbox are one set, "Unsorted".
  if (lower === "unsorted" || lower === "inbox") return { name: "Unsorted", folder: "inbox", isNew: !sets.includes("Unsorted") };
  if (KEPT.has(lower) || wanted.startsWith(".")) throw new Refused(400, `"${wanted}" is a folder Tavi keeps for itself. Use the job's name for the set.`);
  const known = sets.find((p) => p.toLowerCase() === lower);
  let onDisk: string | undefined;
  try { onDisk = readdirSync(DRAWINGS_DIR).find((n) => n.toLowerCase() === lower); } catch { /* no drawings folder yet */ }
  const name = known ?? onDisk ?? wanted;
  return { name, folder: name, isNew: !known };
}

/* ---------------- where it came from ---------------- */

export type Source = { site: string; host: string; page: string; sheet?: string; title?: string; revision?: string };

/** The page and site the bot names, kept only as information for the owner. Never the query part (it can hold a key). */
export function sourceOf(a: { page: string; site: string; sheet?: string; title?: string; revision?: string }): Source {
  let u: URL;
  try { u = new URL(a.page.trim()); } catch { throw new Refused(400, "Give the page's full web address, starting with https://."); }
  if (!/^https?:$/.test(u.protocol) || !u.hostname || u.username || u.password) throw new Refused(400, "Give the page's full web address, starting with https://.");
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const extra = (v: string | undefined, max: number) => (v === undefined ? undefined : oneLine(v, max) || undefined);
  return {
    site: oneLine(a.site, 80) || host, host, page: oneLine(u.origin + u.pathname, 300),
    ...(extra(a.sheet, 40) ? { sheet: extra(a.sheet, 40) } : {}),
    ...(extra(a.title, 160) ? { title: extra(a.title, 160) } : {}),
    ...(extra(a.revision, 20) ? { revision: extra(a.revision, 20) } : {}),
  };
}

/* ---------------- receiving and checking ---------------- */

export type Received = { id: string; part: string; size: number; sha256: string; head: Buffer };

const partOf = (id: string) => path.join(HOLD_DIR, `${id}.part`);
const heldFile = (id: string) => (HELD.test(id) ? path.join(HOLD_DIR, `${id}.pdf`) : null);
export const TOO_BIG = "That file is over 150 MB, so it was not taken.";

/**
 * Write what arrives into the holding folder under a name made here, counting as it goes and stopping at the limit.
 * On any failure the part written so far is removed before this answers.
 */
export function receive(body: Readable, limit = BRING_IN_LIMIT): Promise<Received> {
  mkdirSync(HOLD_DIR, { recursive: true });
  const id = `held_${randomBytes(12).toString("hex")}`;
  const part = partOf(id);
  const out = createWriteStream(part, { flags: "wx", mode: 0o600 });
  const closed = new Promise<void>((resolve) => out.once("close", () => resolve()));
  const hash = createHash("sha256");
  let size = 0, head = Buffer.alloc(0), over = false, ended = false;
  return new Promise<Received>((resolve, reject) => {
    const fail = (err: Error) => {
      if (over) return;
      over = true;
      body.off("data", onData);
      // The rest of the body is read and thrown away, so the refusal can still reach the sender.
      body.resume();
      out.destroy();
      void closed.then(() => rm(part, { force: true })).catch(() => undefined).then(() => reject(err));
    };
    const onData = (chunk: Buffer) => {
      if (over) return;
      size += chunk.length;
      if (size > limit) return fail(new Refused(413, TOO_BIG));
      if (head.length < 16) head = Buffer.concat([head, chunk]).subarray(0, 16);
      hash.update(chunk);
      if (!out.write(chunk)) { body.pause(); out.once("drain", () => { if (!over) body.resume(); }); }
    };
    body.on("data", onData);
    body.once("end", () => {
      ended = true;
      if (over) return;
      out.end(() => {
        if (over) return;
        over = true;
        void closed.then(() => resolve({ id, part, size, sha256: hash.digest("hex"), head }));
      });
    });
    body.once("error", () => fail(new Refused(400, "The file did not arrive whole, so nothing was kept.")));
    body.once("close", () => { if (!ended) fail(new Refused(400, "The file did not arrive whole, so nothing was kept.")); });
    out.once("error", () => fail(new Error("The held copy could not be written.")));
  });
}

/**
 * Is what arrived a whole PDF the library can read, and not one it already has? The first bytes must say PDF, and the
 * project's own PDF reader must open it (structure only). stillWanted: asked before the reader and again last, so a
 * request that ended meanwhile keeps nothing. On success it becomes held_<id>.pdf (the caller asks the owner straight
 * after, with no wait between); otherwise it is removed.
 */
export async function checkHeld(r: Received, stillWanted?: () => boolean): Promise<{ pages: number }> {
  try {
    if (!r.size) throw new Refused(400, "Nothing arrived: the file was empty. Check the path and send it again with a new address.");
    if (!/^%PDF-[12]\.\d/.test(r.head.toString("latin1"))) throw new Refused(415, "That is not a PDF, so it was not taken. Only PDF drawings can be brought in.");
    const already = db.prepare("SELECT project, name FROM drawing_files WHERE hash = ?").get(r.sha256) as { project: string; name: string } | undefined;
    if (already) throw new Refused(409, `This exact file is already in the drawings for "${already.project}" as "${already.name}". Nothing new was taken; show that one.`);
    const ended = new Refused(409, "The request that asked for it ended while it was arriving, so nothing was kept.");
    if (stillWanted && !stillWanted()) throw ended;
    const c = await pdfCheck(r.part);
    if ("error" in c) {
      throw new Refused(415, c.error === "locked" ? "That PDF is locked with a password, so it cannot be read and was not taken."
        : c.error === "empty" ? "That PDF has no pages, so it was not taken."
        : "That file starts like a PDF but does not open as one, so it was not taken.");
    }
    if (stillWanted && !stillWanted()) throw ended;
    renameSync(r.part, heldFile(r.id)!);
    return c;
  } catch (err) {
    await rm(r.part, { force: true }).catch(() => undefined);
    throw err;
  }
}

/* ---------------- held files ---------------- */

type Held = { id: string; bot: string; approval: string | null; timer: NodeJS.Timeout };
const held = new Map<string, Held>();
const later = new Set<NodeJS.Timeout>();
/** Files from this bot waiting for the owner. */
export const heldFor = (bot: string) => [...held.values()].filter((h) => h.bot === bot).length;

async function drop(id: string, why: string) {
  const h = held.get(id);
  if (h) { clearTimeout(h.timer); held.delete(id); }
  const file = heldFile(id);
  if (file) await rm(file, { force: true }).catch(() => undefined);
  if (h) audit("system", "drawings.held_removed", h.approval, { why });
}

/** At start: every held file from before goes (each is waiting on an approval nobody can now act on). */
function clearHeld() {
  for (const h of held.values()) clearTimeout(h.timer);
  held.clear();
  let names: string[] = [];
  try { names = readdirSync(HOLD_DIR); } catch { return; }
  for (const name of names) {
    if (!/^held_[a-f0-9]{24}\.(pdf|part)$/.test(name)) continue;
    const file = path.join(HOLD_DIR, name);
    try { if (lstatSync(file).isFile()) void rm(file, { force: true }).catch(() => undefined); } catch { /* already gone */ }
  }
}

export type BringInHost = { post(bot: string, text: string): void; level(): string };
let host: BringInHost | undefined;
/** A short line for him in the bot's conversation (what was copied where): send_drawing_to_computer, send_file_to_owner. */
export function noteForOwner(bot: string, text: string) { try { host?.post(bot, text); } catch { /* the record is in the log too */ } }

/** Server start: clear what was held before, and remove a held file when the owner says no or does not answer. */
export function installBringIn(next: BringInHost): () => void {
  host = next;
  clearHeld();
  const off = onBrokerEvent((event) => {
    if (event.type === "approval") return;
    const id = event.type === "expired" ? event.approvalId : event.outcome.approvalId;
    const status = event.type === "expired" ? "expired" : event.outcome.status;
    if (status !== "rejected" && status !== "expired") return;
    for (const h of [...held.values()]) if (h.approval === id) void drop(h.id, status === "expired" ? "no answer in time" : "the owner said no");
  });
  return () => {
    off();
    if (host === next) host = undefined;
    for (const h of held.values()) clearTimeout(h.timer);
    for (const t of later) clearInterval(t);
    later.clear();
  };
}

const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`);
const pageWords = (n: number) => `${n} ${n === 1 ? "page" : "pages"}`;
const sameName = (set: SetChoice, name: string) =>
  existsSync(path.join(DRAWINGS_DIR, set.folder, name)) ||
  !!db.prepare("SELECT 1 FROM drawing_files WHERE project = ? AND lower(name) = lower(?)").get(set.name, name);

type Grant = {
  held: string; sha256: string; size: number; pages: number; name: string; set: string; folder: string; new_set: boolean; same_name: boolean;
  bot: string; bot_name: string; site: string; host: string; page: string; sheet?: string; title?: string; revision?: string; from_job?: string; taken: string;
};

/** Put a checked, held file in front of the owner. The approval waits 30 minutes; the file goes if he says no. */
export function askOwner(r: Received & { pages: number }, o: { name: string; set: SetChoice; source: Source; bot: { id: string; name: string }; jobId: string | null; fromJob?: string; own?: boolean }): ApprovalView {
  const grant: Grant = {
    held: r.id, sha256: r.sha256, size: r.size, pages: r.pages, name: o.name, set: o.set.name, folder: o.set.folder, new_set: o.set.isNew,
    same_name: sameName(o.set, o.name), bot: o.bot.id, bot_name: o.bot.name, ...o.source, ...(o.fromJob ? { from_job: o.fromJob } : {}),
    taken: new Date().toISOString(),
  };
  const entry: Held = { id: r.id, bot: o.bot.id, approval: null, timer: setTimeout(() => void drop(r.id, "no answer in time"), OWNER_WAIT + 60_000) };
  entry.timer.unref();
  held.set(r.id, entry);
  try {
    // own: his own request (the caller checked), so his yes for the whole task may cover it (broker.ts TaskWide)
    const view = requestOperationApproval(OPERATION, grant, { jobId: o.jobId ?? undefined, waitMs: OWNER_WAIT, own: o.own });
    entry.approval = view.id;
    audit("system", "drawings.held", view.id, { bot: o.bot.id, set: o.set.name, size: r.size, pages: r.pages, host: o.source.host, sha256: r.sha256.slice(0, 16) });
    return view;
  } catch (err) {
    void drop(r.id, "the approval could not be made");
    throw err;
  }
}

function view(g: Grant) {
  const said = [g.sheet && `sheet ${g.sheet}`, g.title, g.revision && `revision ${g.revision}`].filter(Boolean).join(", ");
  return {
    subject: `Add "${g.name}" (${size(g.size)}, ${pageWords(g.pages)}) to the drawings for "${g.set}", brought in by ${g.bot_name} from ${g.site} (${g.host}).`,
    rows: [
      ...(g.new_set ? [{ label: "Drawing set", value: `"${g.set}" is a new set.` }] : []),
      ...(g.same_name ? [{ label: "Already there", value: `A file called "${g.name}" is already in this set. It is kept, not deleted, and its sheets show as superseded where this copy is a newer revision.` }] : []),
      ...(said ? [{ label: "The site says", value: said }] : []),
      { label: "Page", value: g.page },
      { label: "Copy", value: `As the site had it on ${formatLocal(g.taken, { day: "numeric", month: "long", year: "numeric" })}.` },
    ],
  };
}

/* ---------------- on the owner's tap ---------------- */

const within = (child: string, parent: string) => {
  const c = path.resolve(child).toLowerCase(), p = path.resolve(parent).toLowerCase();
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
};

/** A plain folder (never a link) whose real place is inside the drawings folder, made if missing. */
function plainFolder(dir: string, root: string) {
  if (!existsSync(dir)) mkdirSync(dir);
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink() || !within(realpathSync(dir), root) || insideReference(dir)) throw new Error("That set's folder is not a plain folder inside the drawings folder.");
}

/** Where the file goes: the set's folder under its clean name, or a dated folder beside a file of the same name. */
function placeFor(g: Grant): { file: string; beside: string | null } {
  mkdirSync(DRAWINGS_DIR, { recursive: true });
  const root = realpathSync(DRAWINGS_DIR);
  const setDir = path.join(DRAWINGS_DIR, g.folder);
  if (path.dirname(path.resolve(setDir)) !== path.resolve(DRAWINGS_DIR) || g.name !== cleanFileName(g.name)) throw new Error("That is not a plain place in the drawings.");
  plainFolder(setDir, root);
  const top = path.join(setDir, g.name);
  if (!existsSync(top) && !sameName({ name: g.set, folder: g.folder, isNew: false }, g.name)) return { file: top, beside: null };
  for (let i = 1; i <= 50; i++) {
    const folder = `Brought in ${localDay()}${i > 1 ? ` ${i}` : ""}`;
    const file = path.join(setDir, folder, g.name);
    if (existsSync(file)) continue;
    plainFolder(path.dirname(file), root);
    return { file, beside: folder };
  }
  throw new Error("There is no free place for it in that set.");
}

const readStatus = (hash: string) => (db.prepare("SELECT status FROM drawing_files WHERE hash = ?").get(hash) as { status: string } | undefined)?.status;
async function readOrWait(hash: string, ms: number) {
  const end = Date.now() + ms;
  for (;;) {
    const s = readStatus(hash);
    if (s === "ready" || s === "failed") return s;
    if (Date.now() >= end) return "reading";
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function sheetWords(hash: string) {
  const sheets = db.prepare("SELECT id, page, sheet_no, revision FROM sheets WHERE file_hash = ? ORDER BY page").all(hash) as { id: string; page: number; sheet_no: string | null; revision: string | null }[];
  const named = sheets.slice(0, 8).map((s) => (s.sheet_no ? `${s.sheet_no} Rev ${s.revision ?? "?"}` : `page ${s.page + 1} (sheet_id ${s.id})`));
  return named.join(", ") + (sheets.length > 8 ? ` and ${sheets.length - 8} more` : "");
}

/** The approval was shown in the bot's conversation while its request was running; if not, the result goes there too. */
const shownInConversation = (bot: string, approval: string) =>
  !!db.prepare("SELECT 1 FROM bot_rows WHERE bot = ? AND kind = 'card' AND json_extract(body_json, '$.ref') = ?").get(bot, approval);

async function addToLibrary(g: Grant, approvalId: string) {
  const file = heldFile(g.held);
  const failed = (message: string) => ({ status: "failed" as const, message });
  if (!file || !existsSync(file) || !held.has(g.held)) {
    await drop(g.held, "gone before the tap");
    return failed("The copy that was waiting is gone (Tavi restarted, or it ran out of time), so nothing was added. Ask for it to be brought in again.");
  }
  if (host && host.level() !== "open") {
    await drop(g.held, "the safety switch was on");
    return failed("The safety switch is on, so nothing was added. The copy that was waiting has been removed.");
  }
  const hash = await new Promise<string>((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(file).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
  }).catch(() => "");
  if (hash !== g.sha256) {
    await drop(g.held, "changed after it was shown");
    return failed("The waiting copy changed after you saw it, so nothing was added.");
  }
  const already = db.prepare("SELECT project, name FROM drawing_files WHERE hash = ?").get(g.sha256) as { project: string; name: string } | undefined;
  if (already) {
    await drop(g.held, "already in the library");
    return { status: "verified" as const, message: `This exact file is already in the drawings for "${already.project}" as "${already.name}". Nothing new was added; show that one.` };
  }
  let place: { file: string; beside: string | null } | undefined;
  try {
    place = placeFor(g);
    // Never over another file: this fails if anything is already at that name.
    await copyFile(file, place.file, constants.COPYFILE_EXCL);
  } catch (err) {
    // Only a copy this made is removed (with "fail if it exists", anything already there was never touched).
    if (place && (err as NodeJS.ErrnoException).code !== "EEXIST") await rm(place.file, { force: true }).catch(() => undefined);
    await drop(g.held, "could not be placed");
    return failed(`It could not be put in the drawings for "${g.set}", so nothing was added.`);
  }
  await drop(g.held, "added to the library");
  const where = path.relative(DRAWINGS_DIR, place.file);
  audit("system", "drawings.brought_in", approvalId, { bot: g.bot, set: g.set, file: where, size: g.size, host: g.host, sha256: g.sha256.slice(0, 16) });
  // Read it now rather than at the next minute's look round the folder.
  await scanForNew().catch(() => 0);
  void processQueue().catch(() => undefined);
  const status = await readOrWait(g.sha256, bringInTimes.readWait);
  const at = `"${g.name}" to the drawings for "${g.set}"${place.beside ? ` (in its "${place.beside}" folder, beside the older copy)` : ""}`;
  const message = status === "ready"
    ? `Added ${at}. It is read and ready: ${sheetWords(g.sha256) || "its pages are listed"}. Show it with show_drawing, project "${g.set}".`
    : status === "failed"
      ? `Added ${at}, but it could not be read, so its sheets cannot be shown yet. It is kept there.`
      : `Added ${at}. It is still being read; list_sheets for project "${g.set}" shows its sheets in a minute or two.`;
  if (!shownInConversation(g.bot, approvalId)) host?.post(g.bot, message);
  if (status === "reading") {
    const end = Date.now() + 20 * 60_000;
    const timer = setInterval(() => {
      const s = readStatus(g.sha256);
      if (s !== "ready" && s !== "failed" && Date.now() < end) return;
      clearInterval(timer); later.delete(timer);
      if (s === "ready") host?.post(g.bot, `"${g.name}" is read and ready to show in the drawings for "${g.set}": ${sheetWords(g.sha256)}.`);
      else if (s === "failed") host?.post(g.bot, `"${g.name}" is in the drawings for "${g.set}", but it could not be read.`);
    }, 3000);
    timer.unref();
    later.add(timer);
  }
  return { status: "verified" as const, message, ref: where };
}

registerOperation(OPERATION, {
  account: "Drawings",
  // a yes for the whole task may cover the other drawings brought in in it (broker.ts TaskWide): each is added, never
  // replacing a file already there
  task: { kind: "drawings brought in" },
  view: (grant) => view(grant as unknown as Grant),
  run: (grant, approvalId) => addToLibrary(grant as unknown as Grant, approvalId),
  declined: "Nothing was added. The copy that was waiting has been removed.",
});

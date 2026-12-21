// A shared workspace on disk (src/spaces, 21 December 2026). One folder per workspace, kept in step between the
// people's PCs by the sync program. Everything outside .tavi/ is the people's own files. Inside .tavi/:
//   members/<version>.json        who is in it, signed by the person who made it; each version written once
//   msg/<sender>/<n>-<id>.json    one message, written once by its sender, signed by them
//   got/<reader>/<id>.json        a signed receipt: the message reached the reader's Tavi
//   got/<reader>/<id>.told.json   a signed receipt: the reader's apps were sent the notice
//   left/<person>.json            a signed note: this person left
// Every file is written whole under a temporary name and then renamed, and nobody ever rewrites another person's file.
// A reader takes a file only when its name has the expected form and what is in it checks; anything else (a file still
// arriving, a copy the sync program made after two PCs changed the same file, "*.sync-conflict-*", or something
// forged) is passed over. Nothing here opens Tavi's data.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { cleanFirstName, cleanSpaceName, DEVICE_ID, MAX_WORDS, MESSAGE_ID, PERSON_ID, SPACE_ID } from "./names.js";
import { personIdOf, signDoc, verifyDoc, type Identity } from "./sign.js";

export const TAVI_DIR = ".tavi";
/** The sync program's own list of what it leaves alone in this folder on this PC (it is never sent to anyone). */
export const IGNORES = [
  "// Tavi: its own half-written files, and Windows' own small files",
  "*.tavi-tmp",
  "(?d)Thumbs.db",
  "(?d)desktop.ini",
  "(?d)~$*",
].join("\n") + "\n";

export type Member = { id: string; name: string; names: string[]; device: string; key: string; added_at: string; removed_at?: string; last_n?: number };
export type Members = { kind: "members"; v: 1; workspace: string; name: string; version: number; made_at: string; creator: string; closed?: boolean; people: Member[]; sig: string };
export type Message = { kind: "message"; v: 1; workspace: string; id: string; from: string; n: number; words: string; made_at: string; reply_to: string | null; urgent: boolean; to: string[]; sig: string };
export type Receipt = { kind: "got" | "told"; v: 1; workspace: string; message: string; reader: string; at: string; sig: string };
export type Left = { kind: "left"; v: 1; workspace: string; person: string; at: string; sig: string };

/** Writes a file whole: a temporary name the sync program leaves alone, then a rename. */
export function writeWhole(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomBytes(4).toString("hex")}.tavi-tmp`;
  writeFileSync(temp, text, "utf8");
  try { renameSync(temp, file); } catch (error) { try { unlinkSync(temp); } catch { /* gone */ } throw error; }
}
const readJson = (file: string): unknown => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return undefined; } };
const names = (dir: string) => { try { return readdirSync(dir); } catch { return []; } };

/** Makes the folder ready: the folder itself, .tavi/, and the sync program's ignore list. */
export function prepareFolder(root: string) {
  mkdirSync(path.join(root, TAVI_DIR), { recursive: true });
  const ignores = path.join(root, ".stignore");
  if (!existsSync(ignores) || readFileSync(ignores, "utf8") !== IGNORES) writeWhole(ignores, IGNORES);
}

/* ---------------- who is in it ---------------- */

const member = (p: unknown): Member | null => {
  const m = p as Partial<Member> | null;
  if (!m || typeof m.id !== "string" || !PERSON_ID.test(m.id) || typeof m.key !== "string" || personIdOf(m.key) !== m.id) return null;
  if (typeof m.device !== "string" || !DEVICE_ID.test(m.device) || !cleanFirstName(m.name) || cleanFirstName(m.name) !== m.name) return null;
  if (!Array.isArray(m.names) || m.names.length > 6 || m.names.some((n) => cleanFirstName(n) !== n)) return null;
  if (typeof m.added_at !== "string" || (m.removed_at !== undefined && typeof m.removed_at !== "string") || (m.last_n !== undefined && !Number.isSafeInteger(m.last_n))) return null;
  return m as Member;
};
/** Whether a members record is good: signed by the pinned key, for this workspace, well formed. */
export function membersGood(doc: unknown, workspace: string, pinnedKey: string): doc is Members {
  const d = doc as Partial<Members> | null;
  if (!d || d.kind !== "members" || d.v !== 1 || d.workspace !== workspace || !Number.isSafeInteger(d.version) || (d.version ?? 0) < 1) return false;
  if (d.creator !== personIdOf(pinnedKey) || !cleanSpaceName(d.name) || !Array.isArray(d.people) || d.people.length > 40) return false;
  if (!d.people.every((p) => member(p)) || new Set(d.people.map((p) => p.id)).size !== d.people.length) return false;
  if (!d.people.some((p) => p.id === d.creator && p.key === pinnedKey)) return false;
  return verifyDoc("members", d, pinnedKey);
}
export const signMembers = (doc: Omit<Members, "sig" | "kind" | "v">, creator: Identity): Members => signDoc("members", { kind: "members" as const, v: 1 as const, ...doc }, creator);
/** Puts a signed members record in the folder (each version is its own file, written once). */
export function saveMembersFile(root: string, doc: Members) {
  writeWhole(path.join(root, TAVI_DIR, "members", `${doc.version}.json`), JSON.stringify(doc, null, 1));
}
/** The newest good members record in the folder above a version, and how many newer files did not check. */
export function newestMembers(root: string, workspace: string, pinnedKey: string, above: number): { doc: Members | null; bad: number } {
  let best: Members | null = null, bad = 0;
  for (const name of names(path.join(root, TAVI_DIR, "members"))) {
    const m = /^(\d{1,6})\.json$/.exec(name);
    if (!m || Number(m[1]) <= above || (best && Number(m[1]) <= best.version)) continue;
    const doc = readJson(path.join(root, TAVI_DIR, "members", name));
    if (doc === undefined) continue; // still arriving: looked at again next time
    if (membersGood(doc, workspace, pinnedKey) && doc.version === Number(m[1])) best = doc;
    else bad++;
  }
  return { doc: best, bad };
}
export const membersFileThere = (root: string, version: number) => existsSync(path.join(root, TAVI_DIR, "members", `${version}.json`));
/** People still in it (not removed). */
export const current = (doc: Members | null) => (doc?.people ?? []).filter((p) => !p.removed_at);

/* ---------------- messages ---------------- */

export const messageFile = (root: string, m: Pick<Message, "from" | "n" | "id">) => path.join(root, TAVI_DIR, "msg", m.from, `${m.n}-${m.id}.json`);
export function writeMessage(root: string, m: Omit<Message, "sig" | "kind" | "v">, me: Identity): Message {
  const signed = signDoc("message", { kind: "message" as const, v: 1 as const, ...m }, me);
  writeWhole(messageFile(root, m), JSON.stringify(signed, null, 1));
  return signed;
}
/** Why a message file is not taken, or null when it checks (against the current members record). */
export function messageProblem(doc: unknown, file: { sender: string; n: number; id: string }, workspace: string, members: Members | null): string | null {
  const m = doc as Partial<Message> | null;
  if (!m || m.kind !== "message" || m.v !== 1) return "not a message";
  if (m.workspace !== workspace) return "another workspace";
  if (m.from !== file.sender) return "in another person's folder";
  if (m.n !== file.n || m.id !== file.id || typeof m.id !== "string" || !MESSAGE_ID.test(m.id)) return "its name does not match it";
  if (typeof m.words !== "string" || !m.words.length || m.words.length > MAX_WORDS || typeof m.made_at !== "string" || typeof m.urgent !== "boolean") return "not a message";
  if (m.reply_to !== null && (typeof m.reply_to !== "string" || !MESSAGE_ID.test(m.reply_to))) return "not a message";
  if (!Array.isArray(m.to) || !m.to.length || m.to.length > 20 || !m.to.every((t) => typeof t === "string" && PERSON_ID.test(t))) return "not a message";
  const sender = members?.people.find((p) => p.id === m.from);
  if (!sender) return "not from anyone in it";
  if (sender.removed_at && m.n > (sender.last_n ?? 0)) return "from someone after they were removed";
  if (!verifyDoc("message", m, sender.key)) return "its signature does not check";
  return null;
}
/** Every message file's place in the folder: sender, running number, id. Other names are passed over. */
export function messageFiles(root: string): { sender: string; n: number; id: string; file: string }[] {
  const out: { sender: string; n: number; id: string; file: string }[] = [];
  for (const sender of names(path.join(root, TAVI_DIR, "msg"))) {
    if (!PERSON_ID.test(sender)) continue;
    for (const name of names(path.join(root, TAVI_DIR, "msg", sender))) {
      const m = /^(\d{1,9})-(msg_[a-f0-9]{16})\.json$/.exec(name);
      if (m) out.push({ sender, n: Number(m[1]), id: m[2], file: path.join(root, TAVI_DIR, "msg", sender, name) });
    }
  }
  return out.sort((a, b) => a.sender.localeCompare(b.sender) || a.n - b.n || a.id.localeCompare(b.id));
}
export const readMessage = (file: string) => readJson(file);
export const fileStamp = (file: string) => { try { const s = statSync(file); return `${s.size}:${Math.round(s.mtimeMs)}`; } catch { return null; } };

/* ---------------- receipts and leaving ---------------- */

const receiptFile = (root: string, reader: string, message: string, kind: "got" | "told") => path.join(root, TAVI_DIR, "got", reader, kind === "got" ? `${message}.json` : `${message}.told.json`);
/** Writes his receipt for a message, once. True when it was written now. */
export function writeReceipt(root: string, workspace: string, message: string, kind: "got" | "told", me: Identity, at = new Date().toISOString()): boolean {
  const file = receiptFile(root, me.id, message, kind);
  if (existsSync(file)) return false;
  writeWhole(file, JSON.stringify(signDoc(kind, { kind, v: 1 as const, workspace, message, reader: me.id, at }, me), null, 1));
  return true;
}
export const hasReceipt = (root: string, reader: string, message: string, kind: "got" | "told") => existsSync(receiptFile(root, reader, message, kind));
/** When a reader's receipt says it happened, if their receipt is there and checks. */
export function receiptAt(root: string, workspace: string, message: string, kind: "got" | "told", reader: Member): string | null {
  const d = readJson(receiptFile(root, reader.id, message, kind)) as Partial<Receipt> | undefined;
  if (!d || d.kind !== kind || d.workspace !== workspace || d.message !== message || d.reader !== reader.id || typeof d.at !== "string") return null;
  return verifyDoc(kind, d, reader.key) ? d.at : null;
}
export function writeLeft(root: string, workspace: string, me: Identity) {
  writeWhole(path.join(root, TAVI_DIR, "left", `${me.id}.json`), JSON.stringify(signDoc("left", { kind: "left" as const, v: 1 as const, workspace, person: me.id, at: new Date().toISOString() }, me), null, 1));
}
/** The people whose signed note says they left, among those still in it. */
export function leftNotes(root: string, workspace: string, members: Members): Member[] {
  const out: Member[] = [];
  for (const name of names(path.join(root, TAVI_DIR, "left"))) {
    const m = /^([a-f0-9]{20})\.json$/.exec(name);
    const who = m && current(members).find((p) => p.id === m[1]);
    if (!who) continue;
    const d = readJson(path.join(root, TAVI_DIR, "left", name)) as Partial<Left> | undefined;
    if (d?.kind === "left" && d.workspace === workspace && d.person === who.id && verifyDoc("left", d, who.key)) out.push(who);
  }
  return out;
}
export const isSpaceId = (id: unknown): id is string => typeof id === "string" && SPACE_ID.test(id);

// "A file arrived" (src/spaces, 21 December 2026, second batch): when someone else's PC adds, changes or removes a file
// in one of his workspace folders, his Tavi tells him which workspace, which files and whose PC, as one line in the
// lead's conversation and a notice. Read from the sync program's own change feed (GET /rest/events/disk, which starts
// with the program, so nothing before Tavi's first look is lost): RemoteChangeDetected comes once the file is in place,
// with the short id of the PC that changed it.
//
// Never missed silently, never said twice: the feed's place (its run and event id) is kept in Tavi's database in the same
// step as what it brought. Several files from one person in a short while are one notice. His own changes are never
// said to him; nothing under .tavi/, no temporary or sync-program files. A conflict copy is said plainly, once.
//
// When the feed cannot account for a stretch (a new run of the program, which every restart of Tavi is, or a jump in its
// ids), each workspace's files are compared, once its folder's first look in the new run is done, with a list of them
// kept in step with the feed. Whatever the feed's own events since then explain (his edits made while Tavi was off come
// as the new run's local changes) is nothing to say. Only a difference nothing explains gives one general line, which
// names no file and no person.
import { lstatSync, readdirSync } from "node:fs";
import path from "node:path";
import { db, nowIso } from "../store/db.js";
import { audit } from "../store/log.js";
import { queueNotification } from "../proactive/notify.js";
import type { Bot, Row, RowBody } from "../hq/contract.js";
import type { DiskEvent, SyncManager } from "./sync/manager.js";
import type { SpaceRecord, Spaces } from "./core/spaces.js";
import { ensureRecord, hasRecord, record, setLine } from "./record.js";

export const QUIET_MS = 20_000;
export const MOST_MS = 2 * 60_000;
export const SETTLE_CAP_MS = 4 * 60_000;
/** More files than this in one workspace and the list is not kept (the honest line then says it cannot tell). */
export const MAX_LISTED = 50_000;

/** A Syncthing conflict copy: <name>.sync-conflict-<date>-<time>-<short id of the PC that lost>[.<ext>]. */
const CONFLICT = /\.sync-conflict-\d{8}-\d{6}-[A-Z2-7]{7}/;
/** Never said and never listed: hidden names (.tavi/, .stfolder, .stignore, the program's .syncthing.*.tmp), its
 *  Windows temporary files, Tavi's own half-written files, Office lock files, other programs' temporary files and
 *  half-finished downloads, and Windows' own small files. */
export function unseen(rel: string): boolean {
  return rel.split("/").some((part) => !part || part.startsWith(".") || part.startsWith("~$") || part.toLowerCase().startsWith("~syncthing~") || part.endsWith(".tavi-tmp") || /\.(tmp|temp|crdownload|part|partial)$/i.test(part) || /^(thumbs\.db|desktop\.ini)$/i.test(part));
}
const posix = (p: string) => p.replace(/\\/g, "/").replace(/^\/+/, "");

/** A file's name as said to him: another person's words, so control and direction marks are gone, it is one line, its
 *  quotation marks are plain ones that cannot close the quote it is shown in, and it is cut in the middle to a length. */
export function shownName(rel: string, most = 80): string {
  const s = rel.normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, "")
    .replace(/["\u201c\u201d]/g, "'")
    .replace(/\s+/g, " ").trim() || "(no name)";
  const chars = [...s];
  if (chars.length <= most) return s;
  const tail = Math.min(16, Math.floor(most / 3));
  return `${chars.slice(0, most - tail - 1).join("")}…${chars.slice(-tail).join("")}`;
}
const quoted = (rel: string) => `"${shownName(rel)}"`;
const together = (names: string[]) => names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

export type Batch = { added: string[]; changed: string[]; removed: string[] };
/** The words for a few files from one PC: "Ben's PC added "a.pdf" and changed "b.docx" in Hall job." most: names said in each part. */
export function filesWords(who: string, space: string, b: Batch, most: number): string {
  const part = (verb: string, list: string[]) => list.length <= most ? `${verb} ${together(list.map(quoted))}` : `${verb} ${list.length} files (among them ${together(list.slice(0, most).map(quoted))})`;
  const parts = [b.added.length ? part("added", b.added) : "", b.changed.length ? part("changed", b.changed) : "", b.removed.length ? part("removed", b.removed) : ""].filter(Boolean);
  const only = parts.length === 1;
  const where = only && b.added.length ? `to ${space}` : only && b.removed.length ? `from ${space}` : `in ${space}`;
  return `${who} ${together(parts)} ${where}.`;
}
export const UNWATCHED = (space: string) => `Some files changed in ${space} while I wasn't watching, so I can't say which, or whose PC changed them. Its folder has them as they are now.`;
export const TOO_MANY = (space: string) => `I can't tell whether files changed in ${space} while I wasn't watching: it holds too many files for me to keep track of.`;
export const CONFLICT_WORDS = (space: string, original: string, copy: string) => `Two people changed ${quoted(original)} in ${space} at about the same time, so both versions are kept: the other one is ${quoted(copy)}.`;

export type WatchDeps = {
  spaces: Spaces;
  sync: SyncManager;
  lead(): Bot | undefined;
  post(bot: string, body: RowBody): Row | null;
  deliver(): Promise<void>;
  /** Tavi's file library, asked to look at a workspace folder now (so new files can be listed and opened at once). */
  look?: (folder: string) => void;
  log?: (line: string) => void;
  now?: () => number;
  quietMs?: number; mostMs?: number; settleCapMs?: number;
};

type Listing = Record<string, string>;
/** Every file he can see in a workspace folder, path -> size:time; null when there are too many to keep. */
export function listFiles(root: string): Listing | null {
  const out: Listing = {};
  let n = 0;
  const walk = (dir: string, rel: string): boolean => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return true; }
    for (const name of names) {
      const r = rel ? `${rel}/${name}` : name;
      if (unseen(r)) continue;
      const st = (() => { try { return lstatSync(path.join(dir, name)); } catch { return null; } })();
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) { if (!walk(path.join(dir, name), r)) return false; }
      else if (st.isFile()) { if (++n > MAX_LISTED) return false; out[r] = `${st.size}:${Math.round(st.mtimeMs)}`; }
    }
    return true;
  };
  return walk(root, "") ? out : null;
}
const differs = (a: Listing, b: Listing) => Object.keys(a).length !== Object.keys(b).length || Object.entries(b).some(([k, v]) => a[k] !== v);
const stamp = (root: string, rel: string): string | null => { try { const st = lstatSync(path.join(root, ...rel.split("/"))); return st.isFile() ? `${st.size}:${Math.round(st.mtimeMs)}` : null; } catch { return null; } };

export function createFileWatch(d: WatchDeps) {
  const log = d.log ?? ((line: string) => console.warn(`[spaces] ${line}`));
  const now = d.now ?? (() => Date.now());
  const quiet = d.quietMs ?? QUIET_MS, most = d.mostMs ?? MOST_MS, cap = d.settleCapMs ?? SETTLE_CAP_MS;
  /** Workspaces whose files are compared once their folder has settled in this run: since when, and whether a
   *  difference has been seen once already (it is said only when it is still there after the next read). */
  const checking = new Map<string, { from: number; doubt: boolean }>();
  let looking: Promise<void> | null = null;

  const listingOf = (space: string): { listing: Listing | null } | undefined => {
    if (!hasRecord()) return undefined;
    const r = db.prepare("SELECT listing_json FROM space_listing WHERE space = ?").get(space) as { listing_json: string | null } | undefined;
    return r ? { listing: r.listing_json ? JSON.parse(r.listing_json) as Listing : null } : undefined;
  };
  const keepListing = (space: string, listing: Listing | null) => { ensureRecord(); db.prepare("INSERT INTO space_listing (space, listing_json, at) VALUES (?, ?, ?) ON CONFLICT(space) DO UPDATE SET listing_json = excluded.listing_json, at = excluded.at").run(space, listing ? JSON.stringify(listing) : null, nowIso()); };
  const feedAt = () => hasRecord() ? db.prepare("SELECT run, id FROM space_feed WHERE k = 'disk'").get() as { run: string; id: number } | undefined : undefined;

  /** Says one thing (a few files, a conflict copy, the general line) in one step: recorded, a line, a notice. */
  function say(r: SpaceRecord, kind: "files" | "conflict" | "unwatched", words: string, title: string, detail: Record<string, unknown>, priority: "normal" | "low", also?: () => void, spoken = words): boolean {
    const lead = d.lead();
    if (!lead) return false;
    db.exec("SAVEPOINT space_files_say");
    try {
      const n = record(r.id, kind, { ...detail, words });
      const row = d.post(lead.id, { kind: "message", from: "system", who: `Shared workspace · ${r.name}`, text: words, via: "bot" });
      if (!row) throw new Error("The lead's conversation could not be found.");
      setLine(n, { bot: row.bot, generation: row.generation, seq: row.seq });
      queueNotification({ title, spoken, priority, source: `space:${r.id}:event:${n}` });
      also?.();
      audit("system", `spaces.${kind}`, r.id, { event: n });
      db.exec("RELEASE space_files_say");
      return true;
    } catch (error) {
      db.exec("ROLLBACK TO space_files_say; RELEASE space_files_say");
      log(`Could not say what changed in ${r.name}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }
  /** Whose PC a short id is, by the workspace's record (people taken out keep their name). */
  const whose = (r: SpaceRecord, short: string) => r.members?.people.find((p) => p.device.startsWith(short));

  async function once() {
    const { sync, spaces } = d;
    const current = sync.run;
    if (!sync.on || !current) return;
    const watched = new Map(spaces.active().map((r) => [r.id, r] as const));
    if (!watched.size) return;
    const mine = (await sync.deviceId()).slice(0, 7);
    const at = feedAt();
    const sameRun = at?.run === current;
    const since = sameRun ? at!.id : 0;
    let got: { run: string; events: DiskEvent[] };
    try { got = await sync.diskEvents(since); } catch (error) { log(`The sync program's change feed could not be read: ${error instanceof Error ? error.message : String(error)}`); return; }
    if (got.run !== current) return; // (it started again while asking: next time)
    const events = got.events.filter((e) => Number.isSafeInteger(e.id) && e.id > since).sort((a, b) => a.id - b.id);
    // A stretch the feed cannot account for: a new run after an earlier one, or ids that jump (some were lost).
    const unaccounted = (!!at && !sameRun) || (events.length > 0 && events[0].id > since + 1);
    if (unaccounted) { for (const id of watched.keys()) if (!checking.has(id)) checking.set(id, { from: now(), doubt: false }); log(sameRun ? "Some of the sync program's change feed was lost; each workspace's files will be checked." : "The sync program started again; each workspace's files will be checked once it has looked at them."); }
    // A workspace with no list yet (just made or joined, or the first run of this build): what comes before its folder
    // first settles is how it starts, not news; then its list is made.
    for (const id of watched.keys()) if (!checking.has(id) && !listingOf(id)) checking.set(id, { from: now(), doubt: false });

    // What the feed brought, kept with its place in one step: told later, never twice.
    const touched = new Map<string, Set<string>>(), arrived = new Set<string>();
    const lists = new Map<string, { listing: Listing | null } | undefined>();
    const listOf = (space: string) => { if (!lists.has(space)) lists.set(space, listingOf(space)); return lists.get(space); };
    ensureRecord();
    db.exec("SAVEPOINT space_feed_read");
    try {
      const change = db.prepare("INSERT INTO space_changes (space, by_device, action, path, at) VALUES (?, ?, ?, ?, ?)");
      for (const e of events) {
        const r = watched.get(e.data?.folder);
        if (!r || typeof e.data.path !== "string" || e.data.type === "dir" || e.data.type === "directory") continue;
        const rel = posix(e.data.path);
        if (!rel || unseen(rel)) continue;
        (touched.get(r.id) ?? touched.set(r.id, new Set()).get(r.id)!).add(rel);
        // Whether the file was there before: the program's own word is "modified" for a new file as well, so his list
        // says which it is (and follows each change in order, so a file added then changed is still added).
        const kept = listOf(r.id);
        const had = kept?.listing ? Object.hasOwn(kept.listing, rel) : null;
        if (kept?.listing) { if (e.data.action === "deleted") delete kept.listing[rel]; else kept.listing[rel] ??= "new"; }
        if (!kept) continue; // (how a workspace starts)
        if (CONFLICT.test(rel)) {
          if (e.data.action !== "deleted" && db.prepare("INSERT OR IGNORE INTO space_conflicts (space, path, at) VALUES (?, ?, ?)").run(r.id, rel, nowIso()).changes) arrived.add(r.id);
          continue;
        }
        if (e.type !== "RemoteChangeDetected") continue; // his own (this PC's) changes are never said to him
        const by = typeof e.data.modifiedBy === "string" ? e.data.modifiedBy.slice(0, 7) : "";
        if (!by || by === mine) continue;
        const action = e.data.action === "deleted" ? "removed" : had === null ? (e.data.action === "added" ? "added" : "changed") : had ? "changed" : "added";
        change.run(r.id, by, action, rel, new Date(now()).toISOString());
        arrived.add(r.id);
      }
      const last = events.at(-1)?.id ?? since;
      db.prepare("INSERT INTO space_feed (k, run, id) VALUES ('disk', ?, ?) ON CONFLICT(k) DO UPDATE SET run = excluded.run, id = excluded.id").run(current, last);
      // His list of the files follows what the feed says changed, as each file is now.
      for (const [space, paths] of touched) {
        const kept = listOf(space);
        if (!kept?.listing) continue;
        const root = watched.get(space)!.path;
        for (const rel of paths) { const s = stamp(root, rel); if (s) kept.listing[rel] = s; else delete kept.listing[rel]; }
        keepListing(space, kept.listing);
      }
      db.exec("RELEASE space_feed_read");
    } catch (error) {
      db.exec("ROLLBACK TO space_feed_read; RELEASE space_feed_read");
      log(`The sync program's change feed could not be kept: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    // His file library looks at the folder now, so the bot can list and open what came straight away.
    for (const id of arrived) d.look?.(watched.get(id)!.path);

    let said = false;
    // A conflict copy: said plainly, once.
    for (const c of db.prepare("SELECT space, path FROM space_conflicts WHERE told = 0").all() as { space: string; path: string }[]) {
      const r = watched.get(c.space);
      const done = () => { db.prepare("UPDATE space_conflicts SET told = 1 WHERE space = ? AND path = ?").run(c.space, c.path); };
      if (!r) { done(); continue; }
      const original = c.path.replace(CONFLICT, "");
      if (say(r, "conflict", CONFLICT_WORDS(r.name, original, c.path), `Two versions of a file (${r.name})`, { file: shownName(original, 200), copy: shownName(c.path, 200) }, "normal", done)) said = true;
    }
    if (flush(watched)) said = true;
    if (await settle(watched)) said = true;
    if (said) await d.deliver().catch(() => undefined);
  }

  /** Files waiting to be said: one notice for each person's PC in each workspace, once they have been quiet a while. */
  function flush(watched: Map<string, SpaceRecord>): boolean {
    if (!hasRecord()) return false;
    const waiting = db.prepare("SELECT space, by_device, MIN(at) first, MAX(at) last FROM space_changes WHERE told = 0 GROUP BY space, by_device").all() as { space: string; by_device: string; first: string; last: string }[];
    let said = false;
    for (const g of waiting) {
      const r = watched.get(g.space);
      if (!r) { db.prepare("UPDATE space_changes SET told = 1 WHERE told = 0 AND space = ?").run(g.space); continue; } // (he is no longer in it)
      if (now() - Date.parse(g.last) < quiet && now() - Date.parse(g.first) < most) continue;
      const rows = db.prepare("SELECT id, action, path FROM space_changes WHERE told = 0 AND space = ? AND by_device = ? ORDER BY id").all(g.space, g.by_device) as { id: number; action: string; path: string }[];
      // Each file once, as it ended up: added then changed is added; added then removed is nothing to say.
      const end = new Map<string, { first: string; last: string }>();
      for (const c of rows) { const had = end.get(c.path); end.set(c.path, { first: had?.first ?? c.action, last: c.action }); }
      const b: Batch = { added: [], changed: [], removed: [] };
      for (const [rel, { first, last }] of end) {
        if (last === "removed") { if (first !== "added") b.removed.push(rel); }
        else if (first === "added" && last !== "removed") b.added.push(rel);
        else b.changed.push(rel);
      }
      const person = whose(r, g.by_device);
      const who = person ? `${person.name}'s PC` : "Another PC";
      const ids = rows.map((c) => c.id);
      const done = () => { const mark = db.prepare("UPDATE space_changes SET told = 1 WHERE id = ?"); for (const id of ids) mark.run(id); };
      if (!b.added.length && !b.changed.length && !b.removed.length) { done(); continue; }
      // (the line names up to ten in each part; the notice, said on a call and on the phone's alert, three)
      if (say(r, "files", filesWords(who, r.name, b, 10), person ? `Files from ${person.name} (${r.name})` : `Files in ${r.name}`,
        { by: person?.name ?? null, by_device: g.by_device, added: b.added.map((x) => shownName(x, 200)), changed: b.changed.map((x) => shownName(x, 200)), removed: b.removed.map((x) => shownName(x, 200)) },
        "normal", done, filesWords(who, r.name, b, 3))) said = true;
    }
    return said;
  }

  /** After a stretch the feed could not account for: once a workspace's folder has settled (or a few minutes have gone
   *  by), its files against the list. A difference is looked at once more after the next read of the feed (a file can
   *  land between a read and the look); only one that is still there, which nothing explains, is said, in one general
   *  line. A workspace with no list yet simply gets one. */
  async function settle(watched: Map<string, SpaceRecord>): Promise<boolean> {
    let said = false;
    for (const [id, c] of [...checking]) {
      const r = watched.get(id);
      if (!r) { checking.delete(id); continue; }
      const ready = now() - c.from >= cap || await d.sync.folderSettled(id).catch(() => false);
      if (!ready) continue;
      const kept = listingOf(id);
      const disk = listFiles(r.path);
      if (!kept) { checking.delete(id); keepListing(id, disk); continue; }
      // (too many to keep a list of: said once, when it becomes so; while it stays so, there is nothing to compare)
      const words = kept.listing && disk ? differs(kept.listing, disk) ? UNWATCHED(r.name) : null : kept.listing && !disk ? TOO_MANY(r.name) : null;
      if (words && words === UNWATCHED(r.name) && !c.doubt) { c.doubt = true; continue; }
      checking.delete(id);
      if (words && say(r, "unwatched", words, `Files in ${r.name}`, {}, "low")) said = true;
      keepListing(id, disk);
    }
    return said;
  }

  return {
    /** One look at the feed (never throws; a look under way is joined). */
    tick: () => looking ??= once().catch((error: unknown) => log(error instanceof Error ? error.message : String(error))).finally(() => { looking = null; }),
    idle: () => looking ?? Promise.resolve(),
    /** Workspaces whose files are waiting to be checked (for tests and the notes). */
    get checking() { return [...checking.keys()]; },
  };
}
export type FileWatch = ReturnType<typeof createFileWatch>;

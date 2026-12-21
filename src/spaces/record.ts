// What happened in his shared workspaces, as his own Tavi keeps it (src/spaces, 21 December 2026, second batch): a
// numbered record in Tavi's own database, never in the shared folder. Filled by the messages that arrive and go
// (company/loop.ts, client.ts), the files other people's PCs change (watch.ts), and the people who join, leave or are
// taken out (index.ts, from core/spaces.ts). Read by the catch-up tool (tools.ts), which keeps how far he has been
// caught up in each workspace by position in this record, not by clock time, so something that arrives late is never
// skipped. Its tables are made at the first write (the pattern of store.ts): a Tavi with no workspace never has them.
import { db, nowIso } from "../store/db.js";

export type EventKind =
  | "message_in" | "message_out" | "files" | "conflict" | "unwatched"
  | "joined" | "left" | "removed" | "closed" | "in" | "notice";
export type SpaceEvent = { n: number; space: string; kind: EventKind; at: string; detail: Record<string, unknown>; bot: string | null; generation: number | null; seq: number | null };
/** The conversation line an event was said as (hq Row's own numbers). */
export type Line = { bot: string; generation: number; seq: number };

let made = false;
export function ensureRecord() {
  if (made) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS space_events (
      n INTEGER PRIMARY KEY AUTOINCREMENT,  -- its place in the record: catching up goes by this, not by time
      space TEXT NOT NULL,
      kind TEXT NOT NULL,                   -- record.ts EventKind
      at TEXT NOT NULL,                     -- when it was recorded here
      detail_json TEXT NOT NULL,
      bot TEXT, generation INTEGER, seq INTEGER  -- the line in his conversation it was said as, if any
    );
    CREATE INDEX IF NOT EXISTS space_events_space ON space_events(space, n);
    CREATE INDEX IF NOT EXISTS space_events_line ON space_events(bot, generation, seq);
    CREATE TABLE IF NOT EXISTS space_marks (
      space TEXT PRIMARY KEY,
      n INTEGER NOT NULL,                   -- he has been caught up on everything up to here
      at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS space_feed (
      k TEXT PRIMARY KEY,                   -- 'disk': the sync program's change feed
      run TEXT NOT NULL,                    -- the program run it belongs to (its start time): ids start again each run
      id INTEGER NOT NULL                   -- the last event id read
    );
    CREATE TABLE IF NOT EXISTS space_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      space TEXT NOT NULL,
      by_device TEXT NOT NULL,              -- the short device id of the PC that changed it
      action TEXT NOT NULL,                 -- added, changed, removed
      path TEXT NOT NULL,                   -- inside the workspace folder, with /
      at TEXT NOT NULL,
      told INTEGER NOT NULL DEFAULT 0       -- said to him (one notice for a few files from one person)
    );
    CREATE INDEX IF NOT EXISTS space_changes_waiting ON space_changes(told, space, by_device);
    CREATE TABLE IF NOT EXISTS space_listing (
      space TEXT PRIMARY KEY,
      listing_json TEXT,                    -- path -> size:mtime of every file he can see, kept in step with the feed; null: too many to keep
      at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS space_conflicts (
      space TEXT NOT NULL, path TEXT NOT NULL, at TEXT NOT NULL,
      told INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (space, path)             -- a conflict copy is said once
    );
  `);
  // (made inside a step that is then undone, they are gone again: only kept as made once that cannot happen)
  if (!db.isTransaction) made = true;
}
export const hasRecord = () => made || !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'space_events'").get();

/** Puts one thing in the record (and the line it was said as); its place in the record. */
export function record(space: string, kind: EventKind, detail: Record<string, unknown>, line?: Line | null): number {
  ensureRecord();
  const r = db.prepare("INSERT INTO space_events (space, kind, at, detail_json, bot, generation, seq) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(space, kind, nowIso(), JSON.stringify(detail), line?.bot ?? null, line?.generation ?? null, line?.seq ?? null);
  return Number(r.lastInsertRowid);
}
/** Ties a recorded thing to the line it was said as (when the line is posted after it is recorded). */
export function setLine(n: number, line: Line) {
  ensureRecord();
  db.prepare("UPDATE space_events SET bot = ?, generation = ?, seq = ? WHERE n = ?").run(line.bot, line.generation, line.seq, n);
}

type Raw = Omit<SpaceEvent, "detail"> & { detail_json: string };
const parse = (r: Raw): SpaceEvent => ({ n: r.n, space: r.space, kind: r.kind, at: r.at, detail: JSON.parse(r.detail_json) as Record<string, unknown>, bot: r.bot, generation: r.generation, seq: r.seq });
/** A workspace's record after a place (or from a time), oldest first. */
export function eventsOf(space: string, o: { after?: number; from?: string; limit?: number } = {}): SpaceEvent[] {
  if (!hasRecord()) return [];
  const rows = o.from !== undefined
    ? db.prepare("SELECT * FROM space_events WHERE space = ? AND at >= ? ORDER BY n LIMIT ?").all(space, o.from, o.limit ?? 500)
    : db.prepare("SELECT * FROM space_events WHERE space = ? AND n > ? ORDER BY n LIMIT ?").all(space, o.after ?? 0, o.limit ?? 500);
  return (rows as Raw[]).map(parse);
}
export const eventAt = (n: number): SpaceEvent | undefined => {
  if (!hasRecord()) return undefined;
  const r = db.prepare("SELECT * FROM space_events WHERE n = ?").get(n) as Raw | undefined;
  return r ? parse(r) : undefined;
};
/** How far he has been caught up in a workspace (0: never). */
export const markOf = (space: string): { n: number; at: string | null } => {
  if (!hasRecord()) return { n: 0, at: null };
  const r = db.prepare("SELECT n, at FROM space_marks WHERE space = ?").get(space) as { n: number; at: string } | undefined;
  return r ?? { n: 0, at: null };
};
export function setMark(space: string, n: number) {
  ensureRecord();
  db.prepare("INSERT INTO space_marks (space, n, at) VALUES (?, ?, ?) ON CONFLICT(space) DO UPDATE SET n = MAX(n, excluded.n), at = excluded.at").run(space, n, nowIso());
}

/** The mark a turn's outside words carry when a line about another person's files is among them (file names are that
 *  person's words: brain/turn.ts ctx.external, as company/config.ts COLLEAGUE_WORDS for a colleague's message). */
export const FILE_NAMES_WORDS = "file names from another person's PC";
/** The places of lines about other people's files (kind files or conflict) among these lines of a conversation. */
export function fileLinesAt(bot: string, generation: number, low: number, high: number): number[] {
  if (!hasRecord()) return [];
  return (db.prepare("SELECT seq FROM space_events WHERE bot = ? AND generation = ? AND seq BETWEEN ? AND ? AND kind IN ('files', 'conflict')").all(bot, generation, low, high) as { seq: number }[]).map((r) => r.seq);
}

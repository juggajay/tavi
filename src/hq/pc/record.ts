// The record of access to his PC (database step 39): each time he opened it and why it closed, and a line for every
// action, written before the action. Only words: never a picture, never a PIN. Read by "What it did" on both apps.
import { db } from "../../store/db.js";
import type { Closed, Grant, Kind, Level } from "./contract.js";

export type RecordLine = { id: number; ts: string; bot: string; tool: string; kind: Kind; words: string; state: "running" | "done" | "failed"; ms: number | null };
export type AccessRecord = { id: string; bot: string; level: Level; openedAt: string; until: string | null; from: "pc" | "phone"; closedAt: string | null; closedWhy: Closed | null; lines: RecordLine[] };

const iso = (ms: number) => new Date(ms).toISOString();
/** One line of plain words, no longer than a record line should be, without control characters. */
const clean = (words: string, max = 500) => words.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) || "(no words)";

export function opened(g: Grant): void {
  db.prepare("INSERT INTO pc_access (id, bot, level, opened_at, until, opened_from) VALUES (?, ?, ?, ?, ?, ?)")
    .run(g.id, g.bot, g.level, iso(g.openedAt), g.until === null ? null : iso(g.until), g.from);
}
export function closed(g: Grant, why: Closed, at: number): void {
  db.prepare("UPDATE pc_access SET closed_at = ?, closed_why = ? WHERE id = ? AND closed_at IS NULL").run(iso(at), why, g.id);
}
/** When Tavi starts: anything left open by the last run is closed, and lines it never finished are marked failed. */
export function closeLeftOpen(at: number): number {
  const left = db.prepare("UPDATE pc_access SET closed_at = ?, closed_why = 'restart' WHERE closed_at IS NULL").run(iso(at)).changes;
  db.prepare("UPDATE pc_access_log SET state = 'failed' WHERE state = 'running'").run();
  return Number(left);
}
export function line(g: Grant, o: { bot: string; job: string | null; tool: string; kind: Kind; words: string; at: number }): number {
  return Number(db.prepare("INSERT INTO pc_access_log (access, ts, bot, job, tool, kind, words, state) VALUES (?, ?, ?, ?, ?, ?, ?, 'running')")
    .run(g.id, iso(o.at), o.bot, o.job, clean(o.tool, 60), o.kind, clean(o.words)).lastInsertRowid);
}
export function finish(id: number, ok: boolean, ms: number, words?: string): void {
  if (words !== undefined) db.prepare("UPDATE pc_access_log SET state = ?, ms = ?, words = ? WHERE id = ?").run(ok ? "done" : "failed", Math.max(0, Math.round(ms)), clean(words), id);
  else db.prepare("UPDATE pc_access_log SET state = ?, ms = ? WHERE id = ?").run(ok ? "done" : "failed", Math.max(0, Math.round(ms)), id);
}

type AccessRow = { id: string; bot: string; level: number; opened_at: string; until: string | null; opened_from: string; closed_at: string | null; closed_why: string | null };
type LineRow = { id: number; ts: string; bot: string; tool: string; kind: string; words: string; state: string; ms: number | null };
const lines = (access: string, limit: number): RecordLine[] =>
  (db.prepare("SELECT id, ts, bot, tool, kind, words, state, ms FROM pc_access_log WHERE access = ? ORDER BY id DESC LIMIT ?").all(access, limit) as LineRow[])
    .reverse().map((r) => ({ ...r, kind: r.kind as Kind, state: r.state as RecordLine["state"] }));
const shaped = (r: AccessRow, limit: number): AccessRecord => ({
  id: r.id, bot: r.bot, level: r.level as Level, openedAt: r.opened_at, until: r.until, from: r.opened_from === "phone" ? "phone" : "pc",
  closedAt: r.closed_at, closedWhy: r.closed_why as Closed | null, lines: lines(r.id, limit),
});
/** One time access was open, with its lines (the newest 500). */
export function accessRecord(id: string): AccessRecord | null {
  const row = db.prepare("SELECT * FROM pc_access WHERE id = ?").get(id) as AccessRow | undefined;
  return row ? shaped(row, 500) : null;
}
/** The last few times access was open, newest first, each with its newest lines. */
export function recentAccess(count = 5): AccessRecord[] {
  return (db.prepare("SELECT * FROM pc_access ORDER BY opened_at DESC, rowid DESC LIMIT ?").all(count) as AccessRow[]).map((r) => shaped(r, 200));
}

// The record of access to his PC (database step 39): each time he opened it and why it closed, and a line for every
// action, written before the action. Only words: never a picture, never a PIN. Read by "What it did" on both apps.
// The same refusal again and again in one request (a looping routine) is one line with a count, so it cannot push what
// was done out of view; when only the newest lines are shown, the first line says how many earlier ones are not.
import { db } from "../../store/db.js";
import type { Closed, Grant, Kind, Level } from "./contract.js";

export type RecordLine = { id: number; ts: string; bot: string; tool: string; kind: Kind; words: string; state: "running" | "done" | "failed"; ms: number | null };
export type AccessRecord = { id: string; bot: string; level: Level; openedAt: string; until: string | null; from: "pc" | "phone"; closedAt: string | null; closedWhy: Closed | null; lines: RecordLine[] };

const iso = (ms: number) => new Date(ms).toISOString();
/** One line of plain words, no longer than a record line should be (room for 500 characters of a command and what
 *  became of it), without control characters. */
const clean = (words: string, max = 1000) => words.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) || "(no words)";
/** " (6 times)" at the end of a refusal's line. */
const COUNT = / \((\d+) times\)$/;

/** The line of the same refusal earlier in the same request by the same bot and tool, if there is one. Without a
 *  request to tie them together, only the latest line counts as the same. */
function sameRefusal(access: string, o: { bot: string; job: string | null; tool: string; words: string }): { id: number; words: string } | null {
  const rows = (o.job === null
    ? db.prepare("SELECT id, bot, job, tool, kind, words FROM pc_access_log WHERE access = ? ORDER BY id DESC LIMIT 1").all(access)
    : db.prepare("SELECT id, bot, job, tool, kind, words FROM pc_access_log WHERE access = ? AND bot = ? AND job = ? AND tool = ? AND kind = 'refused' ORDER BY id DESC LIMIT 50").all(access, o.bot, o.job, o.tool)) as
    { id: number; bot: string; job: string | null; tool: string; kind: string; words: string }[];
  for (const r of rows) {
    if (r.kind !== "refused" || r.bot !== o.bot || r.job !== o.job || r.tool !== o.tool) continue;
    if (r.words === o.words || (r.words.startsWith(o.words) && COUNT.test(r.words) && r.words.slice(o.words.length).replace(COUNT, "") === "")) return { id: r.id, words: r.words };
  }
  return null;
}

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
  const tool = clean(o.tool, 60), words = clean(o.words);
  if (o.kind === "refused") {
    const same = sameRefusal(g.id, { bot: o.bot, job: o.job, tool, words });
    if (same) {
      const times = Number(COUNT.exec(same.words)?.[1] ?? 1) + 1;
      db.prepare("UPDATE pc_access_log SET words = ? WHERE id = ?").run(`${words} (${times} times)`, same.id);
      return same.id;
    }
  }
  return Number(db.prepare("INSERT INTO pc_access_log (access, ts, bot, job, tool, kind, words, state) VALUES (?, ?, ?, ?, ?, ?, ?, 'running')")
    .run(g.id, iso(o.at), o.bot, o.job, tool, o.kind, words).lastInsertRowid);
}
export function finish(id: number, ok: boolean, ms: number, words?: string): void {
  if (words !== undefined) {
    // A counted refusal keeps its count, whatever words it is finished with.
    const row = db.prepare("SELECT kind, words FROM pc_access_log WHERE id = ?").get(id) as { kind: string; words: string } | undefined;
    const count = row?.kind === "refused" ? COUNT.exec(row.words)?.[0] ?? "" : "";
    const after = clean(words);
    db.prepare("UPDATE pc_access_log SET state = ?, ms = ?, words = ? WHERE id = ?").run(ok ? "done" : "failed", Math.max(0, Math.round(ms)), count && !after.endsWith(count) ? `${after}${count}` : after, id);
  } else db.prepare("UPDATE pc_access_log SET state = ?, ms = ? WHERE id = ?").run(ok ? "done" : "failed", Math.max(0, Math.round(ms)), id);
}

type AccessRow = { id: string; bot: string; level: number; opened_at: string; until: string | null; opened_from: string; closed_at: string | null; closed_why: string | null };
type LineRow = { id: number; ts: string; bot: string; tool: string; kind: string; words: string; state: string; ms: number | null };
/** The newest lines; when there are more, a first line saying how many earlier ones are not shown (id 0, never a
 *  real line's). */
const lines = (access: string, limit: number): RecordLine[] => {
  const shown = (db.prepare("SELECT id, ts, bot, tool, kind, words, state, ms FROM pc_access_log WHERE access = ? ORDER BY id DESC LIMIT ?").all(access, limit) as LineRow[])
    .reverse().map((r) => ({ ...r, kind: r.kind as Kind, state: r.state as RecordLine["state"] }));
  if (!shown.length) return shown;
  const earlier = db.prepare("SELECT count(*) AS n, max(ts) AS ts FROM pc_access_log WHERE access = ? AND id < ?").get(access, shown[0].id) as { n: number; ts: string | null };
  if (!earlier.n) return shown;
  return [{ id: 0, ts: earlier.ts ?? shown[0].ts, bot: shown[0].bot, tool: "record", kind: "look", words: `Earlier lines not shown: ${Number(earlier.n).toLocaleString("en-AU")}`, state: "done", ms: null }, ...shown];
};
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

// The daily record: everything about his day, as facts against his own local day (time.ts decides "today"). A body
// check, a finished gym session, the Watch's night, food, a weighing: each source writes facts here, and the Today page
// and the bots read one summary of a day. Numbers are stored and worked out in code; a part's words are fixed sentences
// made in code from them, never by a model.
//
// The seam for the domains: a domain registers its part of the day summary from its own file (registerDayPart), and
// that file is listed once in day-parts.ts so the summary always has it. Facts with a ref are replaced when the same
// thing is saved again (unique on source, kind and ref) and removed with it (removeFactsFor).
import { db, newId } from "../store/db.js";
import { localDay } from "../time.js";
import { bus } from "../events.js";

/** Tell open apps that a part of Health changed, so a session saved on the phone shows on the desktop as it happens. */
export const changed = (part: string) => { bus.emit("body", { part }); };

export const SOURCES = ["check", "training", "watch", "food", "weight", "manual", "scan"] as const;
export type Source = (typeof SOURCES)[number];
export type Fact = { id: string; local_day: string; at: string; source: Source; kind: string; value: number | null; unit: string; detail: Record<string, unknown>; ref: string | null };
export type NewFact = { source: Source; kind: string; value?: number | null; unit?: string; detail?: Record<string, unknown>; ref?: string | null; day?: string; at?: Date | string };

export const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KIND = /^[a-z][a-z0-9_]{0,39}$/;
type Row = { id: string; local_day: string; at: string; source: Source; kind: string; value: number | null; unit: string; detail_json: string; ref: string | null };
const view = (r: Row): Fact => ({ id: r.id, local_day: r.local_day, at: r.at, source: r.source, kind: r.kind, value: r.value, unit: r.unit, detail: JSON.parse(r.detail_json), ref: r.ref });

/** A real calendar day written as 2026-12-07. */
export function isDay(day: unknown): day is string {
  if (typeof day !== "string" || !DAY.test(day)) return false;
  const d = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

/** Keep a fact. With a ref, the same source, kind and ref saved again replaces it (and keeps its id). */
export function addFact(f: NewFact, now = new Date()): Fact {
  if (!SOURCES.includes(f.source)) throw new Error("That fact needs a known source.");
  if (!KIND.test(f.kind)) throw new Error("That fact needs a short kind, such as weight_kg.");
  if (f.value !== undefined && f.value !== null && !Number.isFinite(f.value)) throw new Error("A fact's value must be a number.");
  const at = new Date(f.at ?? now);
  if (Number.isNaN(at.getTime())) throw new Error("That fact needs a real time.");
  const day = f.day ?? localDay(at);
  if (!isDay(day)) throw new Error("Write the day as 2026-12-07.");
  const args = [day, at.toISOString(), f.source, f.kind, f.value ?? null, (f.unit ?? "").slice(0, 20), JSON.stringify(f.detail ?? {})] as const;
  if (f.ref) {
    return view(db.prepare(`INSERT INTO body_facts(id,local_day,at,source,kind,value,unit,detail_json,ref) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(source, kind, ref) WHERE ref IS NOT NULL DO UPDATE SET local_day=excluded.local_day, at=excluded.at, value=excluded.value, unit=excluded.unit, detail_json=excluded.detail_json
      RETURNING *`).get(newId("fact"), ...args, f.ref) as Row);
  }
  return view(db.prepare("INSERT INTO body_facts(id,local_day,at,source,kind,value,unit,detail_json,ref) VALUES(?,?,?,?,?,?,?,?,NULL) RETURNING *").get(newId("fact"), ...args) as Row);
}
/** Remove every fact a thing gave (a session deleted, a check deleted). How many went. */
export function removeFactsFor(source: Source, ref: string): number {
  return Number(db.prepare("DELETE FROM body_facts WHERE source = ? AND ref = ?").run(source, ref).changes);
}
export function removeFact(id: string): boolean {
  return Number(db.prepare("DELETE FROM body_facts WHERE id = ?").run(id).changes) > 0;
}
export function getFact(id: string): Fact | null {
  const row = db.prepare("SELECT * FROM body_facts WHERE id = ?").get(id) as Row | undefined;
  return row ? view(row) : null;
}
/** One day's facts, in the order they happened. */
export function factsFor(day: string): Fact[] {
  return (db.prepare("SELECT * FROM body_facts WHERE local_day = ? ORDER BY at, rowid").all(day) as Row[]).map(view);
}
/** The facts from one day to another (both included), optionally only some kinds, in the order they happened. */
export function factsBetween(from: string, to: string, kinds?: readonly string[]): Fact[] {
  const only = kinds?.length ? ` AND kind IN (${kinds.map(() => "?").join(",")})` : "";
  return (db.prepare(`SELECT * FROM body_facts WHERE local_day >= ? AND local_day <= ?${only} ORDER BY local_day, at, rowid`).all(from, to, ...(kinds ?? [])) as Row[]).map(view);
}

/* ---------- the day summary: each domain's part ---------- */

/** A number with its unit, as a part shows it ("52", "min"). */
export type DayFigure = { label: string; value: number; unit: string };
/** One domain's part of a day: its figures, a fixed sentence or two made in code, and optional detail lines. */
export type DayPart = { title: string; figures: DayFigure[]; words: string; lines?: string[] };
export type DaySummary = { day: string; parts: Record<string, DayPart> };
type PartMaker = (day: string) => DayPart | null;
const parts = new Map<string, PartMaker>();

/** A domain adds its part of the day from its own file. The parts show in the order they were registered. */
export function registerDayPart(name: string, make: PartMaker) {
  if (!/^[a-z][a-z0-9_]{0,23}$/.test(name)) throw new Error(`A day part needs a short name: ${name}`);
  parts.set(name, make);
}
export const dayPartNames = () => [...parts.keys()];

/** One day: every registered part that has something for it. A part that fails is left out, never the whole day. */
export function daySummary(day: string): DaySummary {
  if (!isDay(day)) throw new Error("Write the day as 2026-12-07.");
  const out: Record<string, DayPart> = {};
  for (const [name, make] of parts) {
    try { const part = make(day); if (part) out[name] = part; }
    catch (error) { console.error(`The ${name} part of the day could not be read.`, (error as Error).name); }
  }
  return { day, parts: out };
}
/** The day's parts as one line, for the phone's Health home. */
export function dayLine(summary: DaySummary, today = true) {
  const words = Object.values(summary.parts).map(p => p.words).filter(Boolean);
  return words.length ? words.join(" ") : today ? "Nothing logged yet today." : "Nothing logged that day.";
}

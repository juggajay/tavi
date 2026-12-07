// Gym progress from his record: loads sessions, ticked sets and their exercises once, and hands them to the pure
// figures in stats.ts. What the desktop's Progress part, the phone's Progress row and read_progress read.
import { db } from "../store/db.js";
import { localDay } from "../time.js";
import { weightsBetween, weightTrend, weightWords } from "../body/weight.js";
import { changed } from "../body/day.js";
import { ensureLibrary, mustExercise } from "./library.js";
import {
  balance, liftFigures, liftWords, mostTrained, muscleFigures, pointValue, shiftDay, turningUp, weekSoFar, weeklyVolume,
  type LiftFigures, type StatExercise, type StatSession, type StatSet, type TrainingRecord,
} from "./stats.js";

/** The range switch: 4 weeks, 12 weeks, a year, or everything. */
export const RANGES = { "4w": 28, "12w": 84, "1y": 365, all: null } as const;
export type Range = keyof typeof RANGES;
export const isRange = (r: unknown): r is Range => typeof r === "string" && r in RANGES;
const FIRST_DAY = "2000-01-01";

/** His whole record, as the figures read it (open sessions too: their ticked sets count). */
export function loadRecord(): TrainingRecord {
  ensureLibrary();
  const sessions = db.prepare("SELECT id, local_day AS day, started_at, ended_at FROM training_sessions ORDER BY started_at, rowid").all() as StatSession[];
  const sets = (db.prepare(`SELECT t.session, t.exercise, t.kind, t.kg, t.reps, t.done_at IS NOT NULL AS done FROM training_sets t
    JOIN training_sessions s ON s.id = t.session ORDER BY s.started_at, t.position, t.rowid`).all() as (Omit<StatSet, "done"> & { done: number })[]).map(s => ({ ...s, done: !!s.done }));
  type Row = { id: string; name: string; kind: string; primary_json: string; secondary_json: string; bodyweight: number; per_side: number };
  const rows = db.prepare("SELECT id, name, kind, primary_json, secondary_json, bodyweight, per_side FROM training_exercises WHERE id IN (SELECT DISTINCT exercise FROM training_sets)").all() as Row[];
  const exercises = new Map<string, StatExercise>(rows.map(r => [r.id, { id: r.id, name: r.name, kind: r.kind, primary: JSON.parse(r.primary_json), secondary: JSON.parse(r.secondary_json), bodyweight: !!r.bodyweight, per_side: !!r.per_side }]));
  return { sessions, sets, exercises };
}
const fromOf = (range: Range, today: string, record: TrainingRecord) => {
  const days = RANGES[range];
  if (days) return shiftDay(today, -(days - 1));
  const first = record.sessions[0]?.day ?? today;
  return first < today ? first : today;
};

/** A lift as a small line: its points in the range, the trend and its sentence. */
const card = (f: LiftFigures, from: string, today: string, pins: readonly string[]) => ({
  id: f.id, name: f.name, measure: f.measure, unit: f.unit, pinned: pins.includes(f.id),
  points: f.series.filter(p => p.day >= from && p.day <= today).map(p => ({ day: p.day, value: pointValue(p, f.measure) })).filter(p => p.value !== null) as { day: string; value: number }[],
  trend: f.trend, words: liftWords(f, today), sessions: f.sessions, last: f.last,
});
export type LiftCard = ReturnType<typeof card>;

/** The lifts in the row: the ones he pinned (up to 8) first, then the ones he did most in the last 12 weeks, 6 in all
 * (or as many as he pinned). */
export function liftIds(record: TrainingRecord, today: string) {
  const pins = pinnedLifts().filter(id => record.exercises.has(id));
  const most = mostTrained(record, shiftDay(today, -83), 8).filter(id => !pins.includes(id));
  return { ids: [...pins, ...most].slice(0, Math.max(6, pins.length)), pins };
}

/** Body weight: the smoothed trend in the range, and the change over the last 4 weeks. */
export function weightFigures(from: string, today: string) {
  const all = weightsBetween(FIRST_DAY, today), line = weightTrend(all, today);
  const now = line.at(-1)?.trend ?? null, then = line.find(p => p.day === shiftDay(today, -28))?.trend ?? null;
  const change = now === null || then === null ? null : Math.round((now - then) * 10) / 10;
  return { series: line.filter(p => p.day >= from), last: all.at(-1) ?? null, trend: now, change_4w: change, words: weightWords(all.at(-1) ?? null, now, change) };
}

/** The Progress part: lifts, muscles, balance, turning up, volume and body weight, over the range. */
export function progressScreen(o: { range?: Range } = {}, now = new Date()) {
  const today = localDay(now), record = loadRecord(), range = o.range ?? "12w", from = fromOf(range, today, record);
  const { ids, pins } = liftIds(record, today);
  return {
    range, from, to: today, empty: !record.sets.some(s => s.done),
    lifts: ids.map(id => liftFigures(record, id, today)).filter((f): f is LiftFigures => !!f).map(f => card(f, from, today, pins)), pinned: pins.length > 0,
    week: weekSoFar(record, today),
    muscles: muscleFigures(record, today),
    balance: balance(record, today),
    turning_up: turningUp(record, today),
    volume: weeklyVolume(record, from, today),
    weight: weightFigures(from, today),
  };
}
export type ProgressScreen = ReturnType<typeof progressScreen>;

/** One lift's full page: every figure, its points in the range and its sentence. */
export function liftScreen(id: string, o: { range?: Range } = {}, now = new Date()) {
  mustExercise(id);
  const today = localDay(now), record = loadRecord(), range = o.range ?? "12w", from = fromOf(range, today, record);
  const f = liftFigures(record, id, today)!;
  return { ...f, range, from, to: today, series: f.series.filter(p => p.day >= from && p.day <= today).map(({ session: _session, ...p }) => p), words: liftWords(f, today), pinned: pinnedLifts().includes(id) };
}

/* ---------- pinned lifts ---------- */
export const MAX_PINS = 8;
/** The lifts he pinned to the Progress part's row, in his order. */
export function pinnedLifts(): string[] {
  const row = db.prepare("SELECT pins_json FROM training_progress WHERE id = 1").get() as { pins_json: string } | undefined;
  return row ? JSON.parse(row.pins_json) : [];
}
/** Pin the lifts in this order (up to 8 exercises from his library); an empty list goes back to the most trained. */
export function pinLifts(ids: unknown): string[] {
  if (!Array.isArray(ids) || ids.some(id => typeof id !== "string")) throw new Error("Choose the lifts to pin.");
  const list = [...new Set(ids as string[])];
  if (list.length > MAX_PINS) throw new Error(`Pin up to ${MAX_PINS} lifts.`);
  for (const id of list) mustExercise(id);
  db.prepare("INSERT INTO training_progress(id, pins_json) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET pins_json = excluded.pins_json").run(JSON.stringify(list));
  changed("training");
  return list;
}

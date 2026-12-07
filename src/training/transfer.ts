// Bringing his gym history in from the Strong and Hevy apps (their CSV exports) or an OpenWeight file, and taking it out
// again as OpenWeight JSON, a Strong-layout CSV, a one-row-per-set CSV and a body-weight CSV, so it is never locked in.
//
// The file parsing is ported from the OpenWeight converters (github.com/radupana/openweight, tools/converters 0.13.0,
// Apache-2.0; notice in public/THIRD-PARTY.md): Strong's and Hevy's column names and their aliases, how each format is
// told apart, the set-type markers (Strong's words, Hevy's words and codes 1 to 4), the date formats, the duration
// formats, Hevy's weight_kg / weight_lbs and distance_km / distance_miles columns, grouping rows into workouts by start
// time and name, and dropping a set with nothing in it. Tavi's own changes: a time with no zone is his local time (the
// converters read it as UTC); decimal commas and semicolon-separated files are read (the converters do not); Strong's
// Set Order letters W, D and F are read as warm-up, drop and failure sets; a weight in lb becomes kg, to 0.25 kg.
import { z } from "zod";
import { db, newId } from "../store/db.js";
import { atLocal, localDay, offsetMinutes, partsIn, zone } from "../time.js";
import { changed, isDay, removeFactsFor } from "../body/day.js";
import { weightsBetween, weightTrend } from "../body/weight.js";
import { addOwnExercise, ensureLibrary, findExercise, getExercise, mustExercise, plain } from "./library.js";
import { refreshFact } from "./service.js";
import { listRoutines, routineView } from "./routines.js";
import { EQUIPMENT, EXERCISE_ID, MUSCLE, type Exercise, type Session, type SetKind, type SetRow } from "./shape.js";

export type Source = "strong" | "hevy" | "openweight";
export type Unit = "kg" | "lb";
export const SOURCE_NAMES: Record<Source, string> = { strong: "Strong", hevy: "Hevy", openweight: "OpenWeight" };

/* ---------- reading a CSV ---------- */
/** A small tolerant CSV reader: a byte-order mark, comma, semicolon or tab between fields (from the header line), quoted
 * fields with commas, doubled quotes and line breaks inside, CR, LF or CRLF line ends. Blank lines are dropped. */
export function readCsv(text: string): string[][] {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let commas = 0, semis = 0, tabs = 0, inQuotes = false;
  for (const c of s) {
    if (c === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (c === "\n" || c === "\r")) break;
    else if (!inQuotes) { if (c === ",") commas++; else if (c === ";") semis++; else if (c === "\t") tabs++; }
  }
  const sep = semis > commas && semis >= tabs ? ";" : tabs > commas ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += c;
    } else if (c === '"' && field.trim() === "") { quoted = true; field = ""; }
    else if (c === sep) { row.push(field); field = ""; }
    else if (c === "\r" || c === "\n") { row.push(field); rows.push(row); row = []; field = ""; if (c === "\r" && s[i + 1] === "\n") i++; }
    else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(f => f.trim() !== ""));
}
/** A number as an app wrote it: "62.5", "62,5" (a decimal comma) or "1.062,5". Empty or not a number: undefined. */
export function num(raw: string | undefined): number | undefined {
  let t = raw?.trim() ?? "";
  if (!t) return undefined;
  if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
  else if (/^-?\d+,\d+$/.test(t)) t = t.replace(",", ".");
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

/* ---------- dates, durations, set types (ported) ---------- */
const MONTH: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, "0");
function local(y: number, mo: number, d: number, h: number, mi: number, sec: number, tz: string): Date | null {
  const ymd = `${y}-${pad(mo)}-${pad(d)}`;
  if (!isDay(ymd) || h > 23 || mi > 59 || sec > 59) return null;
  return new Date(atLocal(ymd, h, mi, tz).getTime() + sec * 1000);
}
const hour12 = (h: number, ampm?: string) => !ampm ? h : ampm.toUpperCase() === "PM" ? (h === 12 ? 12 : h + 12) : h === 12 ? 0 : h;
/** When a workout started. With a zone (Z or +10:00) as written; without one, his own local time. The formats the
 * OpenWeight converters read: "2024-01-15 10:30:00" (Strong), ISO 8601, "15 Jan 2024, 10:30" (Hevy), "Jan 15, 2024
 * 10:30 AM", "01/15/2024 10:30" (month first, unless the first number is over 12), and a day alone. */
export function parseWhen(raw: string, tz = zone()): Date | null {
  const s = raw.trim();
  if (!s) return null;
  let m: RegExpExecArray | null;
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const t = Date.parse(s.replace(" ", "T").replace(/\s+(?=[Z+-])/i, "").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
    return Number.isNaN(t) ? null : new Date(t);
  }
  if ((m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/.exec(s))) return local(+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0), tz);
  if ((m = /^(\d{1,2})\s+([A-Za-z]{3,9})\.?\s+(\d{4})[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i.exec(s))) {
    const mo = MONTH[m[2].slice(0, 3).toLowerCase()];
    return mo ? local(+m[3], mo, +m[1], hour12(+m[4], m[7]), +m[5], +(m[6] ?? 0), tz) : null;
  }
  if ((m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i.exec(s))) {
    const mo = MONTH[m[1].slice(0, 3).toLowerCase()];
    return mo ? local(+m[3], mo, +m[2], hour12(+m[4], m[7]), +m[5], +(m[6] ?? 0), tz) : null;
  }
  if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i.exec(s))) {
    const [a, b] = [+m[1], +m[2]], [mo, d] = a > 12 ? [b, a] : [a, b];
    return local(+m[3], mo, d, hour12(+(m[4] ?? 0), m[7]), +(m[5] ?? 0), +(m[6] ?? 0), tz);
  }
  return null;
}
/** Seconds from "1h 23m", "1h 23m 45s", "55m", "01:23:45", "23:45" or plain seconds. None for nothing or 0. */
export function parseDuration(raw: string | undefined): number | null {
  const s = raw?.trim() ?? "";
  if (!s) return null;
  let m = /^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?\s*(?:(\d+)\s*s)?$/i.exec(s);
  let v: number | null = null;
  if (m && (m[1] || m[2] || m[3])) v = +(m[1] ?? 0) * 3600 + +(m[2] ?? 0) * 60 + +(m[3] ?? 0);
  else if ((m = /^(\d+):(\d{2}):(\d{2})$/.exec(s))) v = +m[1] * 3600 + +m[2] * 60 + +m[3];
  else if ((m = /^(\d+):(\d{2})$/.exec(s))) v = +m[1] * 60 + +m[2];
  else { const n = Number(s); v = Number.isFinite(n) ? Math.round(n) : null; }
  return v !== null && v > 0 ? v : null;
}
/** Strong's and Hevy's set types (words, and Hevy's codes 1 to 4), and Strong's Set Order letters. */
const SET_TYPES: Record<string, SetKind> = {
  normal: "work", working: "work", work: "work", "1": "work",
  "warm up": "warmup", "warm-up": "warmup", warmup: "warmup", "2": "warmup", w: "warmup",
  "drop set": "drop", dropset: "drop", drop: "drop", "3": "drop", d: "drop",
  failure: "failure", "to failure": "failure", "4": "failure", f: "failure",
};
export const setKindOf = (raw: string | undefined): SetKind => SET_TYPES[(raw ?? "").trim().toLowerCase()] ?? "work";

/* ---------- the parsed file ---------- */
export type InSet = { kind: SetKind; weight: number | null; unit: Unit | null; reps: number | null; seconds: number | null; metres: number | null; rpe: number | null; note: string };
export type InWorkout = { start: Date; name: string; notes: string; seconds: number | null; exercises: { name: string; sets: InSet[] }[] };
export type Parsed = { source: Source; workouts: InWorkout[]; unit_in_file: boolean; rows: number; skipped: number; warnings: string[] };

const STRONG_COLUMNS: Record<string, string> = {
  "Date": "date", "Workout Name": "workout", "Duration": "duration", "Exercise Name": "exercise", "Set Order": "order", "Weight": "weight", "Reps": "reps",
  "Distance": "distance", "Seconds": "seconds", "Notes": "notes", "Workout Notes": "workout_notes", "RPE": "rpe", "Set Type": "type",
  workout_name: "workout", exercise_name: "exercise", set_order: "order", workout_notes: "workout_notes", exercise_notes: "notes",
};
const HEVY_COLUMNS: Record<string, string> = {
  title: "workout", start_time: "date", end_time: "end", description: "workout_notes", exercise_title: "exercise", superset_id: "superset",
  exercise_notes: "notes", reps: "reps", weight_kg: "weight_kg", weight_lbs: "weight_lbs", duration_seconds: "seconds", distance_km: "distance_km",
  distance_miles: "distance_miles", rpe: "rpe", set_index: "order", set_type: "type",
  workout_title: "workout", exercise_name: "exercise", set_order: "order", notes: "workout_notes", weight: "weight_kg", distance: "distance_km",
};
const STRONG_NEEDS = ["Date", "Exercise Name", "Set Order", "Reps"], HEVY_NEEDS = ["title", "start_time", "exercise_title", "set_index"];
const WEIGHT_HEADER = /^weight\s*\((kg|kgs|lb|lbs)\)$/i;

/** Which app wrote the file: JSON is OpenWeight; a CSV is told by its column names (as the OpenWeight converters do). */
export function detect(text: string): { source: Source; rows?: string[][] } {
  const t = text.replace(/^﻿/, "").trimStart();
  if (t.startsWith("[") || t.startsWith("{")) return { source: "openweight" };
  const rows = readCsv(text);
  const head = new Set((rows[0] ?? []).map(h => h.trim()));
  const weight = head.has("Weight") || [...head].some(h => WEIGHT_HEADER.test(h));
  if (STRONG_NEEDS.every(h => head.has(h)) && weight) return { source: "strong", rows };
  if (HEVY_NEEDS.every(h => head.has(h))) return { source: "hevy", rows };
  throw new Error("That file isn't one Tavi can read. Choose the CSV that Strong or Hevy exports, or an OpenWeight JSON file.");
}

type Group = { start: Date; name: string; notes: string; seconds: number | null; exercises: Map<string, InSet[]> };
/** Rows to workouts: grouped by start time and workout name, exercises in the order they first appear. */
function collect(): { add: (start: Date, name: string, exercise: string, set: InSet | null, extra: { notes?: string; seconds?: number | null }) => void; done: () => InWorkout[] } {
  const groups = new Map<string, Group>();
  return {
    add(start, name, exercise, set, extra) {
      const key = `${start.toISOString()}|${name}`;
      let g = groups.get(key);
      if (!g) groups.set(key, g = { start, name, notes: "", seconds: extra.seconds ?? null, exercises: new Map() });
      if (!g.notes && extra.notes) g.notes = extra.notes;
      if (!set) return;
      const list = g.exercises.get(exercise) ?? [];
      // A note repeated on every row of an exercise (Hevy's exercise notes) is kept once.
      if (set.note && list.some(x => x.note === set.note)) set.note = "";
      list.push(set); g.exercises.set(exercise, list);
    },
    done: () => [...groups.values()].filter(g => g.exercises.size).sort((a, b) => a.start.getTime() - b.start.getTime())
      .map(g => ({ start: g.start, name: g.name, notes: g.notes, seconds: g.seconds, exercises: [...g.exercises].map(([name, sets]) => ({ name, sets })) })),
  };
}
const positive = (n: number | undefined) => n !== undefined && n > 0 ? n : null;
/** A set with something in it (reps, a weight, a time or a distance), or null: as the converters drop an empty set. */
function setOf(o: { kind: SetKind; weight?: number; unit: Unit | null; reps?: number; seconds?: number; metres?: number; rpe?: number; note?: string }): InSet | null {
  const weight = o.weight !== undefined && o.weight > 0 && o.weight <= 2000 ? o.weight : null;
  const reps = o.reps !== undefined && Number.isInteger(o.reps) && o.reps > 0 && o.reps <= 1000 ? o.reps : null;
  const seconds = o.seconds !== undefined && o.seconds > 0 && o.seconds <= 86400 ? Math.round(o.seconds) : null;
  const metres = o.metres !== undefined && o.metres > 0 && o.metres <= 1_000_000 ? Math.round(o.metres * 10) / 10 : null;
  if (weight === null && reps === null && seconds === null && metres === null) return null;
  const rpe = o.rpe !== undefined && o.rpe >= 1 && o.rpe <= 10 ? o.rpe : null;
  return { kind: o.kind, weight, unit: weight === null ? null : o.unit, reps, seconds, metres, rpe, note: (o.note ?? "").trim().slice(0, 500) };
}

function fromCsv(source: "strong" | "hevy", rows: string[][], tz: string): Parsed {
  const header = rows[0].map(h => h.trim()), names = source === "strong" ? STRONG_COLUMNS : HEVY_COLUMNS;
  const at = new Map<string, number>();
  let unitInFile = null as Unit | null;
  for (const [i, h] of header.entries()) {
    const w = WEIGHT_HEADER.exec(h);
    if (source === "strong" && w) { at.set("weight", i); unitInFile = w[1].toLowerCase().startsWith("kg") ? "kg" : "lb"; continue; }
    const key = names[h];
    if (key && !at.has(key)) at.set(key, i);
  }
  const out = collect(), warnings: string[] = [];
  let skipped = 0;
  const skip = (line: number, why: string) => { skipped++; if (warnings.length < 20) warnings.push(`Row ${line}: ${why}`); };
  for (let i = 1; i < rows.length; i++) {
    const get = (k: string) => { const j = at.get(k); return j === undefined ? "" : (rows[i][j] ?? "").trim(); };
    const date = get("date"), exercise = get("exercise").replace(/\s+/g, " ");
    if (!date || !exercise) { skip(i + 1, "no date or exercise name."); continue; }
    const start = parseWhen(date, tz);
    if (!start) { skip(i + 1, `a date Tavi can't read ("${date.slice(0, 40)}").`); continue; }
    let set: InSet | null;
    let seconds: number | null = null;
    if (source === "strong") {
      const kind = at.has("type") && get("type") ? setKindOf(get("type")) : /^[wdf]$/i.test(get("order")) ? setKindOf(get("order")) : "work";
      set = setOf({ kind, weight: num(get("weight")), unit: unitInFile, reps: num(get("reps")), seconds: num(get("seconds")), metres: num(get("distance")), rpe: num(get("rpe")), note: get("notes") });
      seconds = parseDuration(get("duration"));
    } else {
      const kg = positive(num(get("weight_kg"))), lb = positive(num(get("weight_lbs")));
      const km = positive(num(get("distance_km"))), mi = positive(num(get("distance_miles")));
      set = setOf({ kind: setKindOf(get("type")), weight: kg ?? lb ?? undefined, unit: kg !== null ? "kg" : lb !== null ? "lb" : null, reps: num(get("reps")), seconds: num(get("seconds")),
        metres: km !== null ? km * 1000 : mi !== null ? mi * 1609.344 : undefined, rpe: num(get("rpe")), note: get("notes") });
      const end = get("end") ? parseWhen(get("end"), tz) : null;
      if (end && end > start) seconds = Math.round((end.getTime() - start.getTime()) / 1000);
    }
    if (!set) skip(i + 1, "an empty set (no reps, weight, time or distance).");
    out.add(start, get("workout").slice(0, 120), exercise.slice(0, 200), set, { notes: get("workout_notes").slice(0, 5000), seconds });
  }
  return { source, workouts: out.done(), unit_in_file: source === "hevy" || unitInFile !== null, rows: rows.length - 1, skipped, warnings };
}

const DISTANCE: Record<string, number> = { m: 1, km: 1000, ft: 0.3048, mi: 1609.344, yd: 0.9144 };
const OW_TYPES: Record<string, SetKind> = { warmup: "warmup", dropset: "drop", failure: "failure" };
function fromOpenWeight(text: string, tz: string): Parsed {
  let data: unknown;
  try { data = JSON.parse(text.replace(/^﻿/, "")); } catch { throw new Error("That JSON file couldn't be read. Choose an OpenWeight workout file."); }
  const list: unknown[] = Array.isArray(data) ? data : data && typeof data === "object" && Array.isArray((data as { workouts?: unknown }).workouts) ? (data as { workouts: unknown[] }).workouts : [data];
  const out = collect(), warnings: string[] = [];
  let skipped = 0, routines = 0;
  list.forEach((w, i) => {
    const o = (w && typeof w === "object" ? w : {}) as Record<string, unknown>;
    if (Array.isArray(o.weeks) || (typeof o.date !== "string" && Array.isArray(o.exercises))) { routines++; return; }
    const start = typeof o.date === "string" ? parseWhen(o.date, tz) : null;
    if (!start || !Array.isArray(o.exercises)) { skipped++; if (warnings.length < 20) warnings.push(`Workout ${i + 1}: no date or exercises.`); return; }
    const name = typeof o.name === "string" ? o.name.slice(0, 120) : "", extra = { notes: typeof o.notes === "string" ? o.notes.slice(0, 5000) : "", seconds: typeof o.durationSeconds === "number" && o.durationSeconds > 0 ? Math.round(o.durationSeconds) : null };
    const exercises = (o.exercises as Record<string, unknown>[]).map((e, j) => ({ e, j })).sort((a, b) => (Number(a.e?.order) || a.j + 1) - (Number(b.e?.order) || b.j + 1));
    let any = false;
    for (const { e } of exercises) {
      const exName = typeof (e?.exercise as { name?: unknown })?.name === "string" ? ((e.exercise as { name: string }).name.trim().replace(/\s+/g, " ").slice(0, 200)) : "";
      if (!exName || !Array.isArray(e.sets)) continue;
      for (const s of e.sets as Record<string, unknown>[]) {
        const n = (k: string) => typeof s?.[k] === "number" ? s[k] as number : undefined;
        const unit = s?.unit === "lb" ? "lb" : "kg", dist = n("distance"), per = DISTANCE[String(s?.distanceUnit ?? "m")] ?? 1;
        const kind = s?.toFailure === true ? "failure" : OW_TYPES[String(s?.type ?? "").toLowerCase()] ?? "work";
        const set = setOf({ kind, weight: n("weight"), unit, reps: n("reps"), seconds: n("durationSeconds"), metres: dist !== undefined ? dist * per : undefined, rpe: n("rpe"), note: typeof s?.notes === "string" ? s.notes : "" });
        if (set) { out.add(start, name, exName, set, extra); any = true; }
      }
    }
    if (!any) { skipped++; if (warnings.length < 20) warnings.push(`Workout ${i + 1}: no sets with anything in them.`); }
  });
  if (routines) warnings.push(`${routines} routine or programme ${routines === 1 ? "entry was" : "entries were"} left out: only workouts are brought in.`);
  return { source: "openweight", workouts: out.done(), unit_in_file: true, rows: list.length, skipped, warnings };
}

/** Read a file of any of the three kinds into workouts, ready to match and preview. */
export function parseFile(text: string, tz = zone()): Parsed {
  if (!text.trim()) throw new Error("That file is empty.");
  const d = detect(text);
  return d.source === "openweight" ? fromOpenWeight(text, tz) : fromCsv(d.source, d.rows!, tz);
}

/* ---------- kilograms ---------- */
const LB = 0.45359237;
/** Kilograms, the app's only unit: kg as given (to 0.01); lb converted and rounded to 0.25 kg. */
export const toKg = (weight: number, unit: Unit) => unit === "kg" ? Math.round(weight * 100) / 100 : Math.round((weight * LB) / 0.25) * 0.25;

/* ---------- matching names to his library ---------- */
const EQUIPMENT_WORDS: [RegExp, (typeof EQUIPMENT)[number]][] = [
  [/\bbarbell\b/i, "barbell"], [/\bdumbbells?\b/i, "dumbbell"], [/\bcable\b/i, "cable"], [/\b(machine|smith|assisted|plate loaded)\b/i, "machine"],
  [/\bkettlebells?\b/i, "kettlebell"], [/\bbands?\b/i, "band"], [/\b(bodyweight|weighted)\b/i, "bodyweight"], [/\bez[ -]?bar\b/i, "ez bar"],
];
const equipmentFrom = (name: string) => { const inside = /\(([^)]*)\)/.exec(name)?.[1] ?? ""; return EQUIPMENT_WORDS.find(([re]) => re.test(inside))?.[1] ?? null; };
export type NameMatch = {
  name: string; sets: number; match: { id: string; name: string; equipment: string | null } | null;
  suggestions: { id: string; name: string; equipment: string | null; primary: string[] }[]; guess: { muscle: string | null; equipment: string | null };
};
/** The common names Strong, Hevy and other apps use, from the OpenWeight converters' exercise-mappings.json (app name to
 * their canonical name), with each canonical name pointed at the library exercise it is (Tavi's choice). */
const OW_CANONICAL: Record<string, string> = {
  "Barbell Bench Press (Flat)": "Bench Press", "Barbell Bench Press": "Bench Press", "Flat Barbell Bench Press": "Bench Press", "Bench Press (Barbell)": "Bench Press",
  "Barbell Incline Bench Press": "Incline Bench Press", "Incline Barbell Bench Press": "Incline Bench Press", "Incline Bench Press (Barbell)": "Incline Bench Press",
  "Barbell Squat": "Squat", "Back Squat": "Squat", "Back Squat (Barbell)": "Squat", "Barbell Back Squat": "Squat", "Squat (Barbell)": "Squat",
  "Barbell Front Squat": "Front Squat", "Front Squat (Barbell)": "Front Squat",
  "Barbell Deadlift": "Deadlift", "Conventional Deadlift": "Deadlift", "Conventional Deadlift (Barbell)": "Deadlift", "Deadlift (Barbell)": "Deadlift",
  "Barbell Romanian Deadlift": "Romanian Deadlift", "Romanian Deadlift (Barbell)": "Romanian Deadlift",
  "Overhead Press (Barbell)": "Overhead Press", "Barbell Overhead Press": "Overhead Press", "Standing Barbell Overhead Press": "Overhead Press", "Military Press": "Overhead Press", "Military Press (Barbell)": "Overhead Press",
  "Barbell Row": "Bent Over Row", "Bent Over Row (Barbell)": "Bent Over Row", "Barbell Bent Over Row": "Bent Over Row", "Bent-Over Barbell Row": "Bent Over Row",
  "Pull Up": "Pull-up", "Pull-Up": "Pull-up", "Pullup": "Pull-up", "Pull Ups": "Pull-up", "Pull-Up (Bodyweight)": "Pull-up",
  "Chin Up": "Chin-up", "Chin-Up": "Chin-up", "Chinup": "Chin-up", "Chin-Up (Bodyweight)": "Chin-up",
  "Lat Pulldown": "Lat Pulldown", "Lat Pulldown (Cable)": "Lat Pulldown", "Lat Pull Down": "Lat Pulldown",
  "Dumbbell Curl": "Bicep Curl", "Bicep Curl (Dumbbell)": "Bicep Curl", "Dumbbell Bicep Curl": "Bicep Curl",
  "Barbell Curl": "Barbell Curl", "Barbell Bicep Curl": "Barbell Curl", "Bicep Curl (Barbell)": "Barbell Curl",
  "Triceps Pushdown": "Tricep Pushdown", "Tricep Pushdown (Cable)": "Tricep Pushdown", "Triceps Pushdown (Cable)": "Tricep Pushdown", "Cable Tricep Pushdown": "Tricep Pushdown",
  "Dumbbell Lateral Raise": "Lateral Raise", "Lateral Raise (Dumbbell)": "Lateral Raise",
  "Dumbbell Shoulder Press": "Dumbbell Shoulder Press", "Shoulder Press (Dumbbell)": "Dumbbell Shoulder Press",
  "Leg Press": "Leg Press", "Leg Press (Machine)": "Leg Press", "Leg Extension": "Leg Extension", "Leg Extension (Machine)": "Leg Extension",
  "Leg Curl": "Leg Curl", "Leg Curl (Machine)": "Leg Curl", "Lying Leg Curl": "Leg Curl", "Lying Leg Curl (Machine)": "Leg Curl",
  "Cable Row": "Cable Row", "Seated Cable Row": "Cable Row", "Seated Row (Cable)": "Cable Row", "Face Pull": "Face Pull", "Face Pull (Cable)": "Face Pull",
  "Dip": "Dip", "Dips": "Dip", "Chest Dip": "Dip", "Tricep Dip": "Dip", "Dip (Bodyweight)": "Dip", "Hip Thrust (Barbell)": "Hip Thrust", "Barbell Hip Thrust": "Hip Thrust",
  "Plank": "Plank", "Ab Crunch": "Crunch", "Crunch": "Crunch", "Cable Crunch": "Cable Crunch", "Barbell Skull Crusher": "Skull Crusher", "Skull Crushers": "Skull Crusher",
  "Cable Fly": "Cable Fly", "Incline Dumbbell Press": "Incline Dumbbell Press", "Dumbbell Bench Press": "Dumbbell Bench Press", "Calf Raise": "Calf Raise",
  "Push Up": "Push-up", "Push-Up": "Push-up", "Pushup": "Push-up", "Push Ups": "Push-up", "Dumbbell Pullover": "Dumbbell Pullover",
};
const CANONICAL_ID: Record<string, string> = {
  "Bench Press": "barbell-bench-press-medium-grip", "Incline Bench Press": "barbell-incline-bench-press-medium-grip", "Squat": "barbell-squat", "Front Squat": "front-barbell-squat",
  "Deadlift": "barbell-deadlift", "Romanian Deadlift": "romanian-deadlift", "Overhead Press": "standing-military-press", "Bent Over Row": "bent-over-barbell-row",
  "Pull-up": "pullups", "Chin-up": "chin-up", "Lat Pulldown": "wide-grip-lat-pulldown", "Bicep Curl": "dumbbell-bicep-curl", "Barbell Curl": "barbell-curl",
  "Tricep Pushdown": "triceps-pushdown", "Lateral Raise": "side-lateral-raise", "Dumbbell Shoulder Press": "dumbbell-shoulder-press", "Leg Press": "leg-press",
  "Leg Extension": "leg-extensions", "Leg Curl": "lying-leg-curls", "Cable Row": "seated-cable-rows", "Face Pull": "face-pull", "Dip": "parallel-bar-dip",
  "Hip Thrust": "barbell-hip-thrust", "Plank": "plank", "Crunch": "crunches", "Cable Crunch": "cable-crunch", "Skull Crusher": "lying-triceps-press",
  "Cable Fly": "flat-bench-cable-flyes", "Incline Dumbbell Press": "incline-dumbbell-press", "Dumbbell Bench Press": "dumbbell-bench-press", "Calf Raise": "standing-calf-raises",
  "Push-up": "pushups", "Dumbbell Pullover": "straight-arm-dumbbell-pullover",
};
const APP_NAMES = new Map(Object.entries(OW_CANONICAL).map(([name, canonical]) => [plain(name), CANONICAL_ID[canonical]]));
/** Names that are exactly an exercise's name, then those that are exactly one of its spoken names (a name always wins
 * over a spoken name; null where two exercises share one). */
function exactNames() {
  const rows = db.prepare("SELECT id, name, aliases_json FROM training_exercises").all() as { id: string; name: string; aliases_json: string }[];
  const names = new Map<string, string | null>(), spoken = new Map<string, string | null>();
  const put = (map: Map<string, string | null>, key: string, id: string) => { if (!key) return; const was = map.get(key); map.set(key, was === undefined || was === id ? id : null); };
  for (const r of rows) { put(names, plain(r.name), r.id); for (const a of JSON.parse(r.aliases_json) as string[]) put(spoken, plain(a), r.id); }
  for (const [key, id] of spoken) if (!names.has(key)) names.set(key, id);
  return names;
}
/** Each exercise name in the file with the library exercise it will be, only when that is certain: exactly an
 * exercise's name or spoken name, a common app name from the OpenWeight table, or the finder being certain. Up to 5 to
 * choose from otherwise, and a guess at the main muscle and equipment for adding it as his own. */
export function matchNames(workouts: readonly InWorkout[]): NameMatch[] {
  ensureLibrary();
  const counts = new Map<string, number>(), exact = exactNames();
  for (const w of workouts) for (const e of w.exercises) counts.set(e.name, (counts.get(e.name) ?? 0) + e.sets.length);
  return [...counts].map(([name, sets]) => {
    const f = findExercise(name);
    const sure = exact.get(plain(name)) ?? APP_NAMES.get(plain(name)) ?? (f.certain ? f.best?.id : undefined);
    const e = sure ? getExercise(sure) : null;
    const suggestions = [f.best, ...f.others].filter(Boolean).slice(0, 5).map(x => ({ id: x!.id, name: x!.name, equipment: x!.equipment, primary: x!.primary }));
    if (e && !suggestions.some(x => x.id === e.id)) suggestions.unshift({ id: e.id, name: e.name, equipment: e.equipment, primary: e.primary });
    return { name, sets, match: e ? { id: e.id, name: e.name, equipment: e.equipment } : null, suggestions: suggestions.slice(0, 5),
      guess: { muscle: (e ?? f.best)?.primary[0] ?? null, equipment: equipmentFrom(name) ?? (e ?? f.best)?.equipment ?? null } };
  });
}

/* ---------- duplicates ---------- */
const minuteKey = (at: Date | string, first: string) => `${new Date(at).toISOString().slice(0, 16)}|${first}`;
/** A session already in: the same start time to the minute and the same first exercise. */
function sessionsIn(): Set<string> {
  const rows = db.prepare("SELECT s.started_at, (SELECT exercise FROM training_sets t WHERE t.session = s.id ORDER BY position, rowid LIMIT 1) AS first FROM training_sessions s").all() as { started_at: string; first: string | null }[];
  return new Set(rows.filter(r => r.first).map(r => minuteKey(r.started_at, r.first!)));
}

/* ---------- preview ---------- */
const days = (workouts: readonly InWorkout[], tz: string) => workouts.length ? { from: localDay(workouts[0].start, tz), to: localDay(workouts.at(-1)!.start, tz) } : { from: null, to: null };
/** What a file holds, before anything is saved: sessions and sets, the days they cover, the unit question, every name
 * with its match, and how many sessions are already in (counted from the names matched so far). */
export function previewImport(input: unknown) {
  const o = z.object({ text: z.string(), file_name: z.string().max(300).optional(), unit: z.enum(["kg", "lb"]).optional() }).strict().parse(input);
  const tz = zone(), parsed = parseFile(o.text, tz), names = matchNames(parsed.workouts);
  const known = new Map(names.filter(n => n.match).map(n => [n.name, n.match!.id])), have = sessionsIn();
  const duplicates = parsed.workouts.filter(w => known.has(w.exercises[0].name) && have.has(minuteKey(w.start, known.get(w.exercises[0].name)!))).length;
  const sets = parsed.workouts.reduce((n, w) => n + w.exercises.reduce((k, e) => k + e.sets.length, 0), 0);
  return {
    source: parsed.source, source_name: SOURCE_NAMES[parsed.source], file_name: o.file_name ?? "", needs_unit: !parsed.unit_in_file, unit: parsed.unit_in_file ? null : o.unit ?? null,
    sessions: parsed.workouts.length, sets, ...days(parsed.workouts, tz), duplicates, rows: parsed.rows, skipped_rows: parsed.skipped, warnings: parsed.warnings, names,
  };
}
export type ImportPreview = ReturnType<typeof previewImport>;

/* ---------- import ---------- */
const CHOICE = z.union([
  z.object({ exercise: z.string().regex(EXERCISE_ID) }).strict(),
  z.object({ own: z.object({ muscle: MUSCLE, equipment: z.enum(EQUIPMENT).optional() }).strict() }).strict(),
]);
export const IMPORT_INPUT = z.object({
  text: z.string(), file_name: z.string().max(300).optional(), unit: z.enum(["kg", "lb"]).optional(), choices: z.record(z.string().max(300), CHOICE).optional(),
}).strict();
const ownByName = (name: string) => (db.prepare("SELECT id, name FROM training_exercises WHERE source = 'own'").all() as { id: string; name: string }[]).find(e => plain(e.name) === plain(name))?.id ?? null;

/** Bring a file's sessions in as one batch: every name resolved (his choice, or a certain match), weights in kg,
 * sessions already in skipped, the same day facts a logged session writes, and never a routine's progression rules. */
export function importFile(input: unknown, now = new Date()) {
  const o = IMPORT_INPUT.parse(input), tz = zone(), parsed = parseFile(o.text, tz);
  if (!parsed.workouts.length) throw new Error("No workouts were found in that file.");
  if (!parsed.unit_in_file && !o.unit) throw new Error("Say which unit the weights in this file are in: kg or lb.");
  const names = matchNames(parsed.workouts), choices = o.choices ?? {};
  const open = names.filter(n => !choices[n.name] && !n.match);
  if (open.length) throw new Error(`Choose an exercise for every name first: ${open.slice(0, 5).map(n => n.name).join(", ")}${open.length > 5 ? ` and ${open.length - 5} more` : ""}.`);
  // His choices first, checked; then his own exercises for the names he chose to add.
  const ids = new Map<string, string>(), make: { name: string; muscle: string; equipment?: string }[] = [];
  for (const n of names) {
    const c = choices[n.name];
    if (!c) ids.set(n.name, n.match!.id);
    else if ("exercise" in c) ids.set(n.name, mustExercise(c.exercise).id);
    else make.push({ name: n.name, muscle: c.own.muscle, ...(c.own.equipment ? { equipment: c.own.equipment } : {}) });
  }
  const unit: Unit | null = parsed.unit_in_file ? null : o.unit!;
  const have = sessionsIn(), batch = newId("trimp");
  const addSession = db.prepare("INSERT INTO training_sessions(id,started_at,ended_at,local_day,name,notes,routine_ref,state) VALUES(?,?,?,?,?,?,NULL,'done')");
  const addSetRow = db.prepare("INSERT INTO training_sets(id,session,exercise,position,kind,kg,reps,effort,seconds,metres,done_at,note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
  const mark = db.prepare("INSERT INTO training_imported(session, batch) VALUES(?, ?)");
  const added: string[] = [];
  let sets = 0, skipped = 0;
  db.exec("SAVEPOINT training_import");
  try {
    for (const m of make) {
      const name = m.name.length >= 2 ? m.name.slice(0, 80) : `${m.name} exercise`;
      ids.set(m.name, ownByName(name) ?? addOwnExercise({ name, muscles: [m.muscle], ...(m.equipment ? { equipment: m.equipment } : {}) }).id);
    }
    db.prepare("INSERT INTO training_imports(id,at,source,file_name,unit,sessions,sets,skipped) VALUES(?,?,?,?,?,0,0,0)").run(batch, now.toISOString(), parsed.source, (o.file_name ?? "").slice(0, 200), unit ?? "file");
    for (const w of parsed.workouts) {
      const key = minuteKey(w.start, ids.get(w.exercises[0].name)!);
      if (have.has(key)) { skipped++; continue; }
      have.add(key);
      const id = newId("trs"), start = w.start.toISOString(), exercises = new Map<string, Exercise | null>();
      addSession.run(id, start, w.seconds ? new Date(w.start.getTime() + w.seconds * 1000).toISOString() : null, localDay(w.start, tz), w.name, w.notes);
      let position = 0;
      for (const e of w.exercises) {
        const exercise = ids.get(e.name)!;
        if (!exercises.has(exercise)) exercises.set(exercise, getExercise(exercise));
        for (const s of e.sets) {
          const kg = s.weight === null ? null : toKg(s.weight, s.unit ?? unit ?? "kg");
          addSetRow.run(newId("tset"), id, exercise, ++position, s.kind, kg !== null && kg > 1000 ? null : kg, s.reps, s.rpe, s.seconds, s.metres, start, s.note);
          sets++;
        }
      }
      mark.run(id, batch);
      added.push(id);
    }
    for (const id of added) refreshFact(id); // the same day fact a finished workout writes; no progression rule runs
    if (added.length) db.prepare("UPDATE training_imports SET sessions = ?, sets = ?, skipped = ? WHERE id = ?").run(added.length, sets, skipped, batch);
    else db.prepare("DELETE FROM training_imports WHERE id = ?").run(batch);
    db.exec("RELEASE training_import");
  } catch (error) { db.exec("ROLLBACK TO training_import; RELEASE training_import"); throw error; }
  if (added.length || make.length) changed("training");
  return {
    batch: added.length ? batch : null, sessions: added.length, sets, skipped, own_added: make.length, ...days(parsed.workouts, tz),
    words: added.length ? `Brought in ${added.length} ${added.length === 1 ? "session" : "sessions"} and ${sets} ${sets === 1 ? "set" : "sets"} from ${SOURCE_NAMES[parsed.source]}.${skipped ? ` ${skipped} already in ${skipped === 1 ? "was" : "were"} left out.` : ""}`
      : `Nothing new: ${skipped === 1 ? "the session was" : `all ${skipped} sessions were`} already in.`,
  };
}

/** The imports so far, newest first, with how many of each batch's sessions are still here. */
export function listImports() {
  type Row = { id: string; at: string; source: Source; file_name: string; unit: string; sessions: number; sets: number; skipped: number; undone_at: string | null; still: number };
  const rows = db.prepare("SELECT i.*, (SELECT COUNT(*) FROM training_imported x WHERE x.batch = i.id) AS still FROM training_imports i ORDER BY at DESC").all() as Row[];
  return rows.map(r => ({ ...r, source_name: SOURCE_NAMES[r.source] ?? r.source }));
}
/** Undo an import: every session it added that is still here goes, with its day facts. His own exercises it added stay. */
export function undoImport(id: string) {
  const row = db.prepare("SELECT * FROM training_imports WHERE id = ?").get(id) as { id: string; undone_at: string | null; source: Source } | undefined;
  if (!row) throw new Error("That import is no longer here.");
  if (row.undone_at) throw new Error("That import has already been taken back.");
  const sessions = (db.prepare("SELECT session FROM training_imported WHERE batch = ?").all(id) as { session: string }[]).map(r => r.session);
  db.exec("SAVEPOINT training_unimport");
  try {
    for (const s of sessions) { removeFactsFor("training", s); db.prepare("DELETE FROM training_sessions WHERE id = ?").run(s); }
    db.prepare("UPDATE training_imports SET undone_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    db.exec("RELEASE training_unimport");
  } catch (error) { db.exec("ROLLBACK TO training_unimport; RELEASE training_unimport"); throw error; }
  changed("training");
  return { removed: sessions.length, words: `Took back the ${SOURCE_NAMES[row.source] ?? "file's"} import: ${sessions.length} ${sessions.length === 1 ? "session" : "sessions"} removed.` };
}

/* ---------- export ---------- */
export const FORMATS = ["openweight", "routines", "strong_csv", "sets_csv", "weight_csv"] as const;
export type Format = (typeof FORMATS)[number];
export const FORMAT_NAMES: Record<Format, string> = {
  openweight: "Workouts, OpenWeight JSON", routines: "Routines, OpenWeight programmes", strong_csv: "Workouts, Strong-layout CSV", sets_csv: "Workouts, one row per set (CSV)", weight_csv: "Body weight (CSV)",
};
export type Span = { from?: string; to?: string };
const checkSpan = (o: Span) => {
  for (const d of [o.from, o.to]) if (d !== undefined && !isDay(d)) throw new Error("Write the days as 2026-12-07.");
  if (o.from && o.to && o.from > o.to) throw new Error("The first day comes after the last.");
  return { from: o.from ?? "0000-01-01", to: o.to ?? "9999-12-31" };
};
/** A time in his own zone with its offset: 2026-12-02T18:30:00+11:00. */
export function isoLocal(at: string | Date, tz = zone()) {
  const d = new Date(at), p = partsIn(d, tz), off = offsetMinutes(d, tz), a = Math.abs(off);
  return `${p.ymd}T${pad(p.h)}:${pad(p.mi)}:${pad(d.getUTCSeconds())}${off >= 0 ? "+" : "-"}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}
/** His finished workouts in the days asked, each with its ticked sets grouped by exercise in order of first position. */
function workoutsIn(o: Span) {
  const { from, to } = checkSpan(o);
  ensureLibrary();
  const sessions = db.prepare("SELECT * FROM training_sessions WHERE state = 'done' AND local_day >= ? AND local_day <= ? ORDER BY started_at, rowid").all(from, to) as Session[];
  const setsOf = db.prepare("SELECT * FROM training_sets WHERE session = ? AND done_at IS NOT NULL ORDER BY position, rowid");
  const cache = new Map<string, Exercise | null>();
  const exercise = (id: string) => { if (!cache.has(id)) cache.set(id, getExercise(id)); return cache.get(id)!; };
  return sessions.map(s => {
    const groups = new Map<string, SetRow[]>();
    for (const set of setsOf.all(s.id) as SetRow[]) groups.set(set.exercise, [...(groups.get(set.exercise) ?? []), set]);
    return { session: s, exercises: [...groups].map(([id, sets]) => ({ id, exercise: exercise(id), sets })) };
  }).filter(w => w.exercises.length);
}
const OW_EQUIPMENT: Record<string, string> = { "ez bar": "ez-bar", band: "resistance-band" };
const CATEGORY: Record<string, string> = {
  chest: "chest", lats: "back", "middle back": "back", "lower back": "back", traps: "back", shoulders: "shoulders", biceps: "arms", triceps: "arms", forearms: "arms",
  quadriceps: "legs", hamstrings: "legs", glutes: "legs", calves: "legs", adductors: "legs", abductors: "legs", abdominals: "core",
};
const owExercise = (e: Exercise | null, id: string) => {
  if (!e) return { name: id };
  const category = e.kind === "cardio" ? "cardio" : CATEGORY[e.primary[0] ?? ""];
  return { name: e.name, ...(e.equipment ? { equipment: OW_EQUIPMENT[e.equipment] ?? e.equipment } : {}), ...(category ? { category } : {}), ...(e.primary.length + e.secondary.length ? { musclesWorked: [...e.primary, ...e.secondary] } : {}) };
};
const OW_KIND: Record<SetKind, string> = { warmup: "warmup", work: "working", drop: "dropset", failure: "failure" };
/** OpenWeight workout logs (workout-log.schema.json), one per finished workout: weights in kg, per-hand weights left
 * as each hand's (the exercise's notes say so), only ticked sets. */
export function exportOpenWeight(o: Span = {}) {
  return workoutsIn(o).map(({ session: s, exercises }) => ({
    date: isoLocal(s.started_at),
    ...(s.name ? { name: s.name.slice(0, 200) } : {}),
    ...(s.notes ? { notes: s.notes.slice(0, 10000) } : {}),
    ...(s.ended_at ? { durationSeconds: Math.max(0, Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 1000)) } : {}),
    ...(s.routine_ref ? { templateId: s.routine_ref } : {}),
    exercises: exercises.map((x, i) => ({
      exercise: owExercise(x.exercise, x.id), order: i + 1,
      ...(x.exercise?.per_side ? { notes: "Weights are for each hand." } : {}),
      sets: x.sets.map(set => ({
        ...(set.reps !== null ? { reps: set.reps } : {}),
        ...(set.kg !== null ? { weight: set.kg, unit: "kg" } : {}),
        ...(set.seconds !== null ? { durationSeconds: set.seconds } : {}),
        ...(set.metres !== null ? { distance: set.metres, distanceUnit: "m" } : {}),
        ...(set.effort !== null ? { rpe: set.effort } : {}),
        type: OW_KIND[set.kind], ...(set.kind === "failure" ? { toFailure: true } : {}),
        ...(set.note ? { notes: set.note.slice(0, 1000) } : {}),
      })),
    })),
  }));
}
/** His routines as OpenWeight programmes (program.schema.json): a routine is a programme of one repeating week, each
 * of its days a workout template, each exercise's next targets as its sets, its rule and why in the notes. The rules
 * themselves have no place in the format: Tavi works them out again after each workout. */
export function exportRoutines() {
  return listRoutines().routines.map(r => routineView(r.id)).map(v => {
    const workouts = v.days.filter(d => d.slots.length).map(d => ({
      name: d.name.slice(0, 200),
      ...(d.weekdays.length === 1 ? { day: ((d.weekdays[0] + 6) % 7) + 1 } : {}),
      ...(d.weekdays.length > 1 ? { notes: `On ${d.weekdays.map(w => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][w]).join(", ")}.` } : {}),
      exercises: d.slots.map((s, i) => ({
        exercise: owExercise(getExercise(s.exercise.id), s.exercise.id), order: i + 1,
        notes: `${s.rule_name}. ${s.next.why}${s.exercise.per_side ? " Weights are for each hand." : ""}`.trim().slice(0, 5000),
        ...(s.superset ? { supersetId: s.superset.charCodeAt(0) - 64 } : {}),
        sets: s.next.sets.map(t => ({
          ...(s.reps_max && s.reps_max > t.reps && !t.amrap ? { targetRepsMin: s.reps, targetRepsMax: s.reps_max } : { targetReps: t.reps }),
          ...(t.kg !== null ? { targetWeight: t.kg, unit: "kg" } : {}),
          restSeconds: s.rest, type: t.amrap ? "amrap" : "working",
        })),
      })),
    }));
    if (!workouts.length) return null;
    return {
      name: v.routine.name.slice(0, 200),
      description: [v.routine.notes, `${v.routine.words}.`].filter(Boolean).join(" ").slice(0, 50000),
      tags: [v.routine.active ? "active" : v.routine.archived ? "put away" : "routine"],
      weeks: [{ name: "Each week", workouts }],
    };
  }).filter(Boolean);
}
/** A CSV field: quoted when it holds a comma, a quote, a line break or spaces at its ends. */
const cell = (v: string | number | null | undefined) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows: (string | number | null | undefined)[][]) => rows.map(r => r.map(cell).join(",")).join("\r\n") + "\r\n";
export const STRONG_HEADER = ["Date", "Workout Name", "Duration", "Exercise Name", "Set Order", "Weight", "Reps", "Distance", "Seconds", "Notes", "Workout Notes", "RPE"];
const localStamp = (at: string) => { const p = partsIn(new Date(at)); return `${p.ymd} ${pad(p.h)}:${pad(p.mi)}:${pad(new Date(at).getUTCSeconds())}`; };
const durationText = (s: Session) => {
  if (!s.ended_at) return "";
  const m = Math.max(0, Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};
type Rows = (string | number | null)[][];
/** Strong's own export layout (the 12 columns its CSV has), so apps that read Strong files can read his. Weights in
 * kg; work sets are numbered, a warm-up, drop or failure set is W, D or F in Set Order. */
function strongRows(o: Span): Rows {
  const rows: Rows = [STRONG_HEADER];
  for (const { session: s, exercises } of workoutsIn(o)) for (const x of exercises) {
    let n = 0;
    for (const set of x.sets) rows.push([localStamp(s.started_at), s.name || "Workout", durationText(s), x.exercise?.name ?? x.id, set.kind === "work" ? ++n : set.kind === "warmup" ? "W" : set.kind === "drop" ? "D" : "F",
      set.kg ?? 0, set.reps ?? 0, set.metres ?? 0, set.seconds ?? 0, set.note, s.notes, set.effort]);
  }
  return rows;
}
/** One row per ticked set, every field the app keeps, in kg and metres. */
function setRows(o: Span): Rows {
  const rows: Rows = [["date", "time", "workout", "minutes", "exercise", "set", "kind", "kg", "reps", "rpe", "seconds", "metres", "weight_is_each_hand", "note", "workout_notes"]];
  for (const { session: s, exercises } of workoutsIn(o)) {
    const p = partsIn(new Date(s.started_at)), minutes = s.ended_at ? Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 60000) : null;
    for (const x of exercises) x.sets.forEach((set, i) => rows.push([s.local_day, `${pad(p.h)}:${pad(p.mi)}`, s.name, minutes, x.exercise?.name ?? x.id, i + 1, set.kind, set.kg, set.reps, set.effort, set.seconds, set.metres,
      x.exercise?.per_side ? "yes" : "no", set.note, s.notes]));
  }
  return rows;
}
/** Every weighing with the smoothed trend on its day. */
function weightRows(o: Span): Rows {
  const { from, to } = checkSpan(o), all = weightsBetween("2000-01-01", to < "9999-12-31" ? to : localDay());
  const trend = new Map(weightTrend(all).map(p => [p.day, p.trend]));
  return [["date", "kg", "trend_kg"], ...all.filter(w => w.day >= from && w.day <= to).map(w => [w.day, w.kg, trend.get(w.day) ?? null])];
}
export const exportStrongCsv = (o: Span = {}) => csv(strongRows(o));
export const exportSetsCsv = (o: Span = {}) => csv(setRows(o));
export const exportWeightCsv = (o: Span = {}) => csv(weightRows(o));
/** A file to hand him: its name, type, text, and how many workouts, routines, sets or weighings it holds. */
export function exportFile(format: Format, o: Span = {}, now = new Date()) {
  const stamp = localDay(now);
  const json = (name: string, list: unknown[], what: string) => ({ name, type: "application/json", text: JSON.stringify(list, null, 2) + "\n", count: list.length, what });
  const table = (name: string, rows: Rows, what: string) => ({ name, type: "text/csv", text: csv(rows), count: rows.length - 1, what });
  if (format === "openweight") return json(`tavi-workouts-${stamp}.json`, exportOpenWeight(o), "workouts");
  if (format === "routines") return json(`tavi-routines-${stamp}.json`, exportRoutines(), "routines");
  if (format === "strong_csv") return table(`tavi-workouts-strong-${stamp}.csv`, strongRows(o), "sets");
  if (format === "sets_csv") return table(`tavi-sets-${stamp}.csv`, setRows(o), "sets");
  return table(`tavi-body-weight-${stamp}.csv`, weightRows(o), "weighings");
}

// Reading the Watch's daily packet, in any of its three shapes, into days of figures; then checking each figure against
// the range a real one falls in. No database here (packet.ts keeps what this gives; the history import's dry run uses
// the date reading without opening anything).
//
// 1. Tavi's own packet, JSON: { day, sleep: {...}, resting_pulse, hrv_ms, steps, ..., workouts: [...] }, or a list of
//    them, or { days: [...] }. Every field optional; unknown names counted and ignored.
// 2. Health Auto Export's JSON: { data: { metrics: [{ name, units, data: [{ date, qty, ... }] }], workouts: [...] } }.
//    Only the public shape of what that app sends is used; nothing of its own code.
// 3. Plain lines, name=value (or name: value), for a Shortcut built by hand: steps=8,421, sleep_asleep=6h 40m. A line
//    day=... starts the figures for that day; workout_type=... starts a workout.
// Values are read loosely: "8,421", "52 bpm", "6h 40m", "6:40", "402 min", "82.4 kg", "97%", and dates as Shortcuts
// prints them ("8 Dec 2026", "8/12/2026", "Dec 8, 2026 at 6:12 am", ISO, "today", "yesterday").
import {
  ALIASES, DAILY_TOTALS, FIELDS, SLEEP_MAX, SLEEP_PARTS, WORKOUT_ALIASES, WORKOUT_RANGE, nameOf, workoutName,
  type FieldName, type PacketDay, type Sleep, type SleepPart, type Workout,
} from "./watch-shape.js";
import { nights, stageOf, type Piece } from "./sleep.js";

/** What "today" is and the instant of a local wall-clock time, from his time zone (time.ts), passed in by the caller. */
export type Clock = { today: string; at: (day: string, h: number, m: number) => number };
export type Shape = "packet" | "auto_export" | "lines";
/** A packet read: its days, and how many names were not known (each counted, none an error). */
export type Parsed = { shape: Shape; days: PacketDay[]; unknown: number; notes?: string[] };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (day: string, n: number) => { const [y, m, d] = day.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const realDay = (y: number, m: number, d: number) => {
  if (y < 100) y += 2000;
  const day = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const t = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === day ? day : null;
};

/* ---------- values ---------- */

/** The first number in a value and what follows it: "8,421 steps" is 8421 and "steps"; "82,4 kg" is 82.4. */
export function numberAndUnit(raw: unknown): { n: number; unit: string } | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? { n: raw, unit: "" } : null;
  if (typeof raw !== "string") return null;
  const s = raw.replace(/[  ]/g, " ").trim();
  const m = /[-+−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:[.,]\d+)?|[-+]?\.\d+/.exec(s);
  if (!m) return null;
  let text = m[0].replace("−", "-");
  text = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) ? text.replace(/,/g, "") : text.replace(",", ".");
  const n = Number(text);
  return Number.isFinite(n) ? { n, unit: s.slice(m.index + m[0].length).trim().toLowerCase() } : null;
}

/**
 * A length of time in minutes: "6h 40m", "6 hr 40 min", "402 min", "24000 s", "6.5 h", and clock text as Shortcuts
 * prints a duration: "6:12:30" is 6 h 12 min 30 s; "45:00" is 45 min (minutes and seconds, what it prints under an
 * hour), read as hours and minutes only for a field that is a night's total (hours) or with an hours unit ("6:40 h").
 * bare: a number with no unit.
 */
export function minutesOf(raw: unknown, o: { hours?: boolean } = {}): { min: number; bare: boolean } | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? { min: raw, bare: true } : null;
  if (typeof raw !== "string") return null;
  const s = raw.replace(/[  ]/g, " ").trim().toLowerCase();
  if (!s) return null;
  const clock = /^(\d{1,3}):(\d{2})(?::(\d{2}))?\s*([a-z]*)$/.exec(s);
  if (clock) {
    const [a, b, c] = [Number(clock[1]), Number(clock[2]), Number(clock[3] ?? 0)];
    if (clock[3] !== undefined) return { min: a * 60 + b + c / 60, bare: false };
    const hours = /^(h|hr|hrs|hour|hours)$/.test(clock[4]) || (clock[4] === "" && o.hours === true);
    return { min: hours ? a * 60 + b : a + b / 60, bare: false };
  }
  let total = 0, units = 0, found = 0;
  for (const m of s.matchAll(/(\d+(?:[.,]\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)?(?![a-z])/g)) {
    const n = Number(m[1].replace(",", ".")), u = m[2] ?? "";
    found++;
    if (!u) { total += n; continue; }
    units++;
    total += /^d/.test(u) ? n * 1440 : /^h/.test(u) ? n * 60 : /^m/.test(u) ? n : n / 60;
  }
  if (!found) return null;
  return { min: total, bare: units === 0 };
}

/** A figure's value in Tavi's unit, from what was sent: kilometres and miles to metres, kJ to Calories, pounds to kg. */
export function fieldValue(name: FieldName, raw: unknown, units = ""): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const p = numberAndUnit(raw);
  if (!p) return Number.NaN;
  const unit = `${p.unit} ${units}`.trim().toLowerCase();
  let n = p.n;
  switch (name) {
    case "distance_m":
      if (/\bkm\b|kilomet/.test(unit)) n *= 1000;
      else if (/\bmi\b|mile/.test(unit)) n *= 1609.344;
      else if (!/\bm\b|met/.test(unit) && n < 200) n *= 1000; // a bare small number is kilometres
      break;
    case "active_kcal": if (/kj|kilojoule/.test(unit)) n /= 4.184; break;
    case "weight_kg": if (/\blbs?\b|pound/.test(unit)) n *= 0.45359237; break;
    case "blood_oxygen_pct": if (n > 0 && n <= 1) n *= 100; break;
    case "wrist_temp": if (/°?f\b|fahrenheit/.test(unit) && n > 50) n = (n - 32) * 5 / 9; break;
    case "wrist_temp_delta": if (/°?f\b|fahrenheit/.test(unit)) n = n * 5 / 9; break;
    // The recovery measure in seconds (a Shortcut with its Unit left as seconds sends 0.048): to ms, never dropped.
    case "hrv_ms": if (/(^|\s)(s|sec|secs|second|seconds)(\s|$)/.test(unit) || (n > 0 && n < 1)) n *= 1000; break;
    case "exercise_min": { const t = minutesOf(raw); if (t) n = t.bare && t.min > 1440 ? t.min / 60 : t.min; break; }
  }
  return n;
}

/* ---------- dates ---------- */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const month = (word: string) => { const i = MONTHS.indexOf(word.slice(0, 3).toLowerCase()); return i < 0 ? null : i + 1; };
/** The time of day in a date: "6:12 am", "18:12", "06:12:30". */
function timeIn(s: string): { h: number; m: number; s: number } | null {
  const t = /(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?/i.exec(s);
  if (!t) return null;
  let h = Number(t[1]);
  const half = t[4]?.toLowerCase().replace(/\./g, "");
  if (half === "pm" && h < 12) h += 12;
  if (half === "am" && h === 12) h = 0;
  return h > 23 || Number(t[2]) > 59 ? null : { h, m: Number(t[2]), s: Number(t[3] ?? 0) };
}

/**
 * A date (and time, when one is given), as Shortcuts, Health Auto Export or Apple's export write it. day: the date as
 * written. ms: the instant, from the offset written with it, or as his local time when there is none (null: no time).
 */
export function whenOf(raw: unknown, clock?: Clock): { day: string; ms: number | null } | null {
  if (typeof raw !== "string") return null;
  const s = raw.replace(/[  ]/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?/.exec(s);
  let day: string | null = null, time: { h: number; m: number; s: number } | null = null, offset: number | null = null;
  if (iso) {
    day = realDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (iso[4] !== undefined) time = { h: Number(iso[4]), m: Number(iso[5]), s: Number(iso[6] ?? 0) };
    if (iso[7]) offset = iso[7] === "Z" ? 0 : (iso[7][0] === "-" ? -1 : 1) * (Number(iso[7].slice(1, 3)) * 60 + Number(iso[7].slice(-2)));
  } else {
    const low = s.toLowerCase();
    if (clock && /^(today|now)\b/.test(low)) day = clock.today;
    else if (clock && /^yesterday\b/.test(low)) day = addDays(clock.today, -1);
    else {
      const dmy = /(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?,?\s+(\d{4})/i.exec(s);
      const mdy = /([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i.exec(s);
      const num = /(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})/.exec(s);
      if (dmy && month(dmy[2])) day = realDay(Number(dmy[3]), month(dmy[2])!, Number(dmy[1]));
      else if (mdy && month(mdy[1])) day = realDay(Number(mdy[3]), month(mdy[1])!, Number(mdy[2]));
      else if (num) {
        const a = Number(num[1]), b = Number(num[2]);
        day = b > 12 ? realDay(Number(num[3]), a, b) : realDay(Number(num[3]), b, a); // day first, as in Australia
      }
    }
    if (day) {
      const rest = s.replace(/^.*?\d{4}/, "");
      time = timeIn(/^(today|now|yesterday)\b/i.test(s) ? s : rest);
      const off = /(?:gmt|utc)?\s*([+-])(\d{2}):?(\d{2})\s*$/i.exec(rest);
      if (off && time) offset = (off[1] === "-" ? -1 : 1) * (Number(off[2]) * 60 + Number(off[3]));
    }
  }
  if (!day) return null;
  if (!time) return { day, ms: null };
  const [y, mo, d] = day.split("-").map(Number);
  const ms = offset !== null ? Date.UTC(y, mo - 1, d, time.h, time.m, time.s) - offset * 60_000
    : clock ? clock.at(day, time.h, time.m) + time.s * 1000 : null;
  return { day, ms };
}
const instant = (raw: unknown, clock?: Clock) => { const w = whenOf(raw, clock); return w?.ms != null ? new Date(w.ms).toISOString() : undefined; };

/* ---------- sleep and workouts from loose parts ---------- */

/**
 * A night's parts as sent: minutes, or a length with its unit. In hand-built lines (guess) a bare number's unit is
 * decided once for the night from its largest part: over 1440 it is seconds (a night in minutes is never that long),
 * under 24 it is hours, else minutes. In Tavi's own JSON a bare number is minutes, as its names say.
 */
function sleepOf(parts: Partial<Record<SleepPart | "start" | "end", unknown>>, clock?: Clock, units = "", guess = false): Sleep | undefined {
  // A night's total (asleep, in bed) written as clock text is hours and minutes; a stage's is minutes and seconds.
  const read = SLEEP_PARTS.map(k => [k, parts[k] === undefined || parts[k] === "" || parts[k] === null ? null : minutesOf(parts[k], { hours: k === "asleep_min" || k === "in_bed_min" })] as const);
  const bare = read.filter(([, v]) => v?.bare).map(([, v]) => v!.min);
  const unit = /^h|hour|hr/.test(units.toLowerCase()) ? 60 : /^s|sec/.test(units.toLowerCase()) ? 1 / 60
    : !guess || !bare.length ? 1 : Math.max(...bare) > 1440 ? 1 / 60 : Math.max(...bare) < 24 ? 60 : 1;
  const out: Sleep = {};
  for (const [k, v] of read) if (v) out[k] = v.bare ? v.min * unit : v.min;
  const start = instant(parts.start, clock), end = instant(parts.end, clock);
  if (start) out.start = start;
  if (end) out.end = end;
  return Object.keys(out).length ? out : undefined;
}
function workoutOf(o: Record<string, unknown>, clock?: Clock): Workout {
  const w: Workout = { type: workoutName(String(o.type ?? "Workout")) };
  const start = instant(o.start, clock), end = instant(o.end, clock);
  if (start) w.start = start;
  if (end) w.end = end;
  const len = minutesOf(o.minutes);
  if (len) w.minutes = len.bare && len.min > 1440 ? len.min / 60 : len.min;
  const kcal = o.active_kcal === undefined ? null : fieldValue("active_kcal", o.active_kcal);
  if (kcal !== null && Number.isFinite(kcal)) w.active_kcal = kcal;
  for (const k of ["avg_pulse", "max_pulse"] as const) { const p = numberAndUnit(o[k]); if (p) w[k] = p.n; }
  const dist = o.distance_m === undefined ? null : fieldValue("distance_m", o.distance_m);
  if (dist !== null && Number.isFinite(dist)) w.distance_m = dist;
  return w;
}

/* ---------- shape 1: Tavi's own JSON ---------- */

function fromOwn(value: unknown, clock: Clock): Parsed {
  const list = Array.isArray(value) ? value : value && typeof value === "object" && Array.isArray((value as { days?: unknown }).days) ? (value as { days: unknown[] }).days : [value];
  if (list.length > 400) throw new Error("Send up to 400 days at a time.");
  let unknown = 0;
  const days: PacketDay[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) { unknown++; continue; }
    const o = entry as Record<string, unknown>;
    const when = o.day ?? o.date;
    const day = when === undefined ? clock.today : whenOf(when, clock)?.day;
    if (!day) throw new Error("Write each day as 2026-12-08.");
    const d: PacketDay = { day, values: {} };
    const sleepParts: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(o)) {
      const name = nameOf(key);
      if (name === "day" || name === "date") continue;
      if (name === "sleep" && raw && typeof raw === "object" && !Array.isArray(raw)) {
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
          const n = nameOf(k), target = ALIASES[n] ?? ALIASES[`sleep_${n}`];
          if (target?.startsWith("sleep.")) sleepParts[target.slice(6)] = v; else unknown++;
        }
        continue;
      }
      if (name === "workouts" && Array.isArray(raw)) {
        d.workouts = raw.filter(w => w && typeof w === "object").slice(0, 50).map(w => {
          const parts: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(w as Record<string, unknown>)) { const t = WORKOUT_ALIASES[nameOf(k)]; if (t) parts[t] = v; else unknown++; }
          return workoutOf(parts, clock);
        });
        continue;
      }
      const target = ALIASES[name];
      if (!target) { unknown++; continue; }
      if (target === "ignore" || target === "day") continue;
      if (target.startsWith("sleep.")) { sleepParts[target.slice(6)] = raw; continue; }
      const v = fieldValue(target as FieldName, raw);
      if (v !== null) d.values[target as FieldName] = v;
    }
    const sleep = sleepOf(sleepParts, clock);
    if (sleep) d.sleep = sleep;
    days.push(d);
  }
  return { shape: "packet", days, unknown };
}

/* ---------- shape 3: plain lines ---------- */

/** One of the phone's sleep pieces, "Core | 2026-12-07T23:10:00+11:00 | 2026-12-08T01:00:00+11:00", or null. */
export function pieceOf(value: string, clock?: Clock): Piece | null {
  const [v, a, b] = value.split("|").map(s => s.trim());
  const stage = v ? stageOf(v) : null, s = whenOf(a, clock), e = whenOf(b, clock);
  if (!stage || s?.ms == null || e?.ms == null || e.ms <= s.ms || e.ms - s.ms > 24 * 3600_000) return null;
  return { stage, start: s.ms, end: e.ms, source: "", watch: false, endDay: e.day };
}
const shortDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-AU", { timeZone: "UTC", day: "numeric", month: "short" });
const capital = (s: string) => s.replace(/^./, c => c.toUpperCase());

/**
 * Lines of name=value (or name: value), from text or a form's fields, as a Shortcut built by hand can make them:
 * - day= sets the day for the lines after it (one day= anywhere: every line is that day; none: today);
 * - a line that starts with a number carries on the name above it (a list printed into a Text puts one item a line);
 * - a name given more than once in a day: a day's total (DAILY_TOTALS) and a night's minutes are added, anything else
 *   keeps the last given, and the answer says which (notes);
 * - sleep_piece=<value> | <start> | <end>: the phone's separate sleep pieces; the PC puts them together (sleep.ts) and
 *   keeps only the latest night, filed under the day he woke (pieced: it replaces a stored night only when as long).
 */
export function fromLines(text: string, clock: Clock, fields: [string, string][] = []): Parsed {
  type Line = { key: string; value: string } | { more: string };
  const lines: Line[] = fields.map(([key, value]) => ({ key, value }));
  for (const raw of text.split(/[\r\n;&]+/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^[-+−.]?\d/.test(line)) { lines.push({ more: line }); continue; }
    const eq = line.indexOf("="), colon = line.indexOf(":"), at = eq >= 0 ? eq : colon;
    lines.push(at <= 0 ? { key: line, value: "" } : { key: line.slice(0, at), value: line.slice(at + 1) });
  }
  if (lines.length > 5000) throw new Error("That packet is too long.");
  let unknown = 0, badPieces = 0;
  const notes: string[] = [], pieces: Piece[] = [];
  const dayLine = (l: Line): l is { key: string; value: string } => "key" in l && ALIASES[nameOf(l.key)] === "day";
  const marks = lines.filter(dayLine);
  type Block = { day: string; values: Map<FieldName, string[]>; sleep: Map<string, string[]>; workouts: Record<string, string>[] };
  const blocks: Block[] = [];
  const blockFor = (day: string) => { let b = blocks.find(x => x.day === day); if (!b) { b = { day, values: new Map(), sleep: new Map(), workouts: [] }; blocks.push(b); } return b; };
  let current: Block | null = null, prev: string[] | null = null;
  const dayOf = (value: string) => { const d = whenOf(value.trim(), clock)?.day; if (!d) throw new Error("Write the day as 2026-12-08."); return d; };
  // One day= line anywhere: everything is for that day. Several: each line is for the day above it (the first, before any).
  if (marks.length === 1) current = blockFor(dayOf(marks[0].value));
  for (const l of lines) {
    if ("more" in l) { if (prev) prev.push(l.more); else unknown++; continue; }
    prev = null;
    const key = nameOf(l.key), value = l.value.trim();
    if (!key) continue;
    if (ALIASES[key] === "day") { if (marks.length > 1) current = blockFor(dayOf(value)); continue; }
    if (key === "sleep_piece" || key === "sleep_sample") { const p = pieceOf(value, clock); if (p) pieces.push(p); else badPieces++; continue; }
    current ??= blockFor(clock.today);
    const b = current;
    if (key === "workout" || key.startsWith("workout_")) {
      const part = key === "workout" ? "type" : WORKOUT_ALIASES[key.slice(8)];
      if (!part) { unknown++; continue; }
      if (part === "type" || !b.workouts.length) b.workouts.push({});
      b.workouts.at(-1)![part] = value;
      continue;
    }
    const target = ALIASES[key];
    if (!target) { unknown++; continue; }
    if (target === "ignore") continue;
    const map = (target.startsWith("sleep.") ? b.sleep : b.values) as Map<string, string[]>, name = target.startsWith("sleep.") ? target.slice(6) : target;
    prev = map.get(name) ?? [];
    prev.push(value);
    map.set(name, prev);
  }
  // The latest night in the pieces, under the day he woke (a night that ended yesterday is only its tail: left out).
  const night = [...nights(pieces)].sort(([, a], [, b]) => (a.end ?? "").localeCompare(b.end ?? "")).at(-1);
  if (badPieces) notes.push(`${badPieces} sleep ${badPieces === 1 ? "piece" : "pieces"} could not be read`);
  const days = blocks.map(b => {
    const d: PacketDay = { day: b.day, values: {} };
    for (const [name, list] of b.values) {
      const read = list.map(raw => fieldValue(name, raw)).filter((v): v is number => v !== null);
      const good = read.filter(v => !Number.isNaN(v));
      if (!read.length) continue;
      if (!good.length) { d.values[name] = Number.NaN; continue; }
      if (good.length > 1) {
        const add = DAILY_TOTALS.has(name);
        notes.push(`${capital(FIELDS[name].label)} given ${good.length} times for ${shortDay(b.day)}: ${add ? "added together" : "the last kept"}`);
        d.values[name] = add ? good.reduce((s, v) => s + v, 0) : good.at(-1)!;
      } else d.values[name] = good[0];
    }
    const parts: Record<string, unknown> = {};
    for (const [part, list] of b.sleep) {
      const given = list.filter(v => v.trim() !== "");
      if (given.length <= 1) { parts[part] = given[0] ?? ""; continue; }
      if (part === "start" || part === "end") { parts[part] = given.at(-1); continue; }
      const each = given.map(v => minutesOf(v, { hours: part === "asleep_min" || part === "in_bed_min" })).filter(Boolean) as { min: number; bare: boolean }[];
      parts[part] = each.every(x => x.bare) ? each.reduce((s, x) => s + x.min, 0) : `${each.reduce((s, x) => s + x.min, 0)} min`;
      notes.push(`Sleep given ${given.length} times for ${shortDay(b.day)}: added together`);
    }
    const sleep = sleepOf(parts, clock, "", true);
    if (sleep) d.sleep = sleep;
    if (b.workouts.length) d.workouts = b.workouts.slice(0, 50).map(w => workoutOf(w, clock));
    return d;
  });
  if (night) {
    const [day, sleep] = night;
    let d = days.find(x => x.day === day);
    if (!d) { d = { day, values: {} }; days.push(d); }
    if (!d.sleep) { d.sleep = sleep; d.pieced = true; }
  }
  return { shape: "lines", days, unknown, notes };
}

/* ---------- shape 2: Health Auto Export's JSON ---------- */

/** Its metric names, and its display names read the same way ("Weight & Body Mass" is weight_body_mass), and the
 * figure each is; listed in docs/v3/NOTES.md. "Apple Stand Time" (apple_stand_time) is minutes, never stand hours:
 * it is not mapped, so it is counted and left out. */
export const AUTO_EXPORT: Record<string, FieldName | "sleep"> = {
  cardio_fitness: "vo2max",
  step_count: "steps", steps: "steps",
  walking_running_distance: "distance_m", distance_walking_running: "distance_m",
  flights_climbed: "flights",
  active_energy: "active_kcal", active_energy_burned: "active_kcal",
  apple_exercise_time: "exercise_min", exercise_time: "exercise_min",
  apple_stand_hour: "stand_hours", stand_hours: "stand_hours",
  resting_heart_rate: "resting_pulse",
  heart_rate_variability: "hrv_ms", heart_rate_variability_sdnn: "hrv_ms",
  walking_heart_rate_average: "walking_pulse",
  respiratory_rate: "breaths_per_min",
  blood_oxygen_saturation: "blood_oxygen_pct", oxygen_saturation: "blood_oxygen_pct",
  apple_sleeping_wrist_temperature: "wrist_temp", sleeping_wrist_temperature: "wrist_temp",
  vo2_max: "vo2max", vo2max: "vo2max",
  weight_body_mass: "weight_kg", body_mass: "weight_kg", weight: "weight_kg",
  sleep_analysis: "sleep",
};
const SUMMED = DAILY_TOTALS;
const LAST = new Set<FieldName>(["weight_kg", "vo2max", "wrist_temp"]);
const isWatch = (source: unknown) => typeof source === "string" && /watch/i.test(source);
const quantity = (q: unknown) => (q && typeof q === "object" && !Array.isArray(q) ? (q as { qty?: unknown }).qty : q);

function fromAutoExport(value: Record<string, unknown>, clock: Clock): Parsed {
  const data = (value.data && typeof value.data === "object" ? value.data : value) as { metrics?: unknown; workouts?: unknown };
  const metrics = Array.isArray(data.metrics) ? data.metrics : [], workouts = Array.isArray(data.workouts) ? data.workouts : [];
  let unknown = 0;
  const byDay = new Map<string, PacketDay>();
  const dayOf = (day: string) => { let d = byDay.get(day); if (!d) { d = { day, values: {} }; byDay.set(day, d); } return d; };
  for (const metric of metrics) {
    if (!metric || typeof metric !== "object") { unknown++; continue; }
    const m = metric as { name?: unknown; units?: unknown; data?: unknown };
    const field = AUTO_EXPORT[nameOf(String(m.name ?? ""))];
    const points = Array.isArray(m.data) ? m.data as Record<string, unknown>[] : [];
    if (!field) { unknown++; continue; }
    const units = typeof m.units === "string" ? m.units : "";
    if (field === "sleep") { sleepFromAutoExport(points, units, clock, dayOf); continue; }
    // Points by day (and by source, for the figures that add up: one source a day, the Watch when it has any).
    const days = new Map<string, { at: number; v: number; source: string }[]>();
    for (const p of points) {
      if (!p || typeof p !== "object") continue;
      const when = whenOf(p.date ?? p.startDate ?? p.start, clock);
      const raw = p.qty ?? p.Avg ?? p.avg ?? p.value;
      const v = raw === undefined ? null : fieldValue(field, typeof raw === "number" ? raw : String(raw), units);
      if (!when || v === null || !Number.isFinite(v)) continue;
      days.set(when.day, [...(days.get(when.day) ?? []), { at: when.ms ?? 0, v, source: typeof p.source === "string" ? p.source : "" }]);
    }
    for (const [day, list] of days) {
      let v: number;
      if (SUMMED.has(field)) {
        const bySource = new Map<string, number>();
        for (const p of list) bySource.set(p.source, (bySource.get(p.source) ?? 0) + p.v);
        const pick = [...bySource].sort(([a, x], [b, y]) => Number(isWatch(b)) - Number(isWatch(a)) || y - x)[0];
        v = pick[1];
      } else if (LAST.has(field)) v = list.reduce((a, b) => (b.at >= a.at ? b : a)).v;
      else v = list.reduce((s, p) => s + p.v, 0) / list.length;
      dayOf(day).values[field] = v;
    }
  }
  for (const w of workouts) {
    if (!w || typeof w !== "object") continue;
    const o = w as Record<string, unknown>;
    const start = whenOf(o.start ?? o.startDate, clock);
    if (!start) { unknown++; continue; }
    const energy = Array.isArray(o.activeEnergy) ? (o.activeEnergy as { qty?: number }[]).reduce((s, x) => s + (Number(x?.qty) || 0), 0) : quantity(o.activeEnergyBurned ?? o.activeEnergy ?? o.totalEnergy);
    const energyUnits = (o.activeEnergyBurned as { units?: string } | undefined)?.units ?? "";
    const heart = o.heartRate as { avg?: unknown; max?: unknown } | undefined;
    const duration = Number(o.duration);
    const end = whenOf(o.end ?? o.endDate, clock);
    const workout = workoutOf({
      type: o.name ?? o.workoutActivityType ?? "Workout", start: o.start ?? o.startDate, end: o.end ?? o.endDate,
      minutes: end?.ms != null && start.ms != null ? (end.ms - start.ms) / 60_000 : Number.isFinite(duration) && duration > 0 ? duration / 60 : undefined,
      active_kcal: typeof energy === "number" ? `${energy} ${energyUnits}` : undefined,
      avg_pulse: quantity(o.avgHeartRate ?? heart?.avg), max_pulse: quantity(o.maxHeartRate ?? heart?.max),
      distance_m: quantity(o.distance) !== undefined ? `${quantity(o.distance)} ${(o.distance as { units?: string })?.units ?? "km"}` : undefined,
    }, clock);
    const d = dayOf(start.day);
    (d.workouts ??= []).push(workout);
  }
  return { shape: "auto_export", days: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)), unknown };
}

/** Sleep from Health Auto Export: a night summed by that app (asleep, core, deep, rem, awake, inBed in its units), or
 * its separate pieces (startDate, endDate, value Core/Deep/REM/Awake/In Bed), put together here as the import does. */
function sleepFromAutoExport(points: Record<string, unknown>[], units: string, clock: Clock, dayOf: (day: string) => PacketDay) {
  const pieces: Piece[] = [];
  for (const p of points) {
    if (!p || typeof p !== "object") continue;
    const stage = typeof p.value === "string" ? stageOf(p.value) : null;
    if (stage) {
      const s = whenOf(p.startDate ?? p.start, clock), e = whenOf(p.endDate ?? p.end, clock);
      if (s?.ms != null && e?.ms != null) pieces.push({ stage, start: s.ms, end: e.ms, source: String(p.source ?? ""), watch: isWatch(p.source), endDay: e.day });
      continue;
    }
    const end = whenOf(p.sleepEnd ?? p.inBedEnd, clock), date = whenOf(p.date, clock);
    const day = end?.day ?? date?.day;
    if (!day) continue;
    const num = (v: unknown) => { const n = numberAndUnit(v); return n ? n.n : undefined; };
    const stages = [num(p.core), num(p.deep), num(p.rem), num(p.asleep)].filter((v): v is number => v !== undefined);
    const total = num(p.totalSleep) ?? (stages.length ? stages.reduce((a, b) => a + b, 0) : undefined);
    const sleep = sleepOf({ asleep_min: total, in_bed_min: num(p.inBed), core_min: num(p.core), deep_min: num(p.deep), rem_min: num(p.rem), awake_min: num(p.awake), start: p.sleepStart ?? p.inBedStart, end: p.sleepEnd ?? p.inBedEnd }, clock, units || "hr");
    if (sleep) dayOf(day).sleep = sleep;
  }
  for (const [day, sleep] of nights(pieces)) { const d = dayOf(day); d.sleep = sleep; d.pieced = true; } // a later sync may hold only a night's tail
}

/* ---------- which shape ---------- */

/** Read a packet's body. type: its content type; fields: a form's text fields (read by the caller). */
export function readPacket(body: string, type: string, clock: Clock, fields?: Record<string, string>): Parsed {
  if (fields) {
    const text = ["packet", "text", "data", "lines", "body"].map(k => fields[k]).filter(Boolean).join("\n");
    return fromLines(text, clock, Object.entries(fields).filter(([k]) => !["packet", "text", "data", "lines", "body"].includes(k)));
  }
  const trimmed = body.trim();
  if (/json/i.test(type) || /^[[{]/.test(trimmed)) {
    let value: unknown;
    try { value = JSON.parse(trimmed || "{}"); }
    catch { if (/json/i.test(type)) throw new Error("That isn't readable JSON."); return fromLines(body, clock); }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const o = value as Record<string, unknown>, data = o.data as Record<string, unknown> | undefined;
      if ((data && typeof data === "object" && (Array.isArray(data.metrics) || Array.isArray(data.workouts))) || Array.isArray(o.metrics)) return fromAutoExport(o, clock);
    }
    if (value === null || typeof value !== "object") throw new Error("Send the packet as JSON fields or as lines of name=value.");
    return fromOwn(value, clock);
  }
  return fromLines(body, clock);
}

/* ---------- checking ---------- */

/** One day after its figures are checked: what may be kept, and what was dropped or empty. */
export type Checked = { day: string; values: [FieldName, number][]; sleep?: Sleep; workouts: Workout[]; dropped: string[]; empty: number };
const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
const shown = (n: number) => String(round(n, Math.abs(n) < 10 ? 1 : 0));
const hm = (min: number) => `${Math.floor(min / 60)} h ${String(Math.round(min % 60)).padStart(2, "0")}`;

/** Every figure against the range a real one falls in. Zero counts as empty (a Shortcut sends 0 when it found nothing). */
export function checkDay(d: PacketDay): Checked {
  const out: Checked = { day: d.day, values: [], workouts: [], dropped: [], empty: 0 };
  for (const [name, raw] of Object.entries(d.values) as [FieldName, number][]) {
    const f = FIELDS[name];
    if (Number.isNaN(raw)) { out.dropped.push(`${f.label} unreadable`); continue; }
    if (raw === 0) { out.empty++; continue; }
    if (raw < f.min || raw > f.max) { out.dropped.push(`${f.label} ${shown(raw)} out of range`); continue; }
    out.values.push([name, round(raw, f.places)]);
  }
  if (d.sleep) {
    const s: Sleep = {};
    if (SLEEP_PARTS.some(k => d.sleep![k] !== undefined) && SLEEP_PARTS.every(k => !d.sleep![k])) out.empty++;
    for (const k of SLEEP_PARTS) {
      const v = d.sleep[k];
      if (v === undefined || !Number.isFinite(v) || v === 0) continue;
      if (v < 0 || v > SLEEP_MAX[k]) { out.dropped.push(`${k === "in_bed_min" ? "time in bed" : "sleep"} ${hm(Math.abs(v))} out of range`); continue; }
      s[k] = Math.round(v);
    }
    if (s.asleep_min === undefined) {
      const stages = [s.core_min, s.deep_min, s.rem_min].filter((v): v is number => v !== undefined);
      if (stages.length) s.asleep_min = Math.min(SLEEP_MAX.asleep_min, stages.reduce((a, b) => a + b, 0));
    }
    const a = d.sleep.start ? Date.parse(d.sleep.start) : NaN, b = d.sleep.end ? Date.parse(d.sleep.end) : NaN;
    if (b > a && b - a <= 24 * 3600_000) { s.start = d.sleep.start; s.end = d.sleep.end; }
    if (s.asleep_min !== undefined || s.in_bed_min !== undefined) out.sleep = s;
  }
  for (const w0 of d.workouts ?? []) {
    const w: Workout = { ...w0 };
    const a = w.start ? Date.parse(w.start) : NaN, b = w.end ? Date.parse(w.end) : NaN;
    if (w.minutes === undefined && b > a) w.minutes = (b - a) / 60_000;
    if (w.start && w.minutes !== undefined && !(b > a)) w.end = new Date(a + w.minutes * 60_000).toISOString();
    if (w.minutes === undefined || !(w.minutes >= WORKOUT_RANGE.minutes[0] && w.minutes <= WORKOUT_RANGE.minutes[1])) { out.dropped.push(w.minutes !== undefined ? `a workout of ${shown(w.minutes)} min out of range` : "a workout with no length"); continue; }
    w.minutes = Math.round(w.minutes);
    for (const k of ["active_kcal", "avg_pulse", "max_pulse", "distance_m"] as const) {
      const v = w[k];
      if (v === undefined) continue;
      if (v === 0) { delete w[k]; continue; }
      const [lo, hi] = WORKOUT_RANGE[k];
      if (!(v >= lo && v <= hi)) { delete w[k]; out.dropped.push(`a workout's ${k === "active_kcal" ? "energy" : k === "distance_m" ? "distance" : k === "avg_pulse" ? "average pulse" : "top pulse"} ${shown(v)} out of range`); }
      else w[k] = Math.round(v);
    }
    out.workouts.push(w);
  }
  return out;
}

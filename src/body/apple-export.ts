// The one-off history import: Apple Health's "Export All Health Data" export.xml, read as a stream by a small
// hand-written tag scanner (no XML package; the file can be several GB and memory stays flat: only the tag being read
// is held, and the figures kept are per day). No database here: scripts/body/import-apple-export.mjs and the Body
// part's "Bring in your Apple Health history" keep the days through the packet's own path (packet.ts takeDays).
//
// What is read (Apple's type identifiers; listed in docs/v3/NOTES.md):
// - quantities summed a day, from ONE source a day (the Watch when it has any, otherwise the source with the most):
//   StepCount, DistanceWalkingRunning, FlightsClimbed, ActiveEnergyBurned, AppleExerciseTime;
// - averaged a day: RestingHeartRate, WalkingHeartRateAverage, RespiratoryRate, OxygenSaturation; the last of the day:
//   AppleSleepingWristTemperature, VO2Max, BodyMass;
// - HeartRateVariabilitySDNN, the recovery measure: the average of the samples taken inside that night's sleep, or of
//   that day's samples when there are none;
// - SleepAnalysis (InBed, Asleep/AsleepUnspecified, AsleepCore, AsleepDeep, AsleepREM, Awake): nights put together
//   by sleep.ts, each given to the day he woke;
// - AppleStandHour (Stood) counted, and ActivitySummary (Apple's own daily active energy, exercise minutes and stand
//   hours), which wins where it has them;
// - Workout elements with their WorkoutStatistics (heart rate average and maximum, active energy, distance).
// Each record's day is the date as the file writes it, with the offset written beside it.
import { fieldValue, whenOf } from "./packet-parse.js";
import { nights, stageOf, type Piece } from "./sleep.js";
import { workoutName, type FieldName, type PacketDay, type Workout } from "./watch-shape.js";

const QUANTITY: Record<string, { field: FieldName; how: "sum" | "mean" | "last" }> = {
  HKQuantityTypeIdentifierStepCount: { field: "steps", how: "sum" },
  HKQuantityTypeIdentifierDistanceWalkingRunning: { field: "distance_m", how: "sum" },
  HKQuantityTypeIdentifierFlightsClimbed: { field: "flights", how: "sum" },
  HKQuantityTypeIdentifierActiveEnergyBurned: { field: "active_kcal", how: "sum" },
  HKQuantityTypeIdentifierAppleExerciseTime: { field: "exercise_min", how: "sum" },
  HKQuantityTypeIdentifierRestingHeartRate: { field: "resting_pulse", how: "mean" },
  HKQuantityTypeIdentifierWalkingHeartRateAverage: { field: "walking_pulse", how: "mean" },
  HKQuantityTypeIdentifierRespiratoryRate: { field: "breaths_per_min", how: "mean" },
  HKQuantityTypeIdentifierOxygenSaturation: { field: "blood_oxygen_pct", how: "mean" },
  HKQuantityTypeIdentifierAppleSleepingWristTemperature: { field: "wrist_temp", how: "last" },
  HKQuantityTypeIdentifierVO2Max: { field: "vo2max", how: "last" },
  HKQuantityTypeIdentifierBodyMass: { field: "weight_kg", how: "last" },
};
const HRV = "HKQuantityTypeIdentifierHeartRateVariabilitySDNN", SLEEP = "HKCategoryTypeIdentifierSleepAnalysis", STAND = "HKCategoryTypeIdentifierAppleStandHour";
/** Apple's type identifiers this import reads (for the notes and the summary). */
export const APPLE_TYPES = [...Object.keys(QUANTITY), HRV, SLEEP, STAND, "Workout", "ActivitySummary"];

/* ---------- the tag scanner ---------- */

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const unescape = (s: string) => s.indexOf("&") < 0 ? s : s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e] ?? m);
/** One attribute of a tag's text, or undefined. */
export function attr(tag: string, name: string): string | undefined {
  const at = tag.indexOf(` ${name}="`);
  if (at < 0) return undefined;
  const from = at + name.length + 3, to = tag.indexOf('"', from);
  return to < 0 ? undefined : unescape(tag.slice(from, to));
}
/** The tags in a stream of text, one at a time, holding only what is between one "<" and its ">". */
export class TagScanner {
  private rest = "";
  /** The longest a single tag may be; past this the text is dropped (a broken file can't fill memory). */
  static MAX_TAG = 4 * 1024 * 1024;
  push(text: string, onTag: (tag: string) => void) {
    const buf = this.rest ? this.rest + text : text;
    let i = 0;
    for (;;) {
      const lt = buf.indexOf("<", i);
      if (lt < 0) { this.rest = ""; return; }
      if (buf.startsWith("<!--", lt)) {
        const end = buf.indexOf("-->", lt + 4);
        if (end < 0) { this.rest = buf.length - lt > TagScanner.MAX_TAG ? "" : buf.slice(lt); return; }
        i = end + 3; continue;
      }
      const gt = buf.indexOf(">", lt + 1);
      if (gt < 0) { this.rest = buf.length - lt > TagScanner.MAX_TAG ? "" : buf.slice(lt); return; }
      onTag(buf.slice(lt + 1, gt));
      i = gt + 1;
    }
  }
}

/* ---------- the figures ---------- */

/** "2024-01-02 07:50:00 +1100": the date as written, the instant, and the wall-clock minutes. */
const STAMP = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2}):?(\d{2})$/;
export function stamp(s: string | undefined): { day: string; ms: number } | null {
  if (!s) return null;
  const m = STAMP.exec(s);
  if (!m) { const w = whenOf(s); return w && w.ms !== null ? { day: w.day, ms: w.ms } : null; }
  const off = (m[7] === "-" ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9]));
  return { day: `${m[1]}-${m[2]}-${m[3]}`, ms: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - off * 60_000 };
}
const isWatch = (tag: string, source: string) => /watch/i.test(source) || /watch/i.test(attr(tag, "device") ?? "");

export type ExportSummary = {
  records: number; used: number; first: string | null; last: string | null; days: number;
  nights: number; resting_pulse: number; recovery: number; steps: number; steps_watch: number; weight: number; workouts: number; since: string | null;
};

/** Read an export.xml (any stream of its bytes or text) into days of figures, and say what it found. */
export async function readAppleExport(input: AsyncIterable<Buffer | Uint8Array | string>, o: { since?: string } = {}): Promise<{ days: PacketDay[]; summary: ExportSummary }> {
  const since = o.since ?? null, early = since ? addDays(since, -1) : null;
  const sums = new Map<FieldName, Map<string, Map<string, { watch: boolean; v: number }>>>();
  const means = new Map<FieldName, Map<string, { sum: number; n: number; last: number; at: number }>>();
  const hrv: { day: string; ms: number; v: number }[] = [];
  const pieces: Piece[] = [];
  const stood = new Map<string, Map<string, { watch: boolean; v: number }>>();
  const summaries = new Map<string, { active_kcal?: number; exercise_min?: number; stand_hours?: number }>();
  const workouts = new Map<string, Workout[]>();
  let records = 0, used = 0, inCorrelation = false;
  let workout: { tag: string; stats: string[] } | null = null;

  /** A workout is kept when it closes, with the statistics read inside it. */
  const endWorkout = () => {
    if (!workout) return;
    const { tag: t, stats } = workout;
    workout = null;
    const s = stamp(attr(t, "startDate")), e = stamp(attr(t, "endDate"));
    if (!s || (early && s.day < early)) return;
    const w: Workout = { type: workoutName(attr(t, "workoutActivityType") ?? "Workout"), start: new Date(s.ms).toISOString() };
    if (e) { w.end = new Date(e.ms).toISOString(); w.minutes = (e.ms - s.ms) / 60_000; }
    const energy = attr(t, "totalEnergyBurned"), distance = attr(t, "totalDistance");
    if (energy) { const v = fieldValue("active_kcal", energy, attr(t, "totalEnergyBurnedUnit")); if (v && Number.isFinite(v)) w.active_kcal = v; }
    if (distance) { const v = fieldValue("distance_m", distance, attr(t, "totalDistanceUnit") ?? "km"); if (v && Number.isFinite(v)) w.distance_m = v; }
    for (const st of stats) statistic(st, w);
    (workouts.get(s.day) ?? workouts.set(s.day, []).get(s.day)!).push(w);
    used++;
  };
  const statistic = (tag: string, w: Workout) => {
    const type = attr(tag, "type") ?? "", unit = attr(tag, "unit") ?? "";
    if (type === "HKQuantityTypeIdentifierHeartRate") {
      const avg = Number(attr(tag, "average")), max = Number(attr(tag, "maximum"));
      if (Number.isFinite(avg) && avg > 0) w.avg_pulse = avg;
      if (Number.isFinite(max) && max > 0) w.max_pulse = max;
    } else if (type === "HKQuantityTypeIdentifierActiveEnergyBurned") {
      const v = fieldValue("active_kcal", attr(tag, "sum") ?? "", unit); if (v && Number.isFinite(v)) w.active_kcal = v;
    } else if (/^HKQuantityTypeIdentifierDistance/.test(type) && w.distance_m === undefined) {
      const v = fieldValue("distance_m", attr(tag, "sum") ?? "", unit || "km"); if (v && Number.isFinite(v)) w.distance_m = v;
    }
  };
  const record = (tag: string) => {
    records++;
    if (inCorrelation) return;
    const type = attr(tag, "type");
    if (!type) return;
    const q = QUANTITY[type];
    if (!q && type !== HRV && type !== SLEEP && type !== STAND) return;
    const s = stamp(attr(tag, "startDate"));
    if (!s || (early && s.day < early)) return;
    const source = attr(tag, "sourceName") ?? "", value = attr(tag, "value") ?? "";
    used++;
    if (type === SLEEP) {
      const stage = stageOf(value), e = stamp(attr(tag, "endDate"));
      if (stage && e) pieces.push({ stage, start: s.ms, end: e.ms, source, watch: isWatch(tag, source), endDay: e.day });
      return;
    }
    if (type === STAND) {
      if (!/Stood$/.test(value)) return;
      const day = stood.get(s.day) ?? stood.set(s.day, new Map()).get(s.day)!;
      const was = day.get(source); day.set(source, { watch: was?.watch ?? isWatch(tag, source), v: (was?.v ?? 0) + 1 });
      return;
    }
    if (type === HRV) { const v = Number(value); if (Number.isFinite(v)) hrv.push({ day: s.day, ms: s.ms, v }); return; }
    const v = fieldValue(q.field, value, attr(tag, "unit"));
    if (v === null || !Number.isFinite(v)) return;
    if (q.how === "sum") {
      const byDay = sums.get(q.field) ?? sums.set(q.field, new Map()).get(q.field)!;
      const day = byDay.get(s.day) ?? byDay.set(s.day, new Map()).get(s.day)!;
      const was = day.get(source); day.set(source, { watch: was?.watch ?? isWatch(tag, source), v: (was?.v ?? 0) + v });
    } else {
      const byDay = means.get(q.field) ?? means.set(q.field, new Map()).get(q.field)!;
      const was = byDay.get(s.day) ?? { sum: 0, n: 0, last: v, at: -Infinity };
      byDay.set(s.day, { sum: was.sum + v, n: was.n + 1, last: s.ms >= was.at ? v : was.last, at: Math.max(was.at, s.ms) });
    }
  };
  const onTag = (tag: string) => {
    if (tag[0] === "/") {
      const name = tag.slice(1).trim();
      if (name === "Workout") endWorkout();
      else if (name === "Correlation") inCorrelation = false;
      return;
    }
    if (tag.startsWith("Record ")) return record(tag);
    if (tag.startsWith("WorkoutStatistics ")) { if (workout) workout.stats.push(tag); return; }
    if (tag.startsWith("Workout ")) {
      endWorkout();
      workout = { tag, stats: [] };
      if (tag.endsWith("/")) endWorkout();
      return;
    }
    if (tag.startsWith("ActivitySummary ")) {
      const day = attr(tag, "dateComponents");
      if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || (early && day < early)) return;
      used++;
      const kcal = fieldValue("active_kcal", attr(tag, "activeEnergyBurned") ?? "", attr(tag, "activeEnergyBurnedUnit"));
      const exercise = Number(attr(tag, "appleExerciseTime")), stand = Number(attr(tag, "appleStandHours"));
      summaries.set(day, { ...(kcal && Number.isFinite(kcal) ? { active_kcal: kcal } : {}), ...(exercise > 0 ? { exercise_min: exercise } : {}), ...(stand > 0 ? { stand_hours: stand } : {}) });
      return;
    }
    if (tag.startsWith("Correlation ") && !tag.endsWith("/")) inCorrelation = true;
  };
  const scanner = new TagScanner(), decoder = new TextDecoder("utf-8");
  for await (const chunk of input) scanner.push(typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true }), onTag);
  scanner.push(decoder.decode(), onTag);
  endWorkout();

  /* ---------- per day ---------- */
  const days = new Map<string, PacketDay>();
  const dayOf = (day: string) => { let d = days.get(day); if (!d) { d = { day, values: {} }; days.set(day, d); } return d; };
  const watchSteps = new Set<string>();
  const oneSource = (m: Map<string, { watch: boolean; v: number }>) => [...m.values()].sort((a, b) => Number(b.watch) - Number(a.watch) || b.v - a.v)[0];
  for (const [field, byDay] of sums) for (const [day, bySource] of byDay) {
    const pick = oneSource(bySource);
    dayOf(day).values[field] = pick.v;
    if (field === "steps" && pick.watch) watchSteps.add(day);
  }
  const how = new Map(Object.values(QUANTITY).map(q => [q.field, q.how]));
  for (const [field, byDay] of means) for (const [day, m] of byDay) dayOf(day).values[field] = how.get(field) === "last" ? m.last : m.sum / m.n;
  for (const [day, bySource] of stood) dayOf(day).values.stand_hours = oneSource(bySource).v;
  for (const [day, s] of summaries) Object.assign(dayOf(day).values, s);
  const slept = nights(pieces);
  for (const [day, sleep] of slept) dayOf(day).sleep = sleep;
  const hrvByDay = new Map<string, number[]>();
  for (const h of hrv) hrvByDay.set(h.day, [...(hrvByDay.get(h.day) ?? []), h.v]);
  const inNight = new Map<string, number[]>();
  if (hrv.length && slept.size) {
    const spans = [...slept].filter(([, s]) => s.start && s.end).map(([day, s]) => ({ day, a: Date.parse(s.start!), b: Date.parse(s.end!) }));
    for (const h of hrv) { const n = spans.find(x => h.ms >= x.a && h.ms <= x.b); if (n) inNight.set(n.day, [...(inNight.get(n.day) ?? []), h.v]); }
  }
  for (const day of new Set([...hrvByDay.keys(), ...inNight.keys()])) {
    const list = inNight.get(day) ?? hrvByDay.get(day)!;
    dayOf(day).values.hrv_ms = list.reduce((a, b) => a + b, 0) / list.length;
  }
  for (const [day, list] of workouts) dayOf(day).workouts = list;
  const out = [...days.values()].filter(d => !since || d.day >= since).sort((a, b) => a.day.localeCompare(b.day));
  const count = (f: (d: PacketDay) => unknown) => out.filter(f).length;
  return {
    days: out,
    summary: {
      records, used, first: out[0]?.day ?? null, last: out.at(-1)?.day ?? null, days: out.length, since,
      nights: count(d => d.sleep), resting_pulse: count(d => d.values.resting_pulse !== undefined), recovery: count(d => d.values.hrv_ms !== undefined),
      steps: count(d => d.values.steps !== undefined), steps_watch: count(d => d.values.steps !== undefined && watchSteps.has(d.day)),
      weight: count(d => d.values.weight_kg !== undefined), workouts: out.reduce((n, d) => n + (d.workouts?.length ?? 0), 0),
    },
  };
}
function addDays(day: string, n: number) { const [y, m, d] = day.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); }

const n = (v: number) => v.toLocaleString("en-AU");
/** The summary in a few plain lines, for the script and the Body part. */
export function summaryWords(s: ExportSummary) {
  if (!s.days) return `Read ${n(s.records)} records; none with figures Tavi keeps${s.since ? ` from ${s.since}` : ""}.`;
  return [
    `Read ${n(s.records)} records (${n(s.used)} used), ${s.first} to ${s.last}: ${n(s.days)} ${s.days === 1 ? "day" : "days"}.`,
    `Sleep on ${n(s.nights)} nights, resting pulse on ${n(s.resting_pulse)} days, recovery measure on ${n(s.recovery)}, steps on ${n(s.steps)} (the Watch's on ${n(s.steps_watch)}, another source's on ${n(s.steps - s.steps_watch)}), weight on ${n(s.weight)}, ${n(s.workouts)} ${s.workouts === 1 ? "workout" : "workouts"}.`,
  ].join(" ");
}

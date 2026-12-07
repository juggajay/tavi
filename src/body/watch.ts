// What Tavi makes of the Watch's figures, all worked out here in code from the daily record (packet.ts keeps them):
// - his normal: the shared baseline (baseline.ts: the 28 local days ending that day, ready with figures on 7) for sleep,
//   resting pulse, the recovery measure (on its log, as the morning check does) and steps;
// - sleep regularity: the spread (standard deviation) of the middle of his sleep over the last 7 nights, at least 4;
// - run down: resting pulse above his usual by more than the larger of one spread and 3 beats AND the recovery measure
//   below his usual by more than one spread, two days running (three when he has three days running): the morning
//   check's own rule (baseline.ts runDown) on the Watch's overnight figures. A day with the Watch's figures uses them;
//   only a day without them falls back to the fingertip check. The fingertip check keeps its own words;
// - a short night: under 6 hours, or more than 90 minutes under his usual;
// - an unusual resting pulse: at or above 100, or at or below 35, three days running;
// - Watch workouts and the gym log: a strength workout overlapping a logged session (within 30 minutes either side)
//   goes with it; one on a day with nothing logged is named so a bot can ask what he did.
// The day part ("watch"), the Body part's Watch section, a session's Watch figures and the bots' read all come from here.
import { addDays, localDay, partsIn } from "../time.js";
import { factsBetween, registerDayPart, type DayFigure, type DayPart } from "./day.js";
import { NEEDED_DAYS, NORMAL_DAYS, pulseDays, pulseNormal, runDown, type DayValue } from "./baseline.js";
import { listChecks } from "./store.js";
import { building } from "./words.js";
import { mustSession, sessionTimes } from "../training/service.js";
import { FIELDS, FIELD_NAMES, SLEEP_KIND, WORKOUTS_KIND, isStrength, kj, type FieldName, type Sleep, type Workout } from "./watch-shape.js";
import { lastPacket } from "./packet.js";
import * as say from "./watch-words.js";

const KIND_TO_FIELD = Object.fromEntries(FIELD_NAMES.map(n => [FIELDS[n].kind, n])) as Record<string, FieldName>;
const KINDS = [...FIELD_NAMES.map(n => FIELDS[n].kind), SLEEP_KIND, WORKOUTS_KIND];
const DAY_MS = 86_400_000;

export type WatchDay = { day: string; values: Partial<Record<FieldName, number>>; sleep?: Sleep; workouts: Workout[] };

/** The Watch's figures for each day from one day to another (only the days that have some). */
export function watchDays(from: string, to: string): Map<string, WatchDay> {
  const out = new Map<string, WatchDay>();
  for (const f of factsBetween(from, to, KINDS)) {
    if (f.source !== "watch") continue;
    let d = out.get(f.local_day);
    if (!d) { d = { day: f.local_day, values: {}, workouts: [] }; out.set(f.local_day, d); }
    if (f.kind === SLEEP_KIND) d.sleep = { ...(f.detail as Sleep), ...(f.value !== null ? { asleep_min: f.value } : {}) };
    else if (f.kind === WORKOUTS_KIND) d.workouts = Array.isArray(f.detail.list) ? f.detail.list as Workout[] : [];
    else if (KIND_TO_FIELD[f.kind] && f.value !== null) d.values[KIND_TO_FIELD[f.kind]] = f.value;
  }
  return out;
}
/** The 28 days ending on a day: what his normal on that day is worked out from. */
const window = (day: string) => watchDays(addDays(day, -(NORMAL_DAYS - 1)), day);

/* ---------- his normal ---------- */

export type Usual = { ready: boolean; days: number; needed: number; mean?: number; sd?: number };
/** The smallest day-to-day spread used, so a run of nearly equal first figures cannot make a small change look large. */
export const LEAST = { sleep_min: 15, resting_pulse: 1, ln_hrv: 0.05, steps: 500 } as const;
const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const sdOf = (v: readonly number[]) => { if (v.length < 2) return 0; const m = mean(v); return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1)); };

/** His usual on a day: the 28 local days ending that day, ready with figures on at least 7 (as baseline.ts). */
export function usualOf(points: readonly { day: string; v: number }[], day: string, least: number): Usual {
  const inside = points.filter(p => p.day <= day && p.day > addDays(day, -NORMAL_DAYS)).map(p => p.v);
  const u: Usual = { ready: inside.length >= NEEDED_DAYS, days: inside.length, needed: NEEDED_DAYS };
  if (u.ready) { u.mean = mean(inside); u.sd = Math.max(least, sdOf(inside)); }
  return u;
}
export function usualsFor(days: Map<string, WatchDay>, day: string) {
  const list = [...days.values()];
  const pick = (get: (d: WatchDay) => number | undefined) => list.flatMap(d => { const v = get(d); return v === undefined ? [] : [{ day: d.day, v }]; });
  return {
    sleep_min: usualOf(pick(d => d.sleep?.asleep_min), day, LEAST.sleep_min),
    resting_pulse: usualOf(pick(d => d.values.resting_pulse), day, LEAST.resting_pulse),
    ln_hrv: usualOf(pick(d => d.values.hrv_ms === undefined ? undefined : Math.log(d.values.hrv_ms)), day, LEAST.ln_hrv),
    steps: usualOf(pick(d => d.values.steps), day, LEAST.steps),
  };
}
export type Usuals = ReturnType<typeof usualsFor>;

/** The middle of his sleep over the 7 nights ending on a day: its spread in minutes, with at least 4 nights. */
export function regularity(days: Map<string, WatchDay>, day: string): { nights: number; sd_min: number | null } {
  const mids: number[] = [];
  for (let i = 0; i < 7; i++) {
    const s = days.get(addDays(day, -i))?.sleep;
    if (!s?.start || !s.end) continue;
    const p = partsIn(new Date((Date.parse(s.start) + Date.parse(s.end)) / 2));
    const m = p.h * 60 + p.mi;
    mids.push(m < 12 * 60 ? m + 24 * 60 : m); // measured from noon, so a night either side of midnight is one scale
  }
  return { nights: mids.length, sd_min: mids.length < 4 ? null : Math.round(sdOf(mids)) };
}

/* ---------- flags ---------- */

/** on: the day the flag was worked out for. */
export type RunDown = { days: number; from: "watch" | "fingertip" | null; on: string | null };
/**
 * The run-down flag as it stands on a day. From the Watch's figures when that day, or the day before, has both a resting
 * pulse and a recovery measure: the newest such day (by the Shortcut the resting pulse comes a day late, yesterday's
 * figure sent this morning, so yesterday is the newest day with both; Health Auto Export can give both the same day).
 * Otherwise from the fingertip check that day.
 */
export function runDownFor(day: string, days = window(day)): RunDown {
  const watch: DayValue[] = [...days.values()].filter(d => d.day <= day && d.values.resting_pulse !== undefined && d.values.hrv_ms !== undefined)
    .map(d => ({ day: d.day, pulse: d.values.resting_pulse!, ln_rmssd: Math.log(d.values.hrv_ms!) })).sort((a, b) => a.day.localeCompare(b.day));
  const newest = watch.at(-1)?.day;
  if (newest && newest >= addDays(day, -1)) return { days: runDown(watch, newest, pulseNormal(watch, newest)), from: "watch", on: newest };
  const checks = pulseDays(listChecks({ kind: "pulse", fromDay: addDays(day, -(NORMAL_DAYS - 1)) }).filter(c => c.local_day <= day));
  if (checks.some(d => d.day === day)) return { days: runDown(checks, day, pulseNormal(checks, day)), from: "fingertip", on: day };
  return { days: 0, from: null, on: null };
}
/** A resting pulse for a day: its own, or (the Shortcut's way) the day before's, said as such. */
export function restingFor(days: Map<string, WatchDay>, day: string): { bpm: number; from: string } | null {
  const own = days.get(day)?.values.resting_pulse;
  if (own !== undefined) return { bpm: own, from: day };
  const before = days.get(addDays(day, -1))?.values.resting_pulse;
  return before === undefined ? null : { bpm: before, from: addDays(day, -1) };
}
/** Under 6 hours asleep, or more than 90 minutes under his usual. */
export const shortNight = (asleep: number, usual: Usual) => asleep < 360 || (usual.ready && usual.mean! - asleep > 90);
/** A resting pulse at or above 100, or at or below 35, on each of the last three days. */
export function unusualResting(days: Map<string, WatchDay>, day: string) {
  for (let i = 0; i < 3; i++) {
    const v = days.get(addDays(day, -i))?.values.resting_pulse;
    if (v === undefined || (v < 100 && v > 35)) return false;
  }
  return true;
}

/* ---------- Watch workouts and the gym log ---------- */

const NEAR = 30 * 60_000;
export type Matched = { workout: Workout; session: { id: string; name: string } | null };
/** Each strength workout with the logged session it overlaps (within 30 minutes either side), one each way. */
export function matchDay(day: string, workouts: readonly Workout[], now = new Date()): { matched: Matched[]; sessions: number } {
  const sessions = sessionTimes(day).map(s => ({ id: s.id, name: s.name || "Workout", start: Date.parse(s.started_at),
    end: s.ended_at ? Date.parse(s.ended_at) : s.state === "open" ? now.getTime() : Date.parse(s.started_at) }));
  const used = new Set<string>();
  const order = [...workouts].sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
  const matched = order.map((w): Matched => {
    if (!isStrength(w.type) || !w.start) return { workout: w, session: null };
    const ws = Date.parse(w.start), we = w.end ? Date.parse(w.end) : ws + (w.minutes ?? 0) * 60_000;
    const best = sessions.filter(s => !used.has(s.id))
      .map(s => ({ s, gap: Math.max(0, s.start - we, ws - s.end), overlap: Math.max(0, Math.min(we, s.end) - Math.max(ws, s.start)) }))
      .filter(x => x.gap <= NEAR).sort((a, b) => a.gap - b.gap || b.overlap - a.overlap)[0];
    if (!best) return { workout: w, session: null };
    used.add(best.s.id);
    return { workout: w, session: { id: best.s.id, name: best.s.name } };
  });
  return { matched, sessions: sessions.length };
}
/** The Watch's figures for a logged session, when a Watch workout goes with it. */
export function watchForSession(id: string, now = new Date()) {
  const day = mustSession(id).local_day, d = watchDays(day, day).get(day);
  const m = d && matchDay(day, d.workouts, now).matched.find(x => x.session?.id === id);
  if (!m) return null;
  const w = m.workout;
  return { type: w.type, minutes: w.minutes ?? null, avg_pulse: w.avg_pulse ?? null, max_pulse: w.max_pulse ?? null, active_kcal: w.active_kcal ?? null, active_kj: w.active_kcal === undefined ? null : kj(w.active_kcal), words: say.sessionWatchWords(w) };
}

/* ---------- the day part ---------- */

const spreads = (v: number, u: Usual) => (u.ready ? (v - u.mean!) / u.sd! : null);
/** Everything Tavi says about one day of the Watch's figures. */
export function watchPart(day: string, now = new Date(), days = window(day)): DayPart | null {
  const d = days.get(day);
  if (!d) return null;
  const usual = usualsFor(days, day), v = d.values, s = d.sleep;
  const figures: DayFigure[] = [], words: string[] = [], lines: string[] = [];
  const asleep = s?.asleep_min;
  if (asleep !== undefined) {
    figures.push({ label: "Sleep", value: Math.round(asleep / 6) / 10, unit: "h" });
    words.push(say.sleptWords(asleep, usual.sleep_min.ready ? usual.sleep_min.mean! : null));
    if (shortNight(asleep, usual.sleep_min)) words.push(say.SHORT_NIGHT);
  } else if (s?.in_bed_min !== undefined) words.push(say.inBedWords(s.in_bed_min));
  // The resting pulse: the day's own, or on a day with last night's figures but none of its own (the Shortcut sends
  // yesterday's resting pulse this morning) the day before's, named as such.
  const rest = v.resting_pulse !== undefined || s || v.hrv_ms !== undefined ? restingFor(days, day) : null;
  if (rest) {
    const late = rest.from !== day, when = day === localDay(now) ? "yesterday" : "the day before";
    figures.push({ label: late ? (when === "yesterday" ? "Yesterday's resting pulse" : "Resting pulse, the day before") : "Resting pulse", value: rest.bpm, unit: "a minute" });
    words.push(say.restingWords(rest.bpm, spreads(rest.bpm, usual.resting_pulse), late ? when : undefined));
  }
  if (v.hrv_ms !== undefined) {
    figures.push({ label: "Recovery measure (Watch)", value: v.hrv_ms, unit: "ms" });
    words.push(say.recoveryWords(v.hrv_ms, spreads(Math.log(v.hrv_ms), usual.ln_hrv)));
  }
  const used = [asleep !== undefined && usual.sleep_min, rest && usual.resting_pulse, v.hrv_ms !== undefined && usual.ln_hrv].filter(Boolean) as Usual[];
  const still = used.find(u => !u.ready);
  if (still) words.push(building(still.days, still.needed, "days"));
  const down = runDownFor(day, days);
  if (down.from === "watch" && down.days) words.push(say.runDownWords(down.days));
  if (unusualResting(days, day)) words.push(say.UNUSUAL_RESTING);
  const { matched, sessions } = matchDay(day, d.workouts, now);
  if (!sessions) for (const m of matched) if (isStrength(m.workout.type) && m.workout.minutes) words.push(say.unloggedWords(m.workout.minutes));
  if (v.steps !== undefined) figures.push({ label: "Steps", value: v.steps, unit: "" });
  if (v.active_kcal !== undefined) figures.push({ label: "Active energy", value: v.active_kcal, unit: "Cal" });
  if (v.exercise_min !== undefined) figures.push({ label: "Exercise", value: v.exercise_min, unit: "min" });
  if (s) { const st = say.stagesWords(s); if (st) lines.push(st); }
  const activity = say.activityWords(v), other = say.otherWords(v);
  if (activity) lines.push(activity);
  for (const m of matched) lines.push(say.workoutWords(m.workout, m.session?.name));
  if (other) lines.push(other);
  if (asleep !== undefined) { const r = regularity(days, day); if (r.sd_min !== null) lines.push(say.regularityWords(r.sd_min)); }
  if (!words.length) { if (activity) words.push(activity); else if (lines.length) words.push(lines[0]); }
  if (!figures.length && !words.length) return null;
  return { title: "Watch", figures, words: words.join(" "), lines: lines.filter(l => !words.includes(l)) };
}
registerDayPart("watch", day => watchPart(day));

/* ---------- the Body part's Watch section and the bots' read ---------- */

const dayIn = (iso: string) => localDay(new Date(iso));
const timeIn = (iso: string) => { const p = partsIn(new Date(iso)); return `${p.h % 12 || 12}:${String(p.mi).padStart(2, "0")} ${p.h < 12 ? "am" : "pm"}`; };
/** When the last packet came, and whether nothing has come for two days or more. */
export function packetState(now = new Date()) {
  const last = lastPacket(), today = localDay(now);
  const ago = last ? Math.floor((now.getTime() - Date.parse(last.at)) / DAY_MS) : null;
  const stale = ago === null || ago >= 2;
  return { at: last?.at ?? null, via: last?.via ?? null, days_ago: ago, stale, words: say.lastPacketWords(last?.at ?? null, today, dayIn, timeIn), ...(stale ? { stale_words: say.noPacketWords(ago) } : {}) };
}

/** His usuals as figures (the recovery measure back from its log), as they stand on a day. */
function usualFigures(u: Usuals) {
  return {
    sleep_min: u.sleep_min.ready ? Math.round(u.sleep_min.mean!) : null,
    resting_pulse: u.resting_pulse.ready ? Math.round(u.resting_pulse.mean! * 10) / 10 : null,
    recovery_measure_ms: u.ln_hrv.ready ? Math.round(Math.exp(u.ln_hrv.mean!)) : null,
    steps: u.steps.ready ? Math.round(u.steps.mean!) : null,
    days: { sleep: u.sleep_min.days, resting_pulse: u.resting_pulse.days, recovery_measure: u.ln_hrv.days, steps: u.steps.days }, needed: NEEDED_DAYS,
  };
}

/** The Body part's Watch section: last night, the last 28 days, his usuals, regularity, when the last packet came. */
export function watchScreen(now = new Date()) {
  const today = localDay(now), from = addDays(today, -(NORMAL_DAYS - 1));
  const days = watchDays(addDays(from, -(NORMAL_DAYS - 1)), today);
  const series = Array.from({ length: NORMAL_DAYS }, (_, i) => addDays(from, i)).map(day => {
    const d = days.get(day);
    return { day, sleep_h: d?.sleep?.asleep_min === undefined ? null : Math.round(d.sleep.asleep_min / 6) / 10, resting_pulse: d?.values.resting_pulse ?? null, hrv_ms: d?.values.hrv_ms ?? null, steps: d?.values.steps ?? null };
  });
  const inside = [...days.keys()].filter(d => d >= from).sort();
  const sleepDay = inside.filter(d => days.get(d)!.sleep).at(-1) ?? null, latest = inside.at(-1) ?? null;
  const usual = usualsFor(days, today);
  const night = sleepDay ? (() => {
    const s = days.get(sleepDay)!.sleep!;
    const u = usualsFor(days, sleepDay).sleep_min;
    return { day: sleepDay, asleep_min: s.asleep_min ?? null, in_bed_min: s.in_bed_min ?? null, core_min: s.core_min ?? null, deep_min: s.deep_min ?? null, rem_min: s.rem_min ?? null, awake_min: s.awake_min ?? null, start: s.start ?? null, end: s.end ?? null,
      words: s.asleep_min !== undefined ? say.sleptWords(s.asleep_min, u.ready ? u.mean! : null) : say.inBedWords(s.in_bed_min ?? 0), stages: say.stagesWords(s) };
  })() : null;
  const reg = regularity(days, sleepDay ?? today);
  return {
    from, to: today, series, night, usual: usualFigures(usual),
    regularity: { ...reg, band_min: reg.sd_min === null ? null : say.regularityBand(reg.sd_min), words: reg.sd_min === null ? `Sleep times: ${reg.nights} of the 4 nights needed this week.` : say.regularityWords(reg.sd_min) },
    latest: latest ? { day: latest, part: watchPart(latest, now, days) } : null,
    packet: packetState(now),
    words: latest ? null : say.NOTHING_YET,
  };
}
export type WatchScreen = ReturnType<typeof watchScreen>;

/** What read_watch gives a bot: each day's figures and words, his usuals, regularity, the flags, and the packet's state. */
export function watchForBot(n = 7, now = new Date()) {
  const today = localDay(now), count = Math.max(1, Math.min(28, Math.floor(n)));
  const days = watchDays(addDays(today, -(count + NORMAL_DAYS)), today);
  const list = Array.from({ length: count }, (_, i) => addDays(today, -i)).filter(day => days.has(day)).map(day => {
    const d = days.get(day)!, part = watchPart(day, now, days);
    const { matched } = matchDay(day, d.workouts, now);
    return {
      day, words: part?.words ?? "", lines: part?.lines ?? [],
      figures: <Record<string, unknown>>{ ...(d.sleep ? { sleep: { asleep_min: d.sleep.asleep_min ?? null, in_bed_min: d.sleep.in_bed_min ?? null, deep_min: d.sleep.deep_min ?? null, core_min: d.sleep.core_min ?? null, rem_min: d.sleep.rem_min ?? null, awake_min: d.sleep.awake_min ?? null } } : {}),
        ...Object.fromEntries(Object.entries(d.values).map(([k, v]) => [k === "hrv_ms" ? "recovery_measure_ms" : k, v])) },
      workouts: matched.map(m => ({ type: m.workout.type, minutes: m.workout.minutes ?? null, average_pulse: m.workout.avg_pulse ?? null, top_pulse: m.workout.max_pulse ?? null,
        active_calories: m.workout.active_kcal ?? null, active_kj: m.workout.active_kcal === undefined ? null : kj(m.workout.active_kcal), distance_m: m.workout.distance_m ?? null,
        strength: isStrength(m.workout.type), with_logged_session: m.session?.name ?? null })),
    };
  });
  const newest = list[0]?.day ?? today, nd = days.get(newest);
  const down = runDownFor(newest, days), reg = regularity(days, newest), usual = usualsFor(days, newest);
  const asleep = nd?.sleep?.asleep_min;
  const packet = packetState(now);
  return {
    days: list,
    usual: usualFigures(usual),
    regularity: { nights: reg.nights, spread_min: reg.sd_min, words: reg.sd_min === null ? null : say.regularityWords(reg.sd_min) },
    flags: {
      day: newest,
      run_down: down.days ? { days: down.days, on: down.on, from: down.from === "watch" ? "the Watch's figures" : "the fingertip morning check", words: down.from === "watch" ? say.runDownWords(down.days) : null } : null,
      short_night: asleep !== undefined && shortNight(asleep, usual.sleep_min),
      unusual_resting_pulse: unusualResting(days, newest) ? say.UNUSUAL_RESTING : null,
    },
    last_packet: packet.at ? { at: packet.at, days_ago: packet.days_ago, words: packet.words } : null,
    resting_pulse_note: say.RESTING_LATE,
    workouts_note: say.WORKOUTS_ROUTE,
    ...(packet.stale ? { no_packet: say.noPacketWords(packet.days_ago) } : {}),
  };
}

// Gym progress: every figure the Progress part and read_progress show, as pure functions over sessions and sets (no
// database here; stats-data.ts loads the record and calls these). Worked out in code, never by a model.
//
// The rules, in one place:
//  - Only ticked sets count, and warm-ups never do.
//  - Estimated one-rep max: Epley (progress.ts), from sets of 1 to 12 reps; a set over 12 reps gives no estimate.
//    A session's estimate is its best set's.
//  - Bodyweight exercises are followed by reps (most reps in a set), with any added weight as its own bests.
//  - A per-hand weight (dumbbells) is doubled for volume only, never for a best.
//  - Weeks run Monday to Sunday on his own local days (a session's local_day, set in his time zone).
//  - Trend: the best estimated max in the last 8 weeks against the best in the 8 weeks before; within 2.5% is level.
//  - Hard sets: each work set counts 1 for each main-muscle group of its exercise and a half for each other group.
import { epley } from "./progress.js";
import { setsWords } from "./words.js";
import type { SetKind } from "./shape.js";

export type StatSession = { id: string; day: string; started_at: string; ended_at: string | null };
export type StatSet = { session: string; exercise: string; kind: SetKind; kg: number | null; reps: number | null; done: boolean };
export type StatExercise = { id: string; name: string; kind: string; primary: string[]; secondary: string[]; bodyweight: boolean; per_side: boolean };
/** His record, as the figures read it: sessions oldest first, their sets in order, and the exercises they name. */
export type TrainingRecord = { sessions: StatSession[]; sets: StatSet[]; exercises: Map<string, StatExercise> };

const round1 = (n: number) => Math.round(n * 10) / 10;
/** A local day n days later (or earlier): plain calendar arithmetic on 2026-12-07. */
export const shiftDay = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** The Monday that starts the week a local day falls in. */
export const weekStart = (day: string) => shiftDay(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2 Dec", or "2 Dec 2025" when it is not this year. */
export const shortDay = (day: string, today?: string) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]}${today && today.slice(0, 4) !== day.slice(0, 4) ? ` ${day.slice(0, 4)}` : ""}`;
const kgText = (n: number) => `${Math.round(n * 100) / 100}`;

/** Ticked and not a warm-up. */
export const counts = (s: StatSet) => s.done && s.kind !== "warmup";
/** A set's estimated one-rep max, or null: no weight, no reps, or more than 12 reps. */
export function estimate(kg: number | null, reps: number | null): number | null {
  if (kg === null || !(kg > 0) || reps === null || reps < 1 || reps > 12) return null;
  return epley(kg, reps);
}
/** kg lifted in a set: weight x reps, both hands for a per-hand weight. */
export const setVolume = (s: StatSet, e: StatExercise | undefined) => s.kg !== null && s.reps !== null && s.kg > 0 && s.reps > 0 ? s.kg * s.reps * (e?.per_side ? 2 : 1) : 0;
/** Strength work only: a cardio or stretch exercise has no lift line and no muscle sets. */
export const isLift = (e: StatExercise | undefined) => !!e && e.kind !== "cardio" && e.kind !== "stretch";

/* ---------- per exercise ---------- */
export type LiftPoint = { day: string; session: string; e1rm: number | null; top_kg: number | null; reps: number | null; volume: number; sets: number };
export type Best = { value: number; kg: number | null; reps: number | null; day: string };
export type Trend = { word: "up" | "level" | "down"; change: number; now: number; before: number };
export type LiftFigures = {
  id: string; name: string; measure: "e1rm" | "reps"; unit: "kg" | "reps"; per_side: boolean;
  series: LiftPoint[];
  bests: { weight: Best | null; e1rm: Best | null; reps: Best | null; volume: Best | null; at_weight: { kg: number; reps: number; day: string }[] };
  recent: { day: string; words: string; sets: { kind: SetKind; kg: number | null; reps: number | null }[] }[];
  trend: Trend | null; sessions: number; sets: number; last: string | null;
};
/** The value a lift's line follows: the best estimated max of a session, or most reps for a bodyweight exercise. */
export const pointValue = (p: LiftPoint, measure: LiftFigures["measure"]) => measure === "reps" ? p.reps : p.e1rm;

/** Everything about one exercise: a point per session, the bests with their dates (the first time each was reached),
 * the last 6 sessions' working sets and the trend word. */
export function liftFigures(record: TrainingRecord, id: string, today: string): LiftFigures | null {
  const e = record.exercises.get(id);
  if (!e) return null;
  const measure = e.bodyweight ? "reps" as const : "e1rm" as const;
  const byId = new Map(record.sessions.map(s => [s.id, s]));
  const mine = new Map<string, StatSet[]>();
  for (const s of record.sets) if (s.exercise === id && counts(s) && byId.has(s.session)) mine.set(s.session, [...(mine.get(s.session) ?? []), s]);
  const sessions = record.sessions.filter(s => mine.has(s.id));
  const series: LiftPoint[] = [];
  let weight: Best | null = null, e1rm: Best | null = null, reps: Best | null = null, volume: Best | null = null;
  const atWeight = new Map<number, { kg: number; reps: number; day: string }>();
  for (const session of sessions) {
    const sets = mine.get(session.id)!;
    let best: number | null = null, top: number | null = null, most: number | null = null, vol = 0;
    for (const s of sets) {
      vol += setVolume(s, e);
      const est = estimate(s.kg, s.reps);
      if (est !== null && (best === null || est > best)) best = est;
      if (s.kg !== null && s.kg > 0 && (top === null || s.kg > top)) top = s.kg;
      if (s.reps !== null && s.reps > 0 && (most === null || s.reps > most)) most = s.reps;
      // Bests: strictly better than everything before, so each keeps the day it was first reached.
      if (s.kg !== null && s.kg > 0 && (!weight || s.kg > weight.value)) weight = { value: s.kg, kg: s.kg, reps: s.reps, day: session.day };
      if (est !== null && (!e1rm || est > e1rm.value)) e1rm = { value: est, kg: s.kg, reps: s.reps, day: session.day };
      if (s.reps !== null && s.reps > 0 && (s.kg === null || s.kg <= 0) && (!reps || s.reps > reps.value)) reps = { value: s.reps, kg: null, reps: s.reps, day: session.day };
      if (s.kg !== null && s.kg > 0 && s.reps !== null && s.reps > 0) {
        const was = atWeight.get(s.kg);
        if (!was || s.reps > was.reps) atWeight.set(s.kg, { kg: s.kg, reps: s.reps, day: session.day });
      }
    }
    vol = round1(vol);
    if (vol > 0 && (!volume || vol > volume.value)) volume = { value: vol, kg: null, reps: null, day: session.day };
    series.push({ day: session.day, session: session.id, e1rm: best, top_kg: top, reps: most, volume: vol, sets: sets.length });
  }
  const recent = sessions.slice(-6).reverse().map(s => {
    const list = mine.get(s.id)!;
    return { day: s.day, words: setsWords(list.map(x => ({ kind: x.kind, kg: x.kg, reps: x.reps, seconds: null, metres: null }))), sets: list.map(x => ({ kind: x.kind, kg: x.kg, reps: x.reps })) };
  });
  return {
    id, name: e.name, measure, unit: measure === "reps" ? "reps" : "kg", per_side: e.per_side, series,
    bests: { weight, e1rm, reps, volume, at_weight: [...atWeight.values()].sort((a, b) => b.kg - a.kg) },
    recent, trend: trendOf(series, measure, today), sessions: sessions.length, sets: [...mine.values()].reduce((n, l) => n + l.length, 0), last: sessions.at(-1)?.day ?? null,
  };
}

/** The best value in the last 8 weeks (today and the 55 days before) against the best in the 8 weeks before that.
 * Level when the change is within 2.5% of the earlier figure. None without a value in both. */
export function trendOf(series: readonly LiftPoint[], measure: LiftFigures["measure"], today: string): Trend | null {
  const start = shiftDay(today, -55), earlier = shiftDay(today, -111);
  let now: number | null = null, before: number | null = null;
  for (const p of series) {
    const v = pointValue(p, measure);
    if (v === null || p.day > today) continue;
    if (p.day >= start) now = now === null ? v : Math.max(now, v);
    else if (p.day >= earlier) before = before === null ? v : Math.max(before, v);
  }
  if (now === null || before === null) return null;
  const change = round1(now - before);
  const word = Math.abs(now - before) <= before * 0.025 + 1e-9 ? "level" : now > before ? "up" : "down";
  return { word, change, now, before };
}

/** One or two fixed sentences about a lift: "Bench: estimated max 102 kg, up 5 kg in 8 weeks. Best 90 x 5 on 2 Dec." */
export function liftWords(f: LiftFigures, today: string): string {
  const name = f.name;
  if (!f.sessions) return `${name}: not done yet.`;
  const recent = f.series.filter(p => p.day >= shiftDay(today, -55) && p.day <= today).map(p => pointValue(p, f.measure)).filter((v): v is number => v !== null);
  const now = recent.length ? Math.max(...recent) : null;
  if (f.measure === "reps") {
    const most = f.bests.reps ? ` Most ${f.bests.reps.value} on ${shortDay(f.bests.reps.day, today)}.` : "";
    if (now === null) return `${name}: not done in the last 8 weeks.${most}`;
    const head = `${name}: best ${now} ${now === 1 ? "rep" : "reps"} in a set in the last 8 weeks`;
    const t = f.trend;
    if (!t) return `${head}.${most}`;
    return t.word === "level" ? `${head}, level with the 8 weeks before.${most}` : `${head}, ${t.word} ${Math.abs(t.change)} on the 8 weeks before.${most}`;
  }
  const best = f.bests.e1rm ? ` Best ${kgText(f.bests.e1rm.kg!)} x ${f.bests.e1rm.reps} on ${shortDay(f.bests.e1rm.day, today)}.` : "";
  if (now === null) {
    if (f.series.some(p => p.e1rm !== null)) return `${name}: not done in the last 8 weeks.${best}`;
    const heaviest = f.bests.weight ? ` Heaviest ${kgText(f.bests.weight.value)} kg on ${shortDay(f.bests.weight.day, today)}.` : "";
    return `${name}: no set of 12 reps or fewer with a weight, so no estimated max.${heaviest}`;
  }
  const head = `${name}: estimated max ${kgText(now)} kg`;
  const t = f.trend;
  if (!t) return `${head}. Not enough earlier sessions to compare yet.${best}`;
  return t.word === "level" ? `${head}, level over 8 weeks.${best}` : `${head}, ${t.word} ${kgText(Math.abs(t.change))} kg in 8 weeks.${best}`;
}

/** The lifts he does most: sessions with each strength exercise since `from` (all time when none that recently). */
export function mostTrained(record: TrainingRecord, from: string, n = 6): string[] {
  const tally = (since: string) => {
    const days = new Map(record.sessions.map(s => [s.id, s.day]));
    const seen = new Map<string, Set<string>>();
    for (const s of record.sets) {
      const day = days.get(s.session);
      if (!counts(s) || !day || day < since || !isLift(record.exercises.get(s.exercise))) continue;
      seen.set(s.exercise, (seen.get(s.exercise) ?? new Set()).add(s.session));
    }
    return [...seen].map(([id, set]) => [id, set.size] as const).sort((a, b) => b[1] - a[1] || record.exercises.get(a[0])!.name.localeCompare(record.exercises.get(b[0])!.name));
  };
  const recent = tally(from);
  return (recent.length ? recent : tally("0000-00-00")).slice(0, n).map(([id]) => id);
}

/* ---------- muscle groups ---------- */
export const GROUPS = ["chest", "back", "shoulders", "biceps", "triceps", "forearms", "abs", "glutes", "quads", "hamstrings", "calves", "neck", "other"] as const;
export type Group = (typeof GROUPS)[number];
/** The library's 17 muscles in about a dozen plain groups. */
export const GROUP_OF: Record<string, Group> = {
  abdominals: "abs", abductors: "glutes", adductors: "other", biceps: "biceps", calves: "calves", chest: "chest", forearms: "forearms", glutes: "glutes",
  hamstrings: "hamstrings", lats: "back", "lower back": "back", "middle back": "back", neck: "neck", quadriceps: "quads", shoulders: "shoulders", traps: "back", triceps: "triceps",
};
const groupOf = (m: string): Group => GROUP_OF[m] ?? "other";
/** What one work set of an exercise counts for each group: 1 for a main-muscle group, a half for each other group. */
export function setShares(e: StatExercise): Map<Group, number> {
  const out = new Map<Group, number>();
  for (const m of e.primary) out.set(groupOf(m), 1);
  for (const m of e.secondary) if (!out.has(groupOf(m))) out.set(groupOf(m), 0.5);
  return out;
}
export type GroupSets = Record<Group, number>;
const zero = (): GroupSets => Object.fromEntries(GROUPS.map(g => [g, 0])) as GroupSets;

/** Hard sets for each group, for each day from `from` to `to` (both included), as a map from day. */
function groupSetsByDay(record: TrainingRecord, from: string, to: string) {
  const days = new Map(record.sessions.map(s => [s.id, s.day]));
  const shares = new Map<string, Map<Group, number>>();
  const out = new Map<string, GroupSets>();
  for (const s of record.sets) {
    const day = days.get(s.session), e = record.exercises.get(s.exercise);
    if (!day || day < from || day > to || !counts(s) || !isLift(e)) continue;
    let share = shares.get(s.exercise);
    if (!share) shares.set(s.exercise, share = setShares(e!));
    const g = out.get(day) ?? zero();
    for (const [group, n] of share) g[group] += n;
    out.set(day, g);
  }
  return out;
}
/** Hard sets for each group in each week (Monday) from the week of `from` to the week of `to`. */
export function weeklyGroupSets(record: TrainingRecord, from: string, to: string): { week: string; sets: GroupSets }[] {
  const first = weekStart(from), last = weekStart(to);
  const byDay = groupSetsByDay(record, first, shiftDay(last, 6));
  const weeks: { week: string; sets: GroupSets }[] = [];
  for (let w = first; w <= last; w = shiftDay(w, 7)) weeks.push({ week: w, sets: zero() });
  for (const [day, g] of byDay) {
    const w = weeks.find(x => x.week === weekStart(day));
    if (w) for (const k of GROUPS) w.sets[k] += g[k];
  }
  return weeks;
}
/** This week's hard sets and the average of the 4 whole weeks before it, for each group. */
export function muscleFigures(record: TrainingRecord, today: string) {
  const weeks = weeklyGroupSets(record, shiftDay(weekStart(today), -28), today);
  const now = weeks.at(-1)!.sets, before = weeks.slice(0, 4);
  return GROUPS.map(g => ({ group: g, this_week: round1(now[g]), average: round1(before.reduce((n, w) => n + w.sets[g], 0) / 4) }));
}

export const PUSH: readonly Group[] = ["chest", "shoulders", "triceps"];
export const PULL: readonly Group[] = ["back", "biceps"];
export const UPPER: readonly Group[] = ["chest", "back", "shoulders", "biceps", "triceps", "forearms", "neck"];
export const LOWER: readonly Group[] = ["glutes", "quads", "hamstrings", "calves"];
export const BALANCE_LINES = {
  pull: "Pull work has been under half of push for a month.",
  push: "Push work has been under half of pull for a month.",
  lower: "Lower body work has been under half of upper body for a month.",
  upper: "Upper body work has been under half of lower body for a month.",
} as const;
/** Push against pull and upper against lower over the last 4 weeks (today and the 27 days before), as plain hard-set
 * totals. One fixed line when one side had under half the other, and only when his record covers those 4 weeks. */
export function balance(record: TrainingRecord, today: string) {
  const from = shiftDay(today, -27);
  const totals = zero();
  for (const [, g] of groupSetsByDay(record, from, today)) for (const k of GROUPS) totals[k] += g[k];
  const sum = (list: readonly Group[]) => round1(list.reduce((n, g) => n + totals[g], 0));
  const push = sum(PUSH), pull = sum(PULL), upper = sum(UPPER), lower = sum(LOWER);
  const covered = record.sessions.some(s => s.day <= from) && record.sessions.some(s => s.day >= from && s.day <= today);
  const lines: string[] = [];
  if (covered) {
    if (push > 0 && pull < push / 2) lines.push(BALANCE_LINES.pull);
    if (pull > 0 && push < pull / 2) lines.push(BALANCE_LINES.push);
    if (upper > 0 && lower < upper / 2) lines.push(BALANCE_LINES.lower);
    if (lower > 0 && upper < lower / 2) lines.push(BALANCE_LINES.upper);
  }
  const ratio = (a: number, b: number) => a > 0 && b > 0 ? round1(a / b) : null;
  return { from, to: today, push, pull, upper, lower, push_to_pull: ratio(push, pull), upper_to_lower: ratio(upper, lower), lines };
}

/* ---------- turning up ---------- */
/** Said once, small, beside the weeks: general information, not a verdict. */
export const GUIDELINE = "General information: guidelines for adults suggest muscle-strengthening activity on at least 2 days a week.";
/** Sessions with at least one ticked set, by week. */
function sessionsByWeek(record: TrainingRecord) {
  const trained = new Set(record.sets.filter(s => s.done).map(s => s.session));
  const out = new Map<string, number>();
  for (const s of record.sessions) if (trained.has(s.id)) out.set(weekStart(s.day), (out.get(weekStart(s.day)) ?? 0) + 1);
  return out;
}
/** Sessions in each of the last n weeks (this week last), the 12-week grid and the runs of weeks with 2 or more. */
export function turningUp(record: TrainingRecord, today: string, n = 12) {
  const byWeek = sessionsByWeek(record), thisWeek = weekStart(today);
  const weeks = Array.from({ length: n }, (_, i) => shiftDay(thisWeek, -7 * (n - 1 - i))).map(week => ({ week, sessions: byWeek.get(week) ?? 0 }));
  // The grid: a row per week, a cell per day, shaded by sets against his own busiest day in the grid.
  const days = new Map(record.sessions.map(s => [s.id, s.day]));
  const sets = new Map<string, number>(), sessionsOn = new Map<string, Set<string>>();
  for (const s of record.sets) {
    const day = days.get(s.session);
    if (!day || !s.done) continue;
    sessionsOn.set(day, (sessionsOn.get(day) ?? new Set()).add(s.session));
    if (counts(s)) sets.set(day, (sets.get(day) ?? 0) + 1);
  }
  const first = weeks[0].week, cells = Array.from({ length: n * 7 }, (_, i) => shiftDay(first, i));
  const max = Math.max(0, ...cells.map(d => sets.get(d) ?? 0));
  const grid = weeks.map((w, r) => ({ week: w.week, days: cells.slice(r * 7, r * 7 + 7).map(day => {
    const k = sets.get(day) ?? 0, trained = sessionsOn.has(day);
    return { day, sets: k, trained, level: !trained ? 0 : k === 0 || max === 0 ? 1 : Math.max(1, Math.ceil((3 * k) / max)), future: day > today };
  }) }));
  // Runs: weeks in a row with 2 or more sessions. This week counts once it has 2; until then the run is last week's.
  const all = [...byWeek.keys()].sort();
  let longest = 0, run = 0;
  if (all.length) for (let w = all[0]; w <= thisWeek; w = shiftDay(w, 7)) {
    if ((byWeek.get(w) ?? 0) >= 2) longest = Math.max(longest, ++run);
    else if (w !== thisWeek) run = 0;
  }
  let current = 0;
  for (let w = (byWeek.get(thisWeek) ?? 0) >= 2 ? thisWeek : shiftDay(thisWeek, -7); (byWeek.get(w) ?? 0) >= 2; w = shiftDay(w, -7)) current++;
  return { weeks, grid, current_run: current, longest_run: longest, guideline: GUIDELINE };
}

/* ---------- volume ---------- */
const minutesOf = (s: StatSession) => s.ended_at ? Math.max(0, Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 60000)) : null;
/** kg lifted in each session (warm-ups out, per-hand weights both hands) and how long it ran. */
export function sessionVolumes(record: TrainingRecord, from = "0000-00-00", to = "9999-12-31") {
  const vol = new Map<string, number>(), setsIn = new Map<string, number>();
  for (const s of record.sets) {
    if (!counts(s)) continue;
    vol.set(s.session, (vol.get(s.session) ?? 0) + setVolume(s, record.exercises.get(s.exercise)));
    setsIn.set(s.session, (setsIn.get(s.session) ?? 0) + 1);
  }
  return record.sessions.filter(s => s.day >= from && s.day <= to && setsIn.has(s.id))
    .map(s => ({ session: s.id, day: s.day, kg: Math.round(vol.get(s.id) ?? 0), sets: setsIn.get(s.id)!, minutes: minutesOf(s) }));
}
/** kg lifted each week from the week of `from` to the week of `to`, with the sessions and their average length. */
export function weeklyVolume(record: TrainingRecord, from: string, to: string) {
  const list = sessionVolumes(record, weekStart(from), to), out: { week: string; kg: number; sessions: number; minutes: number | null }[] = [];
  for (let w = weekStart(from); w <= weekStart(to); w = shiftDay(w, 7)) {
    const these = list.filter(s => weekStart(s.day) === w), timed = these.filter(s => s.minutes !== null);
    out.push({ week: w, kg: these.reduce((n, s) => n + s.kg, 0), sessions: these.length, minutes: timed.length ? Math.round(timed.reduce((n, s) => n + s.minutes!, 0) / timed.length) : null });
  }
  return out;
}
/** This week so far: sessions and work sets. */
export function weekSoFar(record: TrainingRecord, today: string) {
  const week = weekStart(today), days = new Map(record.sessions.map(s => [s.id, s.day]));
  const sessions = new Set<string>(); let sets = 0;
  for (const s of record.sets) {
    const day = days.get(s.session);
    if (!day || day < week || day > today || !s.done) continue;
    sessions.add(s.session); if (counts(s)) sets++;
  }
  return { week, sessions: sessions.size, sets, words: `This week: ${sessions.size} ${sessions.size === 1 ? "session" : "sessions"}, ${sets} ${sets === 1 ? "set" : "sets"}.` };
}

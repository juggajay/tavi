// His normal, shared by the kinds of check: one value a local day, the usual over the last 28 days and the last 7.
// Nothing here knows any figure for other people; every comparison is with his own earlier readings.
import { addDays } from "../time.js";
import { median } from "./signal.js";
import type { AlertUsual, AlertValues, BodyCheck, PulseNormal, PulseValues } from "./shape.js";

export const NORMAL_DAYS = 28, NEEDED_DAYS = 7, RECENT_DAYS = 7, NEEDED_TESTS = 3, USUAL_TESTS = 20;
/**
 * The smallest day-to-day spread used, so a run of nearly identical first readings cannot make a small change look
 * large: a beat a minute for the pulse, 0.05 for the recovery measure's log (a few ms, about what one reading's
 * timing alone can move it).
 */
export const LEAST_SPREAD = { pulse: 1, ln_rmssd: 0.05 } as const;

export type DayValue = { day: string; pulse: number; ln_rmssd: number };
/** One value a local day: the median of that day's good morning checks. */
export function pulseDays(checks: readonly BodyCheck[]): DayValue[] {
  const byDay = new Map<string, PulseValues[]>();
  for (const c of checks) if (c.kind === "pulse" && c.quality === "good") byDay.set(c.local_day, [...(byDay.get(c.local_day) ?? []), c.values as PulseValues]);
  return [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, list]) => ({
    day, pulse: median(list.map(v => v.pulse!)), ln_rmssd: median(list.map(v => v.ln_rmssd!)),
  }));
}
const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const spread = (v: readonly number[], least: number) => {
  if (v.length < 2) return least;
  const m = mean(v);
  return Math.max(least, Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1)));
};
const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

/** His normal as it stands on `day`: the 28 local days ending that day; ready with readings on at least 7 of them. */
export function pulseNormal(days: readonly DayValue[], day: string): PulseNormal {
  const inside = days.filter(d => d.day <= day && d.day > addDays(day, -NORMAL_DAYS));
  const normal: PulseNormal = { ready: inside.length >= NEEDED_DAYS, days: inside.length, needed: NEEDED_DAYS };
  const recent = inside.filter(d => d.day > addDays(day, -RECENT_DAYS));
  if (recent.length) {
    const ln = mean(recent.map(d => d.ln_rmssd));
    normal.recent = { days: recent.length, pulse: round(mean(recent.map(d => d.pulse)), 1), ln_rmssd: round(ln, 2), rmssd: round(Math.exp(ln), 1) };
  }
  if (!normal.ready) return normal;
  const ln = inside.map(d => d.ln_rmssd), beats = inside.map(d => d.pulse);
  normal.pulse = { mean: round(mean(beats), 1), sd: round(spread(beats, LEAST_SPREAD.pulse), 2) };
  normal.ln_rmssd = { mean: round(mean(ln), 3), sd: round(spread(ln, LEAST_SPREAD.ln_rmssd), 3) };
  normal.rmssd = round(Math.exp(mean(ln)), 1);
  return normal;
}

/**
 * Run down: the last check days in a row, ending on `day`, each with the pulse above his usual by more than the larger
 * of one spread and 3 beats and the recovery measure below his usual by more than one spread. Two days in a row are
 * needed, or three when he has checked three days running. A day with no good reading breaks the run. Returns how many
 * days running it has been (0: it does not apply).
 */
export function runDown(days: readonly DayValue[], day: string, normal: PulseNormal): number {
  if (!normal.ready || !normal.pulse || !normal.ln_rmssd) return 0;
  const newest = days.filter(d => d.day <= day).sort((a, b) => b.day.localeCompare(a.day));
  if (newest[0]?.day !== day) return 0;
  let run = 1;
  while (run < newest.length && newest[run].day === addDays(day, -run)) run++;
  if (run < 2) return 0;
  const { pulse, ln_rmssd } = normal;
  const meets = (d: DayValue) => d.pulse - pulse.mean > Math.max(pulse.sd, 3) && ln_rmssd.mean - d.ln_rmssd > ln_rmssd.sd;
  let n = 0;
  while (n < run && meets(newest[n])) n++;
  return n >= Math.min(3, run) ? n : 0;
}

/** His usual on the alertness test: from his last 20 good tests before this one, needing at least 3. */
export function alertUsual(earlier: readonly BodyCheck[]): AlertUsual {
  const good = earlier.filter(c => c.kind === "alert" && c.quality === "good").sort((a, b) => b.taken_at.localeCompare(a.taken_at)).slice(0, USUAL_TESTS);
  const usual: AlertUsual = { ready: good.length >= NEEDED_TESTS, tests: good.length, needed: NEEDED_TESTS };
  if (!usual.ready) return usual;
  usual.median_ms = median(good.map(c => (c.values as AlertValues).median_ms!));
  usual.lapses = median(good.map(c => (c.values as AlertValues).lapses!));
  return usual;
}

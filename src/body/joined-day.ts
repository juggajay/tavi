// One day's digest for the joined-up lines (joined.ts): the figures and flags each domain's own code already works out,
// gathered for a day as it stood then (stepping back a day shows that day's lines as they were). Read-only: nothing here
// writes, changes the grocery order or touches the house food record beyond reading it.
import { db } from "../store/db.js";
import { addDays, atLocal, localDay, weekdayOf } from "../time.js";
import { NORMAL_DAYS } from "./baseline.js";
import { isStrength } from "./watch-shape.js";
import { matchDay, runDownFor, shortNight, usualsFor, watchDays } from "./watch.js";
import { weightsBetween, weightTrend } from "./weight.js";
import { listChecks } from "./store.js";
import { isDue } from "./skin.js";
import { listSpots, spotSessions } from "./skin-store.js";
import { todayPlan } from "../training/routines.js";
import { entriesFor, foodWeek, dayTotals } from "../eating/log.js";
import { targets } from "../eating/targets.js";
import { cal } from "../eating/figures.js";
import { houseProtein } from "../eating/house.js";
import { ROUGH_SHARE, type JoinDay } from "./joined.js";

const FIRST = "2000-01-01";
const dayNumber = (ymd: string) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))) / 86_400_000;
const between = (a: string, b: string) => Math.round(dayNumber(b) - dayNumber(a));
type SessionRow = { local_day: string; state: "open" | "done"; routine_ref: string | null };

/** What each line reads about a day, from the record as it stood on that day. now: the clock (today's evening, the plan). */
export function joinDay(day: string, now = new Date()): JoinDay {
  const today = localDay(now), isToday = day === today;
  // The Watch: the night that ended this morning and the run-down flag (its figures first, else the fingertip check).
  const days = watchDays(addDays(day, -(NORMAL_DAYS - 1)), day), w = days.get(day);
  const asleep = w?.sleep?.asleep_min;
  const night = asleep === undefined ? null : { asleep_min: asleep, short: shortNight(asleep, usualsFor(days, day).sleep_min) };
  const down = runDownFor(day, days);
  // Training: planned from the routine (today only: a plan is about today), open or finished that day.
  const sessions = db.prepare("SELECT local_day, state, routine_ref FROM training_sessions WHERE local_day = ?").all(day) as SessionRow[];
  const planned = isToday ? (() => { try { return ["ready", "open", "done"].includes(todayPlan(now).state); } catch { return false; } })() : false;
  const training = { planned, open: sessions.some(s => s.state === "open"), done: sessions.some(s => s.state === "done") };
  // Food: protein so far, his own targets, and the 21 complete days before it for the weight line.
  const eaten = entriesFor(day);
  const mine = targets(), protein = mine.find(t => t.key === "protein_g"), energy = mine.find(t => t.key === "energy_kj");
  const evening = !isToday || now.getTime() >= atLocal(day, 18, 0).getTime();
  const week = foodWeek(addDays(day, -1), 21).filter(x => x.entries > 0 && x.kj > 0 && x.rough_share < ROUGH_SHARE);
  // Weight: the smoothed trend today and three weeks before (it must reach back that far), and weighings in between.
  const weights = weightsBetween(FIRST, day), line = weightTrend(weights, day);
  const then = line.find(p => p.day === addDays(day, -21)), now_ = line.at(-1);
  const weighings = new Set(weights.filter(x => x.day > addDays(day, -21) && x.day <= day).map(x => x.day)).size;
  // The Watch's strength workouts with nothing logged that day (the Watch's route that brings workouts only).
  const unlogged = (() => {
    if (!w?.workouts.length) return [];
    const m = matchDay(day, w.workouts, now);
    return m.sessions ? [] : m.matched.filter(x => isStrength(x.workout.type) && x.workout.minutes).map(x => x.workout.minutes!);
  })();
  // (The alertness test is not read here: its own sentence already says what a slow test after a short night means, so
  // no line is added for it, and none of these lines speaks of alertness.)
  return {
    day, monday: weekdayOf(day) === 1, evening, night,
    run_down: down.days > 0 && down.from ? { days: down.days, from: down.from } : null,
    training,
    protein_g: eaten.length ? dayTotals(isToday ? eaten.filter(e => Date.parse(e.at) <= now.getTime()) : eaten).protein_g : null,
    protein_target: protein ? { value: protein.value, low: protein.low } : null,
    house_protein: isToday && protein && training.done ? safeHouse() : [],
    weight: then && now_ ? { trend_now: now_.trend, trend_then: then.trend, weighings } : null,
    intake: week.length ? { days: week.length, mean_cal: week.reduce((n, x) => n + x.cal, 0) / week.length } : null,
    energy_target_cal: energy ? cal(energy.value) : null,
    unlogged_watch_min: unlogged,
    checks: checksAsOf(day),
    last_week_sessions: weekdayOf(day) === 1 ? lastWeek(day) : null,
  };
}
const safeHouse = () => { try { return houseProtein(3); } catch { return []; } };

/** Checks coming due as of a day: spots whose photos are due, days since the vision test, a gap in the morning checks. */
function checksAsOf(day: string): JoinDay["checks"] {
  // A spot counts from the day it was made to the day before it was put away, both by his local day (the times are kept
  // in UTC: before 11 am in Sydney the UTC date is still the day before).
  const spots = listSpots().filter(s => localDay(new Date(s.created_at)) <= day && (!s.archived_at || localDay(new Date(s.archived_at)) > day));
  const skin_due = spots.filter(s => isDue(spotSessions(s.id).filter(c => c.local_day <= day).at(-1)?.local_day ?? null, day)).length;
  const sight = listChecks({ kind: "sight" }).find(c => c.local_day <= day && c.quality !== "poor");
  // Morning checks: the days he took one (any reading), the newest on or before the day, and the run of days ending there.
  const pulseDays = [...new Set(listChecks({ kind: "pulse", fromDay: addDays(day, -60) }).filter(c => c.local_day <= day).map(c => c.local_day))].sort().reverse();
  let run = 0;
  if (pulseDays.length) { run = 1; while (run < pulseDays.length && pulseDays[run] === addDays(pulseDays[0], -run)) run++; }
  return { skin_due, sight_days: sight ? between(sight.local_day, day) : null, pulse_gap: pulseDays.length ? between(pulseDays[0], day) : null, pulse_run: run };
}
/** Finished sessions Monday to Sunday last week, when he has trained in the 12 weeks up to then (else nothing to say). */
function lastWeek(monday: string): number | null {
  const from = addDays(monday, -7), to = addDays(monday, -1);
  const any = db.prepare("SELECT 1 FROM training_sessions WHERE state = 'done' AND local_day >= ? AND local_day <= ? LIMIT 1").get(addDays(monday, -84), to);
  if (!any) return null;
  return (db.prepare("SELECT COUNT(*) AS n FROM training_sessions WHERE state = 'done' AND local_day >= ? AND local_day <= ?").get(from, to) as { n: number }).n;
}


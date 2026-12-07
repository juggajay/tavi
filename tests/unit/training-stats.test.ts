// Gym progress figures (src/training/stats.ts) on a made-up year of training with known answers: estimated max (Epley,
// 12 reps or fewer), bests with the day each was first reached, warm-ups and unticked sets ignored, per-hand weights
// doubled for volume only, the trend word at its 2.5% edges, hard sets per muscle group with halves, weeks Monday to
// Sunday on his local days across both daylight-saving changes, push/pull and upper/lower balance with its one line,
// sessions per week, the 12-week grid, runs of weeks with 2 or more, volume, and the sentences. Then the same figures
// read from the database (stats-data.ts), pinned lifts and the routes. Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { setSetting } from "../../src/store/proactive.js";
import { localDay } from "../../src/time.js";
import {
  BALANCE_LINES, GUIDELINE, balance, estimate, liftFigures, liftWords, mostTrained, muscleFigures, sessionVolumes, setShares, shiftDay, shortDay, trendOf,
  turningUp, weekSoFar, weekStart, weeklyGroupSets, weeklyVolume,
  type LiftPoint, type StatExercise, type TrainingRecord,
} from "../../src/training/stats.js";
import { liftScreen, pinLifts, pinnedLifts, progressScreen } from "../../src/training/stats-data.js";
import { addSet, startSession } from "../../src/training/service.js";
import { addWeight } from "../../src/body/weight.js";
import type { SetKind } from "../../src/training/shape.js";
import { rig } from "./hq-api-fixture.test.js";

setSetting("time.zone", "Australia/Sydney");
const TODAY = "2026-12-07"; // a Monday

/* ---------- small helpers ---------- */
assert.equal(weekStart("2026-12-07"), "2026-12-07"); assert.equal(weekStart("2026-12-13"), "2026-12-07"); assert.equal(weekStart("2026-12-06"), "2026-11-30");
assert.equal(shiftDay("2026-12-07", -55), "2026-10-13"); assert.equal(shiftDay("2026-02-27", 2), "2026-03-01");
assert.equal(shortDay("2026-12-02", TODAY), "2 Dec"); assert.equal(shortDay("2025-03-14", TODAY), "14 Mar 2025");
assert.equal(estimate(100, 5), 116.7); assert.equal(estimate(100, 12), 140); assert.equal(estimate(100, 13), null, "over 12 reps: no estimate");
assert.equal(estimate(0, 5), null); assert.equal(estimate(null, 5), null); assert.equal(estimate(80, 0), null);

/* ---------- the made-up year ---------- */
const ex = (id: string, name: string, primary: string[], secondary: string[], o: Partial<StatExercise> = {}): [string, StatExercise] =>
  [id, { id, name, kind: "strength", primary, secondary, bodyweight: false, per_side: false, ...o }];
const EXERCISES = new Map<string, StatExercise>([
  ex("bench", "Bench", ["chest"], ["shoulders", "triceps"]),
  ex("row", "Row", ["middle back"], ["biceps", "lats"]), // lats is back too: the main group wins, no half
  ex("squat", "Squat", ["quadriceps"], ["glutes", "hamstrings"]),
  ex("pullup", "Pull-up", ["lats"], ["biceps", "middle back"], { bodyweight: true }),
  ex("db-press", "Dumbbell press", ["chest"], ["triceps"], { per_side: true }),
  ex("run", "Run", ["quadriceps"], [], { kind: "cardio" }),
]);
type Row = [exercise: string, kind: SetKind, kg: number | null, reps: number | null, done?: boolean];
const build = () => {
  const r: TrainingRecord = { sessions: [], sets: [], exercises: EXERCISES };
  let n = 0;
  const add = (day: string, rows: Row[], minutes = 60) => {
    const id = `s${++n}`, start = `${day}T07:00:00.000Z`;
    r.sessions.push({ id, day, started_at: start, ended_at: new Date(Date.parse(start) + minutes * 60000).toISOString() });
    for (const [exercise, kind, kg, reps, done = true] of rows) r.sets.push({ session: id, exercise, kind, kg, reps, done });
    return id;
  };
  return { r, add };
};
const times = (n: number, row: Row): Row[] => Array.from({ length: n }, () => row);
const { r: year, add } = build();
for (let i = 0; i <= 52; i++) {
  const mon = shiftDay("2025-12-08", 7 * i), thu = shiftDay(mon, 3);
  if (mon === "2026-08-03") continue; // a week off
  const kg = 70 + 2.5 * Math.floor(i / 4); // up 2.5 kg every 4 weeks
  const monday: Row[] = [["bench", "warmup", 40, 10], ...times(3, ["bench", "work", kg, 5]), ...times(3, ["row", "work", 60, 10])];
  if (mon === "2026-10-05") monday.push(...times(6, ["row", "work", 60, 10])); // one busy day in the grid
  if (i === 52) monday.push(["bench", "work", 200, 1, false], ["bench", "warmup", 150, 1]); // unticked, and a heavy warm-up: neither counts
  add(mon, monday);
  if (i === 52 || mon === "2026-03-02" || mon === "2026-03-09") continue; // this week so far; two weeks of one session
  add(thu, [...times(3, ["squat", "work", 100, 5]), ...times(3, ["pullup", "work", null, 5 + Math.floor(i / 8)])]);
}

/* ---------- per exercise ---------- */
const bench = liftFigures(year, "bench", TODAY)!;
assert.equal(bench.measure, "e1rm"); assert.equal(bench.sessions, 52); assert.equal(bench.sets, 52 * 3, "warm-ups and unticked sets are not counted");
assert.deepEqual(bench.bests.weight, { value: 102.5, kg: 102.5, reps: 5, day: "2026-12-07" }, "the 150 warm-up and the unticked 200 are not bests");
assert.deepEqual(bench.bests.e1rm, { value: 119.6, kg: 102.5, reps: 5, day: "2026-12-07" });
assert.deepEqual(bench.bests.volume, { value: 1537.5, kg: null, reps: null, day: "2026-12-07" });
assert.equal(bench.bests.reps, null);
assert.equal(bench.bests.at_weight.length, 14);
assert.deepEqual(bench.bests.at_weight.at(-1), { kg: 70, reps: 5, day: "2025-12-08" }, "each best keeps the day it was first reached");
assert.deepEqual(bench.bests.at_weight[0], { kg: 102.5, reps: 5, day: "2026-12-07" });
assert.deepEqual(bench.trend, { word: "up", change: 5.8, now: 119.6, before: 113.8 });
assert.equal(bench.recent.length, 6); assert.equal(bench.recent[0].day, TODAY); assert.equal(bench.recent[0].words, "102.5 x 5, 5, 5");
assert.equal(bench.series[0].e1rm, 81.7); assert.equal(bench.series[0].top_kg, 70);
assert.equal(liftWords(bench, TODAY), "Bench: estimated max 119.6 kg, up 5.8 kg in 8 weeks. Best 102.5 x 5 on 7 Dec.");
const pull = liftFigures(year, "pullup", TODAY)!;
assert.equal(pull.measure, "reps"); assert.equal(pull.unit, "reps");
assert.deepEqual(pull.bests.reps, { value: 11, kg: null, reps: 11, day: "2026-11-12" });
assert.deepEqual(pull.trend, { word: "up", change: 1, now: 11, before: 10 });
assert.equal(liftWords(pull, TODAY), "Pull-up: best 11 reps in a set in the last 8 weeks, up 1 on the 8 weeks before. Most 11 on 12 Nov.");
assert.deepEqual(mostTrained(year, shiftDay(TODAY, -83)), ["bench", "pullup", "row", "squat"], "ties in name order; the cardio run is never a lift");
assert.equal(liftFigures(year, "nope", TODAY), null);

/* ---------- per-hand weights: doubled for volume only ---------- */
{
  const { r, add: put } = build();
  put("2026-12-01", [["db-press", "work", 30, 10], ["db-press", "work", 30, 10], ["db-press", "warmup", 10, 10]]);
  const f = liftFigures(r, "db-press", TODAY)!;
  assert.equal(f.bests.weight!.value, 30, "a per-hand best is the hand's weight");
  assert.equal(f.bests.e1rm!.value, 40);
  assert.equal(f.bests.volume!.value, 1200, "volume counts both hands");
  assert.deepEqual(sessionVolumes(r).map(s => s.kg), [1200]);
  assert.equal(liftWords(f, TODAY), "Dumbbell press: estimated max 40 kg. Not enough earlier sessions to compare yet. Best 30 x 10 on 1 Dec.");
}

/* ---------- the trend word at its edges ---------- */
const pt = (day: string, e1rm: number): LiftPoint => ({ day, session: day, e1rm, top_kg: null, reps: null, volume: 0, sets: 1 });
const trend = (before: number, now: number) => trendOf([pt("2026-09-01", before), pt("2026-12-01", now)], "e1rm", TODAY);
assert.equal(trend(100, 102.5)!.word, "level", "2.5% up is still level");
assert.deepEqual(trend(100, 102.6), { word: "up", change: 2.6, now: 102.6, before: 100 });
assert.equal(trend(100, 97.5)!.word, "level", "2.5% down is still level");
assert.deepEqual(trend(100, 97.4), { word: "down", change: -2.6, now: 97.4, before: 100 });
assert.equal(trendOf([pt("2026-12-01", 100)], "e1rm", TODAY), null, "nothing earlier: no word");
assert.equal(trendOf([pt("2026-10-12", 90), pt("2026-10-13", 100)], "e1rm", TODAY)!.before, 90, "12 Oct is the last day of the 8 weeks before");
assert.equal(trendOf([pt("2026-08-17", 90), pt("2026-10-13", 100)], "e1rm", TODAY), null, "17 Aug is outside both");
assert.equal(trendOf([pt("2026-09-01", 100), pt("2026-12-08", 120)], "e1rm", TODAY), null, "a day after today is not counted");
{
  const { r, add: put } = build();
  put("2026-09-01", [["squat", "work", 100, 5]]); put("2026-12-01", [["squat", "work", 100, 5]]);
  assert.equal(liftWords(liftFigures(r, "squat", TODAY)!, TODAY), "Squat: estimated max 116.7 kg, level over 8 weeks. Best 100 x 5 on 1 Sep.");
  const { r: r2, add: put2 } = build();
  put2("2026-09-01", [["squat", "work", 100, 5]]); put2("2026-12-01", [["squat", "work", 90, 5]]);
  assert.equal(liftWords(liftFigures(r2, "squat", TODAY)!, TODAY), "Squat: estimated max 105 kg, down 11.7 kg in 8 weeks. Best 100 x 5 on 1 Sep.");
  const { r: r3, add: put3 } = build();
  put3("2026-06-01", [["squat", "work", 100, 5]]);
  assert.equal(liftWords(liftFigures(r3, "squat", TODAY)!, TODAY), "Squat: not done in the last 8 weeks. Best 100 x 5 on 1 Jun.");
  const { r: r4, add: put4 } = build();
  put4("2026-12-01", [["squat", "work", 60, 20]]);
  assert.equal(liftWords(liftFigures(r4, "squat", TODAY)!, TODAY), "Squat: no set of 12 reps or fewer with a weight, so no estimated max. Heaviest 60 kg on 1 Dec.");
}

/* ---------- muscle groups ---------- */
assert.deepEqual([...setShares(EXERCISES.get("row")!)], [["back", 1], ["biceps", 0.5]], "lats is back, already a main group: no half");
assert.deepEqual([...setShares(EXERCISES.get("bench")!)], [["chest", 1], ["shoulders", 0.5], ["triceps", 0.5]]);
const muscles = Object.fromEntries(muscleFigures(year, TODAY).filter(m => m.this_week || m.average).map(m => [m.group, [m.this_week, m.average]]));
assert.deepEqual(muscles, {
  chest: [3, 3], back: [3, 6], shoulders: [1.5, 1.5], biceps: [1.5, 3], triceps: [1.5, 1.5], quads: [0, 3], glutes: [0, 1.5], hamstrings: [0, 1.5],
}, "this week (Monday only) and the average of the 4 weeks before; warm-ups never count; a cardio run counts nothing");
const b = balance(year, TODAY);
assert.deepEqual({ push: b.push, pull: b.pull, upper: b.upper, lower: b.lower, p: b.push_to_pull, u: b.upper_to_lower }, { push: 24, pull: 36, upper: 60, lower: 24, p: 0.7, u: 2.5 });
assert.deepEqual(b.lines, [BALANCE_LINES.lower]);
{
  const { r, add: put } = build();
  put("2026-12-01", times(10, ["bench", "work", 80, 5]));
  assert.deepEqual(balance(r, TODAY).lines, [], "a record shorter than 4 weeks says nothing");
  put("2026-11-01", [["row", "work", 60, 10]]);
  assert.deepEqual(balance(r, TODAY).lines, [BALANCE_LINES.pull, BALANCE_LINES.lower], "push 20 (10 chest, halves for shoulders and triceps), pull none, over a record that covers the month");
}

/* ---------- weeks on his local days, across both daylight-saving changes in Sydney ---------- */
{
  const at = (iso: string) => localDay(new Date(iso), "Australia/Sydney");
  // Clocks went forward at 2 am on Sunday 4 October 2026 (+11 after); back at 3 am on Sunday 5 April 2026 (+10 after).
  const late = ["2026-10-04T12:30:00Z", "2026-10-04T13:30:00Z", "2026-04-05T13:45:00Z", "2026-04-05T14:15:00Z"].map(at);
  assert.deepEqual(late, ["2026-10-04", "2026-10-05", "2026-04-05", "2026-04-06"], "11:30 pm Sunday and 12:30 am Monday are different days, though the same UTC day");
  const { r, add: put } = build();
  for (const day of late) put(day, [["bench", "work", 80, 5]]);
  const weeks = weeklyGroupSets(r, "2026-03-30", "2026-10-11").filter(w => w.sets.chest).map(w => [w.week, w.sets.chest]);
  assert.deepEqual(weeks, [["2026-03-30", 1], ["2026-04-06", 1], ["2026-09-28", 1], ["2026-10-05", 1]], "Sunday night stays in its own week");
}

/* ---------- turning up ---------- */
const up = turningUp(year, TODAY);
assert.deepEqual(up.weeks.map(w => w.sessions), [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1]);
assert.equal(up.weeks[0].week, "2026-09-21"); assert.equal(up.weeks.at(-1)!.week, TODAY);
assert.equal(up.current_run, 17, "this week has 1 so far: the run is last week's, back to the week off in August");
assert.equal(up.longest_run, 20, "16 March to 27 July");
assert.equal(up.guideline, GUIDELINE);
assert.equal(up.grid.length, 12); assert.ok(up.grid.every(w => w.days.length === 7));
const cell = (day: string) => up.grid.flatMap(w => w.days).find(d => d.day === day)!;
assert.deepEqual(cell("2026-10-05"), { day: "2026-10-05", sets: 12, trained: true, level: 3, future: false }, "the busiest day in the grid");
assert.deepEqual(cell("2026-10-08"), { day: "2026-10-08", sets: 6, trained: true, level: 2, future: false });
assert.deepEqual(cell("2026-10-06"), { day: "2026-10-06", sets: 0, trained: false, level: 0, future: false });
assert.equal(cell("2026-12-08").future, true);
{
  const { r, add: put } = build();
  put("2026-11-30", [["bench", "work", 80, 5]]); put("2026-12-02", [["bench", "work", 80, 5]]); put("2026-12-07", [["bench", "work", 80, 5]]); put("2026-12-08", [["bench", "work", 80, 5]]);
  const u = turningUp(r, "2026-12-08");
  assert.deepEqual([u.current_run, u.longest_run], [2, 2], "this week counts once it has 2");
}

/* ---------- volume and this week ---------- */
const vol = weeklyVolume(year, "2026-11-23", TODAY);
assert.deepEqual(vol.map(w => [w.week, w.kg, w.sessions, w.minutes]), [
  ["2026-11-23", 4800, 2, 60], ["2026-11-30", 4800, 2, 60], ["2026-12-07", 3338, 1, 60],
], "bench 3 x 5 at 100 kg (1500), rows 1800, squats 1500, pull-ups none; this week's bench at 102.5 (1537.5 + 1800, rounded)");
assert.deepEqual(weekSoFar(year, TODAY), { week: TODAY, sessions: 1, sets: 6, words: "This week: 1 session, 6 sets." });
assert.equal(sessionVolumes(year).find(s => s.day === "2026-10-05")!.kg, 9 * 600 + 3 * 5 * 95, "the busy Monday");

/* ---------- read from the database ---------- */
const now = new Date(), today = localDay(now);
const BENCH = "barbell-bench-press-medium-grip", SQUAT = "barbell-squat", PULLUPS = "pullups";
const day = (n: number) => shiftDay(today, -n);
const logged = (d: string, rows: [string, number | null, number, SetKind?][]) => {
  const s = startSession({ day: d, time: "06:00", minutes: 50 }, now).view.session.id;
  for (const [exercise, kg, reps, kind] of rows) addSet(s, { exercise, kg, reps, kind: kind ?? "work", done: true }, now);
};
logged(day(70), [[BENCH, 40, 10, "warmup"], [BENCH, 80, 5], [BENCH, 80, 5], [SQUAT, 100, 5]]);
logged(day(14), [[BENCH, 85, 5], [BENCH, 85, 5], [PULLUPS, null, 8]]);
logged(day(2), [[BENCH, 90, 3], [SQUAT, 110, 5], [PULLUPS, null, 10]]);
addWeight(84, day(30)); addWeight(83, day(2));
const screen = progressScreen({ range: "12w" }, now);
assert.equal(screen.pinned, false);
assert.deepEqual(screen.lifts.map(l => l.name), ["Barbell Bench Press - Medium Grip", "Barbell Squat", "Pullups"], "most trained first");
const benchCard = screen.lifts[0];
assert.deepEqual(benchCard.points.map(p => p.value), [93.3, 99.2, 99]);
assert.equal(benchCard.trend!.word, "up");
assert.match(benchCard.words, /^Barbell Bench Press - Medium Grip: estimated max 99.2 kg, up 5.9 kg in 8 weeks\. Best 85 x 5 on /);
assert.match(screen.week.words, /^This week: \d+ sessions?, \d+ sets?\.$/);
assert.equal(screen.turning_up.weeks.length, 12);
assert.equal(screen.weight.series.at(-1)!.day, today);
assert.equal(progressScreen({ range: "4w" }, now).lifts[0].points.length, 2, "4 weeks: the older workout is outside the range");
assert.equal(progressScreen({ range: "all" }, now).from, day(70));
const page = liftScreen(BENCH, { range: "1y" }, now);
assert.equal(page.series.length, 3); assert.ok(!("session" in page.series[0]), "no ids in a lift's page");
assert.equal(page.bests.weight!.value, 90);
// Pins: up to 8, in his order, only library exercises; none goes back to the most trained.
assert.deepEqual(pinLifts([PULLUPS, BENCH]), [PULLUPS, BENCH]);
assert.deepEqual(progressScreen({}, now).lifts.map(l => [l.name, l.pinned]), [["Pullups", true], ["Barbell Bench Press - Medium Grip", true], ["Barbell Squat", false]], "pinned first, then the most trained");
assert.equal(progressScreen({}, now).pinned, true);
assert.throws(() => pinLifts(Array.from({ length: 9 }, () => BENCH).map((x, i) => i ? `${x}-${i}` : x)), /That exercise is not in the library|Pin up to 8/);
assert.throws(() => pinLifts(["zz-not-one"]), /not in the library/);
assert.throws(() => pinLifts("bench"), /Choose the lifts/);
assert.deepEqual(pinnedLifts(), [PULLUPS, BENCH]);
pinLifts([]);
assert.equal(progressScreen({}, now).pinned, false);

/* ---------- the routes ---------- */
const r = await rig();
try {
  const screenRes = await r.request("/body/training/progress?range=4w");
  assert.equal(screenRes.status, 200, screenRes.text); assert.equal(screenRes.data.range, "4w");
  assert.equal((await r.request("/body/training/progress?range=5y")).status, 400);
  assert.equal((await r.request(`/body/training/progress/lifts/${BENCH}?range=all`)).data.name, "Barbell Bench Press - Medium Grip");
  assert.deepEqual((await r.request("/body/training/progress/pins", "PUT", { pins: [SQUAT] })).data, { pins: [SQUAT] });
  assert.equal((await r.request("/body/training/progress/pins", "PUT", { pins: [SQUAT], more: 1 })).status, 400);
} finally { await r.close(); }
console.log("Gym progress: estimated max, bests and their days, warm-ups ignored, per-hand weights doubled for volume only, the trend word at 2.5%, hard sets with halves, local weeks across daylight saving, balance, the grid, runs of weeks, volume, sentences, pins and the routes.");

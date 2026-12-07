// The joined-up lines (src/body/joined.ts, joined-day.ts): each line firing and not firing, the order and the three-line
// cap, no line from missing data, the Watch's figures over the fingertip check, a joined line's sentence said once (taken
// out of its part), the alertness test never answered by a second line, the house food record read (never changed), each
// line from a made-up record through the day summary, and read_day's answer for 14 full made-up days staying compact.
// Made-up data only; each case sits weeks from the others.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { db, newId } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";
import { addDays, atLocal } from "../../src/time.js";
import { NEVER } from "../../src/body/words.js";
import { SKIN_NEVER } from "../../src/body/skin.js";
import * as say from "../../src/body/watch-words.js";
import { runDownWords as fingertipRunDown } from "../../src/body/words.js";
import {
  ALL_WORDS, joinLines, proteinWords, pulseGapWords, runDownTraining, SHORT_TRAINING, sightDueWords, skinDueWords, tidyPart, turningUpWords, watchWorkoutWords, weightIntakeWords,
  type JoinDay,
} from "../../src/body/joined.js";
import { joinDay } from "../../src/body/joined-day.js";
import { daySummary, today } from "../../src/body/day-parts.js";
import { takeDays } from "../../src/body/packet.js";
import { saveCheck } from "../../src/body/store.js";
import { addSpot } from "../../src/body/skin-store.js";
import { updateSpot } from "../../src/body/skin-service.js";
import { addWeight } from "../../src/body/weight.js";
import { addSet, startSession } from "../../src/training/service.js";
import { saveDrafts } from "../../src/eating/log.js";
import { setTargets } from "../../src/eating/targets.js";
import { houseKey, houseProtein } from "../../src/eating/house.js";
import { changePantry, pantry } from "../../src/home/store.js";
import { createBot } from "../../src/hq/bots.js";
import { newTurnCtx } from "../../src/brain/turn.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { bodyTools } from "../../src/hq/toolbox/body.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import type { PacketDay } from "../../src/body/watch-shape.js";

fakeAccountProtection();
setSetting("time.zone", "UTC");

/* ---------- the lines alone (pure) ---------- */
const empty: JoinDay = {
  day: "2026-06-10", monday: false, evening: true, night: null, run_down: null, training: { planned: false, open: false, done: false },
  protein_g: null, protein_target: null, house_protein: [], weight: null, intake: null, energy_target_cal: null, unlogged_watch_min: [],
  checks: { skin_due: 0, sight_days: null, pulse_gap: null, pulse_run: 0 }, last_week_sessions: null,
};
const d = (o: Partial<JoinDay>): JoinDay => ({ ...empty, ...o });
const keys = (o: Partial<JoinDay>) => joinLines(d(o)).map(l => l.key);
const words = (o: Partial<JoinDay>) => joinLines(d(o)).map(l => l.words);
assert.deepEqual(joinLines(empty), [], "nothing logged: no line, never one from missing data");

// Short night (or run down) and a training day.
const short = { asleep_min: 320, short: true };
assert.deepEqual(words({ night: short, training: { planned: true, open: false, done: false } }), [SHORT_TRAINING]);
assert.deepEqual(words({ night: short, training: { planned: false, open: true, done: false } }), [SHORT_TRAINING], "a workout open counts");
assert.deepEqual(keys({ night: short }), [], "a short night with no training says nothing (the Watch's part already says short night)");
assert.deepEqual(keys({ night: { asleep_min: 460, short: false }, training: { planned: true, open: false, done: false } }), [], "a usual night: nothing");
assert.deepEqual(words({ night: short, run_down: { days: 3, from: "watch" }, training: { planned: false, open: false, done: true } }), [runDownTraining(3)], "run down wins over the short night");
assert.equal(joinLines(d({ night: short, training: { planned: true, open: false, done: false } }))[0].figures[0].value, 5.3, "the figures it used: 320 min is 5.3 h");
// Run down with nothing planned: the existing sentence, of the figures that gave the flag (the Watch's, as built).
assert.deepEqual(words({ run_down: { days: 2, from: "watch" } }), [say.runDownWords(2)]);
assert.deepEqual(words({ run_down: { days: 3, from: "fingertip" } }), [fingertipRunDown(3)]);
assert.deepEqual(keys({ run_down: { days: 0, from: "watch" } }), []);
// Protein after training: a target he set, a finished workout, the evening, under 60%.
const p = { protein_target: { value: 150, low: null }, training: { planned: false, open: false, done: true }, protein_g: 70 };
assert.deepEqual(words(p), ["Trained today and protein is at 70 g of your 150 g."]);
assert.deepEqual(words({ ...p, house_protein: ["tuna", "eggs", "Greek yoghurt", "chicken"] }), ["Trained today and protein is at 70 g of your 150 g. In the house: tuna, eggs, Greek yoghurt."], "up to three names from the house");
assert.deepEqual(keys({ ...p, protein_g: 95 }), [], "at 60% or over: nothing");
assert.deepEqual(keys({ ...p, evening: false }), [], "before 6 pm: nothing yet");
assert.deepEqual(keys({ ...p, protein_target: null }), [], "no target of his own: nothing (never one pushed at him)");
assert.deepEqual(keys({ ...p, training: { planned: true, open: true, done: false } }), [], "only after a finished workout");
assert.deepEqual(keys({ ...p, protein_g: null }), [], "nothing eaten logged: nothing (no line from missing data)");
assert.equal(words({ ...p, protein_target: { value: 160, low: 120 } })[0], proteinWords(70, { value: 160, low: 120 }));
assert.equal(proteinWords(70, { value: 160, low: 120 }), "Trained today and protein is at 70 g of your 120 to 160 g.");
// Weight trend against intake: 21 days of trend, 14 days logged, a plain statement of the two figures.
const wi = { weight: { trend_now: 82.4, trend_then: 83.0, weighings: 9 }, intake: { days: 16, mean_cal: 2312 } };
assert.deepEqual(words(wi), ["Weight trend down 0.6 kg in three weeks at about 2,300 Cal a day logged."]);
assert.deepEqual(words({ ...wi, energy_target_cal: 2400 }), ["Weight trend down 0.6 kg in three weeks at about 2,300 Cal a day logged (your target 2,400)."], "his own target only");
assert.equal(weightIntakeWords(0.04, 2300, null), "Weight trend level over three weeks at about 2,300 Cal a day logged.");
assert.equal(weightIntakeWords(0.4, 2650, null), "Weight trend up 0.4 kg in three weeks at about 2,650 Cal a day logged.");
assert.deepEqual(keys({ ...wi, intake: { days: 13, mean_cal: 2300 } }), [], "fewer than 14 days logged: nothing");
assert.deepEqual(keys({ ...wi, weight: { trend_now: 82, trend_then: 83, weighings: 5 } }), [], "too few weighings: nothing");
assert.deepEqual(keys({ intake: wi.intake }), [], "no trend three weeks back: nothing");
// An unlogged Watch workout.
assert.deepEqual(words({ unlogged_watch_min: [48] }), [watchWorkoutWords(48)]);
assert.equal(watchWorkoutWords(48), "Your Watch recorded a 48 minute strength workout with nothing logged. Tell me what you did and I'll log it.");
// Checks due: one line at most, skin first, then the vision test, then a gap in the morning checks after a run.
const c = (o: Partial<JoinDay["checks"]>) => ({ checks: { ...empty.checks, ...o } });
assert.deepEqual(words(c({ skin_due: 2, sight_days: 50, pulse_gap: 3, pulse_run: 6 })), [skinDueWords(2)]);
assert.deepEqual(words(c({ sight_days: 41, pulse_gap: 3, pulse_run: 6 })), [sightDueWords(41)]);
assert.deepEqual(words(c({ sight_days: 35, pulse_gap: 3, pulse_run: 6 })), [pulseGapWords(3)], "35 days is not over 35");
assert.equal(pulseGapWords(3), "No morning check for 3 days: your normal needs them to stay current.");
assert.deepEqual(keys(c({ pulse_gap: 3, pulse_run: 4 })), [], "a gap after a run of fewer than 5: nothing");
assert.deepEqual(keys(c({ pulse_gap: 2, pulse_run: 9 })), [], "2 days: nothing yet");
assert.deepEqual(keys(c({ pulse_gap: 8, pulse_run: 9 })), [], "after a week it stops: nothing nags");
// Turning up: Mondays only.
assert.deepEqual(words({ monday: true, last_week_sessions: 3 }), [turningUpWords(3)]);
assert.equal(turningUpWords(0), "Last week: no sessions. The general guideline is muscle-strengthening activity on at least 2 days a week.");
assert.deepEqual(keys({ monday: false, last_week_sessions: 3 }), []);
assert.deepEqual(keys({ monday: true, last_week_sessions: null }), [], "no training record: nothing");
// The order of importance and the cap of three.
const all: Partial<JoinDay> = { ...p, night: short, ...wi, unlogged_watch_min: [40], ...c({ skin_due: 1 }), monday: true, last_week_sessions: 1 };
assert.deepEqual(keys(all), ["training_rest", "protein", "weight_intake"], "three at most, the most important first");
assert.deepEqual(keys({ ...all, night: null, protein_g: 140 }), ["weight_intake", "watch_workout", "checks_due"]);
assert.deepEqual(keys({ unlogged_watch_min: [40], ...c({ skin_due: 1 }), monday: true, last_week_sessions: 1, run_down: { days: 2, from: "fingertip" } }), ["run_down", "watch_workout", "checks_due"]);
// The alertness test and sleep: its own sentence covers a slow test after a short night; no line speaks of alertness.
assert.deepEqual(keys({ night: short }), [], "a short night and a slow alertness test: the test's own sentence, no second line");
for (const w of ALL_WORDS) {
  assert.ok(!/alert|reaction|sleepy|drows/i.test(w), w);
  for (const re of [...NEVER, ...SKIN_NEVER.filter(r => !/normal/.test(String(r)))]) assert.ok(!re.test(w), `${w} uses ${re}`);
  assert.ok(!/\b(should|must|too (much|little)|over ?eat|under ?eat|deficit|surplus|lose|gain)\b/i.test(w), `no judgement or advice: ${w}`);
}
// Said once: a joined line's sentence comes out of its part.
const watchPart = { title: "Watch", figures: [], words: `Slept 5 h 20. ${say.runDownWords(2)} ${say.unloggedWords(48)}`, lines: ["Deep 50 min."] };
const checksPart = { title: "Checks", figures: [], words: "Morning check: pulse 66.", lines: [`Pulse 66. Recovery measure 30. ${fingertipRunDown(2)}`] };
const made = joinLines(d({ run_down: { days: 2, from: "watch" }, unlogged_watch_min: [48] }));
assert.deepEqual(tidyPart(watchPart, made), { ...watchPart, words: "Slept 5 h 20." });
assert.deepEqual(tidyPart(checksPart, made).lines, ["Pulse 66. Recovery measure 30."], "never repeated by two parts");
assert.deepEqual(tidyPart(watchPart, joinLines(d({}))), watchPart, "no joined line: the part as it was");

/* ---------- from a made-up record, through the day summary ---------- */
const at = (day: string, h: number, m = 0) => atLocal(day, h, m);
const put = (day: string, o: { sleep?: number; rp?: number; hrv?: number; steps?: number; workouts?: PacketDay["workouts"] }, now: Date) => {
  const v: PacketDay = { day, values: {} };
  if (o.rp !== undefined) v.values.resting_pulse = o.rp;
  if (o.hrv !== undefined) v.values.hrv_ms = o.hrv;
  if (o.steps !== undefined) v.values.steps = o.steps;
  if (o.sleep !== undefined) v.sleep = { asleep_min: o.sleep, in_bed_min: o.sleep + 20, deep_min: 55, core_min: o.sleep - 150, rem_min: 95, awake_min: 20 };
  if (o.workouts) v.workouts = o.workouts;
  assert.deepEqual(takeDays([v], { via: "packet", now }).dropped, []);
};
const pulse = (day: string, bpm: number, rmssd: number) => saveCheck({ id: newId("body"), kind: "pulse", taken_at: at(day, 6, 30).toISOString(), local_day: day, quality: "good", values: { pulse: bpm, rmssd, ln_rmssd: Math.log(rmssd), torch: true }, words: `Pulse ${bpm}. ${bpm > 62 ? fingertipRunDown(2) : ""}`.trim() }, {});
const eat = (day: string, h: number, kj: number, protein: number, confidence: "exact" | "close" | "rough" = "close") =>
  saveDrafts([{ words: "made-up food", name: "Made-up food", food_ref: null, amount: 100, unit: "g", portion: "", confidence, how: "said", estimated_by: "", counter: "", kj, protein_g: protein, fat_g: 10, sat_fat_g: 3, carb_g: 30, sugars_g: 5, fibre_g: 2, sodium_mg: 100, alcohol_g: 0 } as never], { day, now: at(day, h) });
const BENCH = "barbell-bench-press-medium-grip";
const trained = (day: string, h = 7) => { const s = startSession({ day, time: `${String(h).padStart(2, "0")}:00`, minutes: 50, name: "Upper" }, at(day, 23)).view; addSet(s.session.id, { exercise: BENCH, kg: 80, reps: 5, done: true }, at(day, 23)); return s; };

// The Watch's figures over the fingertip check: run down by the fingertip, usual by the Watch: no run-down line.
const A = "2026-03-20";
for (let i = 21; i >= 0; i--) { if (i === 2) continue; const day = addDays(A, -i); pulse(day, i < 2 ? 70 : i % 2 ? 58 : 60, i < 2 ? 20 : i % 2 ? 40 : 44); } // two days running
assert.deepEqual(joinDay(A, at(A, 20)).run_down, { days: 2, from: "fingertip" }, "no Watch figures: the fingertip check's flag");
assert.deepEqual(joinLines(joinDay(A, at(A, 20))).map(l => l.words), [fingertipRunDown(2)]);
const sumA = daySummary(A, at(A, 20));
assert.deepEqual(sumA.joined.map(l => l.key), ["run_down"]);
assert.ok(sumA.parts.checks.lines!.every(l => !l.includes("days running")), "the fingertip sentence is said once, at the top");
for (let i = 21; i >= 0; i--) put(addDays(A, -i), { sleep: 440, rp: i % 2 ? 53 : 55, hrv: i % 2 ? 45 : 51 }, at(A, 20));
assert.equal(joinDay(A, at(A, 20)).run_down, null, "the Watch's figures win, as built");
assert.deepEqual(daySummary(A, at(A, 20)).joined, [], "and no line is made from the fingertip check");

// Run down by the Watch, on a training day; then a short night on a training day.
const B = "2026-05-10";
for (let i = 21; i >= 0; i--) put(addDays(B, -i), { sleep: i === 0 ? 300 : 450, rp: i < 3 ? 63 : i % 2 ? 53 : 55, hrv: i < 3 ? 30 : i % 2 ? 45 : 51 }, at(B, 20)); // three days running
assert.deepEqual(daySummary(B, at(B, 20)).joined.map(l => l.words), [say.runDownWords(3)]);
assert.ok(!daySummary(B, at(B, 20)).parts.watch.words.includes("days running"), "the Watch's own sentence comes out of its part");
trained(B);
assert.deepEqual(daySummary(B, at(B, 20)).joined.map(l => l.words), [runDownTraining(3)]);
const C = "2026-06-20";
for (let i = 21; i >= 0; i--) put(addDays(C, -i), { sleep: i === 0 ? 320 : 450, rp: i % 2 ? 53 : 55, hrv: i % 2 ? 45 : 51 }, at(C, 20));
assert.deepEqual(daySummary(C, at(C, 20)).joined, [], "a short night, no training: nothing joined");
trained(C);
assert.deepEqual(daySummary(C, at(C, 20)).joined.map(l => l.words), [SHORT_TRAINING]);
assert.ok(daySummary(C, at(C, 20)).parts.watch.words.includes(say.SHORT_NIGHT), "the Watch's part keeps its own short-night word");

// Protein after training, with the house record read (never changed) for protein foods.
const D = "2026-08-12";
setTargets({ protein_g: 150 });
trained(D);
eat(D, 8, 2000, 30); eat(D, 13, 2500, 40);
changePantry([{ name: "eggs", action: "add", amount: "12", source: "said" }, { name: "rice", action: "add", amount: "1 kg", source: "said" }, { name: "chicken thighs", action: "add", amount: "0", source: "said" }]);
const nowIso = new Date().toISOString();
db.prepare("INSERT INTO eating_foods(id,kind,name,basis,kj,protein_g,source,house_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run("food_00000000000000e1", "product", "Eggs", "g", 600, 13, "label", houseKey("eggs"), nowIso, nowIso);
db.prepare("INSERT INTO eating_foods(id,kind,name,basis,kj,protein_g,source,house_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run("food_00000000000000e2", "product", "Chicken thighs", "g", 700, 20, "label", houseKey("chicken thighs"), nowIso, nowIso);
const pantryBefore = JSON.stringify(pantry(D, false));
assert.deepEqual(houseProtein(3), ["eggs"], "rice is not a protein food; none left of the chicken");
assert.equal(JSON.stringify(pantry(D, false)), pantryBefore, "the house record is only read");
assert.deepEqual(daySummary(D, at(D, 12)).joined, [], "before 6 pm: nothing yet");
assert.deepEqual(daySummary(D, at(D, 19)).joined.map(l => l.words), ["Trained today and protein is at 70 g of your 150 g. In the house: eggs."]);
assert.deepEqual(daySummary(D, at(D, 19)).joined[0].figures, [{ label: "Protein", value: 70, unit: "g" }, { label: "Your protein target", value: 150, unit: "g" }]);
assert.deepEqual(daySummary(D, at(addDays(D, 1), 9)).joined.map(l => l.words), ["Trained today and protein is at 70 g of your 150 g."], "stepping back a day: as it was, without today's house");
eat(D, 19, 1500, 30);
assert.deepEqual(daySummary(D, at(D, 20)).joined, [], "dinner logged: 100 g is over 60%");
setTargets({ clear: ["protein_g"] });

// Weight trend against intake: three weeks of weighings and 16 days logged (two of them mostly rough, not counted).
const E = "2026-10-20";
for (let i = 40; i >= 0; i--) if (i % 2 === 0) addWeight(84 - (40 - i) * 0.03, addDays(E, -i), at(E, 21));
for (let i = 18; i >= 1; i--) eat(addDays(E, -i), 12, i <= 2 ? 9000 : 9630, 120, i <= 2 ? "rough" : "close");
const sumE = daySummary(E, at(E, 21));
assert.deepEqual(sumE.joined.map(l => l.key), ["weight_intake"]);
assert.match(sumE.joined[0].words, /^Weight trend down 0\.\d kg in three weeks at about 2,300 Cal a day logged\.$/);
assert.equal(sumE.joined[0].figures.find(f => f.label === "Days counted")!.value, 16);

// An unlogged Watch workout (the Health Auto Export route), then logged.
const F = "2026-12-02";
put(F, { workouts: [{ type: "Traditional Strength Training", start: at(F, 6).toISOString(), end: at(F, 6, 48).toISOString(), minutes: 48 }] }, at(F, 20));
const sumF = daySummary(F, at(F, 20));
assert.ok(sumF.joined.some(l => l.words === watchWorkoutWords(48)));
assert.ok(!sumF.parts.watch.words.includes(say.unloggedWords(48)), "the Watch's part does not say it again");
trained(F, 6);
assert.ok(!daySummary(F, at(F, 20)).joined.some(l => l.key === "watch_workout"), "logged: nothing to ask");

// Turning up on a Monday (7 December 2026 is a Monday; one session last week, on the 2nd).
const MON = "2026-12-07";
assert.ok(daySummary(MON, at(MON, 9)).joined.some(l => l.words === turningUpWords(1)));
assert.ok(!daySummary(addDays(MON, 1), at(addDays(MON, 1), 9)).joined.some(l => l.key === "turning_up"), "Mondays only");

// Checks due, as of the day: a spot with no photo, a vision test 41 days before, a gap after a run of morning checks.
const G = "2027-02-20";
addSpot({ name: "Left shoulder", area: "shoulder", side: "left", notes: "" }, at(addDays(G, -2), 9));
assert.equal(joinDay(addDays(G, -3), at(G, 9)).checks.skin_due, 0, "a spot made later is not due before it was made");
assert.ok(daySummary(G, at(G, 9)).joined.some(l => l.words === skinDueWords(1)));
const H = "2027-04-25";
saveCheck({ id: newId("body"), kind: "sight", taken_at: at(addDays(H, -41), 9).toISOString(), local_day: addDays(H, -41), quality: "good", values: { right: { score: 0.1, passed: 6, of: 8, letters: 30 }, left: { score: 0.1, passed: 6, of: 8, letters: 30 } }, words: "Vision test." }, {});
for (let i = 8; i >= 3; i--) pulse(addDays(H, -i), 58, 40);
const dH = joinDay(H, at(H, 9));
assert.deepEqual([dH.checks.sight_days, dH.checks.pulse_gap, dH.checks.pulse_run], [41, 3, 6]);
assert.equal(joinLines(dH).find(l => l.key === "checks_due")!.words, skinDueWords(1), "one checks line at most: the spot first");
// A spot made and put away in the morning in Sydney (the evening before in UTC): it counts from its own day and up to
// the day before it was put away, by his local day, never by the UTC date of its time. (Its days come after every day
// read further down, so it changes nothing there.)
setSetting("time.zone", "Australia/Sydney");
const S = "2027-09-15";
const calf = addSpot({ name: "Right calf", area: "calf", side: "right", notes: "" }, at(S, 9));
assert.equal(joinDay(addDays(S, -1), at(S, 10)).checks.skin_due, 1, "the day before it was made: only the shoulder");
assert.equal(joinDay(S, at(S, 10)).checks.skin_due, 2, "from the morning it was made");
updateSpot(calf.id, { archived: true }, at(addDays(S, 3), 8));
assert.equal(joinDay(addDays(S, 2), at(addDays(S, 3), 9)).checks.skin_due, 2, "the day before it was put away: still counted");
assert.equal(joinDay(addDays(S, 3), at(addDays(S, 3), 9)).checks.skin_due, 1, "the morning it was put away: no longer");
setSetting("time.zone", "UTC");

/* ---------- today() and read_day ---------- */
assert.equal(today(at(D, 19)).line, daySummary(D, at(D, 19)).joined[0]?.words ?? today(at(D, 19)).line, "the phone's line: the first joined line");
// 14 full made-up days: the Watch, a workout of 6 exercises, 12 foods, a weighing, a morning check and an alertness test.
const END = "2027-07-14", EX = [BENCH, "wide-grip-lat-pulldown", "barbell-squat", "barbell-deadlift", "standing-military-press", "seated-cable-rows"];
for (let i = 13; i >= 0; i--) {
  const day = addDays(END, -i);
  put(day, { sleep: 400 + i * 3, rp: 54, hrv: 48, steps: 9000 + i, workouts: [{ type: "Traditional Strength Training", start: at(day, 7).toISOString(), end: at(day, 7, 55).toISOString(), minutes: 55, avg_pulse: 112, max_pulse: 150, active_kcal: 320 }] }, at(END, 22));
  const s = startSession({ day, time: "07:00", minutes: 55, name: "Full body" }, at(END, 22)).view;
  for (const ex of EX) for (const reps of [8, 8, 7, 6]) addSet(s.session.id, { exercise: ex, kg: 60, reps, done: true }, at(END, 22));
  for (const h of [7, 8, 10, 12, 13, 15, 16, 18, 19, 19, 20, 21]) eat(day, h, 900, 12);
  addWeight(82 + (i % 3) / 10, day, at(END, 22));
  pulse(day, 56, 45);
  saveCheck({ id: newId("body"), kind: "alert", taken_at: at(day, 7).toISOString(), local_day: day, quality: "good", values: { median_ms: 280, lapses: 2, valid: 60 }, words: "Median 280 ms, 2 lapses. About your usual." }, {});
}
const lead = createBot({ id: "main", name: "Main", servers: ["calc"] });
const ctx = newTurnCtx(); ctx.bot = lead.id; ctx.turn.bot = lead.id; ctx.turn.job_id = "job-joined"; noteRequester(ctx.turn.job_id, true);
const result = await bodyTools(ctx).find(t => t.name === "read_day")!.handler({ day: END, days: 14 } as never, {});
const text = (result.content[0] as { text: string }).text, read = JSON.parse(text);
assert.ok(!result.isError, text);
assert.equal(read.days.length, 14);
assert.ok(read.days.every((x: { joined: unknown[]; parts: Record<string, unknown> }) => Array.isArray(x.joined) && ["checks", "training", "weight", "watch", "food"].every(k => k in x.parts)), "every part and the joined lines, every day");
assert.ok(!/"id":|trs_|tset_|eat_|fact_|body_/.test(text), "figures and words, never ids or raw rows");
assert.ok(read.days[0].parts.watch.words.startsWith("Slept"), "how did I sleep: one call");
assert.ok(read.days[3].parts.training.lines.some((l: string) => l.startsWith("Barbell Squat") || l.includes("Squat")), "what did I lift last week: one call");
assert.match(read.days[0].parts.food.words, /protein \d+ g/, "how much protein today: one call");
console.log(`read_day for 14 full days: ${text.length} characters`);
// About 25,000 characters (some 6,000 tokens) for 14 days that each hold a night, 6 exercises, 12 foods, a weighing and
// two checks; the raw summaries were 32,500. Held under 28,000 (7,000 tokens).
assert.ok(text.length < 28_000, `read_day for 14 full days stays compact (${text.length} characters)`);
// show: the day's compact card, only when he asks on this turn; a test turn shows nothing.
const shownItems: { kind: string; payload: unknown }[] = [];
const { bus } = await import("../../src/events.js");
bus.on("item", (e: { item: { kind: string; payload: unknown } }) => shownItems.push(e.item));
const turnOf = (asked: boolean, test = false) => { const t = newTurnCtx(); t.bot = lead.id; t.turn.bot = lead.id; t.turn.job_id = `job-show-${shownItems.length}-${asked}-${test}`; noteRequester(t.turn.job_id, asked); if (test) t.test = true; t.turn.origin = { client: "phone", id: "phone-1" }; return t; };
const showDay = async (t: ReturnType<typeof turnOf>, args: Record<string, unknown>) => JSON.parse(((await bodyTools(t).find(x => x.name === "read_day")!.handler(args as never, {})).content[0] as { text: string }).text);
assert.match((await showDay(turnOf(false), { show: true })).error, /only when the owner asks/);
assert.equal((await showDay(turnOf(true, true), { show: true })).on_screen, "nothing");
assert.equal(shownItems.length, 0, "a test turn shows nothing");
const shownNow = await showDay(turnOf(true), { show: true, day: END });
assert.equal(shownNow.where, "his phone"); assert.deepEqual(shownItems.at(-1), { ...shownItems.at(-1), kind: "body", payload: { view: "today", day: END } });
console.log("joined-up lines: ok");

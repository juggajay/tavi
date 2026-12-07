// What Tavi makes of the Watch's figures (src/body/watch.ts): his usuals from the shared baseline, the day part's words
// in every branch (the brief's own example word for word, building, in bed only, short nights both ways, a little and
// well above), sleep regularity, the run-down flag firing and not (two days, three when three running, one figure
// only), the Watch's figures preferred over the fingertip check on a day that has them, the unusual resting pulse
// line, Watch workouts matched to logged sessions (and not), the unlogged-workout line, the Body part's screen, the
// packet's state and the bots' read. Made-up figures only; each case sits more than 28 days from the others.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { newId } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";
import { addDays, atLocal, localDay } from "../../src/time.js";
import { takeDays } from "../../src/body/packet.js";
import { daySummary, dayPartNames } from "../../src/body/day-parts.js";
import { saveCheck } from "../../src/body/store.js";
import { NEVER } from "../../src/body/words.js";
import * as say from "../../src/body/watch-words.js";
import { matchDay, packetState, regularity, runDownFor, shortNight, unusualResting, usualOf, watchDays, watchForBot, watchForSession, watchPart, watchScreen } from "../../src/body/watch.js";
import { startSession } from "../../src/training/service.js";
import type { PacketDay, Workout } from "../../src/body/watch-shape.js";

setSetting("time.zone", "Australia/Sydney");
const iso = (day: string, h: number, m: number) => atLocal(day, h, m).toISOString();
type Day = { sleep?: number; in_bed?: number; rp?: number; hrv?: number; steps?: number; night?: [number, number]; workouts?: Workout[]; deep?: number };
/** One day's figures through the packet's own path. night: minutes the sleep's middle is moved from 02:35. */
const put = (day: string, o: Day) => {
  const d: PacketDay = { day, values: {} };
  if (o.rp !== undefined) d.values.resting_pulse = o.rp;
  if (o.hrv !== undefined) d.values.hrv_ms = o.hrv;
  if (o.steps !== undefined) d.values.steps = o.steps;
  if (o.sleep !== undefined || o.in_bed !== undefined) {
    d.sleep = { ...(o.sleep !== undefined ? { asleep_min: o.sleep } : {}), ...(o.in_bed !== undefined ? { in_bed_min: o.in_bed } : {}), ...(o.deep !== undefined ? { deep_min: o.deep } : {}) };
    if (o.night) { d.sleep.start = iso(addDays(day, -1), 23, o.night[0]); d.sleep.end = iso(day, 6, 10 + o.night[1]); }
  }
  if (o.workouts) d.workouts = o.workouts;
  const took = takeDays([d], { via: "packet" });
  assert.deepEqual(took.dropped, [], `${day}: ${took.dropped.join(", ")}`);
};
/** Days ending on `end`, oldest first: the figures of each from make(i), i counting back from the last (0). */
const run = (end: string, n: number, make: (i: number) => Day | null) => { for (let i = n - 1; i >= 0; i--) { const o = make(i); if (o) put(addDays(end, -i), o); } };
const words = (day: string) => watchPart(day)!.words;

/* ---------- before any packet ---------- */
const fresh = packetState();
assert.deepEqual([fresh.at, fresh.stale, fresh.words, fresh.stale_words], [null, true, "No packet from the phone yet.", say.noPacketWords(null)]);
assert.equal(watchScreen().words, "Nothing from the Watch yet.");
assert.match(watchForBot().no_packet!, /^No packet from the phone has arrived yet\. The set-up steps are in Health, Body, Set up the daily packet\.$/);

/* ---------- usuals ---------- */
assert.deepEqual(usualOf([{ day: "2026-01-01", v: 5 }], "2026-01-01", 1), { ready: false, days: 1, needed: 7 });
const u7 = usualOf(Array.from({ length: 7 }, (_, i) => ({ day: addDays("2026-01-07", -i), v: i % 2 ? 50 : 54 })), "2026-01-07", 1);
assert.equal(u7.ready, true); assert.equal(Math.round(u7.mean! * 100) / 100, 52.29); assert.ok(u7.sd! > 2 && u7.sd! < 2.2);
assert.equal(usualOf([{ day: "2025-11-01", v: 1 }, ...Array.from({ length: 6 }, (_, i) => ({ day: addDays("2026-01-07", -i), v: 3 }))], "2026-01-07", 1).ready, false, "only the 28 days ending that day count");
assert.equal(usualOf(Array.from({ length: 8 }, (_, i) => ({ day: addDays("2026-01-07", -i), v: 60 })), "2026-01-07", 1).sd, 1, "never less than the least spread");

/* ---------- the brief's example, word for word; regularity ---------- */
const A = "2026-09-20";
const offsets = [-20, 20, -20, 20, -20, 20, 0]; // the sleep's middle moved by these over the last 7 nights: a spread of 20 minutes
run(A, 14, i => ({ sleep: i === 0 ? 400 : 430, rp: i === 0 ? 54 : i % 2 ? 53 : 55, hrv: i === 0 ? 48 : i % 2 ? 45 : 51, steps: 8000 + i * 10, deep: i === 0 ? 55 : undefined, ...(i < 7 ? { night: [offsets[i], offsets[i]] as [number, number] } : {}) }));
assert.equal(words(A), "Slept 6 h 40 (usual 7 h 10). Resting pulse 54, about your normal. Recovery measure about your normal.");
assert.deepEqual(regularity(watchDays(addDays(A, -27), A), A), { nights: 7, sd_min: 20 });
assert.ok(watchPart(A)!.lines!.includes("Sleep times within about 40 minutes of each other this week."));
assert.ok(watchPart(A)!.lines!.includes("Deep 55 min."));
assert.ok(watchPart(A)!.lines!.includes("8,000 steps."));
assert.deepEqual(watchPart(A)!.figures.map(f => [f.label, f.value, f.unit]), [["Sleep", 6.7, "h"], ["Resting pulse", 54, "a minute"], ["Recovery measure (Watch)", 48, "ms"], ["Steps", 8000, ""]]);
assert.deepEqual(regularity(watchDays(addDays(A, -27), addDays(A, -7)), addDays(A, -7)), { nights: 0, sd_min: null }, "under 4 nights: no figure");
// the first day: building
assert.equal(words(addDays(A, -13)), "Slept 7 h 10. Resting pulse 53. Recovery measure 45 ms. Building your normal: 1 of 7 days.");
// in the day summary, after checks, training and weight (food's part follows it)
assert.deepEqual(dayPartNames(), ["checks", "training", "weight", "watch", "food", "measure"]);
assert.equal(daySummary(A).parts.watch.title, "Watch");

/* ---------- short nights, in bed only, a little and well above ---------- */
const G = "2026-07-20";
run(G, 11, i => ({ sleep: i === 0 ? 370 : 480 }));
assert.equal(words(G), "Slept 6 h 10 (usual 7 h 50). Short night.", "more than 90 minutes under his usual");
put(addDays(G, 1), { sleep: 350 });
assert.match(words(addDays(G, 1)), /^Slept 5 h 50 \(usual 7 h \d\d\)\. Short night\.$/, "under 6 hours");
assert.equal(shortNight(400, { ready: true, days: 9, needed: 7, mean: 430, sd: 15 }), false);
assert.equal(shortNight(359, { ready: false, days: 2, needed: 7 }), true);
put(addDays(G, 2), { in_bed: 450 });
assert.equal(words(addDays(G, 2)), "In bed 7 h 30; no time asleep recorded.");
put(addDays(G, 3), { steps: 9400 });
assert.equal(words(addDays(G, 3)), "9,400 steps.", "a day of steps alone says them");

/* ---------- run down from the Watch ---------- */
const base = (i: number) => ({ rp: i % 2 ? 53 : 55, hrv: i % 2 ? 46 : 50 });
// two days running after a gap: the flag, 2 days
const B = "2026-06-01";
run(B, 22, i => (i === 2 ? null : i < 2 ? { rp: 61, hrv: 33 } : base(i)));
assert.deepEqual(runDownFor(B), { days: 2, from: "watch", on: B });
assert.ok(words(B).includes(say.runDownWords(2)));
assert.match(words(B), /Resting pulse 61, well above your normal\. Recovery measure well below your normal\./);
assert.deepEqual(runDownFor(addDays(B, -1)), { days: 0, from: "watch", on: addDays(B, -1) }, "one day alone is not a run");
// three running: three days needed, and then it says three
const C = "2026-04-20";
run(C, 22, i => (i < 2 ? { rp: 61, hrv: 33 } : base(i)));
assert.deepEqual(runDownFor(C), { days: 0, from: "watch", on: C }, "he has three days running, so two are not enough");
put(addDays(C, 1), { rp: 62, hrv: 32 });
assert.deepEqual(runDownFor(addDays(C, 1)), { days: 3, from: "watch", on: addDays(C, 1) });
assert.ok(words(addDays(C, 1)).includes("Resting pulse up and recovery down 3 days running."));
// one figure off alone: no flag
const D = "2026-03-10";
run(D, 22, i => (i === 2 ? null : i < 2 ? { rp: 61, hrv: 48 } : base(i)));
assert.deepEqual(runDownFor(D), { days: 0, from: "watch", on: D }, "pulse up with recovery as usual");
run(addDays(D, -40), 22, i => (i === 2 ? null : i < 2 ? { rp: 54, hrv: 30 } : base(i)));
assert.deepEqual(runDownFor(addDays(D, -40)), { days: 0, from: "watch", on: addDays(D, -40) }, "recovery down with pulse as usual");
// a little above
const E2 = "2025-12-01";
run(E2, 10, i => (i === 0 ? { rp: 56, hrv: 48 } : { rp: i % 2 ? 53 : 55, hrv: i % 2 ? 46 : 50 }));
assert.match(words(E2), /Resting pulse 56, a little above your normal\./);

/* ---------- the Watch's figures over the fingertip check ---------- */
const F = "2025-04-20";
const check = (day: string, pulse: number, rmssd: number) => saveCheck({ id: newId("body"), kind: "pulse", taken_at: iso(day, 6, 30), local_day: day, quality: "good", values: { pulse, rmssd, ln_rmssd: Math.log(rmssd), torch: true }, words: "made up" }, {});
for (let i = 21; i >= 0; i--) { if (i === 2) continue; const day = addDays(F, -i); i < 2 ? check(day, 66, 20) : check(day, i % 2 ? 58 : 60, i % 2 ? 40 : 44); }
assert.deepEqual(runDownFor(F), { days: 2, from: "fingertip", on: F }, "no Watch figures that day: the fingertip check's own rule");
run(F, 22, base); // the Watch's overnight figures for the same days, as usual
assert.deepEqual(runDownFor(F), { days: 0, from: "watch", on: F }, "the Watch's figures are used in preference");
// That day's record: the morning check keeps its own words in the checks part; the watch part gives no run-down line.
const both = daySummary(F).parts;
assert.ok(both.checks?.lines?.includes("made up") && /^Morning check: pulse 66, recovery measure 20\./.test(both.checks.words));
assert.ok(both.watch && !both.watch.words.includes(say.runDownWords(2)));
put(addDays(F, -30), { sleep: 420 });
assert.deepEqual(runDownFor(addDays(F, -30)), { days: 0, from: null, on: null }, "neither has figures for that day");

/* ---------- the Shortcut's way: the resting pulse a day late ---------- */
// Each morning's packet files yesterday's resting pulse under yesterday, and last night's sleep and recovery measure
// under today, so today has no resting pulse yet: the flag is worked out on the newest day with both (yesterday),
// and today's words give yesterday's resting pulse, named as such.
const R = "2025-02-10";
run(R, 22, i => (i === 0 ? { sleep: 400, hrv: 34 } : i === 3 ? null : i < 3 ? { rp: 61, hrv: 33, sleep: 400 } : { ...base(i), sleep: 430 }));
assert.deepEqual(runDownFor(R), { days: 2, from: "watch", on: addDays(R, -1) });
assert.match(words(R), /^Slept 6 h 40 \(usual 7 h \d\d\)\. Resting pulse the day before 61, well above your normal\. Recovery measure well below your normal\. Resting pulse up and recovery down 2 days running\./);
assert.deepEqual(watchPart(R)!.figures.find(f => /resting/i.test(f.label)), { label: "Resting pulse, the day before", value: 61, unit: "a minute" });
assert.deepEqual(runDownFor(addDays(R, 2)), { days: 0, from: null, on: null }, "a day's flag never comes from further back than the day before");

/* ---------- an unusual resting pulse three days running ---------- */
const H = "2025-10-10";
run(H, 3, i => ({ rp: [101, 104, 102][i] }));
assert.equal(unusualResting(watchDays(addDays(H, -5), H), H), true);
assert.ok(words(H).includes(say.UNUSUAL_RESTING));
assert.equal(unusualResting(watchDays(addDays(H, -5), H), addDays(H, -1)), false, "two days are not enough");
const L = "2025-08-10";
run(L, 3, i => ({ rp: [34, 35, 33][i] }));
assert.ok(words(L).includes(say.UNUSUAL_RESTING), "at or below 35 too");
put(addDays(L, 1), { rp: 60 });
assert.ok(!words(addDays(L, 1)).includes(say.UNUSUAL_RESTING));

/* ---------- Watch workouts and the gym log ---------- */
const W = "2025-06-10";
const strength = (day: string, h: number, m: number, minutes = 48): Workout => ({ type: "Traditional Strength Training", start: iso(day, h, m), end: iso(day, h, m + minutes), minutes, active_kcal: 320, avg_pulse: 112, max_pulse: 156 });
const upper = startSession({ day: W, time: "17:30", minutes: 50, name: "Upper" }).view.session.id;
put(W, { workouts: [strength(W, 17, 40), { type: "Outdoor Walk", start: iso(W, 7, 0), end: iso(W, 7, 35), minutes: 35, distance_m: 2900 }] });
assert.deepEqual(watchForSession(upper), { type: "Traditional Strength Training", minutes: 48, avg_pulse: 112, max_pulse: 156, active_kcal: 320, active_kj: 1339, words: "Watch: 48 min, average pulse 112, top 156, 320 Cal (1,339 kJ)." });
assert.ok(watchPart(W)!.lines!.includes('Traditional Strength Training 48 min, average pulse 112, top 156, 320 Cal (1,339 kJ): with the logged session "Upper".'));
assert.equal(watchPart(W)!.words, "Outdoor Walk 35 min, 2.9 km.", "a day of workouts alone: the first says it");
assert.ok(!words(W).includes("nothing logged"));
// nothing logged that day: named, so a bot can ask
const W2 = addDays(W, 1);
put(W2, { workouts: [strength(W2, 6, 0)] });
assert.equal(words(W2), "Watch recorded a 48 minute strength workout with nothing logged.");
// a session that day but hours away: not matched, and not "nothing logged"
const W3 = addDays(W, 2);
startSession({ day: W3, time: "06:00", minutes: 45, name: "Legs" });
put(W3, { workouts: [strength(W3, 18, 0)] });
assert.equal(matchDay(W3, watchDays(W3, W3).get(W3)!.workouts).matched[0].session, null);
assert.ok(!words(W3).includes("nothing logged"));
// within 30 minutes either side: matched; 35 minutes: not
const W4 = addDays(W, 3);
const legs = startSession({ day: W4, time: "16:00", minutes: 60, name: "Legs" }).view.session.id;
assert.equal(matchDay(W4, [strength(W4, 17, 25)]).matched[0].session?.id, legs);
assert.equal(matchDay(W4, [strength(W4, 17, 35)]).matched[0].session, null);
assert.equal(matchDay(W4, [{ ...strength(W4, 16, 10), type: "Outdoor Run" }]).matched[0].session, null, "only strength workouts go with a gym session");
assert.equal(watchForSession(legs), null, "no Watch workout that day");

/* ---------- the Body part's screen, the packet's state and the bots' read (days around today) ---------- */
const today = localDay(), yesterday = addDays(today, -1);
put(addDays(today, -2), { sleep: 420, rp: 55, hrv: 47, steps: 7000 });
put(yesterday, { sleep: 400, rp: 56, hrv: 46, steps: 9000, workouts: [strength(yesterday, 6, 0)] });
put(today, { sleep: 380, hrv: 45, deep: 50 }); // by the Shortcut: no resting pulse for today until tomorrow
assert.match(words(today), /^Slept 6 h 20\. Yesterday's resting pulse 56\. Recovery measure 45 ms\. Building your normal: \d of 7 days\./);
assert.equal(watchPart(today)!.figures[1].label, "Yesterday's resting pulse");
const screen = watchScreen();
assert.equal(screen.series.length, 28); assert.equal(screen.series.at(-1)!.day, today); assert.equal(screen.series.at(-1)!.sleep_h, 6.3);
assert.equal(screen.night!.day, today); assert.equal(screen.night!.asleep_min, 380); assert.equal(screen.night!.deep_min, 50); assert.equal(screen.night!.words, "Slept 6 h 20.");
assert.equal(screen.latest!.day, today);
assert.equal(screen.packet.stale, false); assert.match(screen.packet.words, /^Last packet came today at \d{1,2}:\d{2} (am|pm)\.$/);
assert.equal(screen.usual.sleep_min, null, "three days: still building");
const later = new Date(Date.now() + 3 * 86_400_000);
assert.equal(packetState(later).stale, true);
assert.equal(packetState(later).stale_words, "No packet from the phone for 3 days. Open the phone once to send it, or check the set-up steps in Health, Body, Set up the daily packet.");
const bot = watchForBot(3);
assert.deepEqual(bot.days.map(d => d.day), [today, yesterday, addDays(today, -2)]);
assert.equal(bot.days[0].figures.recovery_measure_ms, 45);
assert.equal(bot.days[1].workouts[0].with_logged_session, null);
assert.ok(bot.days[1].words.includes("Watch recorded a 48 minute strength workout with nothing logged."));
assert.equal(bot.no_packet, undefined);
assert.ok(bot.last_packet && bot.last_packet.days_ago === 0);
assert.match(watchForBot(3, later).no_packet!, /^No packet from the phone for 3 days\./);

/* ---------- every sentence: never a verdict ---------- */
const all = [
  say.sleptWords(400, 430), say.sleptWords(400, null), say.inBedWords(450), say.SHORT_NIGHT, say.restingWords(54, 0), say.restingWords(54, null), say.restingWords(60, 2.5),
  say.recoveryWords(48, 0), say.recoveryWords(48, null), say.recoveryWords(30, -3), say.runDownWords(2), say.UNUSUAL_RESTING, say.unloggedWords(48), say.regularityWords(20),
  say.stagesWords({ deep_min: 55, core_min: 245, rem_min: 80, awake_min: 18 }), say.activityWords({ steps: 8421, distance_m: 6200, active_kcal: 412, exercise_min: 34, stand_hours: 11, flights: 1 }),
  say.workoutWords({ type: "Traditional Strength Training", minutes: 48, avg_pulse: 112, max_pulse: 156, active_kcal: 320 }, "Upper"), say.sessionWatchWords({ minutes: 48 }),
  say.otherWords({ walking_pulse: 96, breaths_per_min: 14.2, blood_oxygen_pct: 96, wrist_temp_delta: -0.12, wrist_temp: 35.6, vo2max: 41.3 }),
  say.lastPacketWords(null, today, d => d, d => d), say.noPacketWords(null), say.noPacketWords(3), say.NOTHING_YET, ...screen.series.map(() => ""),
  say.restingWords(54, 0, "yesterday"), say.restingWords(54, null, "the day before"), say.WORKOUTS_ROUTE, say.RESTING_LATE,
];
for (const s of all) for (const re of NEVER) assert.ok(!re.test(s), `"${s}" must not say ${re}`);
assert.equal(say.hm(40), "40 min"); assert.equal(say.hm(425), "7 h 05");
assert.equal(say.regularityBand(1), 5, "never under 5 minutes");

console.log("body watch: ok");

// His normal for the morning check: one value a day, the last 28 days and the last 7, the words while it is building,
// the comparison sentences, an unusual reading, and the run-down rule firing and not firing. Made-up readings only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { pulseDays, pulseNormal, runDown } from "../../src/body/baseline.js";
import { wordsFor } from "../../src/body/service.js";
import { NEVER, normalLine, pulseRange } from "../../src/body/words.js";
import { addDays } from "../../src/time.js";
import { setSetting } from "../../src/store/proactive.js";
import type { BodyCheck, PulseValues, Quality } from "../../src/body/shape.js";

setSetting("time.zone", "Australia/Sydney");
const TODAY = "2026-12-20";
let n = 0;
const reading = (day: string, pulse: number, ln: number, quality: Quality = "good"): BodyCheck => ({
  id: `body_${String(++n).padStart(16, "0")}`, kind: "pulse", taken_at: `${addDays(day, -1)}T21:00:00.000Z`, local_day: day, quality,
  values: quality === "poor" ? { torch: false, why: "rhythm" } : { pulse, torch: false, ...(quality === "good" ? { ln_rmssd: ln, rmssd: Math.round(Math.exp(ln) * 10) / 10 } : {}) }, words: "",
});
/** Readings on these days before TODAY (1 = yesterday), alternating 57/59 and 3.75/3.85: a normal of 58 and 3.80. */
const usual = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => reading(addDays(TODAY, -(from + i)), (from + i) % 2 ? 57 : 59, (from + i) % 2 ? 3.75 : 3.85));
const at = new Date(`${addDays(TODAY, -1)}T22:00:00.000Z`); // 9 am in Sydney on TODAY
const words = (earlier: BodyCheck[], v: PulseValues, quality: Quality = "good") => wordsFor("pulse", quality, v, at, earlier);
const good = (pulse: number, ln: number): PulseValues => ({ pulse, ln_rmssd: ln, rmssd: Math.round(Math.exp(ln) * 10) / 10, torch: false });
const sentences: string[] = [];
const say = (s: string) => (sentences.push(s), s);

/* ---------- one value a day ---------- */
const days = pulseDays([reading(TODAY, 60, 3.6), reading(TODAY, 64, 3.8), reading(TODAY, 90, 2, "pulse_only"), reading(TODAY, 0, 0, "poor"), reading(addDays(TODAY, -1), 58, 3.9)]);
assert.deepEqual(days, [{ day: addDays(TODAY, -1), pulse: 58, ln_rmssd: 3.9 }, { day: TODAY, pulse: 62, ln_rmssd: 3.7 }], "the median of a day's good readings; others left out");

/* ---------- building, then ready ---------- */
const five = usual(1, 5);
assert.equal(say(words(five, good(58, 3.8))), "Pulse 58. That's under the adult resting range of 60 to 100; a lower resting pulse is common in people who exercise a lot. Recovery measure 45. Building your normal: 6 of 7 days.", "today's reading is the sixth day; while the normal builds, the adult range");
// Where a pulse sits against the published adult range (src/body/ranges.ts): said only while his own normal builds.
assert.equal(pulseRange(72), "That's within the adult resting range of 60 to 100."); assert.equal(pulseRange(60), pulseRange(100));
assert.equal(pulseRange(104), "That's over the adult resting range of 60 to 100.");
const building = pulseNormal(pulseDays([...five, reading(TODAY, 58, 3.8)]), TODAY);
assert.deepEqual([building.ready, building.days, building.needed], [false, 6, 7]);
assert.equal(normalLine(building), "Building your normal: 6 of 7 days.");
assert.equal(say(words(usual(1, 6), good(58, 3.8))), "Pulse 58. Recovery measure 45, about your normal.", "the seventh day compares");
assert.equal(say(words([...usual(2, 6), reading(addDays(TODAY, -40), 58, 3.8)], good(58, 3.8))), "Pulse 58. That's under the adult resting range of 60 to 100; a lower resting pulse is common in people who exercise a lot. Recovery measure 45. Building your normal: 6 of 7 days.", "a reading older than 28 days does not count");
const window = pulseNormal(pulseDays([...usual(1, 27), usual(28, 28)[0], reading(TODAY, 58, 3.8)]), TODAY);
assert.equal(window.days, 28, "the 28 days ending today");
assert.ok(window.ready && Math.abs(window.pulse!.mean - 58) < 0.1 && Math.abs(window.ln_rmssd!.mean - 3.8) < 0.01);
assert.ok(Math.abs(window.pulse!.sd - 1.02) < 0.03, "the day-to-day spread");
assert.equal(window.rmssd, Math.round(Math.exp(window.ln_rmssd!.mean) * 10) / 10);
const recent = pulseNormal(pulseDays([...usual(2, 20), reading(addDays(TODAY, -1), 70, 3.5), reading(TODAY, 70, 3.5)]), TODAY).recent!;
assert.deepEqual([recent.days, recent.pulse], [7, Math.round((70 * 2 + 59 * 3 + 57 * 2) / 7 * 10) / 10], "the last 7 days' mean, today included");
assert.match(normalLine(window), /^Your normal: pulse 58, recovery measure 45 \(28 days in the last 28\)\. Last 7 days: pulse 58, recovery measure 45\.$/);

/* ---------- the comparison sentences ---------- */
const twenty = usual(1, 20);
assert.equal(say(words(twenty, good(58, 3.8))), "Pulse 58. Recovery measure 45, about your normal.");
assert.equal(say(words(twenty, good(57, 3.88))), "Pulse 57. Recovery measure 48, a little above your normal.");
assert.equal(say(words(twenty, good(58, 3.70))), "Pulse 58. Recovery measure 40, a little below your normal.");
assert.equal(say(words(twenty, good(60, 3.62))), "Pulse 60. Recovery measure 37, well below your normal.");
assert.equal(say(words(twenty, good(55, 4.02))), "Pulse 55. Recovery measure 56, well above your normal.");
assert.equal(say(words(twenty, { pulse: 61, torch: false }, "pulse_only")), "Pulse 61. The recovery measure couldn't be read this time. Keep still for the whole minute.");
assert.equal(say(words(twenty, { torch: true, why: "rhythm" }, "poor")), "Couldn't get a good reading. Rest the fingertip lightly and keep still.");
assert.equal(say(words(twenty, { torch: false, why: "frame_rate" }, "poor")), "Couldn't get a good reading. Rest the fingertip lightly and keep still. The camera ran too slowly.");
// An unusual resting reading, only from a good one.
assert.match(say(words(twenty, good(124, 3.8))), /^Pulse 124\. .* That is an unusual resting reading\. Sit quietly for five minutes and take it again\. If it stays there, or you feel unwell, talk to a doctor\.$/);
assert.match(say(words(twenty, good(40, 3.8))), /That is an unusual resting reading\./);
assert.ok(!words(twenty, good(41, 3.8)).includes("unusual") && !words(twenty, good(119, 3.8)).includes("unusual"));
assert.ok(!words(twenty, { pulse: 124, torch: false }, "pulse_only").includes("unusual"), "not from a pulse-only reading");

/* ---------- run down ---------- */
const high = (ago: number) => reading(addDays(TODAY, -ago), 66, 3.55);
const fires = (earlier: BodyCheck[]) => { const d = pulseDays([...earlier, reading(TODAY, 66, 3.55)]); return runDown(d, TODAY, pulseNormal(d, TODAY)); };
// Yesterday and today, with no reading the day before: two days running.
assert.equal(fires([...usual(3, 22), high(1)]), 2);
assert.match(say(words([...usual(3, 22), high(1)], good(66, 3.55))), /^Pulse 66\. Recovery measure 35, well below your normal\. Pulse up and recovery measure down 2 days running\. That pattern can go with a heavy week, short sleep, drinks or something coming on\. An easier day is worth thinking about\.$/);
// Three days running: all three must show it.
assert.equal(fires([...usual(3, 22), high(2), high(1)]), 3);
assert.match(words([...usual(3, 22), high(2), high(1)], good(66, 3.55)), /down 3 days running/);
assert.equal(fires([...usual(2, 22), high(1)]), 0, "checked three days running and only two show it");
// One day is not enough, and a day with no reading breaks a run.
assert.equal(fires(usual(2, 22)), 0, "today alone");
assert.equal(fires([...usual(3, 22), high(2)]), 0, "a gap day between");
assert.ok(!words([...usual(3, 22), high(2)], good(66, 3.55)).includes("running"));
// Pulse up by 3 beats or less, or the recovery measure not down, is not run down.
const d2 = (p: number, ln: number) => { const d = pulseDays([...usual(3, 22), reading(addDays(TODAY, -1), p, ln), reading(TODAY, p, ln)]); return runDown(d, TODAY, pulseNormal(d, TODAY)); };
assert.equal(d2(61, 3.55), 0, "3 beats up is within the larger of a spread and 3 beats");
assert.equal(d2(66, 3.8), 0, "the recovery measure about its usual");
assert.equal(d2(66, 3.55), 2);
// Not while his normal is still building.
assert.equal(fires([...usual(3, 6), high(1)]), 0);

for (const s of sentences) for (const never of NEVER) assert.ok(!never.test(s), `${never} in "${s}"`);
console.log("His normal: a value a day, 28 and 7 day figures, building words, comparisons, unusual readings and the run-down rule.");

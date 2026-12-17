// The alertness test's working-out and every one of its sentences, on made-up taps. His usual comes only from his own
// earlier good tests and needs three of them; the first test is a practice run and still counts.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { LAPSE_MS, workOutAlert } from "../../src/body/alert.js";
import { takeCheck } from "../../src/body/service.js";
import { db } from "../../src/store/db.js";
import { lapseMeaning, NEVER, SLOW_SCREEN } from "../../src/body/words.js";
import { setSetting } from "../../src/store/proactive.js";
import type { AlertInput } from "../../src/body/shape.js";

setSetting("time.zone", "Australia/Sydney");
type Trials = AlertInput["trials"];
/** Taps at these times, then misses and false starts, each after a 3 second wait. */
const trials = (taps: number[], misses = 0, early = 0): Trials => [
  ...taps.map(rt => ({ outcome: "tap" as const, wait: 3000, rt })),
  ...Array.from({ length: misses }, () => ({ outcome: "miss" as const, wait: 3000 })),
  ...Array.from({ length: early }, () => ({ outcome: "false_start" as const, wait: 3000 })),
];
const input = (t: Trials): AlertInput => ({ kind: "alert", trials: t, length_ms: 180000, device: "Test phone" });
/** n taps (n odd) a millisecond apart around a median, the slowest ones made lapses when asked (the median stays). */
const around = (median: number, n = 31, lapsed = 0) => Array.from({ length: n }, (_, i) => i >= n - lapsed ? 520 + (n - i) * 10 : median + i - (n - 1) / 2);

/* ---------- the figures ---------- */
const taps = [...Array.from({ length: 25 }, (_, i) => 250 + i * 4), 510, 640, 95];
const r = workOutAlert(input([...trials(taps, 2, 3)]));
assert.equal(r.quality, "good");
const valid = [...taps.filter(v => v >= 100)].sort((a, b) => a - b);
assert.equal(r.values.valid, 27, "taps of 100 ms or more count");
assert.equal(r.values.median_ms, valid[13]);
assert.equal(r.values.slowest_ms, Math.round((640 + 510 + 346) / 3), "the mean of the slowest tenth (three of 27)");
assert.equal(LAPSE_MS, 425, "the published 355 ms and about 70 ms for the touchscreen");
assert.equal(r.values.lapses, 4, "two taps of 425 ms or more, and two misses");
assert.equal(r.values.false_starts, 4, "three false starts and one tap under 100 ms");
assert.equal(r.values.trials, 33);
const speeds = [...valid, 5000, 5000].map(v => 1000 / v);
assert.equal(r.values.speed, Math.round(speeds.reduce((a, b) => a + b, 0) / speeds.length * 100) / 100, "mean response speed, a miss at 5000 ms");
assert.equal(workOutAlert(input(trials([...around(300, 21), 424]))).values.lapses, 0, "424 ms is not a lapse");
assert.equal(workOutAlert(input(trials([...around(300, 21), 425]))).values.lapses, 1, "425 ms is");
assert.equal(workOutAlert({ ...input(trials(around(300, 21))), frame_ms: 16.67 }).values.frame_ms, 16.7, "the screen's frame interval is kept");

/* ---------- poor tests: no figures ---------- */
assert.deepEqual(workOutAlert(input(trials(around(300, 19)))), { quality: "poor", values: { why: "few_taps" } });
assert.deepEqual(workOutAlert(input(trials(around(300, 21), 0, 10))), { quality: "poor", values: { why: "false_starts" } }, "more than 30% false starts");
assert.equal(workOutAlert(input(trials(around(300, 21), 0, 9))).quality, "good", "30% exactly is still counted");

/* ---------- the words, test by test ---------- */
let at = Date.parse("2026-12-01T20:00:00Z");
const take = (t: Trials) => { at += 3600_000 * 20; return takeCheck(input(t), new Date(at)); };
const sentences: string[] = [];
const said = (t: Trials) => { const c = take(t); sentences.push(c.words); return c; };

const poorFirst = said(trials(around(300, 10)));
assert.equal(poorFirst.quality, "poor"); assert.deepEqual(poorFirst.values, { why: "few_taps" });
assert.equal(poorFirst.words, "That one didn't count. Try again when you can give it three minutes. This was a practice run.");
const one = said(trials(around(300, 31, 1)));
assert.equal(one.words, "Median 300 ms, 1 lapse. A lapse is an answer slower than 425 ms; short sleep is what brings them on. 1 of 31 answers is few for a 3 minute test, by this app's rough guide. Building your usual: 1 of 3 tests.", "a poor first test was the practice run; the first says what the number means");
db.exec("DELETE FROM body_checks");
const practice = said(trials(around(300, 31, 1)));
assert.equal(practice.words, "Median 300 ms, 1 lapse. This was a practice run. A lapse is an answer slower than 425 ms; short sleep is what brings them on. 1 of 31 answers is few for a 3 minute test, by this app's rough guide. Building your usual: 1 of 3 tests.");
assert.equal(said(trials(around(310, 31))).words, "Median 310 ms, 0 lapses. A lapse is an answer slower than 425 ms; short sleep is what brings them on. None of your 31 answers was that slow. Building your usual: 2 of 3 tests.");
assert.equal(said(trials(around(19, 5))).words, "That one didn't count. Try again when you can give it three minutes.");
assert.equal(said(trials(around(305, 31, 1))).words, "Median 305 ms, 1 lapse. A lapse is an answer slower than 425 ms; short sleep is what brings them on. 1 of 31 answers is few for a 3 minute test, by this app's rough guide. Your usual is set. The next test is compared with it.", "a poor test is not one of the three");
// What the lapse count means, by the app's own rough guide (src/body/ranges.ts): few, a fair number, a lot.
assert.match(lapseMeaning(3, 60, 425), /3 of 60 answers is few for/); assert.match(lapseMeaning(5, 60, 425), /5 of 60 answers is a fair number for/);
assert.match(lapseMeaning(9, 60, 425), /9 of 60 answers is a lot for a 3 minute test, by this app's rough guide\.$/);
// His usual: the median of 300, 310 and 305, and of 1, 0 and 1 lapses.
assert.equal(said(trials(around(320, 31, 1))).words, "Median 320 ms, 1 lapse. About your usual.", "15 ms slower is within 25");
assert.equal(said(trials(around(305, 31, 2))).words, "Median 305 ms, 2 lapses. About your usual.", "one lapse more is still about the usual");
db.exec("DELETE FROM body_checks WHERE id NOT IN (SELECT id FROM body_checks ORDER BY taken_at LIMIT 4)");
assert.equal(said(trials(around(300, 31, 3))).words, "Median 300 ms, 3 lapses. About your usual.", "two lapses more is still about the usual");
db.exec("DELETE FROM body_checks WHERE id NOT IN (SELECT id FROM body_checks ORDER BY taken_at LIMIT 4)");
assert.equal(said(trials(around(343, 31, 3))).words, "Median 343 ms, 3 lapses. A little slower than your usual (+38 ms, 3 lapses).");
db.exec("DELETE FROM body_checks WHERE id NOT IN (SELECT id FROM body_checks ORDER BY taken_at LIMIT 4)");
assert.equal(said(trials(around(300, 31, 4))).words, "Median 300 ms, 4 lapses. A little slower than your usual (-5 ms, 4 lapses).", "three lapses over the usual");
db.exec("DELETE FROM body_checks WHERE id NOT IN (SELECT id FROM body_checks ORDER BY taken_at LIMIT 4)");
assert.equal(said(trials(around(375, 31, 6))).words, "Median 375 ms, 6 lapses. Well slower than your usual (+70 ms, 6 lapses). That pattern goes with short sleep. Before a long drive, a break or a 20 minute nap is worth it.");
db.exec("DELETE FROM body_checks WHERE id NOT IN (SELECT id FROM body_checks ORDER BY taken_at LIMIT 4)");
assert.match(said(trials(around(365, 31, 1))).words, /^Median 365 ms, 1 lapse\. Well slower than your usual \(\+60 ms, 1 lapse\)\./, "60 ms slower is well slower");
db.exec("DELETE FROM body_checks WHERE id NOT IN (SELECT id FROM body_checks ORDER BY taken_at LIMIT 4)");
assert.match(said(trials(around(300, 31, 6))).words, /Well slower than your usual \(-5 ms, 6 lapses\)/, "five lapses over the usual is well slower");
db.exec("DELETE FROM body_checks WHERE id NOT IN (SELECT id FROM body_checks ORDER BY taken_at LIMIT 4)");
assert.equal(said(trials(around(300, 31, 5))).words, "Median 300 ms, 5 lapses. A little slower than your usual (-5 ms, 5 lapses).", "four over is still a little");
db.exec("DELETE FROM body_checks WHERE id NOT IN (SELECT id FROM body_checks ORDER BY taken_at LIMIT 4)");
assert.equal(said(trials(around(270, 31))).words, "Median 270 ms, 0 lapses. Faster than your usual (35 ms quicker, 0 lapses).");
db.exec("DELETE FROM body_checks WHERE id NOT IN (SELECT id FROM body_checks ORDER BY taken_at LIMIT 4)");
assert.equal(said(trials(around(280, 31, 1))).words, "Median 280 ms, 1 lapse. About your usual.", "25 ms quicker is about the usual");
// A screen running at 30 a second or slower (Low Power Mode) adds one fixed line, on a good test and on one that did not count.
at += 3600_000 * 20;
const slowGood = takeCheck({ ...input(trials(around(305, 31, 1))), frame_ms: 33.3 }, new Date(at)); sentences.push(slowGood.words);
assert.ok(slowGood.words.endsWith(` ${SLOW_SCREEN}`), slowGood.words);
at += 3600_000 * 20;
assert.equal(takeCheck({ ...input(trials(around(305, 9))), frame_ms: 41 }, new Date(at)).words, `That one didn't count. Try again when you can give it three minutes. ${SLOW_SCREEN}`);
at += 3600_000 * 20;
assert.ok(!takeCheck({ ...input(trials(around(305, 31))), frame_ms: 16.7 }, new Date(at)).words.includes("screen"));
for (const words of sentences) for (const never of NEVER) assert.ok(!never.test(words), `${never} in "${words}"`);
assert.ok(sentences.every(s => !/\b(average|population|people|norm)\b/i.test(s)), "never another person's figure");
console.log("Alertness test: figures, poor tests, practice run, the usual from three good tests, and every comparison sentence.");

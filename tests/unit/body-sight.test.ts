// The vision test's working-out: each line's size in pixels from the screen's size and 40 cm, the 2-pixel bar limit,
// the snapped edges, scoring by letters, the stopping rule, every sentence including the change rules, his usual,
// what a bot reads, and the screen set-up kept for each phone. Made-up answers only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { CARD_MM, SIGHT, drawableLines, letterEdges, letterLines, linesApart, scoreEye, sightUsual, sightWords, workOutSight } from "../../src/body/sight.js";
import { checksScreen, readForBot, takeCheck } from "../../src/body/service.js";
import { saveScreen, screenFor } from "../../src/body/screens.js";
import { daySummary } from "../../src/body/day-parts.js";
import { setSetting } from "../../src/store/proactive.js";
import { SIGHT_INPUT, type BodyCheck, type SightInput, type SightValues } from "../../src/body/shape.js";
import * as say from "../../src/body/words.js";

setSetting("time.zone", "Australia/Sydney");

/* ---------- sizes ---------- */
// A recent iPhone: 460 device pixels an inch, 3 a CSS pixel; an older one: 326 an inch, 2 a CSS pixel.
const sharp = { pxPerMm: 460 / 25.4 / 3, dpr: 3 }, older = { pxPerMm: 326 / 25.4 / 2, dpr: 2 };
const lines = letterLines(sharp.pxPerMm, sharp.dpr);
assert.deepEqual(lines.map(l => l.logmar), [0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0]);
for (const l of lines) {
  // The bar subtends 10^logMAR minutes of arc at 400 mm; the E is five bars tall.
  const bar = 400 * Math.tan(10 ** l.logmar / 60 * Math.PI / 180);
  assert.ok(Math.abs(l.stroke_mm - bar) < 1e-9 && Math.abs(l.height_mm - 5 * bar) < 1e-9);
  assert.ok(Math.abs(l.stroke_css - bar * sharp.pxPerMm) < 1e-9 && Math.abs(l.stroke_device - bar * sharp.pxPerMm * 3) < 1e-9);
}
assert.ok(Math.abs(lines[7].stroke_mm - 0.1164) < 1e-4, "the 0.0 bar is 0.116 mm at 40 cm");
assert.ok(Math.abs(lines[0].height_mm - 2.916) < 1e-3, "the 0.7 letter is 2.9 mm tall");
assert.ok(Math.abs(lines[7].stroke_device - 2.11) < 0.01, "2.1 device pixels on a 460 an inch screen");
assert.equal(drawableLines(sharp.pxPerMm, sharp.dpr).length, 8, "all eight lines on a recent iPhone");
const old = drawableLines(older.pxPerMm, older.dpr);
assert.equal(old.length, 6); assert.equal(old.at(-1)!.logmar, 0.2, "an older screen stops at 0.2: the 0.1 bar would be 1.9 pixels");
assert.ok(letterLines(older.pxPerMm, older.dpr)[6].stroke_device < 2 && old.at(-1)!.stroke_device >= 2);
// The 2-pixel limit, exactly: a screen whose 0.0 bar is 2 device pixels draws it; a hair smaller does not.
const exact = 2 / (lines[7].stroke_mm * 2);
assert.equal(drawableLines(exact, 2).length, 8);
assert.equal(drawableLines(exact * 0.999, 2).length, 7);
assert.equal(drawableLines(0.5, 1).length, 0, "a screen too coarse for even the top line draws none");
// Each bar's edges snapped to whole device pixels: crisp, and the letter within half a pixel of its size.
assert.deepEqual(letterEdges(2.4), [0, 2, 5, 7, 10, 12]);
for (const l of lines) { const e = letterEdges(l.stroke_device); assert.ok(Math.abs(e[5] - 5 * l.stroke_device) <= 0.5 && e.every((v, i) => i === 0 || v - e[i - 1] >= 2)); }
assert.equal(CARD_MM, 85.6);

/* ---------- scoring and stopping ---------- */
type Dir = "up" | "right" | "down" | "left";
const SHOWN: Dir[] = ["up", "left", "down", "right", "up"];
/** A line of five letters with `right` of them answered correctly. */
const line = (logmar: number, right: number) => ({ logmar, shown: SHOWN, answered: SHOWN.map((d, i): Dir => i < right ? d : d === "up" ? "down" : "up") });
/** Lines from the top: each count is how many of the five he got right. */
const eye = (...rights: number[]) => ({ lines: rights.map((r, i) => line(Math.round((0.7 - i * 0.1) * 10) / 10, r)) });
const all8 = drawableLines(sharp.pxPerMm, sharp.dpr);
assert.deepEqual(scoreEye(eye(5, 5, 5, 5, 5, 5, 2).lines, all8), { score: 0.16, passed: 6, of: 8, letters: 32 }, "0.8 less 0.02 for each of 32 letters");
assert.deepEqual(scoreEye(eye(5, 4, 4, 1).lines, all8), { score: 0.52, passed: 3, of: 8, letters: 14 }, "4 of 5 passes a line");
assert.deepEqual(scoreEye(eye(3).lines, all8), { score: 0.74, passed: 0, of: 8, letters: 3 }, "the top line not passed");
assert.deepEqual(scoreEye(eye(5, 5, 5, 5, 5, 5, 5, 5).lines, all8), { score: 0, passed: 8, of: 8, letters: 40 });
assert.deepEqual(scoreEye(eye(5, 5, 5, 5, 5, 4).lines, old), { score: 0.22, passed: 6, of: 6, letters: 29 }, "the smallest line this screen draws, passed");
assert.deepEqual(scoreEye(eye(5, 3, 5, 5).lines, all8), { score: 0.64, passed: 1, of: 8, letters: 8 }, "lines after the first one not passed do not count");
assert.equal(scoreEye(eye(5, 5, 5).lines, all8), null, "stopped part way with every line passed: not finished");
assert.equal(scoreEye([line(0.7, 5), line(0.5, 5), line(0.4, 1)], all8), null, "a line missed out");
assert.equal(scoreEye([{ ...line(0.7, 5), shown: SHOWN.slice(0, 4), answered: SHOWN.slice(0, 4) }], all8), null, "five letters a line");
assert.equal(scoreEye(eye(5, 5, 5, 5, 5, 5, 5).lines, old), null, "a line smaller than this screen draws truly");
assert.equal(linesApart(0.36, 0.2), 2); assert.equal(linesApart(0.26, 0.2), 1); assert.equal(linesApart(0.24, 0.2), 0); assert.equal(linesApart(0.1, 0.26), -2);

const input = (right: number[], left: number[], o: Partial<SightInput> = {}): SightInput => SIGHT_INPUT.parse({
  kind: "sight", right: eye(...right), left: eye(...left), px_per_mm: sharp.pxPerMm, dpr: sharp.dpr, distance: { checked: true, mm: 402 }, device: "Test phone", ...o,
});
assert.deepEqual(workOutSight(input([5, 5, 5, 5, 5, 5, 2], [5, 5, 5, 5, 5, 1])).values, {
  right: { score: 0.16, passed: 6, of: 8, letters: 32 }, left: { score: 0.28, passed: 5, of: 8, letters: 26 }, smallest: 0, distance_checked: true, distance_mm: 402,
});
assert.deepEqual(workOutSight(input([5, 5], [5, 1])), { quality: "poor", values: { why: "unfinished" } });
assert.deepEqual(workOutSight(input([2], [2], { px_per_mm: 1, dpr: 1 })), { quality: "poor", values: { why: "screen" } }, "a screen that cannot draw even the top line truly");

/* ---------- the words ---------- */
const sentences: string[] = [];
const test = (at: string, right: number[], left: number[], o: Partial<SightInput> = {}, earlier: BodyCheck[] = []) => {
  const r = workOutSight(input(right, left, o));
  const words = sightWords(r.quality, r.values, at, earlier); sentences.push(words);
  return { words, check: { id: `body_${at.slice(0, 10).replaceAll("-", "")}00000000`, kind: "sight" as const, taken_at: at, local_day: at.slice(0, 10), quality: r.quality, values: r.values, words } };
};
const first = test("2026-08-01T20:00:00.000Z", [5, 5, 5, 5, 5, 5, 2], [5, 5, 5, 5, 5, 5, 1]);
assert.equal(first.words, "Right eye: line 6 of 8 (0.16). Left eye: line 6 of 8 (0.18). Your first test: the next one is compared with it.");
const same = test("2026-08-31T20:00:00.000Z", [5, 5, 5, 5, 5, 5, 1], [5, 5, 5, 5, 5, 5, 2], {}, [first.check]);
assert.equal(same.words, "Right eye: line 6 of 8 (0.18). Left eye: line 6 of 8 (0.16). The same as last month.");
const soon = test("2026-09-05T20:00:00.000Z", [5, 5, 5, 5, 5, 5, 2], [5, 5, 5, 5, 5, 5, 2], {}, [first.check, same.check]);
assert.equal(soon.words, "Right eye: line 6 of 8 (0.16). Left eye: line 6 of 8 (0.16). The same as your last test.", "five days later is not last month");
const worse = test("2026-10-01T20:00:00.000Z", [5, 5, 5, 5, 5, 2], [5, 5, 5, 5, 5, 5, 2], {}, [first.check, same.check, soon.check]);
assert.equal(worse.words, "Right eye: line 5 of 8 (0.26). Left eye: line 6 of 8 (0.16). One line worse than last month in the right eye.");
const both = test("2026-10-30T20:00:00.000Z", [5, 5, 5, 5, 5, 5, 2], [5, 5, 5, 5, 5, 2], {}, [first.check, same.check, soon.check, worse.check]);
assert.equal(both.words, "Right eye: line 6 of 8 (0.16). Left eye: line 5 of 8 (0.26). One line better than last month in the right eye. One line worse than last month in the left eye.");
// Two lines worse than his usual (the median of his last tests: 0.16 each eye) in either eye.
const history = [first.check, same.check, soon.check, worse.check, both.check];
const change = test("2026-11-29T20:00:00.000Z", [5, 5, 5, 5, 1], [5, 5, 5, 5, 5, 5, 2], {}, history);
assert.equal(change.words, `Right eye: line 4 of 8 (0.38). Left eye: line 6 of 8 (0.16). Two lines worse than last month in the right eye. One line better than last month in the left eye. ${say.SIGHT_CHANGE}`);
const nearly = test("2026-11-29T20:00:00.000Z", [5, 5, 5, 5, 5, 4, 0], [5, 5, 5, 5, 5, 5, 2], {}, history);
assert.ok(!nearly.words.includes(say.SIGHT_CHANGE), `0.22 against a usual of 0.16 is not two lines: ${nearly.words}`);
// The eyes two lines apart when they were not before: a change worth having checked, even with neither eye two lines worse.
const apart = test("2026-11-29T20:00:00.000Z", [5, 5, 5, 5, 5, 5, 5, 3], [5, 5, 5, 5, 5, 2], {}, history);
assert.equal(apart.words, `Right eye: line 7 of 8 (0.04). Left eye: line 5 of 8 (0.26). One line better than last month in the right eye. ${say.SIGHT_CHANGE}`);
const apartBefore = [first, same].map(t => ({ ...t.check, values: { ...t.check.values, left: { score: 0.4, passed: 4, of: 8, letters: 20 } } as SightValues }));
assert.ok(!test("2026-09-29T20:00:00.000Z", [5, 5, 5, 5, 5, 5, 2], [5, 5, 5, 5, 1], {}, apartBefore).words.includes(say.SIGHT_CHANGE), "apart before too: no change");
// Distance not checked, the grid, the smallest line this screen draws, the top line not passed, a poor test.
assert.equal(test("2026-08-01T20:00:00.000Z", [5, 5, 5, 5, 5, 5, 2], [5, 5, 5, 5, 5, 5, 1], { distance: { checked: false } }).words, `Right eye: line 6 of 8 (0.16). Left eye: line 6 of 8 (0.18). ${say.SIGHT_FIRST} Distance not checked.`);
assert.ok(test("2026-08-01T20:00:00.000Z", [5, 5, 5, 5, 5, 5, 2], [5, 5, 5, 5, 5, 5, 1], { grid: { right: "no", left: "yes" } }).words.endsWith(` ${say.GRID_YES}`));
assert.ok(test("2026-08-01T20:00:00.000Z", [5, 5, 5, 5, 5, 5, 2], [5, 5, 5, 5, 5, 5, 1], { grid: { right: "no", left: "no" } }).words.endsWith(" No wavy or missing lines."));
assert.equal(test("2026-08-01T20:00:00.000Z", [5, 5, 5, 5, 5, 4], [5, 5, 5, 5, 2], { px_per_mm: older.pxPerMm, dpr: older.dpr }).words, `Right eye: line 6 of 6 (0.22). Left eye: line 4 of 6 (0.36). ${say.SMALLEST_LINE} ${say.SIGHT_FIRST}`);
assert.equal(test("2026-08-01T20:00:00.000Z", [3], [5, 2]).words, `Right eye: no line passed (0.74). Left eye: line 1 of 8 (0.66). ${say.SIGHT_FIRST}`);
assert.equal(sightWords("poor", { why: "unfinished" }, "2026-08-01T20:00:00.000Z", []), say.POOR_SIGHT);

/* ---------- his usual, kept checks, the Checks page and a bot ---------- */
const usual = sightUsual(history);
assert.deepEqual(usual, { tests: 5, right: 0.16, left: 0.16, gap: 0.02 });
assert.deepEqual(sightUsual([]), { tests: 0 });
assert.equal(say.sightUsualLine({ ...usual, next: "28 December" }), "Your usual: right 0.16, left 0.16 (from 5 tests). Next one about 28 December.");
assert.equal(say.sightUsualLine({ tests: 0 }), "Once a month is plenty.");
const kept = takeCheck(input([5, 5, 5, 5, 5, 5, 2], [5, 5, 5, 5, 5, 1], { grid: { right: "no", left: "no" } }), new Date("2026-12-01T20:00:00Z"));
assert.equal(kept.words, "Right eye: line 6 of 8 (0.16). Left eye: line 5 of 8 (0.28). Your first test: the next one is compared with it. No wavy or missing lines.");
const screen = checksScreen(new Date("2026-12-02T01:00:00Z")).sight;
assert.equal(screen.last!.id, kept.id); assert.equal(screen.history.length, 1);
assert.equal(screen.usual_words, "Your usual: right 0.16, left 0.28 (from 1 test). Next one about 1 January.", "30 days on, in his own time zone");
const read = readForBot("sight", 14, new Date("2026-12-02T01:00:00Z"));
assert.deepEqual(read.checks[0].figures, { right_eye: { score_logmar: 0.16, lines_passed: 6, lines_drawn: 8 }, left_eye: { score_logmar: 0.28, lines_passed: 5, lines_drawn: 8 }, smallest_line_drawn: 0, distance_checked: true, distance_mm: 402, grid_wavy_right: "no", grid_wavy_left: "no" });
assert.ok("vision_test" in read.normal && !("eye_check" in read.normal) && !("morning_check" in read.normal));
assert.ok(!/"shown"|"answered"/.test(JSON.stringify(read)), "never the answers themselves");
// The daily record's checks part: the day's vision test as each eye's score and its lines, in the app's own terms.
const sightDay = daySummary(kept.local_day).parts.checks;
assert.equal(sightDay?.words, "Vision test: right eye line 6 of 8, left eye line 5 of 8.");
assert.deepEqual(sightDay?.figures, [{ label: "Vision, right eye", value: 0.16, unit: "logMAR" }, { label: "Vision, left eye", value: 0.28, unit: "logMAR" }]);
assert.ok(sightDay?.lines?.includes(kept.words)); sentences.push(sightDay!.words);

/* ---------- the screen set-up, per phone ---------- */
assert.equal(screenFor("Test phone 390x844@3"), null);
saveScreen({ device: "Test phone 390x844@3", px_per_mm: 6.04 }, new Date("2026-12-01T00:00:00Z"));
saveScreen({ device: "Test phone 390x844@3", focal: 0.92 }, new Date("2026-12-01T00:01:00Z"));
assert.deepEqual(screenFor("Test phone 390x844@3"), { px_per_mm: 6.04, focal: 0.92, at: "2026-12-01T00:01:00.000Z" }, "the card and the camera kept together");
for (let i = 0; i < 14; i++) saveScreen({ device: `Other phone ${i}`, px_per_mm: 6 }, new Date(Date.UTC(2026, 11, 2, 0, i)));
assert.equal(screenFor("Test phone 390x844@3"), null, "only the 12 most recent phones are kept");
assert.throws(() => saveScreen({ device: "Test phone", px_per_mm: 400 }), /could not be read/);
assert.throws(() => saveScreen({ device: "", px_per_mm: 6 }), /could not be read/);
assert.throws(() => saveScreen({ device: "Test phone", px_per_mm: 6, extra: 1 }), /could not be read/);

/* ---------- words it must never use ---------- */
const fixed = [say.SIGHT_LIMITS, say.SIGHT_STEPS, say.SIGHT_ANSWER, say.SIGHT_COVER.right, say.SIGHT_COVER.left, say.SIGHT_CHANGE, say.GRID_STEPS, say.GRID_YES, say.GRID_NO, say.DISTANCE_NOT_CHECKED, say.SIGHT_FIRST, say.SMALLEST_LINE, say.POOR_SIGHT, say.CARD_STEPS, say.CAMERA_STEPS];
const CONDITIONS = /macula|glaucoma|cataract|myopi|presbyop|astigmat|detach|disease|disorder|blind|amblyop|lazy eye/i;
for (const s of [...sentences, ...fixed]) {
  for (const never of say.NEVER) assert.ok(!never.test(s), `${never} in "${s}"`);
  assert.ok(!CONDITIONS.test(s), `names a condition: "${s}"`);
  assert.ok(!/driv|20\/20|perfect|normal vision|\bnorm\b|average|people/i.test(s), `a verdict or another person's figure: "${s}"`);
}
assert.equal(SIGHT.distanceMm, 400);
console.log("Vision test: sizes from the card and 40 cm, the 2-pixel limit, scoring and stopping, every sentence and the change rules, his usual, and the set-up per phone.");

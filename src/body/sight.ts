// The vision test's working-out, shared by the phone (the letter sizes) and the PC (the score and its words). Nothing
// here touches the database, so the phone's page can use the same sizes the PC checks against.
//
// A tumbling E, one eye at a time, at 40 cm (near vision). Each line is a logMAR size: the E's bar subtends 10^logMAR
// minutes of arc at the eye and the letter is five bars tall. Lines run from 0.7 down in steps of 0.1 to 0.0, or to
// the smallest the screen can draw truly: a bar must be at least 2 of the screen's own (device) pixels, or the E is a
// blur rather than a letter. On a typical recent iPhone (460 pixels an inch, 3 device pixels a CSS pixel) the 0.0 bar
// is 0.116 mm, 2.1 device pixels: all eight lines are drawn. On a 326 pixel an inch screen (2 a CSS pixel) the 0.1
// bar is 1.9 pixels, so it stops at 0.2. Each bar's edges are snapped to whole device pixels so nothing is blurred;
// the letter is then true to within half a device pixel.
//
// Five letters a line; a line is passed with 4 of the 5; the test stops at the first line not passed. The score is by
// letters (as on a published logMAR chart): 0.1 above the top line, less 0.02 for each letter read, so a line passed
// with all five letters scores its own size. His usual is the median of his last six tests; a change of two lines is
// two lines rounded (8 letters or more).
import type { BodyCheck, SightEye, SightInput, SightUsual, SightValues, Quality } from "./shape.js";
import * as say from "./words.js";

export const SIGHT = {
  distanceMm: 400, top: 0.7, step: 0.1, lines: 8, letters: 5, pass: 4, letter: 0.02, leastStrokePx: 2,
  changeLines: 2, usualTests: 6, everyDays: 30,
} as const;
/** A bank card's width (ISO/IEC 7810 ID-1), for the screen's size. */
export const CARD_MM = 85.6;
/** An iris is about this wide, for the distance from the camera's picture. */
export const IRIS_MM = 11.7;
const ARCMIN = Math.PI / (180 * 60);
/** Rounded, and never -0. */
const round = (n: number, places = 0) => Math.round(n * 10 ** places) / 10 ** places || 0;

export type LetterLine = { line: number; logmar: number; stroke_mm: number; height_mm: number; stroke_css: number; stroke_device: number; drawable: boolean };
/** Every line's size at `distanceMm`: in mm, in CSS pixels (pxPerMm from his card) and in the screen's device pixels. */
export function letterLines(pxPerMm: number, dpr: number, distanceMm: number = SIGHT.distanceMm): LetterLine[] {
  return Array.from({ length: SIGHT.lines }, (_, i) => {
    const logmar = round(SIGHT.top - i * SIGHT.step, 1);
    const stroke_mm = distanceMm * Math.tan(10 ** logmar * ARCMIN);
    const stroke_device = stroke_mm * pxPerMm * dpr;
    return { line: i + 1, logmar, stroke_mm, height_mm: 5 * stroke_mm, stroke_css: stroke_mm * pxPerMm, stroke_device, drawable: stroke_device >= SIGHT.leastStrokePx };
  });
}
/** The lines this screen draws truly: from the top, down to the last whose bar is at least 2 device pixels. */
export function drawableLines(pxPerMm: number, dpr: number): LetterLine[] {
  const all = letterLines(pxPerMm, dpr), first = all.findIndex(l => !l.drawable);
  return first < 0 ? all : all.slice(0, first);
}
/** The E's six edges (top of the first bar to the bottom of the last) in device pixels, snapped to whole pixels. */
export const letterEdges = (strokeDevice: number) => Array.from({ length: 6 }, (_, k) => Math.round(k * strokeDevice));

type Line = SightInput["right"]["lines"][number];
/**
 * One eye's score, or null when the test did not finish: the lines must be this screen's lines from the top, five
 * letters each, and end at the first line not passed or at the smallest line drawn. Lines sent after the first one not
 * passed are not counted.
 */
export function scoreEye(lines: readonly Line[], drawn: readonly LetterLine[]): SightEye | null {
  let letters = 0, passed = 0, ended = false;
  for (let i = 0; i < lines.length && !ended; i++) {
    const want = drawn[i], line = lines[i];
    if (!want || Math.abs(line.logmar - want.logmar) > 1e-6 || line.shown.length !== SIGHT.letters) return null;
    const right = line.shown.filter((d, j) => d === line.answered[j]).length;
    letters += right;
    if (right >= SIGHT.pass) passed++; else ended = true;
  }
  if (!ended && passed < drawn.length) return null;
  return { score: round(SIGHT.top + SIGHT.step - SIGHT.letter * letters, 2), passed, of: drawn.length, letters };
}

export function workOutSight(input: SightInput): { quality: Quality; values: SightValues } {
  const drawn = drawableLines(input.px_per_mm, input.dpr);
  const right = drawn.length ? scoreEye(input.right.lines, drawn) : null, left = drawn.length ? scoreEye(input.left.lines, drawn) : null;
  if (!right || !left) return { quality: "poor", values: { why: drawn.length ? "unfinished" : "screen" } };
  return {
    quality: "good",
    values: {
      right, left, smallest: drawn[drawn.length - 1].logmar,
      distance_checked: input.distance.checked, ...(input.distance.checked && input.distance.mm ? { distance_mm: Math.round(input.distance.mm) } : {}),
      ...(input.grid ? { grid_right: input.grid.right, grid_left: input.grid.left } : {}),
    },
  };
}

/** Whole lines between two scores, rounded (positive: the first is worse, larger letters). */
export const linesApart = (a: number, b: number) => { const d = (a - b) * 10; return Math.sign(d) * Math.round(Math.abs(d) - 1e-9); };
const middle = (v: number[]) => { const s = [...v].sort((a, b) => a - b), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

/** His usual from his good tests before this one (newest first): the median of the last six, each eye, and the gap between them. */
export function sightUsual(earlier: readonly BodyCheck[]): SightUsual {
  const good = earlier.filter(c => c.kind === "sight" && c.quality === "good").sort((a, b) => b.taken_at.localeCompare(a.taken_at)).slice(0, SIGHT.usualTests);
  if (!good.length) return { tests: 0 };
  const v = good.map(c => c.values as SightValues);
  return {
    tests: good.length,
    right: round(middle(v.map(x => x.right!.score)), 2), left: round(middle(v.map(x => x.left!.score)), 2),
    gap: round(middle(v.map(x => Math.abs(x.right!.score - x.left!.score))), 2),
  };
}

/** What the app says about a test taken at `at` (an ISO time), against his tests before it. */
export function sightWords(quality: Quality, v: SightValues, at: string, earlier: readonly BodyCheck[]): string {
  if (quality === "poor") return say.POOR_SIGHT;
  const r = v.right!, l = v.left!;
  const parts = [say.eyeResult("Right", r.passed, r.of, r.score), say.eyeResult("Left", l.passed, l.of, l.score)];
  if (r.of < SIGHT.lines && (r.passed === r.of || l.passed === l.of)) parts.push(say.SMALLEST_LINE);
  const before = earlier.filter(c => c.kind === "sight" && c.quality === "good" && c.taken_at < at).sort((a, b) => b.taken_at.localeCompare(a.taken_at));
  if (!before.length) parts.push(say.SIGHT_FIRST);
  else {
    const last = before[0], lv = last.values as SightValues;
    const days = (Date.parse(at) - Date.parse(last.taken_at)) / 86_400_000;
    parts.push(say.sightAgainst(linesApart(r.score, lv.right!.score), linesApart(l.score, lv.left!.score), days >= 21 && days <= 45 ? "last month" : "your last test"));
    const usual = sightUsual(before);
    const worse = linesApart(r.score, usual.right!) >= SIGHT.changeLines || linesApart(l.score, usual.left!) >= SIGHT.changeLines;
    const apart = Math.abs(linesApart(r.score, l.score)) >= SIGHT.changeLines && Math.abs(linesApart(usual.gap!, 0)) < SIGHT.changeLines;
    if (worse || apart) parts.push(say.SIGHT_CHANGE);
  }
  if (!v.distance_checked) parts.push(say.DISTANCE_NOT_CHECKED);
  if (v.grid_right || v.grid_left) parts.push(v.grid_right === "yes" || v.grid_left === "yes" ? say.GRID_YES : say.GRID_NO);
  return parts.join(" ");
}

/** The vision test's figures for a bot: numbers only, none from a test that did not finish. */
export function sightFigures(v: SightValues) {
  const eye = (e: SightEye) => ({ score_logmar: e.score, lines_passed: e.passed, lines_drawn: e.of });
  return {
    right_eye: eye(v.right!), left_eye: eye(v.left!), smallest_line_drawn: v.smallest, distance_checked: v.distance_checked,
    ...(v.distance_mm ? { distance_mm: v.distance_mm } : {}), ...(v.grid_right ? { grid_wavy_right: v.grid_right, grid_wavy_left: v.grid_left } : {}),
  };
}

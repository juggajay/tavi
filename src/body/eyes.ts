// The eye check's working-out: blinks and the whites of the eyes from 25 seconds in front of the phone's front camera.
// The phone runs Google's MediaPipe Face Landmarker on each frame and sends only numbers (EYES_INPUT in shape.ts):
// each eye's opening ratio and blink score, the head's turn and tilt, the face's size and brightness; and once, the
// median colour of the whites and of a skin patch from a few open-eye frames. Everything below is worked out here, in
// code, and the same numbers always give the same answer. It is compared only with his own earlier checks.
//
// 1. A frame is used when a face was found and the head was turned and tilted no more than 20 degrees (looking at the
//    dot); runs of used frames are broken by any frame that is not used and by a gap over 250 ms. A look-away, a lost
//    face or a pause is never read as a blink.
// 2. The opening ratio of both eyes is averaged and smoothed lightly (a Gaussian over time, sigma 25 ms: about one
//    frame either side at 30 a second, next to nothing at 15). His open level is its 90th percentile over the check.
// 3. A blink: the ratio below 55% of the open level, its start and end read between frames where it crosses that line;
//    dips closer than 80 ms are one blink, and one cut off by the start or end of a run is not counted. (55% was tuned
//    on made-up recordings at 30 and 15 frames a second with noise: every blink found, none made up, lengths within a
//    frame; the notes give the numbers.)
// 4. The same is done with the tracker's own blink score (above 0.5). When the two counts disagree badly (by more than
//    3 and more than 30%), the blink score is used: it is read from the whole eye's look, so it is less thrown than six
//    lid points by a small face at arm's length, glasses or squinting; otherwise the lids are used, as their ratio
//    times a blink more finely.
// 5. Eyes mostly shut (the PERCLOS idea): the share of the used time with the ratio at or under 35% of the open level,
//    which is about 80% shut, since a shut eye's lid points still leave about a fifth of the open ratio.
// 6. Under 20 frames a second the blink lengths are left out (a frame is then more than 50 ms).
// 7. The whites: the redness index is the whites' a* (green to red, CIELAB) less the skin's, averaged over both eyes,
//    and the yellowness index the same with b* (blue to yellow). Left out when either eye or the skin gave fewer than
//    100 pixels, when the skin's L* is under 30 or a white's under 40 (too dim), or when the whole picture's mean colour
//    is further than 25 from grey (a*, b*): the light itself was coloured. They are only compared with his own checks.
import { addDays } from "../time.js";
import { median } from "./signal.js";
import type { BodyCheck, EyesInput, EyesNormal, EyesValues, FigureNormal, Quality } from "./shape.js";
import { NEEDED_DAYS, NORMAL_DAYS } from "./baseline.js";
import * as say from "./words.js";

export const EYES = {
  /** Degrees of turn or tilt beyond which he is not looking at the dot. */
  turn: 20,
  closed: 0.55, shut: 0.35, openCentile: 0.9, mergeMs: 80, gapMs: 250, smoothMs: 25,
  /** Frames a second below which blink lengths are left out, and below which the check does not count. */
  lengthFps: 20, leastFps: 10,
  leastSeconds: 15, leastFrames: 30, leastFound: 0.6, leastFacing: 0.6, dark: 50,
  shapeClosed: 0.5, shapeSeen: 0.3, disagree: { least: 3, share: 0.3 },
  whites: { leastPixels: 100, dimSkin: 30, dimWhites: 40, colour: 25 },
} as const;

type Frame = { t: number; ear: number; shape: number | null };
export type Blink = { start: number; end: number; ms: number };
/** What the working-out found on the way, for the notes and the tests; never shown to him. */
export type EyesDetail = { lids: Blink[]; shape: Blink[] | null; open: number; runs: number; used: number; seconds: number };
export type EyesResult = { quality: Quality; values: EyesValues; detail?: EyesDetail };

const round = (n: number, places = 0) => Math.round(n * 10 ** places) / 10 ** places;
function centile(values: readonly number[], p: number) {
  const s = [...values].sort((a, b) => a - b), at = p * (s.length - 1), lo = Math.floor(at);
  return lo + 1 < s.length ? s[lo] + (at - lo) * (s[lo + 1] - s[lo]) : s[lo];
}
/** A Gaussian over time (sigma ms), within one run. */
function smooth(times: readonly number[], x: readonly number[], sigma: number) {
  return x.map((_, i) => {
    let sum = 0, weight = 0;
    for (let j = i; j >= 0 && times[i] - times[j] <= 3 * sigma; j--) { const w = Math.exp(-0.5 * ((times[i] - times[j]) / sigma) ** 2); sum += w * x[j]; weight += w; }
    for (let j = i + 1; j < x.length && times[j] - times[i] <= 3 * sigma; j++) { const w = Math.exp(-0.5 * ((times[j] - times[i]) / sigma) ** 2); sum += w * x[j]; weight += w; }
    return sum / weight;
  });
}

/**
 * Closures in one run: where x rises above `level`, from the crossing on the way up to the crossing on the way down,
 * each read along a straight line between the two frames either side. One that began before the run or had not ended
 * by its end is left out; two closer than mergeMs are one.
 */
export function closures(times: readonly number[], x: readonly number[], level: number, mergeMs: number = EYES.mergeMs): Blink[] {
  const cross = (i: number) => times[i - 1] + (level - x[i - 1]) / (x[i] - x[i - 1]) * (times[i] - times[i - 1]);
  const found: { start: number; end: number }[] = [];
  let start: number | null = x[0] > level ? NaN : null;
  for (let i = 1; i < x.length; i++) {
    if (x[i] > level && x[i - 1] <= level) start = cross(i);
    else if (x[i] <= level && x[i - 1] > level && start !== null) {
      if (!Number.isNaN(start)) found.push({ start, end: cross(i) });
      start = null;
    }
  }
  const merged: { start: number; end: number }[] = [];
  for (const c of found) {
    const last = merged[merged.length - 1];
    if (last && c.start - last.end < mergeMs) last.end = c.end; else merged.push({ ...c });
  }
  return merged.map(c => ({ ...c, ms: c.end - c.start }));
}

/** Runs of used frames, in order: consecutive in the recording and no further apart than gapMs. */
function runsOf(input: EyesInput["frames"]): Frame[][] {
  const runs: Frame[][] = [];
  let run: Frame[] = [];
  const end = () => { if (run.length >= 2) runs.push(run); run = []; };
  for (let i = 0; i < input.t.length; i++) {
    const used = input.face[i] === 1 && Math.abs(input.yaw[i]) <= EYES.turn && Math.abs(input.pitch[i]) <= EYES.turn && input.ear_r[i] > 0 && input.ear_l[i] > 0;
    if (!used) { end(); continue; }
    if (run.length && (input.t[i] - run[run.length - 1].t > EYES.gapMs)) end();
    if (run.length && input.t[i] === run[run.length - 1].t) continue;
    const shape = input.blink_r && input.blink_l ? (input.blink_r[i] + input.blink_l[i]) / 2 : null;
    run.push({ t: input.t[i], ear: (input.ear_r[i] + input.ear_l[i]) / 2, shape });
  }
  end();
  return runs;
}

/** The whites' figures, or why they were left out. */
function whites(w: EyesInput["whites"]): Pick<EyesValues, "redness" | "yellowness" | "redness_right" | "redness_left" | "yellowness_right" | "yellowness_left" | "whites_why"> {
  const k = EYES.whites;
  if (!w || w.frames === 0) return { whites_why: "none" };
  if (w.right.n < k.leastPixels || w.left.n < k.leastPixels || w.skin.n < k.leastPixels) return { whites_why: "few" };
  if (w.skin.L < k.dimSkin || Math.min(w.right.L, w.left.L) < k.dimWhites) return { whites_why: "dim" };
  if (Math.hypot(w.grey.a, w.grey.b) > k.colour) return { whites_why: "coloured" };
  const rr = w.right.a - w.skin.a, rl = w.left.a - w.skin.a, yr = w.right.b - w.skin.b, yl = w.left.b - w.skin.b;
  return {
    redness: round((rr + rl) / 2, 1), yellowness: round((yr + yl) / 2, 1),
    redness_right: round(rr, 1), redness_left: round(rl, 1), yellowness_right: round(yr, 1), yellowness_left: round(yl, 1),
  };
}

/** closed: the share of the open level a blink goes below; only the tests and the notes change it, to compare. */
export function workOutEyes(input: EyesInput, tune: { closed?: number } = {}): EyesResult {
  const closedShare = tune.closed ?? EYES.closed;
  const f = input.frames, all = f.t.length;
  const poor = (why: string): EyesResult => ({ quality: "poor", values: { why } });
  if (all < EYES.leastFrames) return poor("few_frames");
  const found = f.face.reduce<number>((n, v) => n + v, 0);
  const light = median(f.light.filter((_, i) => f.face[i] === 1));
  if (found && light < EYES.dark) return poor("too_dark");
  if (found / all < EYES.leastFound) return poor("face_lost");
  const facing = f.face.filter((v, i) => v === 1 && Math.abs(f.yaw[i]) <= EYES.turn && Math.abs(f.pitch[i]) <= EYES.turn).length;
  if (facing / found < EYES.leastFacing) return poor("looking_away");
  const runs = runsOf(f);
  const seconds = runs.reduce((s, r) => s + r[r.length - 1].t - r[0].t, 0) / 1000;
  if (seconds < EYES.leastSeconds) return poor(all - found > found - facing ? "face_lost" : "looking_away");
  const used = runs.reduce((n, r) => n + r.length, 0);
  const fps = runs.reduce((n, r) => n + r.length - 1, 0) / seconds;
  if (fps < EYES.leastFps) return poor("few_frames");

  // The lids: the smoothed ratio, his open level, and closures below 55% of it (as rises in its negative).
  const times = runs.map(r => r.map(v => v.t));
  const ears = runs.map((r, i) => smooth(times[i], r.map(v => v.ear), EYES.smoothMs));
  const open = centile(ears.flat(), EYES.openCentile);
  const lids = runs.flatMap((_, i) => closures(times[i], ears[i].map(v => -v), -closedShare * open));
  // The tracker's blink score, where it gave one that moves.
  const shapes = runs.every(r => r.every(v => v.shape !== null)) ? runs.map((r, i) => smooth(times[i], r.map(v => v.shape!), EYES.smoothMs)) : null;
  const seen = shapes ? centile(shapes.flat(), 0.99) >= EYES.shapeSeen : false;
  const shape = shapes && seen ? runs.flatMap((_, i) => closures(times[i], shapes[i], EYES.shapeClosed)) : null;
  const apart = shape ? Math.abs(lids.length - shape.length) : 0;
  const disagree = !!shape && apart > EYES.disagree.least && apart > EYES.disagree.share * Math.max(lids.length, shape.length);
  const blinks = disagree ? shape! : lids;

  // Eyes mostly shut: each frame stands for half the time to the frame before and half to the frame after.
  let shutTime = 0, allTime = 0;
  ears.forEach((e, k) => e.forEach((v, i) => {
    const t = times[k], w = ((t[i + 1] ?? t[i]) - (t[i - 1] ?? t[i])) / 2;
    allTime += w; if (v <= EYES.shut * open) shutTime += w;
  }));
  const lengths = blinks.map(b => b.ms);
  const timed = fps >= EYES.lengthFps && lengths.length > 0;
  const values: EyesValues = {
    blinks_per_min: round(blinks.length / seconds * 60, 1), blinks: blinks.length,
    ...(timed ? { median_ms: Math.round(median(lengths)), longest_ms: Math.round(Math.max(...lengths)) } : {}),
    shut_share: round(allTime ? shutTime / allTime * 100 : 0, 1),
    seconds: round(seconds, 1), frames: used, fps: round(fps, 1), open_ratio: round(open, 3),
    blink_source: disagree ? "shape" : "lids", lid_blinks: lids.length, ...(shape ? { shape_blinks: shape.length } : {}),
    ...whites(input.whites),
    pauses: input.pauses,
  };
  return { quality: "good", values, detail: { lids, shape, open, runs: runs.length, used, seconds } };
}

/* ---------- his normal ---------- */

export type EyesFigure = "blinks" | "median_ms" | "shut_share" | "redness" | "yellowness";
const FIELD: Record<EyesFigure, keyof EyesValues> = { blinks: "blinks_per_min", median_ms: "median_ms", shut_share: "shut_share", redness: "redness", yellowness: "yellowness" };
/** The smallest day-to-day spread used for each figure, so a run of nearly equal first checks cannot make a small change look large. */
export const EYES_LEAST_SPREAD: Record<EyesFigure, number> = { blinks: 1.5, median_ms: 15, shut_share: 0.5, redness: 1, yellowness: 1 };
export type EyesDay = { day: string } & Partial<Record<EyesFigure, number>>;

/** One value a local day for each figure: the median of that day's good eye checks that have it. */
export function eyesDays(checks: readonly BodyCheck[]): EyesDay[] {
  const byDay = new Map<string, EyesValues[]>();
  for (const c of checks) if (c.kind === "eyes" && c.quality === "good") byDay.set(c.local_day, [...(byDay.get(c.local_day) ?? []), c.values as EyesValues]);
  return [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, list]) => {
    const out: EyesDay = { day };
    for (const key of Object.keys(FIELD) as EyesFigure[]) {
      const values = list.map(v => v[FIELD[key]]).filter((v): v is number => typeof v === "number");
      if (values.length) out[key] = median(values);
    }
    return out;
  });
}
const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / v.length;
/** His normal for one figure on `day`: the 28 local days ending that day, ready with the figure on at least 7. */
export function figureNormal(days: readonly EyesDay[], day: string, key: EyesFigure): FigureNormal {
  const inside = days.filter(d => d.day <= day && d.day > addDays(day, -NORMAL_DAYS) && d[key] !== undefined).map(d => d[key]!);
  const normal: FigureNormal = { ready: inside.length >= NEEDED_DAYS, days: inside.length, needed: NEEDED_DAYS };
  if (!normal.ready) return normal;
  const m = mean(inside), sd = Math.sqrt(inside.reduce((s, x) => s + (x - m) ** 2, 0) / (inside.length - 1));
  return { ...normal, mean: round(m, 2), sd: round(Math.max(EYES_LEAST_SPREAD[key], sd), 2) };
}
export function eyesNormal(days: readonly EyesDay[], day: string): EyesNormal {
  const blinks = figureNormal(days, day, "blinks");
  return { ready: blinks.ready, days: blinks.days, needed: blinks.needed, blinks, median_ms: figureNormal(days, day, "median_ms"), shut_share: figureNormal(days, day, "shut_share"), redness: figureNormal(days, day, "redness"), yellowness: figureNormal(days, day, "yellowness") };
}
/** How many of his day-to-day spreads a value is from his normal; null while that normal is building. */
export const spreadsFrom = (value: number | undefined, n: FigureNormal) => value === undefined || !n.ready ? null : (value - n.mean!) / n.sd!;
/** Well above his normal: two spreads or more, and by at least `least` itself. */
export const wellAbove = (value: number | undefined, n: FigureNormal, least: number) => {
  const s = spreadsFrom(value, n);
  return s !== null && s >= 2 && value! - n.mean! >= least;
};
/** The least change, in the figure's own units, that is ever called longer, more shut, redder or more yellow. */
export const EYES_LEAST_CHANGE = { median_ms: 30, shut_share: 1, redness: 1.5, yellowness: 1.5 } as const;

/**
 * What the app says about a good eye check taken on `day`, against his normal as it stood before it (the checks before
 * this one, the 28 days ending today, ready with 7 days), so one unusual check is set against his normal and not
 * against itself. Until then it counts the days, with this one. The yellow line needs this check and the good eye
 * check before it (that read the whites) both well above his usual, each against his normal as it stood before it.
 */
export function eyesWords(v: EyesValues, day: string, at: string, earlier: readonly BodyCheck[]): string {
  const before = earlier.filter(c => c.kind === "eyes" && c.taken_at < at);
  const n = eyesNormal(eyesDays(before), day);
  const counted = eyesNormal(eyesDays([...before, { id: "", kind: "eyes", taken_at: at, local_day: day, quality: "good", values: v, words: "" }]), day);
  const longer = wellAbove(v.median_ms, n.median_ms, EYES_LEAST_CHANGE.median_ms) ? { ms: v.median_ms!, usual: Math.round(n.median_ms.mean!) } : undefined;
  const shut = wellAbove(v.shut_share, n.shut_share, EYES_LEAST_CHANGE.shut_share) ? { share: v.shut_share!, usual: round(n.shut_share.mean!, 1) } : undefined;
  const yellowNow = wellAbove(v.yellowness, n.yellowness, EYES_LEAST_CHANGE.yellowness);
  let yellowTwice = false;
  if (yellowNow) {
    const prior = before.filter(c => c.quality === "good" && (c.values as EyesValues).yellowness !== undefined).sort((a, b) => b.taken_at.localeCompare(a.taken_at))[0];
    if (prior) {
      const then = eyesNormal(eyesDays(before.filter(c => c.taken_at < prior.taken_at)), prior.local_day);
      yellowTwice = wellAbove((prior.values as EyesValues).yellowness, then.yellowness, EYES_LEAST_CHANGE.yellowness);
    }
  }
  const whitesSay = v.whites_why ?? (!n.redness.ready ? "building" : wellAbove(v.redness, n.redness, EYES_LEAST_CHANGE.redness) ? "redder" : "usual");
  return say.eyesSentence({
    blinks: Math.round(v.blinks_per_min!), spreads: spreadsFrom(v.blinks_per_min, n.blinks), days: counted.days, needed: n.needed,
    medianMs: v.median_ms, longer, shut,
    slow: v.fps !== undefined && v.fps < EYES.lengthFps, whites: whitesSay, yellowTwice,
  });
}

/** The eye check's figures for a bot: numbers only, none from a check that could not be read. */
export function eyesFigures(v: EyesValues) {
  const pick = { blinks_per_min: v.blinks_per_min, median_blink_ms: v.median_ms, longest_closure_ms: v.longest_ms, eyes_mostly_shut_percent: v.shut_share,
    redness_index: v.redness, yellowness_index: v.yellowness, frames_a_second: v.fps, whites_not_read: v.whites_why };
  return Object.fromEntries(Object.entries(pick).filter(([, x]) => x !== undefined));
}
/** Where his eye check normal stands, for a bot. */
export function eyesNormalForBot(n: EyesNormal) {
  const usual = (key: EyesFigure, name: string) => n[key].ready ? { [`usual_${name}`]: n[key].mean, [`${name}_spread`]: n[key].sd } : {};
  return {
    words: say.eyesNormalLine({ ready: n.ready, days: n.days, needed: n.needed, blinks: n.blinks.mean, median_ms: n.median_ms.ready ? n.median_ms.mean : undefined }),
    ready: n.ready, days_with_readings: n.days, days_needed: n.needed,
    ...usual("blinks", "blinks_per_min"), ...usual("median_ms", "median_blink_ms"), ...usual("shut_share", "eyes_mostly_shut_percent"),
    ...usual("redness", "redness_index"), ...usual("yellowness", "yellowness_index"),
  };
}

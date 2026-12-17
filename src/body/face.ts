// The face check's working-out: 30 seconds of a still, relaxed face in front of the phone's front camera, the same way
// each time. The phone runs Google's MediaPipe Face Landmarker on each frame and sends only numbers (FACE_INPUT in
// face-shape.ts): the head's pose, a few landmark distances in the face's own frame, a few of the tracker's expression
// scores, the skin patches' mean colour, the light check's readings and, once, the aligned diary photo (kept on the PC
// by face-service.ts, never read here). Everything below is worked out here, in code, and the same numbers always give
// the same answer. Each measured figure is compared only with his own earlier checks; what Claude sees in the photo
// (face-look.ts) is graded on a fixed scale and said first (faceResult).
//
// 1. A frame is used when a face was found and the head was turned and tilted no more than 15 degrees and rolled no
//    more than 12. The check does not count when the camera ran under 10 frames a second, when one frame gap in four
//    is more than 2.5 times the usual gap (unsteady), when it was dark (the skin patches' median brightness under 50),
//    when the face was out of view for over 40% of it, when the eyes were less than 7% of the picture's width apart
//    (too far) or more than 30% (too close), or when the head was turned for over 40% of the frames it was seen.
// 2. The mouth is moving at a frame when the tracker's jaw-open score spans more than 0.12 within half a second either
//    side; smiling when the two mouth-smile scores average over 0.35. Over 30% of the used frames moving or smiling and
//    the check does not count (talking or smiling); otherwise those frames are left out. What is left are the still,
//    relaxed frames; under 8 seconds of them and it does not count.
// 3. Resting expression, over the still, relaxed frames: the median of each score, times 100. Brow tension is the
//    median of the mean of brow-down (both sides) and inner-brow-raise; jaw and mouth tension the median of the mean
//    of mouth-press and mouth-frown (both sides). Eye openness at rest is the median opening of both eyes (the gap
//    between three pairs of lid points, in 3D, over the eye distance), as a percentage, from frames with no blink (the
//    blink scores average under 0.4). A brief smile or a few words are left out by step 2, so the medians stay put.
// 4. Left-right differences, over the still, relaxed, unblinking frames with the head within 8 degrees of straight in
//    turn, tilt and roll: left minus right for eye opening, brow height and mouth corner height, each in the face's own
//    frame (its x axis from eye centre to eye centre, its y axis from chin to forehead made square to it, the eye
//    distance as 1), so a small turn of the head and the face's size in the picture drop out; the median, as a
//    percentage of the eye distance. Under 3 seconds of such frames and they are left out. Only their change against
//    his own normal is ever said; a difference is never called a sign of anything.
// 5. Colour, low confidence: the median CIELAB of the forehead and each cheek patch (squares placed by the landmarks,
//    from about five frames spread through the recording; no other model). Redness is their mean a*; evenness the
//    mean colour difference (CIE76) between the three, lower being more even. Left out when the light check failed
//    (the face's brightness under 70, one side over 25% darker, the background over 1.6 times the face's brightness, or
//    the picture's mean colour further than 25 from grey), when a patch gave under 100 pixels or a patch's L* is
//    under 30. The light's readings are kept beside them.
// 6. The face pulse, experimental: the plane-orthogonal-to-skin method (POS; Wang, den Brinker, Stuijk and de Haan,
//    "Algorithmic principles of remote PPG", IEEE Trans. Biomed. Eng. 64(7), 2017), written here from the paper, on
//    the skin patches' mean red, green and blue over the longest unbroken stretch of the recording, put on an even 30
//    a second. A pulse is given only when the stretch is at least 15 seconds at 12 frames a second or more with
//    steady timing (no more than 10% of gaps over 1.5 times the usual and none over 250 ms), the head was still (the
//    point between the eyes moved under 0.15 eye distances, root mean square, and turn, tilt and roll each varied
//    under 4 degrees), and the spectrum's peak between 42 and 180 a minute clearly stands out: a signal-to-noise
//    ratio (as in de Haan and Jeanne, "Robust pulse rate from chrominance-based rPPG", IEEE Trans. Biomed. Eng. 60(10),
//    2013: the power within 0.1 Hz of the peak and 0.2 Hz of its double, against the rest from 0.7 to 4 Hz) of at
//    least 0 dB, and no other peak (away from those) over 0.4 of its height. Otherwise no number at all. The two
//    limits were set on made-up recordings (docs/v3/NOTES.md): no recording of noise alone passed them.
import { addDays } from "../time.js";
import { butterBandpass, detrend, filtfilt, median, powerSpectrum, resample } from "./signal.js";
import { NEEDED_DAYS, NORMAL_DAYS } from "./baseline.js";
import { spreadsFrom } from "./eyes.js";
import { FACE_LIGHT, faceNormalLine, faceSentence, type Compare } from "./face-words.js";
import { alsoLine, lookForBot, lookSentence, RANK, type FaceLook } from "./face-look-words.js";
import { FACE_FIGURES, type ColourWhy, type FaceFigure, type FaceInput, type FaceNormal, type FacePulseWhy, type FaceValues } from "./face-shape.js";
import type { BodyCheck, FigureNormal, Quality } from "./shape.js";

export const FACE = {
  leastFrames: 60, leastFound: 0.6, leastFacing: 0.6, dark: 50, leastFps: 10, gapMs: 250,
  /** The eyes' distance apart as a share of the picture's width: under this too far, over that too close. */
  small: 0.07, close: 0.3,
  /** Degrees: used frames, and the level frames the left-right differences come from. */
  turn: { yaw: 15, pitch: 15, roll: 12 }, level: { yaw: 8, pitch: 8, roll: 8 },
  unsteady: { over: 2.5, share: 0.25 },
  talk: { ms: 500, range: 0.12, share: 0.3 }, smile: { score: 0.35, share: 0.3 }, blink: 0.4,
  leastRestSeconds: 8, leastLevelSeconds: 3,
  colour: { leastPixels: 100, dim: 30 },
  pulse: {
    low: 0.7, high: 3.0, top: 4.0, gridHz: 30, windowS: 1.6, stepHz: 1 / 240, nearHz: 0.1, harmonicHz: 0.2,
    leastSeconds: 15, leastFps: 12, breakMs: 1000, steady: { over: 1.5, share: 0.1 }, maxGapMs: 250,
    moved: 0.15, swayDeg: 4, snr: 0, second: 0.4,
  },
} as const;

export type FaceDetail = { rest: number; level: number; pulse?: { bpm?: number; snr?: number; second?: number; moved?: number; sway?: number; off?: number; fps?: number; seconds?: number } };
export type FaceResult = { quality: Quality; values: FaceValues; detail?: FaceDetail };

const round = (n: number, places = 0) => Math.round(n * 10 ** places) / 10 ** places;
const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const sd = (v: readonly number[]) => { const m = mean(v); return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, v.length - 1)); };

/* ---------- the pulse ---------- */

/**
 * POS (Wang et al. 2017, algorithm 1): in each window of l samples, each colour over its own mean; projected on the
 * plane orthogonal to skin tone, S1 = G - B and S2 = G + B - 2R; h = S1 + (sd(S1) / sd(S2)) S2; and h less its mean
 * added into the output (overlap-add).
 */
export function pos(red: readonly number[], green: readonly number[], blue: readonly number[], l: number): number[] {
  const n = red.length, out = new Array<number>(n).fill(0);
  for (let m = 0; m + l <= n; m++) {
    let mr = 0, mg = 0, mb = 0;
    for (let k = m; k < m + l; k++) { mr += red[k]; mg += green[k]; mb += blue[k]; }
    mr /= l; mg /= l; mb /= l;
    if (!(mr > 0 && mg > 0 && mb > 0)) continue;
    const s1 = new Array<number>(l), s2 = new Array<number>(l);
    for (let k = 0; k < l; k++) {
      const r = red[m + k] / mr, g = green[m + k] / mg, b = blue[m + k] / mb;
      s1[k] = g - b; s2[k] = g + b - 2 * r;
    }
    const d2 = sd(s2), alpha = d2 > 0 ? sd(s1) / d2 : 0;
    const h = s1.map((v, k) => v + alpha * s2[k]), hm = mean(h);
    for (let k = 0; k < l; k++) out[m + k] += h[k] - hm;
  }
  return out;
}

/** The pulse from the skin patches' colours, or why there is none. */
export function facePulse(f: FaceInput["frames"]): { pulse?: number; pulse_snr?: number; pulse_why?: FacePulseWhy; detail: NonNullable<FaceDetail["pulse"]> } {
  const P = FACE.pulse;
  // The longest stretch of frames with a face and no break of a second or more.
  const found = f.t.map((_, i) => i).filter(i => f.face[i] === 1);
  let best: number[] = [], run: number[] = [];
  for (const i of found) {
    if (run.length && f.t[i] - f.t[run[run.length - 1]] >= P.breakMs) run = [];
    if (run.length && f.t[i] === f.t[run[run.length - 1]]) continue;
    run.push(i);
    if (f.t[run[run.length - 1]] - f.t[run[0]] > (best.length ? f.t[best[best.length - 1]] - f.t[best[0]] : -1)) best = [...run];
  }
  const seconds = best.length > 1 ? (f.t[best[best.length - 1]] - f.t[best[0]]) / 1000 : 0;
  if (seconds < P.leastSeconds) return { pulse_why: "short", detail: { seconds: round(seconds, 1) } };
  const gaps = best.slice(1).map((i, k) => f.t[i] - f.t[best[k]]), usual = median(gaps);
  const fps = (best.length - 1) / seconds, off = gaps.filter(g => g > P.steady.over * usual).length / gaps.length;
  if (fps < P.leastFps || off > P.steady.share || Math.max(...gaps) > P.maxGapMs) return { pulse_why: "timing", detail: { fps: round(fps, 1), off: round(off, 3), seconds: round(seconds, 1) } };
  // Movement: the point between the eyes, in eye distances, and the spread of the head's pose.
  const size = median(best.map(i => f.size[i])), mx = median(best.map(i => f.x[i])), my = median(best.map(i => f.y[i]));
  const moved = Math.sqrt(mean(best.map(i => ((f.x[i] - mx) / size) ** 2 + ((f.y[i] - my) / size) ** 2)));
  const sway = Math.max(sd(best.map(i => f.yaw[i])), sd(best.map(i => f.pitch[i])), sd(best.map(i => f.roll[i])));
  if (moved > P.moved || sway > P.swayDeg) return { pulse_why: "movement", detail: { moved: round(moved, 3), sway: round(sway, 2), fps: round(fps, 1), seconds: round(seconds, 1) } };
  // POS on an even grid, then a band-pass and the spectrum.
  const times = best.map(i => f.t[i]), step = 1000 / P.gridHz, count = Math.floor((times[times.length - 1] - times[0]) / step) + 1;
  const on = (c: "r" | "g" | "b") => resample(times, best.map(i => f[c][i]), times[0], step, count);
  const h = pos(on("r"), on("g"), on("b"), Math.round(P.windowS * P.gridHz));
  const y = filtfilt(detrend(h), butterBandpass(P.low, P.top, P.gridHz), 3 * P.gridHz);
  const { freqs, power } = powerSpectrum(y, P.gridHz, P.low, P.top, P.stepHz);
  let k = 0;
  for (let i = 0; i < freqs.length && freqs[i] <= P.high + 1e-9; i++) if (power[i] > power[k]) k = i;
  // A finer peak from the three points round it (a parabola through their powers).
  let f0 = freqs[k];
  if (k > 0 && k + 1 < freqs.length) {
    const a = power[k - 1], b = power[k], c = power[k + 1], den = a - 2 * b + c;
    if (den < 0) f0 += 0.5 * (a - c) / den * P.stepHz;
  }
  let signal = 0, noise = 0, second = 0;
  freqs.forEach((q, i) => {
    const near = Math.abs(q - f0) <= P.nearHz || Math.abs(q - 2 * f0) <= P.harmonicHz;
    if (near) signal += power[i]; else noise += power[i];
    const apart = Math.abs(q - f0) > 2 * P.nearHz && Math.abs(q - 2 * f0) > P.harmonicHz && Math.abs(q - f0 / 2) > P.harmonicHz;
    if (apart && q <= P.high + 1e-9 && i > 0 && i + 1 < freqs.length && power[i] >= power[i - 1] && power[i] >= power[i + 1]) second = Math.max(second, power[i]);
  });
  const snr = 10 * Math.log10(signal / Math.max(noise, 1e-30)), ratio = power[k] > 0 ? second / power[k] : 1;
  const detail = { bpm: round(f0 * 60, 1), snr: round(snr, 2), second: round(ratio, 3), moved: round(moved, 3), sway: round(sway, 2), fps: round(fps, 1), seconds: round(seconds, 1), off: round(off, 3) };
  if (!(snr >= P.snr) || ratio > P.second) return { pulse_why: "weak", detail };
  return { pulse: Math.round(f0 * 60), pulse_snr: round(snr, 1), detail };
}

/* ---------- colour ---------- */

/** The colour figures, or why they were left out; the light's readings either way. */
function colourOf(input: FaceInput): Pick<FaceValues, "redness" | "evenness" | "colour_why" | "light"> {
  const l = input.light, cast = Math.hypot(l.grey.a, l.grey.b);
  const light = { luma: Math.round(l.luma), uneven: round(l.uneven, 2), backlight: round(l.backlight, 2), cast: round(cast, 1) };
  const c = input.colour;
  const why: ColourWhy | null = !c || c.frames === 0 ? "none"
    : l.luma < FACE_LIGHT.dim ? "dim" : l.backlight > FACE_LIGHT.backlight ? "backlight" : l.uneven > FACE_LIGHT.uneven ? "uneven" : cast > FACE_LIGHT.colour ? "coloured"
      : [c.forehead, c.cheek_r, c.cheek_l].some(p => p.n < FACE.colour.leastPixels) ? "few"
        : [c.forehead, c.cheek_r, c.cheek_l].some(p => p.L < FACE.colour.dim) ? "dim" : null;
  if (why || !c) return { colour_why: why ?? "none", light };
  const patches = [c.forehead, c.cheek_r, c.cheek_l];
  const de = (p: typeof c.forehead, q: typeof c.forehead) => Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b);
  return { redness: round(mean(patches.map(p => p.a)), 1), evenness: round((de(c.forehead, c.cheek_r) + de(c.forehead, c.cheek_l) + de(c.cheek_r, c.cheek_l)) / 3, 1), light };
}

/* ---------- the check ---------- */

export function workOutFace(input: FaceInput): FaceResult {
  const f = input.frames, s = input.scores, all = f.t.length;
  const poor = (why: string): FaceResult => ({ quality: "poor", values: { why } });
  if (all < FACE.leastFrames) return poor("few_frames");
  const found = f.t.map((_, i) => i).filter(i => f.face[i] === 1);
  if (found.length && median(found.map(i => f.light[i])) < FACE.dark) return poor("too_dark");
  if (found.length / all < FACE.leastFound) return poor("face_lost");
  const size = median(found.map(i => f.size[i]));
  if (size < FACE.small) return poor("too_small");
  if (size > FACE.close) return poor("too_close");
  const within = (i: number, lim: { yaw: number; pitch: number; roll: number }) => Math.abs(f.yaw[i]) <= lim.yaw && Math.abs(f.pitch[i]) <= lim.pitch && Math.abs(f.roll[i]) <= lim.roll;
  const facing = found.filter(i => within(i, FACE.turn));
  if (facing.length / found.length < FACE.leastFacing) return poor("turned");
  // The camera's timing, over runs of frames with a face and no gap over 250 ms.
  let seconds = 0, steps = 0;
  const gaps: number[] = [];
  for (let k = 1; k < found.length; k++) {
    const gap = f.t[found[k]] - f.t[found[k - 1]];
    if (found[k] !== found[k - 1] + 1 || gap > FACE.gapMs) continue;
    seconds += gap / 1000; steps++; gaps.push(gap);
  }
  const fps = seconds > 0 ? steps / seconds : 0;
  if (!(fps >= FACE.leastFps)) return poor("few_frames");
  const usualGap = median(gaps);
  if (gaps.filter(g => g > FACE.unsteady.over * usualGap).length / gaps.length > FACE.unsteady.share) return poor("unsteady");
  // A moving mouth (the jaw-open score's span within half a second either side) and a smile.
  const moving = new Set<number>();
  for (let k = 0, lo = 0, hi = 0; k < found.length; k++) {
    const t = f.t[found[k]];
    while (f.t[found[lo]] < t - FACE.talk.ms) lo++;
    while (hi + 1 < found.length && f.t[found[hi + 1]] <= t + FACE.talk.ms) hi++;
    let min = Infinity, max = -Infinity;
    for (let j = lo; j <= hi; j++) { const v = s.jaw_open[found[j]]; if (v < min) min = v; if (v > max) max = v; }
    if (max - min > FACE.talk.range) moving.add(found[k]);
  }
  const smiling = (i: number) => (s.smile_r[i] + s.smile_l[i]) / 2 > FACE.smile.score;
  if (facing.filter(i => moving.has(i)).length / facing.length > FACE.talk.share) return poor("talking");
  if (facing.filter(smiling).length / facing.length > FACE.smile.share) return poor("smiling");
  const rest = facing.filter(i => !moving.has(i) && !smiling(i));
  const restSeconds = rest.length / fps;
  if (restSeconds < FACE.leastRestSeconds) return poor("few_usable");

  // Resting expression.
  const both = (a: readonly number[], b: readonly number[]) => (i: number) => (a[i] + b[i]) / 2;
  const at = (fn: (i: number) => number, frames = rest) => round(median(frames.map(fn)) * 100, 1);
  const browDown = both(s.brow_down_r, s.brow_down_l), press = both(s.press_r, s.press_l), frown = both(s.frown_r, s.frown_l);
  const open = rest.filter(i => (s.blink_r[i] + s.blink_l[i]) / 2 < FACE.blink);
  const values: FaceValues = {
    brow: at(i => (browDown(i) + s.brow_inner_up[i]) / 2),
    mouth: at(i => (press(i) + frown(i)) / 2),
    ...(open.length ? { eyes_open: at(i => (f.open_r[i] + f.open_l[i]) / 2, open) } : {}),
    parts: {
      brow_down: at(browDown), brow_raise: at(i => Math.max(s.brow_inner_up[i], (s.brow_outer_up_r[i] + s.brow_outer_up_l[i]) / 2)),
      squint: at(both(s.squint_r, s.squint_l)), jaw_open: at(i => s.jaw_open[i]), press: at(press), frown: at(frown), lip_pull: at(both(s.smile_r, s.smile_l)),
    },
  };
  // Left-right differences, from the level frames.
  const level = open.filter(i => within(i, FACE.level)), levelSeconds = level.length / fps;
  if (levelSeconds >= FACE.leastLevelSeconds) {
    const diff = (l: readonly number[], r: readonly number[]) => round(median(level.map(i => l[i] - r[i])) * 100, 2);
    Object.assign(values, { eye_diff: diff(f.open_l, f.open_r), brow_diff: diff(f.brow_l, f.brow_r), mouth_diff: diff(f.mouth_l, f.mouth_r) });
  } else values.symmetry_why = "turned";
  Object.assign(values, colourOf(input));
  const pulse = facePulse(f);
  if (pulse.pulse !== undefined) Object.assign(values, { pulse: pulse.pulse, pulse_snr: pulse.pulse_snr }); else values.pulse_why = pulse.pulse_why;
  Object.assign(values, {
    seconds: round(seconds, 1), frames: found.length, fps: round(fps, 1), rest_seconds: round(restSeconds, 1), level_seconds: round(levelSeconds, 1),
    pauses: input.pauses, still: !!input.still,
  });
  return { quality: "good", values, detail: { rest: rest.length, level: level.length, pulse: pulse.detail } };
}

/* ---------- his normal ---------- */

const FIELD: Record<FaceFigure, keyof FaceValues> = { brow: "brow", mouth: "mouth", eyes_open: "eyes_open", eye_diff: "eye_diff", brow_diff: "brow_diff", mouth_diff: "mouth_diff", redness: "redness", evenness: "evenness", pulse: "pulse" };
/** The smallest day-to-day spread used for each figure, so a run of nearly equal first checks cannot make a small
 * change look large; and the least change, in the figure's own units, that is ever called higher or lower. */
export const FACE_LEAST_SPREAD: Record<FaceFigure, number> = { brow: 2, mouth: 2, eyes_open: 0.5, eye_diff: 0.5, brow_diff: 0.7, mouth_diff: 0.7, redness: 1, evenness: 1, pulse: 3 };
export const FACE_LEAST_CHANGE: Record<FaceFigure, number> = { brow: 5, mouth: 5, eyes_open: 1.5, eye_diff: 1.5, brow_diff: 2, mouth_diff: 2, redness: 2, evenness: 2, pulse: 8 };
export type FaceDay = { day: string } & Partial<Record<FaceFigure, number>>;

/** One value a local day for each figure: the median of that day's good face checks that have it. */
export function faceDays(checks: readonly BodyCheck[]): FaceDay[] {
  const byDay = new Map<string, FaceValues[]>();
  for (const c of checks) if (c.kind === "face" && c.quality === "good") byDay.set(c.local_day, [...(byDay.get(c.local_day) ?? []), c.values as FaceValues]);
  return [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, list]) => {
    const out: FaceDay = { day };
    for (const key of FACE_FIGURES) {
      const v = list.map(x => x[FIELD[key]]).filter((x): x is number => typeof x === "number");
      if (v.length) out[key] = median(v);
    }
    return out;
  });
}
/** His normal for one figure on `day` (baseline.ts's 28 days, ready with 7), as eyes.ts works it out. */
export function faceFigureNormal(days: readonly FaceDay[], day: string, key: FaceFigure): FigureNormal {
  const inside = days.filter(d => d.day <= day && d.day > addDays(day, -NORMAL_DAYS) && d[key] !== undefined).map(d => d[key]!);
  const normal: FigureNormal = { ready: inside.length >= NEEDED_DAYS, days: inside.length, needed: NEEDED_DAYS };
  if (!normal.ready) return normal;
  return { ...normal, mean: round(mean(inside), 2), sd: round(Math.max(FACE_LEAST_SPREAD[key], sd(inside)), 2) };
}
export function faceNormal(days: readonly FaceDay[], day: string): FaceNormal {
  const figures = Object.fromEntries(FACE_FIGURES.map(k => [k, faceFigureNormal(days, day, k)])) as Record<FaceFigure, FigureNormal>;
  return { ready: figures.brow.ready, days: figures.brow.days, needed: NEEDED_DAYS, figures };
}
/** A figure against his normal: higher or lower at two of his day-to-day spreads and the least change; null while building. */
export function compare(value: number | undefined, n: FigureNormal, key: FaceFigure): Compare {
  const s = spreadsFrom(value, n);
  if (s === null) return null;
  if (s >= 2 && value! - n.mean! >= FACE_LEAST_CHANGE[key]) return "higher";
  if (s <= -2 && n.mean! - value! >= FACE_LEAST_CHANGE[key]) return "lower";
  return "usual";
}

/** How far a left-right difference (a percentage of the eye distance) must move from the middle of his earlier level
 * checks to count as one side suddenly changing: twice the least change ever called higher or lower. */
export const SUDDEN = { eye_diff: 3, brow_diff: 4, mouth_diff: 4 } as const;
/**
 * One side of the face newly changed, so the check says CALL_000: Claude saw the sides clearly uneven (moderate or
 * strong, and not "not sure") AND the measured left-right differences moved against his own earlier checks. The
 * measured part only exists when the head was within 8 degrees of level for 3 seconds (step 4 above), so a turned
 * or tilted head, which can make one side look different in a photo, can never set it off; and it needs two earlier
 * checks with level frames to compare with.
 */
export function suddenSide(v: FaceValues, before: readonly BodyCheck[]): boolean {
  const u = v.look?.signs.uneven;
  if (!u || u.grade === null || RANK[u.grade] < 2 || u.sure === "not_sure") return false;
  if (v.symmetry_why || v.eye_diff === undefined || v.brow_diff === undefined || v.mouth_diff === undefined) return false;
  const level = before.filter(c => c.kind === "face" && c.quality === "good" && (c.values as FaceValues).eye_diff !== undefined).map(c => c.values as FaceValues);
  if (level.length < 2) return false;
  return (["eye_diff", "brow_diff", "mouth_diff"] as const).some(k => Math.abs(v[k]! - median(level.map(e => e[k]!))) >= SUDDEN[k]);
}

/**
 * What the app says about a good face check taken on `day`: first what the photo shows (graded on a fixed scale, so
 * from the very first check; with what changed since the last check's reading), then, smaller, the measured part
 * against his normal as it stood before it (as eyes.ts). words: the lead (the measured part alone for a check from
 * before photo reading, which has neither a look nor a reason); measured: the smaller part below it.
 */
export function faceResult(v: FaceValues, day: string, at: string, earlier: readonly BodyCheck[]): { words: string; measured?: string } {
  const before = earlier.filter(c => c.kind === "face" && c.taken_at < at);
  const measured = [faceMeasured(v, day, at, before), v.look ? alsoLine(v.look) : null].filter(Boolean).join(" ");
  if (!v.look && !v.look_why) return { words: measured };
  const looked = before.filter(c => c.quality === "good" && (c.values as FaceValues).look).sort((a, b) => b.taken_at.localeCompare(a.taken_at));
  const words = lookSentence({
    look: v.look ?? null, why: v.look_why, previous: (looked[0]?.values as FaceValues | undefined)?.look ?? null,
    firstChecks: new Set(looked.map(c => c.local_day)).size < NEEDED_DAYS, call000: suddenSide(v, before),
  });
  return { words, measured };
}
/** The lead words alone (service.ts's wordsFor). */
export const faceWords = (v: FaceValues, day: string, at: string, earlier: readonly BodyCheck[]) => faceResult(v, day, at, earlier).words;

/** The measured part: the resting expression, left-right differences, colour and the face pulse against his normal. */
export function faceMeasured(v: FaceValues, day: string, at: string, earlier: readonly BodyCheck[]): string {
  const before = earlier.filter(c => c.kind === "face" && c.taken_at < at);
  const n = faceNormal(faceDays(before), day);
  const counted = faceNormal(faceDays([...before, { id: "", kind: "face", taken_at: at, local_day: day, quality: "good", values: v, words: "" }]), day);
  const c = (key: FaceFigure) => compare(v[FIELD[key]] as number | undefined, n.figures[key], key);
  return faceSentence({
    saved: !!v.still, ready: n.ready, days: counted.days, needed: counted.needed,
    brow: c("brow"), mouth: c("mouth"), eyes: c("eyes_open"),
    symmetry: v.symmetry_why ? null : { eye: c("eye_diff"), brow: c("brow_diff"), mouth: c("mouth_diff") },
    colour: v.colour_why ? { why: v.colour_why } : { redness: c("redness"), evenness: c("evenness") },
    pulse: v.pulse === undefined ? null : { bpm: v.pulse, compare: c("pulse"), ...(v.finger_pulse !== undefined ? { finger: { bpm: v.finger_pulse, minutes: v.finger_minutes ?? 0 } } : {}) },
  });
}

/** The face check's figures for a bot: numbers and words only, none from a check that could not be read, never the photo. */
export function faceFigures(v: FaceValues) {
  const pick = {
    brow_tension: v.brow, jaw_and_mouth_tension: v.mouth, eye_openness_at_rest_percent: v.eyes_open,
    eye_opening_left_minus_right_percent: v.eye_diff, brow_height_left_minus_right_percent: v.brow_diff, mouth_corner_left_minus_right_percent: v.mouth_diff,
    left_right_not_read: v.symmetry_why === "turned" ? "head not level for long enough" : undefined,
    redness_index_low_confidence: v.redness, colour_evenness_low_confidence: v.evenness, colour_not_read: v.colour_why,
    face_pulse_experimental: v.pulse, face_pulse_not_read: v.pulse === undefined ? true : undefined,
    fingertip_pulse: v.finger_pulse, fingertip_minutes_apart: v.finger_minutes, face_minus_fingertip: v.pulse_diff,
    still_relaxed_seconds: v.rest_seconds, frames_a_second: v.fps,
    photo_reading: v.look_why === "waiting" ? "being read now" : v.look_why === "later" || v.look_why === "limit" ? "to be read later" : v.look_why === "off" ? "photo reading off" : v.look_why === "no_photo" ? "no photo taken" : undefined,
    measured_words: v.measured_words,
  };
  return { ...Object.fromEntries(Object.entries(pick).filter(([, x]) => x !== undefined)), ...(v.look ? lookForBot(v.look) : {}) };
}
export type { FaceLook };
const BOT_NAMES: Record<FaceFigure, string> = {
  brow: "brow_tension", mouth: "jaw_and_mouth_tension", eyes_open: "eye_openness_at_rest_percent", eye_diff: "eye_opening_left_minus_right_percent",
  brow_diff: "brow_height_left_minus_right_percent", mouth_diff: "mouth_corner_left_minus_right_percent", redness: "redness_index_low_confidence",
  evenness: "colour_evenness_low_confidence", pulse: "face_pulse_experimental",
};
/** Where his face check normal stands, for a bot. */
export function faceNormalForBot(n: FaceNormal) {
  const usual = Object.fromEntries(FACE_FIGURES.filter(k => n.figures[k].ready).flatMap(k => [[`usual_${BOT_NAMES[k]}`, n.figures[k].mean], [`${BOT_NAMES[k]}_spread`, n.figures[k].sd]]));
  return { words: faceNormalLine(n), ready: n.ready, days_with_readings: n.days, days_needed: n.needed, ...usual };
}

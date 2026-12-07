// The morning check's working-out: pulse and the recovery measure from a fingertip over the phone's back camera. The
// phone sends only the mean red, green and blue of a small patch of each frame with its time; everything below is
// worked out here, in code, and the same numbers always give the same answer.
//
// 1. Each run of samples (a segment: the phone starts a new one after the finger came off and went back) is checked
//    for gaps and the frame rate, then read onto an even 30 a second grid along straight lines between frames.
// 2. The channel: of those not clipped (by frame means, or by the phone's count of white pixels), the one with the
//    strongest single peak in the 0.7 to 3.5 Hz band against the rest of the band. With the torch on, red is often
//    clipped and green is then the one.
// 3. Less its straight-line trend, through a Butterworth band-pass 0.6 to 4.6 Hz run forward then backward (wider
//    than the rate band, so the upstroke keeps its shape), turned upside down (blood coming in darkens the picture, so
//    a beat is a dip), then a cubic spline to 240 a second so a beat's time is good to a few milliseconds.
// 4. One peak a beat: 300 ms apart at least, at least half the height of the biggest peak within 1.5 s of it. A
//    beat's time is the point halfway up its upstroke (the notes say why, against the peak and the steepest point).
// 5. Beat-to-beat intervals; one outside 300 to 2000 ms, more than 25% from the median of the five around it, or next
//    to a beat whose shape is unlike the others (a slip the intervals alone miss) is dropped, and differences are
//    only taken between two clean intervals side by side.
// 6. The pulse must agree within 10% with the strongest frequency in the band, from the power averaged over 10 s
//    pieces (or half of it, when half of it is nearly as strong, since a beat's shape puts some of its power at twice
//    the beat rate).
import { butterBandpass, detrend, filtfilt, median, powerSpectrum, resample, splineUpsample } from "./signal.js";
import type { PulseInput, PulseValues, Quality } from "./shape.js";

export const GRID_HZ = 30;
export const FINE_HZ = 240;
/** Where the pulse RATE is looked for in the spectrum. */
export const BAND = { low: 0.7, high: 3.5 } as const;
/** The filter's band: wider than the rate band, so the upstroke's shape (and so each beat's time) is kept. */
export const FILTER = { low: 0.6, high: 4.6 } as const;
/** The most of a patch's pixels that may be clipped (at 253 or above) for a colour to be used, as ppg-js allows. */
export const CLIPPED_PIXELS = 0.05;
/** How far below the band the spectrum is read, only to find a slow beat's own rate under its stronger double. */
const BELOW = 0.6;
export type Timing = "peak" | "slope" | "half" | "vertex";
/** Choices the tests and the notes compare; the defaults are what the app uses. */
export type Tuning = { filter: readonly [number, number]; grid: number; timing: Timing; clean: number; welch: number; shape: number; guard: boolean };
export const TUNING: Tuning = { filter: [FILTER.low, FILTER.high], grid: GRID_HZ, timing: "half", clean: 0.85, welch: 10, shape: 0.6, guard: true };

export type PulseWhy = "gap" | "frame_rate" | "bright" | "too_short" | "rhythm" | "spectrum";
export type PulseResult = { quality: Quality; values: PulseValues; why?: PulseWhy; detail: PulseDetail };
/** What the working-out found on the way, for the notes and the tests; never shown to him for a poor reading. */
export type PulseDetail = { beat_times?: number[]; fps: number; channel?: "red" | "green" | "blue"; dominant_bpm?: number; beats_found: number; intervals: number; clean: number; seconds: number; agree: boolean; exact_bpm?: number };

type Segment = PulseInput["segments"][number];
const CHANNELS = ["red", "green", "blue"] as const;
const series = (s: Segment, c: (typeof CHANNELS)[number]) => c === "red" ? s.r : c === "green" ? s.g : s.b;

/** Samples with the same time as the one before are dropped: they add nothing and would divide by zero. */
function tidy(s: Segment): Segment {
  const keep = s.t.map((t, i) => i === 0 || t > s.t[i - 1]);
  const pick = (v: number[]) => v.filter((_, i) => keep[i]);
  return { t: pick(s.t), r: pick(s.r), g: pick(s.g), b: pick(s.b) };
}

/** The band-passed, upside-down signal of one channel on the even grid. */
function filtered(s: Segment, channel: (typeof CHANNELS)[number], tune: Tuning) {
  const step = 1000 / tune.grid;
  const count = Math.floor((s.t[s.t.length - 1] - s.t[0]) / step) + 1;
  const even = resample(s.t, series(s, channel), s.t[0], step, count);
  return filtfilt(detrend(even), butterBandpass(tune.filter[0], tune.filter[1], tune.grid), 3 * tune.grid).map(v => -v);
}

const vertex = (a: number, b: number, c: number) => { const den = a - 2 * b + c; return den === 0 ? 0 : Math.max(-0.5, Math.min(0.5, (a - c) / (2 * den))); };
/**
 * The beats in one segment's filtered signal, as times in ms from the segment's start. Which point of each beat is its
 * time: the peak (the top of the parabola through the highest 240 a second sample and its neighbours), the steepest
 * point of the upstroke, the point halfway up the upstroke, or a least-squares parabola over the 0.3 s either side of
 * the peak (at most 0.35 of a beat), as ppg-js does. The tests and the notes compare them.
 */
export function findBeats(grid: readonly number[], timing: Timing = TUNING.timing, gridHz = GRID_HZ): number[] {
  const factor = Math.max(1, Math.round(FINE_HZ / gridHz)), fine = gridHz * factor;
  const x = splineUpsample(grid, factor);
  const refractory = Math.round(0.3 * fine), reach = Math.round(1.5 * fine);
  const peaks: number[] = [];
  for (let i = 1; i < x.length - 1; i++) {
    if (!(x[i] > x[i - 1] && x[i] >= x[i + 1] && x[i] > 0)) continue;
    let top = 0;
    for (let j = Math.max(0, i - reach); j <= Math.min(x.length - 1, i + reach); j++) if (x[j] > top) top = x[j];
    if (x[i] < 0.5 * top) continue;
    const last = peaks[peaks.length - 1];
    if (last !== undefined && i - last < refractory) { if (x[i] > x[last]) peaks[peaks.length - 1] = i; continue; }
    peaks.push(i);
  }
  const ms = (i: number) => i * 1000 / fine;
  if (timing === "peak" || peaks.length < 2) return peaks.map(i => ms(i + vertex(x[i - 1], x[i], x[i + 1])));
  const gaps = peaks.slice(1).map((p, i) => p - peaks[i]).sort((a, b) => a - b), beat = gaps[gaps.length >> 1];
  if (timing === "vertex") {
    const half = Math.max(2, Math.min(Math.round(0.3 * fine), Math.round(0.35 * beat)));
    return peaks.map(p => {
      const h = Math.min(half, p, x.length - 1 - p);
      let s2 = 0, s4 = 0, sy = 0, s1y = 0, s2y = 0;
      for (let k = -h; k <= h; k++) { const y = x[p + k]; s2 += k * k; s4 += k ** 4; sy += y; s1y += k * y; s2y += k * k * y; }
      const n = 2 * h + 1, det = n * s4 - s2 * s2;
      const a = det ? (n * s2y - s2 * sy) / det : 0, b = s2 ? s1y / s2 : 0;
      return ms(a < 0 ? p + Math.max(-h, Math.min(h, -b / (2 * a))) : p);
    });
  }
  // The upstroke: from the lowest point in the 60% of a beat before the peak, up to the peak.
  return peaks.map(p => {
    const from = Math.max(1, p - Math.round(0.6 * beat));
    let low = from;
    for (let i = from; i < p; i++) if (x[i] < x[low]) low = i;
    if (p - low < 3) return ms(p);
    if (timing === "slope") {
      let best = low + 1;
      for (let i = low + 1; i < p; i++) if (x[i + 1] - x[i - 1] > x[best + 1] - x[best - 1]) best = i;
      const d = (i: number) => x[i + 1] - x[i - 1];
      return ms(best + (best > low + 1 && best < p - 1 ? vertex(d(best - 1), d(best), d(best + 1)) : 0));
    }
    const level = (x[low] + x[p]) / 2;
    let i = p;
    while (i > low && x[i - 1] >= level) i--;
    const below = i - 1, f = x[i] === x[below] ? 0 : (level - x[below]) / (x[i] - x[below]);
    return ms(below + f);
  });
}

/**
 * How alike each beat is to the segment's usual beat (Orphanidou et al. 2015; adapted from ppg-js's templateCorrelation,
 * MIT, copyright 2021 Marko Lalovic, see public/THIRD-PARTY.md): each beat from 30% of a
 * beat before its time to 50% after, at 40 points, against their mean; 1 is the same shape. NaN where a beat is cut off.
 */
export function shapeFit(grid: readonly number[], beatsMs: readonly number[], gridHz = GRID_HZ): number[] {
  const at = (pos: number) => { const i = Math.floor(pos), f = pos - i; return grid[i] + ((grid[i + 1] ?? grid[i]) - grid[i]) * f; };
  const idx = beatsMs.map(t => t * gridHz / 1000);
  const shapes = idx.map((p, i) => {
    const prev = idx[i - 1], next = idx[i + 1];
    const beat = prev !== undefined && next !== undefined ? (next - prev) / 2 : prev !== undefined ? p - prev : next !== undefined ? next - p : 0;
    const from = p - 0.3 * beat, to = p + 0.5 * beat;
    if (!(beat > 0) || from < 0 || to > grid.length - 1) return null;
    const v = Array.from({ length: 40 }, (_, k) => at(from + (to - from) * k / 39));
    const m = v.reduce((a, b) => a + b, 0) / 40, d = v.map(x => x - m), norm = Math.hypot(...d) || 1;
    return d.map(x => x / norm);
  });
  const kept = shapes.filter((x): x is number[] => !!x);
  if (kept.length < 3) return beatsMs.map(() => NaN);
  const mean = Array.from({ length: 40 }, (_, k) => kept.reduce((a, x) => a + x[k], 0));
  const norm = Math.hypot(...mean) || 1;
  return shapes.map(x => x ? x.reduce((a, v, k) => a + v * mean[k] / norm, 0) : NaN);
}

/** Which intervals are clean: inside 300 to 2000 ms and within 25% of the median of the five around each. */
export function cleanIntervals(intervals: readonly number[]): boolean[] {
  return intervals.map((v, i) => {
    if (v < 300 || v > 2000) return false;
    const around = intervals.slice(Math.max(0, i - 2), Math.min(intervals.length, i + 3));
    const m = median(around);
    return Math.abs(v - m) <= 0.25 * m;
  });
}

/** The index of the strongest power inside the band. */
function topInBand(freqs: number[], power: number[]) {
  let top = -1;
  for (let i = 0; i < power.length; i++) if (freqs[i] >= BAND.low - 1e-9 && (top < 0 || power[i] > power[top])) top = i;
  return top;
}

/** The strongest frequency in the band, in beats a minute, from the power of every segment added together. */
function dominant(freqs: number[], power: number[]) {
  const top = topInBand(freqs, power);
  let f = freqs[top];
  // A sharp beat puts power at twice its rate too; when half the top frequency is nearly as strong, that is the beat.
  // Half is looked for a little below the band (down to 36 a minute), where the filter still lets most of it through.
  const half = f / 2;
  let best = -1;
  for (let i = 0; i < freqs.length; i++) if (Math.abs(freqs[i] - half) <= 0.05 && (best < 0 || power[i] > power[best])) best = i;
  if (best >= 0 && power[best] >= 0.3 * power[top]) f = freqs[best];
  return f * 60;
}

/**
 * How strong the band's single peak is against the rest of the band: its power over the median power of the rest. The
 * median is the floor the beat stands on; a beat's own echoes at twice and three times its rate are only a few
 * frequencies and hardly move it, so of two channels with the same wave the steadier one wins.
 */
function peakScore(freqs: number[], power: number[], seconds: number) {
  const top = topInBand(freqs, power);
  const apart = Math.max(0.1, 2.5 / Math.max(1, seconds));
  const floor = median(power.filter((_, i) => freqs[i] >= BAND.low - 1e-9 && Math.abs(freqs[i] - freqs[top]) > apart));
  return floor > 0 ? power[top] / floor : power[top] > 0 ? Infinity : 0;
}

const none = (why: PulseWhy, detail: PulseDetail, torch: boolean): PulseResult => ({ quality: "poor", values: { torch, why }, why, detail });

export function workOutPulse(input: PulseInput, tuning: Partial<Tuning> = {}): PulseResult {
  const tune: Tuning = { ...TUNING, ...tuning };
  const segments = input.segments.map(tidy).filter(s => s.t.length >= 2);
  const frames = segments.reduce((n, s) => n + s.t.length, 0);
  const span = segments.reduce((n, s) => n + (s.t[s.t.length - 1] - s.t[0]), 0);
  const fps = span > 0 ? Math.round((frames - segments.length) / (span / 1000) * 10) / 10 : 0;
  const detail: PulseDetail = { fps, beats_found: 0, intervals: 0, clean: 0, seconds: 0, agree: false };
  if (segments.some(s => s.t.some((t, i) => i > 0 && t - s.t[i - 1] > 500))) return none("gap", detail, input.torch);
  if (fps < 20) return none("frame_rate", detail, input.torch);
  const long = segments.filter(s => s.t[s.t.length - 1] - s.t[0] >= 5000);
  if (!long.length) return none("too_short", detail, input.torch);

  // Clipped: 2% or more of the frames with a mean at 0 to 2 or 253 to 255, or, as the phone counted them, more than 5%
  // of the patch's pixels at 253 or above (a mean can sit below 253 while part of the patch is white).
  const usable = CHANNELS.filter(c => {
    const all = segments.flatMap(s => series(s, c));
    const pixels = input.clipped?.[c === "red" ? "r" : c === "green" ? "g" : "b"] ?? 0;
    return all.filter(v => v <= 2 || v >= 253).length < 0.02 * all.length && pixels <= CLIPPED_PIXELS;
  });
  if (!usable.length) return none("bright", detail, input.torch);
  const seconds = long.reduce((n, s) => n + (s.t[s.t.length - 1] - s.t[0]) / 1000, 0);
  /**
   * The power of each segment's signal added together: the whole of each, or averaged over pieces (Welch). Each piece is
   * scaled to the same total first, so a piece where the finger slipped (loud at every frequency) cannot outweigh the rest.
   */
  const spectrum = (grids: number[][], piece: number) => {
    let freqs: number[] = [], power: number[] = [];
    for (const grid of grids) {
      const size = piece > 0 ? Math.round(piece * tune.grid) : grid.length;
      const starts = grid.length <= size ? [0] : Array.from({ length: Math.floor((grid.length - size) / (size / 2)) + 1 }, (_, k) => Math.round(k * size / 2));
      for (const start of starts) {
        const p = powerSpectrum(grid.slice(start, start + size), tune.grid, BELOW, BAND.high, 0.005);
        const total = piece > 0 ? p.power.reduce((a, b) => a + b, 0) || 1 : 1;
        freqs = p.freqs; power = power.length ? power.map((v, i) => v + p.power[i] / total) : p.power.map(v => v / total);
      }
    }
    return { freqs, power };
  };
  let chosen: { channel: (typeof CHANNELS)[number]; grids: number[][]; score: number } | undefined;
  for (const channel of usable) {
    const grids = long.map(s => filtered(s, channel, tune));
    const whole = spectrum(grids, 0);
    const score = peakScore(whole.freqs, whole.power, seconds / grids.length);
    if (!chosen || score > chosen.score) chosen = { channel, grids, score };
  }
  const pick = chosen!;
  detail.channel = pick.channel;
  // The rate to check the beats against: from the power averaged over 10 s pieces, half overlapping. Slow breathing
  // swings the rate either side of its mean, which splits a whole minute's single peak in two; each piece sees one.
  const rate = spectrum(pick.grids, tune.welch);
  detail.dominant_bpm = Math.round(dominant(rate.freqs, rate.power) * 10) / 10;

  const clean: number[] = [], diffs: number[] = [];
  let total = 0;
  detail.beat_times = [];
  for (const [n, grid] of pick.grids.entries()) {
    const beats = findBeats(grid, tune.timing, tune.grid);
    detail.beats_found += beats.length;
    detail.beat_times.push(...beats.map(b => b + long[n].t[0]));
    const intervals = beats.slice(1).map((t, i) => t - beats[i]);
    const ok = cleanIntervals(intervals);
    if (tune.shape > 0) { const fit = shapeFit(grid, beats, tune.grid); ok.forEach((v, i) => { if (v && (fit[i] < tune.shape || fit[i + 1] < tune.shape)) ok[i] = false; }); }
    total += intervals.length;
    // A slip shifts the beats either side of it too (the filter spreads it over a second or so), by less than the 25%
    // that drops an interval: with `guard`, a difference also needs the intervals on its far sides clean.
    const steady = (i: number) => ok[i] && (!tune.guard || ((i === 0 || ok[i - 1]) && (i === intervals.length - 1 || ok[i + 1])));
    intervals.forEach((v, i) => {
      if (!ok[i]) return;
      clean.push(v);
      if (i > 0 && ok[i - 1] && steady(i) && steady(i - 1)) diffs.push(v - intervals[i - 1]);
    });
  }
  detail.intervals = total; detail.clean = clean.length;
  detail.seconds = Math.round(clean.reduce((s, v) => s + v, 0) / 100) / 10;
  if (clean.length < 10) return none("too_short", detail, input.torch);
  const exact = 60000 / median(clean);
  detail.exact_bpm = Math.round(exact * 10) / 10;
  detail.agree = Math.abs(exact - detail.dominant_bpm) <= 0.1 * detail.dominant_bpm;
  const share = clean.length / Math.max(1, total);
  const base = { pulse: Math.round(exact), beats: clean.length, clean_share: Math.round(share * 100) / 100, seconds: Math.round(detail.seconds), fps, torch: input.torch, channel: pick.channel };
  if (detail.agree && detail.seconds >= 45 && share >= tune.clean && fps >= 24 && diffs.length >= 10) {
    const rmssd = Math.sqrt(diffs.reduce((s, d) => s + d * d, 0) / diffs.length);
    return { quality: "good", values: { ...base, rmssd: Math.round(rmssd * 10) / 10, ln_rmssd: Math.round(Math.log(Math.max(rmssd, 1)) * 100) / 100 }, detail };
  }
  if (detail.agree && share >= 0.7) return { quality: "pulse_only", values: base, detail };
  return none(detail.agree ? "rhythm" : "spectrum", detail, input.torch);
}

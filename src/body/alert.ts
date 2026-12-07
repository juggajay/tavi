// The alertness test's working-out: 3 minutes of tapping the moment a counter starts, timed as the published 3-minute
// test (Basner, Mollicone and Dinges 2011): the next counter 1 to 4 s after each response. Only his own taps are used;
// a touchscreen adds a steady delay of its own, so the figures are only ever compared with his own earlier tests.
import { median } from "./signal.js";
import type { AlertInput, AlertValues, Quality } from "./shape.js";

/**
 * A lapse: a response this slow or slower, misses included. The published 3-minute test counts 355 ms; a phone's
 * touchscreen adds about 70 ms of its own (sensing the touch and handing it on), so here it is 425.
 */
export const LAPSE_MS = 355 + 70;
export const MISS_MS = 5000, TOO_SOON_MS = 100, LEAST_VALID = 20, MOST_FALSE_STARTS = 0.3;
/** A screen drawing slower than this (ms a frame) delays the counter: Low Power Mode drops an iPhone to 30 a second. */
export const SLOW_FRAME_MS = 30;

export function workOutAlert(input: AlertInput): { quality: Quality; values: AlertValues } {
  // A tap under 100 ms after the counter starts was made before he could have seen it: a false start, as the phone says.
  const taps = input.trials.flatMap(t => t.outcome === "tap" && t.rt >= TOO_SOON_MS ? [t.rt] : []);
  const falseStarts = input.trials.filter(t => t.outcome === "false_start" || t.outcome === "tap" && t.rt < TOO_SOON_MS).length;
  const misses = input.trials.filter(t => t.outcome === "miss").length;
  const all = input.trials.length;
  const frame = input.frame_ms === undefined ? {} : { frame_ms: Math.round(input.frame_ms * 10) / 10 };
  if (taps.length < LEAST_VALID) return { quality: "poor", values: { why: "few_taps", ...frame } };
  if (falseStarts > MOST_FALSE_STARTS * all) return { quality: "poor", values: { why: "false_starts", ...frame } };
  const slowest = [...taps].sort((a, b) => b - a).slice(0, Math.max(1, Math.ceil(taps.length / 10)));
  // Response speed (1000 / reaction time, a second's worth of responses): a miss counts at 5000 ms.
  const speeds = [...taps, ...Array<number>(misses).fill(MISS_MS)].map(rt => 1000 / rt);
  return {
    quality: "good",
    values: {
      valid: taps.length,
      median_ms: Math.round(median(taps)),
      slowest_ms: Math.round(slowest.reduce((s, v) => s + v, 0) / slowest.length),
      // A miss (no tap within 5 s) counts as a lapse at 5000 ms.
      lapses: taps.filter(v => v >= LAPSE_MS).length + misses,
      false_starts: falseStarts,
      trials: all,
      speed: Math.round(speeds.reduce((s, v) => s + v, 0) / speeds.length * 100) / 100,
      ...frame,
    },
  };
}

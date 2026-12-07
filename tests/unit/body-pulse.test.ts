// The morning check's working-out on made-up recordings: the filter and the spline on their own, then whole
// recordings with known beats, at 30 frames a second with wobbling frame times and noise.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { butterBandpass, filtfilt, response, splineUpsample, resample, detrend } from "../../src/body/signal.js";
import { workOutPulse, cleanIntervals, shapeFit, BAND, FILTER, GRID_HZ, TUNING, type Timing } from "../../src/body/pulse.js";
import { asPhone, ppgJsRecording, synth, truth } from "./body-synth.js";

/* ---------- the band-pass on known sines ---------- */
const sections = butterBandpass(0.7, 3.5, GRID_HZ);
assert.equal(sections.length, 2, "a second-order Butterworth band-pass is two biquads");
const gain = (f: number) => sections.reduce((g, s) => g * response(s, 2 * Math.PI * f / GRID_HZ), 1);
assert.ok(Math.abs(gain(0.7) - Math.SQRT1_2) < 1e-6 && Math.abs(gain(3.5) - Math.SQRT1_2) < 1e-6, "one pass is 3 dB down exactly at each band edge");
const centre = GRID_HZ / Math.PI * Math.atan(Math.sqrt(Math.tan(Math.PI * 0.7 / GRID_HZ) * Math.tan(Math.PI * 3.5 / GRID_HZ)));
assert.ok(Math.abs(gain(centre) - 1) < 1e-9, "gain 1 at the band's centre");
const sine = (f: number, seconds = 40) => Array.from({ length: seconds * GRID_HZ }, (_, i) => Math.sin(2 * Math.PI * f * i / GRID_HZ));
const amplitude = (y: number[]) => { const mid = y.slice(y.length / 4, 3 * y.length / 4); return (Math.max(...mid) - Math.min(...mid)) / 2; };
const through = (f: number) => filtfilt(sine(f), sections, 3 * GRID_HZ);
assert.ok(Math.abs(amplitude(through(1.5)) - gain(1.5) ** 2) < 0.01 && amplitude(through(1.5)) > 0.97, "1.5 Hz passes, forward and back");
assert.ok(Math.abs(amplitude(through(0.7)) - 0.5) < 0.02 && Math.abs(amplitude(through(3.5)) - 0.5) < 0.02, "forward and back is 6 dB down at the edges");
assert.ok(amplitude(through(0.1)) < 0.01 && amplitude(through(8)) < 0.05, "slow drift and fast flicker are taken out");
// No delay: forward then backward leaves a passed sine where it was.
const passed = through(1.5), input = sine(1.5);
const err = Math.max(...passed.slice(300, 900).map((v, i) => Math.abs(v / gain(1.5) ** 2 - input[300 + i])));
assert.ok(err < 0.01, `a passed sine is not shifted (${err})`);
assert.deepEqual(detrend([1, 3, 5, 7]).map(v => Math.round(v * 1e9) / 1e9), [0, 0, 0, 0], "a straight line leaves nothing");
// The app filters wider than the band the rate is looked for in, so a beat's upstroke keeps its shape.
assert.deepEqual([FILTER.low, FILTER.high, BAND.low, BAND.high], [0.6, 4.6, 0.7, 3.5]);
const app = butterBandpass(FILTER.low, FILTER.high, GRID_HZ);
const appGain = (f: number) => app.reduce((g, s) => g * response(s, 2 * Math.PI * f / GRID_HZ), 1);
assert.ok(Math.abs(appGain(0.6) - Math.SQRT1_2) < 1e-6 && Math.abs(appGain(4.6) - Math.SQRT1_2) < 1e-6, "3 dB down at 0.6 and 4.6 Hz on one pass");
assert.ok(appGain(3.5) ** 2 > 0.8 && appGain(0.7) ** 2 > 0.6, "the whole rate band passes, forward and back");

/* ---------- the spline ---------- */
const knots = [0, 1, 4, 9, 2, -3, 5];
const fine = splineUpsample(knots, 8);
assert.equal(fine.length, (knots.length - 1) * 8 + 1);
knots.forEach((v, i) => assert.ok(Math.abs(fine[i * 8] - v) < 1e-12, "it passes through every sample"));
assert.ok(splineUpsample([2, 4, 6, 8, 10], 4).every((v, i) => Math.abs(v - (2 + i / 2)) < 1e-12), "a straight line stays straight");
const wave = (t: number) => Math.sin(2 * Math.PI * 1.2 * t);
const coarse = Array.from({ length: 300 }, (_, i) => wave(i / 30)), smooth = splineUpsample(coarse, 8);
const worst = Math.max(...smooth.slice(240, 2000).map((v, i) => Math.abs(v - wave((240 + i) / 240))));
assert.ok(worst < 2e-4, `between frames it follows the curve, not a straight line (${worst})`);
assert.deepEqual(resample([0, 10, 30], [0, 1, 3], 0, 5, 7), [0, 0.5, 1, 1.5, 2, 2.5, 3], "read along straight lines onto an even grid");

/* ---------- clean intervals ---------- */
assert.deepEqual(cleanIntervals([800, 810, 790, 250, 805, 2100, 800, 1200, 795, 800]),
  [true, true, true, false, true, false, true, false, true, true], "out of range, or more than 25% from the median of the five around it");

/* ---------- whole recordings ---------- */
const swing = (mean: number) => Array.from({ length: 120 }, (_, i) => mean + 30 * Math.sin(2 * Math.PI * i / 4.7) + [12, -9, 4, -15, 7, 0, 10, -6][i % 8]);
for (const seed of [1, 2, 3]) {
  const sixty = synth({ bpm: 60, jitter: 3, noise: 0.05, seed });
  const r = workOutPulse(sixty.input);
  assert.equal(r.quality, "good"); assert.equal(r.values.pulse, 60);
  assert.ok(Math.abs(r.values.rmssd! - truth(sixty).rmssd) < 3, `a steady 60 has next to no beat-to-beat change (${r.values.rmssd})`);
  const varied = synth({ intervals: swing(800), jitter: 3, noise: 0.15, seed });
  const v = workOutPulse(varied.input), t = truth(varied);
  assert.equal(v.quality, "good"); assert.equal(v.values.pulse, t.pulse); assert.equal(v.values.pulse, 75);
  assert.ok(Math.abs(v.values.rmssd! - t.rmssd) < 3, `the recovery measure is within 3 ms (${v.values.rmssd} against ${t.rmssd.toFixed(1)})`);
  assert.equal(v.values.ln_rmssd, Math.round(Math.log(v.values.rmssd!) * 100) / 100);
  assert.ok(v.values.clean_share! >= 0.95 && v.values.beats! >= 70 && v.values.seconds! >= 55);
}
// With the torch on red is clipped; green carries the beat.
const torch = workOutPulse(synth({ bpm: 72, clipRed: true, jitter: 3, noise: 0.1 }).input);
assert.equal(torch.quality, "good"); assert.equal(torch.values.channel, "green"); assert.equal(torch.values.pulse, 72); assert.equal(torch.values.torch, true);
// A slow drift in brightness (the camera warming up) changes nothing.
const drift = workOutPulse(synth({ bpm: 66, drift: 25, jitter: 3, noise: 0.1 }).input);
assert.equal(drift.quality, "good"); assert.equal(drift.values.pulse, 66);
// The finger off for a moment: those beats are dropped, the rest still count.
const slipped = workOutPulse(synth({ bpm: 70, off: [[20000, 21500]], jitter: 3, noise: 0.1 }).input);
assert.equal(slipped.quality, "good"); assert.equal(slipped.values.pulse, 70); assert.ok(slipped.values.clean_share! < 1 && slipped.values.clean_share! >= 0.9);
// Covered again after a pause: two runs of samples, worked out apart and never joined across the pause.
const first = synth({ bpm: 64, seconds: 32, jitter: 3, noise: 0.1, seed: 4 }).input.segments[0], second = synth({ bpm: 64, seconds: 30, jitter: 3, noise: 0.1, seed: 5 }).input.segments[0];
const resumed = workOutPulse({ kind: "pulse", segments: [first, { ...second, t: second.t.map(v => v + 40000) }], fps: 30, torch: false, device: "" });
assert.equal(resumed.quality, "good"); assert.equal(resumed.values.pulse, 64);
// A gap in the frames, too few frames a second, and a short reading.
const gap = workOutPulse(synth({ bpm: 70, gap: [30000, 30800] }).input);
assert.deepEqual([gap.quality, gap.values], ["poor", { torch: false, why: "gap" }]);
const slow = workOutPulse(synth({ bpm: 70, fps: 18, noise: 0.1 }).input);
assert.deepEqual([slow.quality, slow.values], ["poor", { torch: false, why: "frame_rate" }]);
const short = workOutPulse(synth({ bpm: 70, seconds: 25, jitter: 3, noise: 0.1 }).input);
assert.equal(short.quality, "pulse_only", "under 45 seconds: the pulse only"); assert.equal(short.values.pulse, 70); assert.equal(short.values.rmssd, undefined); assert.equal(short.values.ln_rmssd, undefined);
// Pure noise is never a reading: no figures at all.
for (const seed of [11, 12, 13, 14, 15, 16]) {
  const noise = workOutPulse(synth({ pure: "noise", seed }).input);
  assert.equal(noise.quality, "poor", `noise ${seed}`);
  assert.deepEqual(Object.keys(noise.values).sort(), ["torch", "why"]);
}
// Slow and fast pulses inside the band.
for (const bpm of [45, 170]) {
  const r = workOutPulse(synth({ bpm, jitter: 3, noise: 0.1 }).input);
  assert.equal(r.quality, "good", `${bpm}`); assert.equal(r.values.pulse, bpm);
  assert.ok(Math.abs(r.detail.dominant_bpm! - bpm) < 1, "the spectrum agrees");
}
// Clipped in every colour: the light is too strong to read.
const glare = synth({ bpm: 70 }).input;
glare.segments[0].r = glare.segments[0].g = glare.segments[0].b = glare.segments[0].t.map(() => 255);
assert.deepEqual(workOutPulse(glare).values, { torch: false, why: "bright" });
// White pixels the phone counted: a colour with more than 5% of its patch clipped is not used, even when its mean is not.
const plain = synth({ bpm: 72, jitter: 3, noise: 0.1 }).input;
assert.equal(workOutPulse(plain).values.channel, "red");
assert.equal(workOutPulse({ ...plain, clipped: { r: 0.05, g: 0, b: 0 } }).values.channel, "red", "5% is still used");
assert.equal(workOutPulse({ ...plain, clipped: { r: 0.2, g: 0, b: 0 } }).values.channel, "green");
assert.deepEqual(workOutPulse({ ...plain, clipped: { r: 0.3, g: 0.08, b: 0.06 } }).values, { torch: false, why: "bright" });

/* ---------- each beat's shape against the others ---------- */
const steadyGrid = Array.from({ length: 600 }, (_, i) => Math.sin(2 * Math.PI * i / 25));
const tops = Array.from({ length: 22 }, (_, k) => (6.25 + 25 * (k + 1)) * 1000 / 30); // each wave's top, in ms
const fits = shapeFit(steadyGrid, tops);
assert.ok(fits.slice(1, -1).every(v => v > 0.99), "beats of one shape fit");
const bent = [...steadyGrid]; for (let i = 300; i < 325; i++) bent[i] = Math.sin(2 * Math.PI * i / 25) * 0.2 + Math.cos(2 * Math.PI * i / 8);
assert.ok(shapeFit(bent, tops).some(v => v < 0.6), "a beat bent out of shape does not");

/* ---------- which point of a beat is its time ---------- */
// Made-up beats shaped like a real fingertip pulse (a quick rise, a slow fall, a notch), at 30 frames a second with
// noise, wobbling frame times and breathing: the point halfway up the upstroke is timed better than the peak, and a
// steady pulse reads a recovery measure of about 12 ms from timing alone (the floor at 30 frames a second).
const timingError = (timing: Timing) => {
  const sds: number[] = [], floors: number[] = [];
  for (let seed = 1; seed <= 6; seed++) {
    const s = synth({ bpm: 70, real: true, fps: 30, jitter: 3, noise: 0.3, wander: 2, swell: 0.1, seed });
    const r = workOutPulse(s.input, { timing });
    const off = (r.detail.beat_times ?? []).map(b => s.beats.reduce((best, x) => Math.abs(b - x) < Math.abs(best) ? b - x : best, Infinity));
    const mid = [...off].sort((a, b) => a - b)[off.length >> 1], dev = off.map(v => v - mid).filter(v => Math.abs(v) < 150);
    sds.push(Math.sqrt(dev.reduce((a, b) => a + b * b, 0) / dev.length)); floors.push(r.values.rmssd!);
  }
  return { sd: sds.reduce((a, b) => a + b, 0) / sds.length, floor: floors.reduce((a, b) => a + b, 0) / floors.length };
};
assert.equal(TUNING.timing, "half");
const half = timingError("half"), peak = timingError("peak");
assert.ok(half.sd < peak.sd, `halfway up (${half.sd.toFixed(1)} ms) is timed better than the peak (${peak.sd.toFixed(1)} ms)`);
assert.ok(half.floor > 6 && half.floor < 16, `the floor at 30 frames a second is about 12 ms (${half.floor.toFixed(1)})`);

/* ---------- real recordings ---------- */
// Two iPhone recordings from ppg-js (60 frames a second, torch on), taken the way the phone takes them. ppg-js's own
// whole-session figures: 70.9 a minute and RMSSD 54.7 ms on the first (HeartPy, on the same steady span: 71.3 and
// 50.4); a median 65 to 71 a minute and RMSSD about 69 ms (its test allows 55 to 85) on the slow-breathing one, where
// the rate swings with each breath. Ours reads its RMSSD a little lower: less of it is timing noise.
const steady = ppgJsRecording("iphone-200s"), breathing = ppgJsRecording("iphone-195s-slow-breathing");
const steadyAll = workOutPulse(asPhone(steady).input);
assert.equal(steadyAll.quality, "good");
assert.ok(Math.abs(steadyAll.values.pulse! - 70.9) <= 1.5, `pulse ${steadyAll.values.pulse}`);
assert.ok(steadyAll.values.rmssd! >= 45 && steadyAll.values.rmssd! <= 62, `RMSSD ${steadyAll.values.rmssd}, against 50.4 to 54.7`);
const breathingAll = workOutPulse(asPhone(breathing).input);
assert.equal(breathingAll.quality, "good");
assert.ok(breathingAll.values.pulse! >= 65 && breathingAll.values.pulse! <= 71, `pulse ${breathingAll.values.pulse}`);
assert.ok(breathingAll.values.rmssd! >= 50 && breathingAll.values.rmssd! <= 85, `RMSSD ${breathingAll.values.rmssd}, against about 69`);
// A minute at a time, as the morning check records: every minute reads, including the slow-breathing one's second
// minute, whose rate swings split a whole minute's spectrum in two (read from 10 s pieces, it agrees).
for (const [frames, all] of [[steady, steadyAll], [breathing, breathingAll]] as const) {
  let rest = frames;
  for (let k = 0; k < 3; k++) {
    const one = asPhone(rest, 60000), r = workOutPulse(one.input);
    assert.equal(r.quality, "good", `minute ${k + 1}`);
    assert.ok(Math.abs(r.values.pulse! - all.values.pulse!) <= 4 && r.values.clean_share! >= 0.85);
    rest = rest.filter(s => s.t > one.end);
  }
}
console.log("Morning check working-out: the filter, the spline, steady and varied pulses, torch, drift, slips, pauses, gaps, low frame rates, noise, 45 and 170, clipped pixels, beat shapes, the timing point, and two real iPhone recordings.");

// Made-up eye check recordings for the tests and the notes: what the phone would send for a face that blinks at chosen
// times and lengths, at a chosen frame rate, with noise on the lid points and the blink score, and with chosen spells
// of looking away, looking down, the face lost, or the lid points snapping shut for two frames. Numbers only.
import { EYES } from "../../src/body/eyes.js";
import { EYES_INPUT, type EyesInput } from "../../src/body/shape.js";

export const OPEN = 0.28, CLOSED = 0.05;
/** A seeded random source (mulberry32), and normal noise from it. */
export function random(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, normal: (sd: number) => sd * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()) };
}
/** The share of a closing (or opening) half-cosine spent past depth d: what turns a blink's length into its shape. */
const pastDepth = (d: number) => 1 - Math.acos(1 - 2 * d) / Math.PI;
const depthAt = (share: number) => (1 - share) * OPEN / (OPEN - CLOSED);
export type Blink = { at: number; ms: number };
/**
 * A blink of `ms` below `share` (55%) of the open level: closing over a half-cosine of up to 120 ms, held shut,
 * opening the same. Its depth at any time, and the time it spends at least 80% shut.
 */
export function blinkShape(b: Blink, share: number = EYES.closed) {
  const f = pastDepth(depthAt(share)), close = Math.min(120, b.ms / (2 * f)), hold = Math.max(0, b.ms - 2 * close * f);
  const half = hold / 2 + close;
  const depth = (t: number) => {
    const away = Math.abs(t - b.at);
    if (away >= half) return 0;
    if (away <= hold / 2) return 1;
    return 0.5 * (1 - Math.cos(Math.PI * (half - away) / close));
  };
  return { depth, shut: hold + 2 * close * pastDepth(depthAt(EYES.shut)) };
}
export type Plan = {
  fps: number; seconds?: number; blinks: Blink[]; noise?: number; seed?: number; start?: number;
  away?: [number, number][]; down?: [number, number][]; lost?: [number, number][]; glitches?: number[]; light?: number; noShape?: boolean;
  whites?: EyesInput["whites"] | null;
};
export const WHITES: NonNullable<EyesInput["whites"]> = {
  right: { L: 70, a: 6, b: 9, n: 420 }, left: { L: 72, a: 4, b: 11, n: 380 }, skin: { L: 60, a: 14, b: 18, n: 900 }, grey: { L: 50, a: 4, b: 8 }, frames: 5,
};
export function record(p: Plan): EyesInput {
  const rnd = random(p.seed ?? 7), step = 1000 / p.fps, start = p.start ?? 500, n = Math.round((p.seconds ?? 25) * p.fps) + 1;
  const shapes = p.blinks.map(b => blinkShape(b));
  const inside = (t: number, list?: [number, number][]) => !!list?.some(([a, b]) => t >= a && t < b);
  const f = { t: [] as number[], face: [] as (0 | 1)[], ear_r: [] as number[], ear_l: [] as number[], blink_r: [] as number[], blink_l: [] as number[], size: [] as number[], yaw: [] as number[], pitch: [] as number[], light: [] as number[] };
  for (let i = 0; i < n; i++) {
    // Each frame a little early or late (up to 2 ms), as a phone's camera is.
    const tn = start + i * step, t = tn + (i > 0 && i < n - 1 ? rnd.next() * 4 - 2 : 0);
    const lost = inside(t, p.lost), away = inside(t, p.away), down = inside(t, p.down);
    const d = Math.max(0, ...shapes.map(s => s.depth(t)));
    const glitch = p.glitches?.some(g => tn >= g && tn < g + 2 * step - 1) ?? false;
    const ear = () => glitch ? CLOSED : away ? 0.12 : down ? 0.1 : Math.max(0.005, OPEN - (OPEN - CLOSED) * d + rnd.normal(p.noise ?? 0.006));
    const score = () => Math.min(1, Math.max(0, 0.03 + 0.92 * d + rnd.normal(0.02)));
    f.t.push(Math.round(t * 10) / 10); f.face.push(lost ? 0 : 1);
    f.ear_r.push(lost ? 0 : ear()); f.ear_l.push(lost ? 0 : ear());
    f.blink_r.push(lost ? 0 : score()); f.blink_l.push(lost ? 0 : score());
    f.size.push(lost ? 0 : 0.34); f.yaw.push(lost ? 0 : away ? 35 : rnd.normal(2)); f.pitch.push(lost ? 0 : down ? -30 : rnd.normal(2)); f.light.push(lost ? 0 : p.light ?? 120);
  }
  const frames = p.noShape ? (({ blink_r: _r, blink_l: _l, ...rest }) => rest)(f) : f;
  return EYES_INPUT.parse({ kind: "eyes", frames, ...(p.whites === null ? {} : { whites: p.whites ?? WHITES }), pauses: 0, device: "Test phone" });
}
/** How long a made-up blink spends below `share` of the open level (read off its shape every 0.1 ms). */
export function lengthBelow(b: Blink, share: number) {
  const s = blinkShape(b), line = depthAt(share);
  let n = 0;
  for (let t = b.at - 3000; t < b.at + 3000; t += 0.1) if (s.depth(t) > line) n++;
  return n / 10;
}
/** Blinks spread through the recording, apart from each other and the ends. */
export const spread = (lengths: number[], from = 1500, gap = 2600): Blink[] => lengths.map((ms, i) => ({ at: from + i * gap, ms }));
/** Below-the-line lengths from quick blinks to slow ones (a full blink lasts about twice as long). */
export const LENGTHS = [120, 150, 180, 200, 230, 260, 300, 340, 190];

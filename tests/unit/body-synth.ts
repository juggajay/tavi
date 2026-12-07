// Made-up fingertip recordings for the morning check's tests: a pulse wave of known beats, sampled the way a phone's
// camera does (a frame every 1/fps s, each a few ms early or late), with noise, a slow drift and clipping when asked.
import { readFileSync } from "node:fs";
import type { PulseInput } from "../../src/body/shape.js";

export function random(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function normal(next: () => number) { return Math.sqrt(-2 * Math.log(Math.max(1e-12, next()))) * Math.cos(2 * Math.PI * next()); }

export type Synth = {
  bpm?: number; intervals?: number[]; seconds?: number; fps?: number; jitter?: number; noise?: number;
  drift?: number; clipRed?: boolean; seed?: number; amp?: number;
  /** Times (ms) when the finger is off: the picture goes bright and jumpy. */
  off?: [number, number][];
  /** Times (ms) with no frames at all. */
  gap?: [number, number];
  pure?: "noise";
  /** A beat shaped like a real fingertip pulse: a quick rise, a slower fall and a dicrotic notch. */
  real?: boolean;
  /** Breathing: the baseline wanders this many levels, and the beat's size this fraction, at 15 breaths a minute. */
  wander?: number; swell?: number;
  /** This share of frames never arrives (a busy phone). */
  drop?: number;
  /** Whole levels, as a camera with a small patch gives. */
  whole?: boolean;
};
/** The shape of one beat as a dip in brightness: a quick main wave and a small later one. */
export function beatShape(dt: number) {
  return Math.exp(-0.5 * ((dt - 130) / 70) ** 2) + 0.22 * Math.exp(-0.5 * ((dt - 420) / 80) ** 2);
}
/** A real fingertip pulse, as a dip: rising in about 120 ms, falling over half a second, with a notch and a second wave. */
export function realShape(dt: number) {
  const top = 150;
  const main = dt < top ? Math.exp(-0.5 * ((dt - top) / 50) ** 2) : Math.exp(-0.5 * ((dt - top) / 130) ** 2);
  return main + 0.3 * Math.exp(-0.5 * ((dt - 470) / 70) ** 2);
}
export function synth(o: Synth = {}): { input: PulseInput; beats: number[]; intervals: number[] } {
  const next = random(o.seed ?? 7);
  const seconds = o.seconds ?? 60, fps = o.fps ?? 30, jitter = o.jitter ?? 0, noise = o.noise ?? 0, amp = o.amp ?? 1;
  const intervals: number[] = [];
  const beats: number[] = [];
  let at = 250;
  for (let i = 0; at < seconds * 1000 + 2000; i++) {
    beats.push(at);
    const iv = o.intervals ? o.intervals[i % o.intervals.length] : 60000 / (o.bpm ?? 60);
    intervals.push(iv); at += iv;
  }
  const t: number[] = [], r: number[] = [], g: number[] = [], b: number[] = [];
  const clamp = (v: number) => Math.max(0, Math.min(255, o.whole ? Math.round(v) : v));
  for (let k = 0; ; k++) {
    const time = k * 1000 / fps + (jitter ? (next() * 2 - 1) * jitter : 0);
    if (time > seconds * 1000) break;
    if (o.gap && time >= o.gap[0] && time < o.gap[1]) continue;
    if (o.drop && next() < o.drop) continue;
    let wave = 0;
    const shape = o.real ? realShape : beatShape;
    for (const beat of beats) { const dt = time - beat; if (dt > -400 && dt < 1500) wave += shape(dt); }
    const breath = 2 * Math.PI * 0.25 * time / 1000;
    if (o.swell) wave *= 1 + o.swell * Math.sin(breath + 0.5);
    const drift = (o.drift ? o.drift * (1 - Math.exp(-time / 20000)) : 0) + (o.wander ? o.wander * Math.sin(breath) : 0);
    const off = o.off?.some(([a, z]) => time >= a && time < z);
    const n = () => normal(next) * noise;
    if (o.pure === "noise") { t.push(Math.max(0, time)); r.push(clamp(180 + normal(next) * 2)); g.push(clamp(60 + normal(next) * 2)); b.push(clamp(40 + normal(next) * 2)); continue; }
    t.push(Math.max(0, time));
    if (off) { r.push(clamp(150 + normal(next) * 40)); g.push(clamp(140 + normal(next) * 40)); b.push(clamp(130 + normal(next) * 40)); continue; }
    r.push(clamp((o.clipRed ? 262 : 200) - 4 * amp * wave + drift + n()));
    g.push(clamp(60 - 1.5 * amp * wave + drift * 0.3 + n()));
    b.push(clamp(35 - 0.6 * amp * wave + drift * 0.2 + n()));
  }
  // A recording keeps its frames in time order even when the camera's times wobble.
  const order = t.map((_, i) => i).sort((x, y) => t[x] - t[y]);
  const pick = (v: number[]) => order.map(i => v[i]);
  return { input: { kind: "pulse", segments: [{ t: pick(t), r: pick(r), g: pick(g), b: pick(b) }], fps, torch: !!o.clipRed, device: "Test phone" }, beats, intervals };
}
/**
 * A real recording from ppg-js (MIT, copyright 2021 Marko Lalovic; see public/THIRD-PARTY.md): an iPhone at 60 frames
 * a second with the torch on, kept in tests/fixtures/body as frame times and mean colours only.
 */
export type Frames = { t: number; r: number; g: number; b: number }[];
export function ppgJsRecording(name: "iphone-200s" | "iphone-195s-slow-breathing"): Frames {
  const data = JSON.parse(readFileSync(new URL(`../fixtures/body/ppg-js-${name}.json`, import.meta.url), "utf8")) as { t: number[]; r: number[]; g: number[]; b: number[] };
  return data.t.map((t, i) => ({ t, r: data.r[i], g: data.g[i], b: data.b[i] }));
}
/**
 * The phone's own steps over a recording, as ui/src/shared/checks/pulse.ts takes them: covered for 2 s, settled for 5 s,
 * then recorded until `recordMs` have been kept; off for more than 2 s, or a gap in the frames over 0.5 s, ends a run.
 */
export function asPhone(frames: Frames, recordMs = Infinity): { input: PulseInput; end: number } {
  const covered = (s: Frames[number]) => s.r >= 60 && s.r > 1.3 * s.g && s.r > 1.3 * s.b;
  const segments: PulseInput["segments"] = [];
  let phase: "cover" | "settle" | "record" = "cover", since = 0, offSince = 0, offAt = -1, recorded = 0, last = -Infinity, end = 0;
  let run: PulseInput["segments"][number] | null = null;
  const close = (upTo?: number) => {
    if (!run) return;
    const n = upTo ?? run.t.length, kept = { t: run.t.slice(0, n), r: run.r.slice(0, n), g: run.g.slice(0, n), b: run.b.slice(0, n) };
    if (kept.t.length > 1) { recorded += kept.t[kept.t.length - 1] - kept.t[0]; segments.push(kept); end = kept.t[kept.t.length - 1]; }
    run = null;
  };
  for (const s of frames) {
    if (recorded >= recordMs) break;
    if (phase === "record" && s.t - last > 500) { close(); phase = "cover"; since = 0; }
    last = s.t;
    const on = covered(s);
    if (phase === "cover") { if (!on) { since = 0; continue; } since ||= s.t; if (s.t - since >= 2000) { phase = "settle"; since = s.t; } continue; }
    if (phase === "settle") { if (!on) { phase = "cover"; since = 0; continue; } if (s.t - since >= 5000) { phase = "record"; run = { t: [], r: [], g: [], b: [] }; offSince = 0; } continue; }
    run!.t.push(s.t); run!.r.push(s.r); run!.g.push(s.g); run!.b.push(s.b);
    if (!on) { if (!offSince) { offSince = s.t; offAt = run!.t.length - 1; } if (s.t - offSince > 2000) { close(offAt); phase = "cover"; since = 0; } }
    else offSince = 0;
    if (run && recorded + (run.t[run.t.length - 1] - run.t[0]) >= recordMs) close();
  }
  close();
  return { input: { kind: "pulse", segments, fps: 60, torch: true, device: "" }, end };
}

/** The figures the made-up beats really have, over the beats inside the recording. */
export function truth(s: { beats: number[]; intervals: number[] }, seconds = 60) {
  const inside = s.intervals.filter((_, i) => s.beats[i + 1] !== undefined && s.beats[i + 1] <= seconds * 1000);
  const diffs = inside.slice(1).map((v, i) => v - inside[i]);
  const sorted = [...inside].sort((a, b) => a - b), h = sorted.length >> 1;
  const med = sorted.length % 2 ? sorted[h] : (sorted[h - 1] + sorted[h]) / 2;
  return { pulse: Math.round(60000 / med), rmssd: Math.sqrt(diffs.reduce((s, d) => s + d * d, 0) / Math.max(1, diffs.length)) };
}

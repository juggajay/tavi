// The body scan's measuring engine: stage 0 (the scene), stage 1 (front and side profiles), stage 2 (girths from the
// whole turn) and stage 3 (a small model to look at), each usable without the next. Pure: a scan in the contract's
// internal shape in, figures out; numbers only, worked out here in code. It runs in a worker (worker.ts) so the server
// stays responsive; progress goes from 0 to 1.
import { stage0, type Ground } from "./scene.js";
import { stage1, type Figure, type Landmarks, type Outline } from "./profile.js";
import type { Scan } from "./shape.js";

export const ENGINE_VERSION = 1;
export type Girth = { cm: number | null; seen: number; agree: number; withheld?: string; area_cm2?: number };
export type Measured = {
  ok: true; engine: number; ms: number;
  height: Figure;
  landmarks: Landmarks;
  widths: Record<string, Figure>;
  depths: Record<string, Figure>;
  girths: Record<string, Girth>;
  volumes: Record<string, number>;
  outlines: { front: Outline; side: Outline };
  frames: { total: number; usable: number; front: number; side: number; turned: number | null };
  quality: "good" | "fair" | "poor";
  notes: string[];
};
export type Refused = { ok: false; engine: number; ms: number; why: string; notes: string[] };
export type Result = Measured | Refused;
export type Extra = (scan: Scan, s0: Extract<ReturnType<typeof stage0>, { ok: true }>, s1: Exclude<ReturnType<typeof stage1>, { why: string }>, progress: (p: number) => void) => { girths: Record<string, Girth>; volumes: Record<string, number>; turned: number | null; notes: string[] };

/** Measure a scan: stages 0 and 1, then stage 2 when given (girth.ts adds it; kept apart so each stage stands alone). */
export function measure(scan: Scan, progress: (p: number) => void = () => undefined, more?: Extra): Result {
  const t0 = Date.now();
  const s0 = stage0(scan, p => progress(p * 0.6));
  if (!s0.ok) return { ok: false, engine: ENGINE_VERSION, ms: Date.now() - t0, why: s0.why, notes: [...scan.notes] };
  const s1 = stage1(scan, s0.ground as Ground, s0.background, s0.frames, s0.height.cm, s0.axis);
  progress(0.7);
  if ("why" in s1) return { ok: false, engine: ENGINE_VERSION, ms: Date.now() - t0, why: s1.why, notes: [...scan.notes, ...s0.notes] };
  const extra = more ? more(scan, s0, s1, p => progress(0.7 + 0.3 * p)) : { girths: {}, volumes: {}, turned: null, notes: [] };
  progress(1);
  const spreadTop = Math.max(0, ...Object.values(s1.widths).map(f => f!.spread), ...Object.values(s1.depths).map(f => f!.spread));
  const quality = s1.front.length >= 6 && s1.side.length >= 4 && spreadTop < 1 ? "good" : s1.front.length >= 3 && s1.side.length >= 2 && spreadTop < 2 ? "fair" : "poor";
  return {
    ok: true, engine: ENGINE_VERSION, ms: Date.now() - t0,
    height: { cm: Math.round(s0.height.cm * 10) / 10, spread: Math.round(s0.height.spread * 10) / 10, n: s0.height.frames },
    landmarks: s1.landmarks, widths: s1.widths as Record<string, Figure>, depths: s1.depths as Record<string, Figure>,
    girths: extra.girths, volumes: extra.volumes, outlines: s1.outlines,
    frames: { total: scan.frames.length, usable: s0.usable, front: s1.front.length, side: s1.side.length, turned: extra.turned },
    quality, notes: [...scan.notes, ...s0.notes, ...s1.notes, ...extra.notes],
  };
}

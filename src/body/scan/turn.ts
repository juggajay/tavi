// How far he has turned in each frame. His arms are held out to his sides, in the plane of his shoulders, so the points
// of his arms (between his hands and his armpits, well outside his trunk) lie along one line through the turning axis
// when seen from above: that line's direction is his turn, to within a half turn. Doubling each point's angle before
// averaging makes the two arms agree and lets an error in where the axis lies cancel between them. The half-turn
// ambiguity is settled by following the frames in time from the start, where he faces the camera. Pure functions.
import type { Ground } from "./scene.js";
import type { Scan } from "./shape.js";

export type ArmAngle = { psi: number; strength: number; points: number };
/** The line of his arms in one frame (degrees, -90 to 90, 0 when facing the camera), or null when they can't be seen. */
export function armAngle(depth: Float32Array, mask: Uint8Array, scan: Pick<Scan, "width" | "height">, g: Ground, R: { rx: Float32Array; ry: Float32Array; rz: Float32Array }, axis: { lateral: number; forward: number }, heightCm: number): ArmAngle | null {
  const W = scan.width, H = scan.height, lo = 0.50 * heightCm / 100, hi = 0.74 * heightCm / 100, step = W > 300 ? 2 : 1;
  let c = 0, s = 0, wsum = 0, n = 0;
  for (let v = 0; v < H; v += step) for (let u = 0; u < W; u += step) {
    const i = v * W + u; if (!mask[i]) continue;
    const d = depth[i], h = g.camHeight + d * R.ry[i];
    if (h < lo || h > hi) continue;
    const dx = d * R.rx[i] - axis.lateral, dz = d * R.rz[i] - axis.forward, r = Math.hypot(dx, dz);
    if (r < 0.27 || r > 0.95) continue;
    const phi = Math.atan2(dz, dx);
    c += r * Math.cos(2 * phi); s += r * Math.sin(2 * phi); wsum += r; n++;
  }
  if (n < 12 || wsum <= 0) return null;
  return { psi: 0.5 * Math.atan2(s, c) * 180 / Math.PI, strength: Math.hypot(c, s) / wsum, points: n };
}
/** The turn through the frames (degrees, from about 0 at the start), each frame's line of arms followed in time so no
 * step jumps more than a quarter turn. null for a frame whose arms couldn't be seen (filled from its neighbours). */
export function unwrapTurn(psis: (number | null)[]): (number | null)[] {
  const out: (number | null)[] = [];
  let last: number | null = null;
  for (const p of psis) {
    if (p === null) { out.push(null); continue; }
    if (last === null) { last = p; out.push(p); continue; }
    let a = p;
    while (a - last > 90) a -= 180;
    while (a - last < -90) a += 180;
    out.push(a); last = a;
  }
  // fill the gaps between seen frames by straight lines in time (and hold at the ends)
  const seen = out.map((a, i) => a === null ? -1 : i).filter(i => i >= 0);
  if (!seen.length) return out;
  return out.map((a, i) => {
    if (a !== null) return a;
    const before = [...seen].reverse().find(j => j < i), after = seen.find(j => j > i);
    if (before === undefined) return out[after!];
    if (after === undefined) return out[before];
    return out[before]! + (out[after]! - out[before]!) * (i - before) / (after - before);
  });
}
/** Folded to how far from facing (0) or side-on (90) a turn is: 0 to 90. */
export const fromFacing = (deg: number) => { const a = ((deg % 180) + 180) % 180; return Math.min(a, 180 - a); };

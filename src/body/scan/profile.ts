// Stage 1 of the body scan: front and side profiles. Each usable frame's outline is read row by row, its edges to a
// fraction of a pixel (a reading on an edge is a mixture of the person and the room behind, so how far it lies between
// the two says how much of the pixel he covers). Frames facing the camera (the still phases, or with none the frames
// where the hips and chest are widest) give widths; side-on frames (narrowest) give depths. Each landmark's height is
// found from his own profile (the crotch where the legs join, the armpit where the arms leave the trunk, the hips
// widest below the waist, the waist narrowest between them, the neck narrowest above the shoulders), and each figure is
// averaged over the frames with its spread. Pure functions over stage 0's result.
import { edgeShare, ray, rays, sideOf, type FrameScene, type Ground, type Side } from "./scene.js";
import { dot, type Scan } from "./shape.js";
import { armAngle, fromFacing, unwrapTurn } from "./turn.js";

/** One run of his pixels along a row: its edges as lateral positions at 1 m forward (so x Z for metres), the row's
 * height slope (height = camera height + Z x eta), and the mean depth of its middle fifth (the nearest part). The
 * readings outward from each end are kept, so an edge can be found again for a known surface depth. Ends are kept as
 * the pixel's column (u). */
export type Run = { l: number; r: number; near: number; nearN: number; left: Side; right: Side };
export type Row = { v: number; eta: number; runs: Run[] };
export type FrameRows = { i: number; rows: Row[]; at: (u: number, v: number) => { l: number; eta: number }; fwd: (u: number, v: number) => number };
export type Figure = { cm: number; spread: number; n: number };
export type Landmarks = { crotch: number; hips: number; waist: number; armpit: number; chest: number; shoulders: number; neck: number; thigh: number; calf: number };
export type Outline = { h: number; l: number; r: number }[];
export type Stage1 = {
  height: Figure;
  landmarks: Landmarks;
  widths: Partial<Record<"shoulders" | "chest" | "waist" | "hips" | "neck" | "thigh_l" | "thigh_r" | "calf_l" | "calf_r", Figure>>;
  depths: Partial<Record<"chest" | "waist" | "hips" | "neck" | "thigh" | "calf", Figure>>;
  front: number[]; side: number[];
  /** Each usable frame's turn from the line of its arms (degrees from facing at the start), null where unseen. */
  turns: { i: number; deg: number | null }[];
  axis: { lateral: number; forward: number };
  outlines: { front: Outline; side: Outline };
  notes: string[];
  /** Every usable frame's rows (stage 2 reads the outline's edges at many heights from them). */
  rows: Map<number, FrameRows>;
};

const valid = (d: number) => d > 0.2 && d < 9 && Number.isFinite(d);
const median = (xs: number[]) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs: number[]) => { if (xs.length < 2) return 0; const m = mean(xs); return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1)); };
/** A figure from several frames: readings further than 3 robust spreads from the middle left out (a frame caught
 * mid-movement, a hole on an edge), then the mean and the standard deviation. */
export const figure = (all: number[]): Figure => {
  const m = median(all), mad = Math.max(0.3, 1.4826 * median(all.map(x => Math.abs(x - m))));
  const xs = all.filter(x => Math.abs(x - m) <= 3 * mad);
  return { cm: Math.round(mean(xs) * 10) / 10, spread: Math.round(sd(xs) * 10) / 10, n: xs.length };
};

/** A frame's rows: each run of his pixels with its edges found to a fraction of a pixel. */
export function frameRows(depth: Float32Array, mask: Uint8Array, bg: Float32Array, scan: Pick<Scan, "width" | "height" | "intrinsics">, g: Ground, i: number): FrameRows {
  const W = scan.width, H = scan.height, k = scan.intrinsics, rows: Row[] = [], maxGap = Math.max(8, Math.round(k.fx * 0.06));
  // lateral and height slope at 1 m forward, for a point on the row
  const at = (u: number, v: number) => { const r = ray(k, u, v), f = dot(r, g.fwd); return { l: dot(r, g.lat) / f, eta: dot(r, g.up) / f }; };
  for (let v = 0; v < H; v++) {
    const base = v * W;
    const spans: [number, number][] = [];
    let u = 0;
    while (u < W) {
      if (!mask[base + u]) { u++; continue; }
      let e = u;
      for (;;) {
        while (e + 1 < W && mask[base + e + 1]) e++;
        // bridge a gap inside his outline: a hole, or the edge where one part of him lies in front of another (an arm
        // across the trunk). A gap that shows the room behind (well beyond both sides) is a real gap.
        let j = e + 1;
        while (j < W && j <= e + maxGap && !mask[base + j]) j++;
        if (!(j < W && mask[base + j])) break;
        const far = Math.max(depth[base + e], depth[base + j]) + 0.25;
        let holes = 0, room = false;
        for (let p = e + 1; p < j; p++) { const d = depth[base + p]; if (!valid(d)) holes++; else if (d > far) room = true; }
        if (room || holes > 2) break;
        e = j;
      }
      spans.push([u, e]); u = e + 1;
    }
    if (!spans.length) continue;
    const runs: Run[] = [];
    for (const [u0, u1] of spans) {
      // outward from each end: the readings up to the next run (at most 14), and the room's depth beyond the edge (the
      // first steady reading well behind him; else the room seen there in other frames)
      const side = (from: number, step: number): Side => ({ ...sideOf(depth, mask, bg, base + from, step, step < 0 ? from : W - 1 - from), end: from });
      const left = side(u0, -1), right = side(u1, 1);
      const ul = u0 - 0.5 - edgeShare(left, left.fg), ur = u1 + 0.5 + edgeShare(right, right.fg);
      // the middle fifth's mean depth: the nearest part of a round section
      const m0 = Math.round(u0 + (u1 - u0) * 0.4), m1 = Math.round(u0 + (u1 - u0) * 0.6);
      let s = 0, n = 0;
      for (let p = m0; p <= m1; p++) { const d = depth[base + p]; if (valid(d) && mask[base + p]) { s += d * dot(ray(k, p, v), g.fwd); n++; } }
      runs.push({ l: at(ul, v).l, r: at(ur, v).l, near: n ? s / n : NaN, nearN: n, left, right });
    }
    rows.push({ v, eta: at((spans[0][0] + spans[spans.length - 1][1]) / 2, v).eta, runs });
  }
  return { i, rows, at, fwd: (u: number, v: number) => dot(ray(k, u, v), g.fwd) };
}
/** The trunk's edges again with its outline taken at forward distance Z (a round section's outline lies at its middle's
 * depth), so readings of him behind a nearer part (an arm across the trunk) count whole. */
export function trunkEdges(fr: FrameRows, row: Row, run: Run, Z: number) {
  const fgL = Z / fwdOf(fr, run.left.end, row.v), fgR = Z / fwdOf(fr, run.right.end, row.v);
  const ul = run.left.end - 0.5 - edgeShare(run.left, Math.max(fgL, run.left.fg)), ur = run.right.end + 0.5 + edgeShare(run.right, Math.max(fgR, run.right.fg));
  return [fr.at(ul, row.v).l, fr.at(ur, row.v).l] as [number, number];
}
const fwdOf = (fr: FrameRows, u: number, v: number) => fr.fwd(u, v);

/** At forward distance Z: the row's height (m) and the run containing (or the runs beside) a lateral position. */
export const heightOf = (g: Ground, row: Row, Z: number) => g.camHeight + Z * row.eta;
export function around(row: Row, x1: number) {
  const inside = row.runs.find(r => r.l <= x1 && r.r >= x1);
  if (inside) return { centre: inside, left: [...row.runs].reverse().find(r => r.r < inside.l) ?? null, right: row.runs.find(r => r.l > inside.r) ?? null };
  return { centre: null, left: [...row.runs].reverse().find(r => r.r < x1) ?? null, right: row.runs.find(r => r.l > x1) ?? null };
}
/** A frame's profile: for each height (cm, 0.5 cm steps) the trunk's edges, or each leg's, in metres at distance Z. */
type Slice = { h: number; centre?: [number, number]; legL?: [number, number]; legR?: [number, number]; gapL?: number; gapR?: number; armL?: boolean; armR?: boolean; nearC?: number; nearL?: number; nearR?: number };
function slices(g: Ground, fr: FrameRows, Z: number, axisLat: number): Slice[] {
  const x1 = axisLat / Z, out: Slice[] = [];
  for (const row of fr.rows) {
    const a = around(row, x1), s: Slice = { h: 100 * heightOf(g, row, Z) };
    if (a.centre) {
      const [l, r] = trunkEdges(fr, row, a.centre, Z);
      s.centre = [l * Z, r * Z]; s.nearC = a.centre.near;
      if (a.left) { s.gapL = (a.centre.l - a.left.r) * Z; s.armL = true; }
      if (a.right) { s.gapR = (a.right.l - a.centre.r) * Z; s.armR = true; }
    } else {
      if (a.left) { s.legL = [a.left.l * Z, a.left.r * Z]; s.nearL = a.left.near; }
      if (a.right) { s.legR = [a.right.l * Z, a.right.r * Z]; s.nearR = a.right.near; }
      if (a.left && a.right) s.gapL = (a.right.l - a.left.r) * Z;
    }
    out.push(s);
  }
  return out.sort((p, q) => p.h - q.h);
}
/** A value at height h (cm) from a frame's slices, linear between the two rows around it that both have it. */
function valueAt(sl: Slice[], h: number, get: (s: Slice) => number | undefined) {
  let lo: Slice | null = null, hi: Slice | null = null;
  for (const s of sl) { if (s.h <= h) lo = s; else { hi = s; break; } }
  const a = lo ? get(lo) : undefined, b = hi ? get(hi) : undefined;
  if (a !== undefined && b !== undefined) { const t = (h - lo!.h) / (hi!.h - lo!.h || 1); return a + (b - a) * t; }
  if (a !== undefined && lo && h - lo.h < 1.2) return a;
  if (b !== undefined && hi && hi.h - h < 1.2) return b;
  return undefined;
}
const widthC = (s: Slice) => s.centre ? s.centre[1] - s.centre[0] : undefined;

/** Where a gap closes going up (the first time it closes for good after being open for a few rows): the gap's last few
 * readings, straight-line extended to nothing. */
function closesAt(sl: Slice[], gap: (s: Slice) => number | undefined, from: number, to: number) {
  const seen = sl.filter(s => s.h >= from && s.h <= to);
  const open = (k: number) => k < seen.length && gap(seen[k]) !== undefined && gap(seen[k])! > 0;
  let lastGap = -1, streak = 0;
  for (let k = 0; k < seen.length; k++) {
    if (open(k)) { streak++; lastGap = k; continue; }
    if (streak >= 3 && !open(k + 1) && !open(k + 2)) break;
    if (streak < 3) streak = 0;
  }
  if (lastGap < 0) return null;
  const pts = seen.slice(Math.max(0, lastGap - 4), lastGap + 1).filter(s => gap(s) !== undefined).map(s => [s.h, gap(s)!] as const);
  const top = seen[lastGap].h, above = seen[lastGap + 1]?.h ?? top + 1;
  if (pts.length < 3) return top;
  const mh = mean(pts.map(p => p[0])), mg = mean(pts.map(p => p[1]));
  const slope = pts.reduce((a, p) => a + (p[0] - mh) * (p[1] - mg), 0) / (pts.reduce((a, p) => a + (p[0] - mh) ** 2, 0) || 1);
  if (slope >= 0) return top;
  return Math.min(above, Math.max(top, mh - mg / slope));
}

/** Stage 1 from stage 0's frames. depthOf(i): the frame's depth again. */
export function stage1(scan: Scan, g: Ground, bg: Float32Array, frames: FrameScene[], heightCm: number, axis0: { lateral: number; forward: number }): Stage1 | { why: string } {
  const notes: string[] = [];
  const usable = frames.filter(f => f.usable && f.mask);
  const rowsOf = new Map<number, FrameRows>();
  for (const f of usable) rowsOf.set(f.i, frameRows(scan.frames.find(x => x.i === f.i)!.depth(), f.mask!, bg, scan, g, f.i));
  const H = heightCm;
  // the trunk's width in angle at the hips and the chest, per frame: widest are facing (or backing onto) the camera
  const Z0 = axis0.forward, x0 = axis0.lateral;
  const angular = (fr: FrameRows, hCm: number) => { const s = slices(g, fr, Z0, x0); const w = valueAt(s, hCm, widthC); return w === undefined ? undefined : w / Z0; };
  const refs = [0.53 * H, 0.71 * H];
  const score = new Map<number, number>();
  for (const f of usable) { const ws = refs.map(h => angular(rowsOf.get(f.i)!, h)); if (ws.every(w => w !== undefined)) score.set(f.i, ws.reduce((a, b) => a + b!, 0)); }
  if (score.size < 10) return { why: "The outline could not be read in enough frames." };
  // each frame's turn from the line of his arms; facing frames within 8 degrees of facing or backing onto the camera,
  // side-on within 8 degrees of side-on, both standing still (not mid-step)
  const R = rays(scan, g);
  const psis = usable.map(f => armAngle(scan.frames.find(x => x.i === f.i)!.depth(), f.mask!, scan, g, R, axis0, heightCm));
  const seenArms = psis.filter(p => p && p.strength > 0.5).length;
  const turn = unwrapTurn(psis.map(p => p && p.strength > 0.5 ? p.psi : null));
  const turnOf = new Map(usable.map((f, k) => [f.i, turn[k]]));
  let front: number[], side: number[];
  if (seenArms >= usable.length * 0.6) {
    const still = (k: number) => [k - 1, k + 1].every(j => j < 0 || j >= turn.length || Math.abs(turn[j]! - turn[k]!) < 5);
    front = usable.filter((f, k) => turn[k] !== null && fromFacing(turn[k]!) < 8 && still(k) && score.has(f.i)).map(f => f.i);
    side = usable.filter((f, k) => turn[k] !== null && Math.abs(fromFacing(turn[k]!) - 90) < 8 && still(k) && score.has(f.i)).map(f => f.i);
  } else {
    notes.push("Your arms could not be followed through the turn, so facing and side-on frames were picked by width.");
    const values = [...score.values()], top = Math.max(...values), low = Math.min(...values);
    front = [...score].filter(([, s]) => s >= top - 0.03 * (top - low) - 0.005 * top).map(([i]) => i);
    side = [...score].filter(([, s]) => s <= low + 0.03 * (top - low) + 0.005 * low).map(([i]) => i);
  }
  const stills = usable.filter(f => f.phase === "still" && score.has(f.i)).map(f => f.i);
  if (stills.length >= 4) front = [...new Set([...stills, ...front])];
  if (front.length < 2 || side.length < 2) return { why: "Not enough frames facing the camera and side-on. Turn in small steps and pause a moment at each." };
  // the side's depth in angle at the reference heights, then each facing frame's distance from its nearest part
  const sideAng = (hCm: number) => median(side.map(i => angular(rowsOf.get(i)!, hCm)).filter((x): x is number => x !== undefined));
  const zRefs = [0.50 * H, 0.56 * H, 0.62 * H];
  const zOf = new Map<number, number>();
  for (const i of front) {
    const sl = slices(g, rowsOf.get(i)!, Z0, x0), zs: number[] = [];
    for (const h of zRefs) { const near = valueAt(sl, h, s => s.nearC); const a = sideAng(h); if (near !== undefined && Number.isFinite(near) && Number.isFinite(a)) zs.push(near / (1 - a / 2)); }
    if (zs.length) zOf.set(i, mean(zs));
  }
  const Zaxis = zOf.size ? median([...zOf.values()]) : Z0;
  const axis = { lateral: x0, forward: Zaxis };
  if (Math.abs(Zaxis - Z0) > 0.25) notes.push("The turning axis was hard to place; the figures may be a little off.");
  const frontZ = front.map(i => zOf.get(i) ?? Zaxis);
  const isBack = (i: number) => { const t = turnOf.get(i); if (t === null || t === undefined) return false; const a = ((t % 360) + 360) % 360; return a > 90 && a < 270; };
  const frontSlices = front.map((i, k) => slices(g, rowsOf.get(i)!, frontZ[k], x0));
  const sideSlices = side.map(i => slices(g, rowsOf.get(i)!, Zaxis, x0));
  // landmarks, from the facing frames
  const crotch = median(frontSlices.map(sl => closesAt(sl, s => s.centre ? undefined : s.gapL, 0.30 * H, 0.65 * H)).filter((x): x is number => x !== null));
  if (!Number.isFinite(crotch)) return { why: "Where your legs join could not be found. Stand with your feet a little apart." };
  const pits = frontSlices.map(sl => { const l = closesAt(sl, s => s.armL ? s.gapL : undefined, 0.60 * H, 0.90 * H), r = closesAt(sl, s => s.armR ? s.gapR : undefined, 0.60 * H, 0.90 * H); return l !== null && r !== null ? (l + r) / 2 : l ?? r; }).filter((x): x is number => x !== null);
  const armpit = median(pits);
  if (!Number.isFinite(armpit)) return { why: "Your arms could not be told apart from your body. Hold them out from your sides a little." };
  const profile = (sls: Slice[][], get: (s: Slice) => number | undefined) => (h: number) => { const xs = sls.map(sl => valueAt(sl, h, get)).filter((x): x is number => x !== undefined); return xs.length >= Math.max(1, sls.length / 2) ? mean(xs) : undefined; };
  const frontW = profile(frontSlices, widthC);
  const extreme = (from: number, to: number, f: (h: number) => number | undefined, want: 1 | -1) => {
    let best: number | null = null, bv = want > 0 ? -Infinity : Infinity;
    for (let h = from; h <= to; h += 0.5) { const w = f(h); if (w === undefined) continue; if (want > 0 ? w > bv : w < bv) { bv = w; best = h; } }
    // the middle of the flat top (or bottom): every height within 2 mm of the best
    if (best === null) return null;
    const near: number[] = [];
    for (let h = from; h <= to; h += 0.5) { const w = f(h); if (w !== undefined && Math.abs(w - bv) < 0.002) near.push(h); }
    return near.length ? (Math.min(...near.filter(h => Math.abs(h - best!) < 6)) + Math.max(...near.filter(h => Math.abs(h - best!) < 6))) / 2 : best;
  };
  const hips = extreme(crotch + 1, crotch + 0.12 * H, frontW, 1);
  // the chest: just below the armpits (3% of his height, about 5 cm), where held-out arms are clear of the trunk
  const chest = armpit - 0.03 * H;
  // the waist: narrowest between the hips and the ribs; with no narrowing inside that range (a round middle), the
  // navel's usual place, 47% of the way from the crotch to the armpit
  const lo = hips === null ? null : hips + 0.03 * H, hi = armpit - 0.06 * H;
  let waist = lo === null ? null : extreme(lo, hi, frontW, -1);
  if (waist !== null && lo !== null && (waist - lo < 2 || hi - waist < 2)) { waist = crotch + 0.47 * (armpit - crotch); notes.push("No narrowing at the waist: it was taken at the navel's usual height."); }
  // the neck: narrowest across and front to back together (just above it the head widens front to back first)
  const sideD = profile(sideSlices, widthC);
  const neck = extreme(armpit + 0.06 * H, H - 0.09 * H, h => { const w = frontW(h), d = sideD(h); return w !== undefined && d !== undefined ? w + d : undefined; }, -1);
  const legW = (side: "L" | "R") => profile(frontSlices, s => { const l = side === "L" ? s.legL : s.legR; return l ? l[1] - l[0] : undefined; });
  const calfH = extreme(0.12 * H, 0.27 * H, h => { const a = legW("L")(h), b = legW("R")(h); return a !== undefined && b !== undefined ? a + b : undefined; }, 1);
  if (hips === null || waist === null || neck === null || calfH === null) return { why: "The outline's landmarks could not all be found." };
  const landmarks: Landmarks = { crotch, hips, waist, armpit, chest, shoulders: armpit + 0.02 * H, neck, thigh: crotch - 0.03 * H, calf: calfH };
  // figures: each facing frame's width, each side frame's depth, at the landmark heights; the slight perspective
  // widening of a round section corrected with the other view's half
  const perFrame = (sls: Slice[][], h: number, get: (s: Slice) => number | undefined) => sls.map(sl => valueAt(sl, h, get)).filter((x): x is number => x !== undefined);
  const widths: Stage1["widths"] = {}, depths: Stage1["depths"] = {};
  const trunk = { chest, waist, hips, neck } as const;
  for (const [name, h] of Object.entries(trunk) as [keyof typeof trunk, number][]) {
    const w = perFrame(frontSlices, h, widthC), d = perFrame(sideSlices, h, widthC);
    if (!w.length || !d.length) continue;
    const a = mean(w) / 2, b = mean(d) / 2;
    widths[name] = figure(w.map(x => 100 * x * Math.sqrt(Math.max(0, 1 - (b / Zaxis) ** 2))));
    depths[name] = figure(d.map(x => 100 * x * Math.sqrt(Math.max(0, 1 - (a / Zaxis) ** 2))));
  }
  const sh = perFrame(frontSlices, landmarks.shoulders, widthC);
  if (sh.length) widths.shoulders = figure(sh.map(x => 100 * x));
  // legs: each leg in the facing frames at its own distance (its nearest part plus its half depth); in side-on frames the
  // near leg hides the far one, at its nearest part plus its half width
  for (const [name, h] of [["thigh", landmarks.thigh], ["calf", landmarks.calf]] as const) {
    const sideRaw = sideSlices.map(sl => ({ w: valueAt(sl, h, widthC) ?? valueAt(sl, h, s => s.legL ? s.legL[1] - s.legL[0] : undefined), near: valueAt(sl, h, s => s.nearC ?? s.nearL) }));
    for (const personSide of ["l", "r"] as const) {
      // his left leg is on the picture's right when he faces the camera, on its left when his back is to it (the turn
      // counts from facing at the start); each facing frame's leg width as an angle (read at that frame's own distance)
      const raw = frontSlices.map((sl, k) => {
        const legSide = (personSide === "l") !== isBack(front[k]) ? "R" : "L";
        const w = valueAt(sl, h, s => { const l = legSide === "L" ? s.legL : s.legR; return l ? l[1] - l[0] : undefined; });
        return { w: w === undefined ? undefined : w / frontZ[k] * Zaxis, near: valueAt(sl, h, s => legSide === "L" ? s.nearL : s.nearR) };
      });
      const ok = raw.filter(x => x.w !== undefined && x.near !== undefined && Number.isFinite(x.near)) as { w: number; near: number }[];
      const sok = sideRaw.filter(x => x.w !== undefined && x.near !== undefined && Number.isFinite(x.near)) as { w: number; near: number }[];
      if (!ok.length) continue;
      // first guesses at the axis distance, then each at its own distance, three times
      let a = mean(ok.map(x => x.w)) / 2, b = sok.length ? mean(sok.map(x => x.w)) / 2 : a;
      for (let it = 0; it < 3; it++) {
        a = mean(ok.map(x => x.w / Zaxis * (x.near + b))) / 2;
        if (sok.length) b = mean(sok.map(x => x.w / Zaxis * (x.near + a))) / 2;
      }
      widths[`${name}_${personSide}`] = figure(ok.map(x => 100 * x.w / Zaxis * (x.near + b) * Math.sqrt(Math.max(0, 1 - (b / (x.near + b)) ** 2))));
      if (sok.length && !depths[name]) depths[name] = figure(sok.map(x => 100 * x.w / Zaxis * (x.near + a) * Math.sqrt(Math.max(0, 1 - (a / (x.near + a)) ** 2))));
    }
  }
  // outlines for the apps, every 1 cm: the facing outline (the trunk, or both legs) and the side-on one, centred
  const outline = (sls: Slice[][]): Outline => {
    const out: Outline = [];
    for (let h = 1; h < H; h += 1) {
      const c = profile(sls, s => s.centre ? (s.centre[0] + s.centre[1]) / 2 - x0 : undefined)(h), w = profile(sls, widthC)(h);
      const ll = profile(sls, s => s.legL ? s.legL[0] - x0 : undefined)(h), rr = profile(sls, s => s.legR ? s.legR[1] - x0 : undefined)(h);
      if (c !== undefined && w !== undefined) out.push({ h, l: Math.round((c - w / 2) * 1000) / 10, r: Math.round((c + w / 2) * 1000) / 10 });
      else if (ll !== undefined && rr !== undefined) out.push({ h, l: Math.round(ll * 1000) / 10, r: Math.round(rr * 1000) / 10 });
    }
    return out;
  };
  return {
    height: { cm: Math.round(heightCm * 10) / 10, spread: 0, n: usable.length },
    landmarks: Object.fromEntries(Object.entries(landmarks).map(([k, v]) => [k, Math.round(v * 10) / 10])) as Landmarks,
    widths, depths, front, side, turns: usable.map(f => ({ i: f.i, deg: turnOf.get(f.i) ?? null })), axis, rows: rowsOf, outlines: { front: outline(frontSlices), side: outline(sideSlices) }, notes,
  };
}

// Stage 2 of the body scan: girths from the whole turn, and stage 3's small model to look at.
//
// A tape round a body section lies along the section's convex hull, and a convex outline's perimeter is 2 pi times the
// mean of its support function (Cauchy): h(phi), the distance from any fixed point to the outline's tangent line with
// outward normal at angle phi. Every frame's outline gives two tangent lines at each height (the rays from the camera
// through the left and right edges, found to a fraction of a pixel in stage 1); turned back by that frame's turn they
// are samples of h in his own frame. Fitted by a short Fourier series over all frames, the mean is the girth; the series
// also gives the section's area and the outline itself. This uses only where the edges are and how far he had turned:
// not the depth readings (whose bias would grow a girth by 2 pi times itself), and not where the axis is (an error there
// moves both edges of a frame the same way and cancels in the mean). Where the outline's edge is an arm or a hand in
// front of or behind the trunk (its reading far from the trunk's depth), that sample is left out. The legs: each leg's
// own edges, from frames standing still (the feet step round during a turn, so the legs are less reliable than the
// trunk). A girth whose outline is under 70% seen, or whose frames disagree, is withheld, never guessed.
import type { Extra, Girth } from "./engine.js";
import { around, heightOf, trunkEdges, type FrameRows, type Row, type Stage1 } from "./profile.js";
import type { Ground } from "./scene.js";

export type Ring = { h: number; part: "trunk" | "leg_l" | "leg_r"; pts: [number, number][] };
export type Model = { version: 1; height: number; rings: Ring[]; girths: Record<string, number>; landmarks: Record<string, number> };
type Sample = { phi: number; h: number };
export const SEEN_MIN = 0.7, AGREE_MAX = 1.5;

/** A short Fourier series fitted to samples of the support function, each 10-degree bin weighted the same; then any
 * bin standing well off the fit (an arm or a hand along the outline from those directions) is left out and it is
 * fitted again, up to three times. */
export function fitSupport(samples: Sample[], maxK = 4) {
  let kept = samples, fit = fitOnce(kept, maxK), dropped = 0;
  for (let round = 0; round < 6; round++) {
    const byBin = new Map<number, number[]>();
    for (const s of kept) { const b = binOf(s.phi), r = s.h - fit.at(s.phi); byBin.set(b, [...(byBin.get(b) ?? []), r]); }
    const med = new Map([...byBin].map(([b, rs]) => [b, [...rs].sort((x, y) => x - y)[Math.floor(rs.length / 2)]]));
    const spread = [...med.values()].map(Math.abs).sort((x, y) => x - y)[Math.floor(med.size / 2)] ?? 0;
    // an arm or a hand only ever pushes a tangent line outward, so only bins standing above the fit are left out
    const off = new Set([...med].filter(([, m]) => m > Math.min(0.025, Math.max(0.015, 2.5 * 1.4826 * spread))).map(([b]) => b));
    if (!off.size) break;
    // the worst bin only, each round (a bad bin pulls the fit and so makes its neighbours look off too)
    const worst = [...off].sort((a, b) => med.get(b)! - med.get(a)!)[0];
    kept = kept.filter(s => binOf(s.phi) !== worst); dropped++;
    fit = fitOnce(kept, maxK);
  }
  return { ...fit, droppedBins: dropped };
}
function fitOnce(samples: Sample[], maxK: number) {
  const bins = new Array(36).fill(0);
  for (const s of samples) bins[binOf(s.phi)]++;
  // a direction counts as seen when a tangent line lies within 20 degrees of it (a stepped turn gives lines every 45)
  const occupied = bins.map((b, j) => b > 0 ? j : -1).filter(j => j >= 0);
  const seen = bins.filter((_, j) => occupied.some(o => Math.min(Math.abs(o - j), 36 - Math.abs(o - j)) <= 2)).length / 36;
  // the series' order: no more than the directions seen can carry (the widest gap between them: at most a harmonic
  // whose half wave fits in it), and its higher harmonics gently damped, so a gap can't make it swing
  const sorted = [...occupied].sort((a, b) => a - b);
  let gap = sorted.length ? 36 - sorted[sorted.length - 1] + sorted[0] : 36;
  for (let k = 1; k < sorted.length; k++) gap = Math.max(gap, sorted[k] - sorted[k - 1]);
  const K = Math.max(0, Math.min(maxK, Math.floor((occupied.length - 1) / 2), Math.floor(18 / Math.max(1, gap))));
  const n = 2 * K + 1, A = Array.from({ length: n }, () => new Array(n).fill(0)), y = new Array(n).fill(0);
  const basis = (phi: number) => { const b = [1]; for (let k = 1; k <= K; k++) b.push(Math.cos(k * phi), Math.sin(k * phi)); return b; };
  let wsum = 0;
  for (const s of samples) {
    const w = 1 / bins[binOf(s.phi)], b = basis(s.phi);
    wsum += w;
    for (let i = 0; i < n; i++) { y[i] += w * b[i] * s.h; for (let j = 0; j < n; j++) A[i][j] += w * b[i] * b[j]; }
  }
  for (let k = 1; k <= K; k++) { const ridge = 1e-2 * wsum * k ** 4 / 16; A[2 * k - 1][2 * k - 1] += ridge; A[2 * k][2 * k] += ridge; }
  const c = solve(A, y);
  const at = (phi: number) => basis(phi).reduce((sum, b, i) => sum + b * c[i], 0);
  const slope = (phi: number) => { let d = 0; for (let k = 1; k <= K; k++) d += k * (-c[2 * k - 1] * Math.sin(k * phi) + c[2 * k] * Math.cos(k * phi)); return d; };
  // how well the frames agree: a robust spread of the samples about the fit (1.48 x the median absolute residual)
  const abs = samples.map(s => Math.abs(s.h - at(s.phi))).sort((a, b) => a - b);
  const rss = abs.length ? (1.4826 * abs[Math.floor(abs.length / 2)]) ** 2 * samples.length : Infinity;
  let area = Math.PI * c[0] ** 2; for (let k = 1; k <= K; k++) area += Math.PI / 2 * (1 - k * k) * (c[2 * k - 1] ** 2 + c[2 * k] ** 2);
  return { c, K, seen, perimeter: 2 * Math.PI * c[0], area, rms: samples.length ? Math.sqrt(rss / samples.length) : Infinity, at, slope, n: samples.length };
}
const binOf = (phi: number) => { const a = ((phi % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI); return Math.min(35, Math.floor(a / (Math.PI / 18))); };
function solve(A: number[][], y: number[]) {
  const n = y.length, M = A.map((r, i) => [...r, y[i]]);
  for (let i = 0; i < n; i++) {
    let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
    [M[i], M[p]] = [M[p], M[i]];
    if (Math.abs(M[i][i]) < 1e-12) { M[i][i] = 1e-12; }
    for (let r = 0; r < n; r++) if (r !== i) { const f = M[r][i] / M[i][i]; for (let k = i; k <= n; k++) M[r][k] -= f * M[i][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}
/** The outline's points from its support function (each tangent line's touching point), cm, in his own frame. */
function outlineOf(fit: ReturnType<typeof fitSupport>, n = 36): [number, number][] {
  const pts: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    const phi = 2 * Math.PI * k / n, h = fit.at(phi), d = fit.slope(phi);
    pts.push([Math.round(100 * (h * Math.cos(phi) - d * Math.sin(phi)) * 10) / 10, Math.round(100 * (h * Math.sin(phi) + d * Math.cos(phi)) * 10) / 10]);
  }
  return pts;
}

type Line = { l: number; side: -1 | 1; ok: boolean };
/** The tangent line of an edge (lateral at 1 m forward, l) as a sample: its outward normal's angle in his own frame
 * (turned back by the frame's turn) and its distance from the axis. */
function sample(l: number, side: -1 | 1, axis: { lateral: number; forward: number }, turn: number): Sample {
  const N = Math.hypot(1, l), nx = side / N, nz = -side * l / N;
  return { phi: Math.atan2(nz, nx) - turn, h: -(nx * axis.lateral + nz * axis.forward) };
}
/** Rows ordered by height with their heights, for a frame (at the axis distance). */
function byHeight(g: Ground, fr: FrameRows, Z: number) {
  return fr.rows.map(row => ({ row, h: heightOf(g, row, Z) })).sort((a, b) => a.h - b.h);
}
/** The two rows around a height (m), and how far between them it lies. */
function bracket(rows: { row: Row; h: number }[], h: number) {
  let lo = 0, hi = rows.length - 1;
  if (!rows.length || h < rows[0].h || h > rows[hi].h) return null;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (rows[m].h <= h) lo = m; else hi = m; }
  const a = rows[lo], b = rows[hi];
  return { a: a.row, b: b.row, t: b.h > a.h ? (h - a.h) / (b.h - a.h) : 0 };
}

export function girthStage() {
  let front: number[] = [], side: number[] = [], model: Model | null = null;
  const run: Extra = (_scan, s0, s1, progress) => {
    front = s1.front; side = s1.side;
    const out = stage2(s0.ground, s1, progress);
    model = out.model;
    return { girths: out.girths, volumes: out.volumes, turned: out.turned, notes: out.notes };
  };
  return { run, facing: () => front.slice(0, 2), sideOn: () => side.slice(0, 2), model: () => model };
}

/** Stage 2 (and 3) from stage 1's rows and turns. */
export function stage2(g: Ground, s1: Stage1, progress: (p: number) => void = () => undefined) {
  const Z = s1.axis.forward, axis = s1.axis, x1 = axis.lateral / Z, H = s1.height.cm, L = s1.landmarks;
  const turnOf = new Map(s1.turns.map(t => [t.i, t.deg]));
  const frames = [...s1.rows.values()].filter(fr => turnOf.get(fr.i) !== null && turnOf.get(fr.i) !== undefined);
  const notes: string[] = [];
  const ordered = [...frames].sort((a, b) => a.i - b.i);
  const still = new Set(ordered.filter((fr, k) => [k - 1, k + 1].every(j => j < 0 || j >= ordered.length || Math.abs(turnOf.get(ordered[j].i)! - turnOf.get(fr.i)!) < 5)).map(fr => fr.i));
  const rowsOf = new Map(frames.map(fr => [fr.i, byHeight(g, fr, Z)]));
  // the trunk's edges at a height, each with whether its outermost reading lies near the trunk's depth (not an arm)
  const trunkAt = (fr: FrameRows, hm: number): Line[] | null => {
    const br = bracket(rowsOf.get(fr.i)!, hm); if (!br) return null;
    const one = (row: Row) => {
      const a = around(row, x1); if (!a.centre) return null;
      const [l, r] = trunkEdges(fr, row, a.centre, Z);
      // the outermost solid reading of a round trunk lies a few cm nearer than its outline's middle depth (and up to 6
      // cm either way when turned); an arm across the outline lies 17 cm or more off it
      const near = (end: number, fg: number) => { const off = fg - Z / fr.fwd(end, row.v); return off <= 0.08 && off >= -0.16; };
      return { l, r, okL: near(a.centre.left.end, a.centre.left.fg), okR: near(a.centre.right.end, a.centre.right.fg) };
    };
    const p = one(br.a), q = one(br.b);
    if (!p || !q) { const s = br.t < 0.5 ? p : q; return s ? [{ l: s.l, side: -1, ok: s.okL }, { l: s.r, side: 1, ok: s.okR }] : null; }
    return [{ l: p.l + (q.l - p.l) * br.t, side: -1, ok: p.okL && q.okL }, { l: p.r + (q.r - p.r) * br.t, side: 1, ok: p.okR && q.okR }];
  };
  // each leg's edges at a height: separate runs, or one merged run's outer edges given to the leg on that side
  const legsAt = (fr: FrameRows, hm: number, turn: number): { r: Line[]; l: Line[] } | null => {
    const br = bracket(rowsOf.get(fr.i)!, hm); if (!br) return null;
    const row = br.t < 0.5 ? br.a : br.b, a = around(row, x1), cos = Math.cos(turn);
    // his right leg (x < 0 in his own frame) is on the picture's left while he faces the camera (cos > 0)
    const leftIsRight = cos > 0;
    if (a.centre) {
      if (Math.abs(cos) < 0.3) return null; // side-on: which leg is which can't be told
      const L1: Line = { l: a.centre.l, side: -1, ok: true }, R1: Line = { l: a.centre.r, side: 1, ok: true };
      return leftIsRight ? { r: [L1], l: [R1] } : { r: [R1], l: [L1] };
    }
    if (!a.left || !a.right) return null;
    const lRun = [{ l: a.left.l, side: -1 as const, ok: true }, { l: a.left.r, side: 1 as const, ok: true }], rRun = [{ l: a.right.l, side: -1 as const, ok: true }, { l: a.right.r, side: 1 as const, ok: true }];
    return leftIsRight ? { r: lRun, l: rRun } : { r: rRun, l: lRun };
  };
  const measureTrunk = (hCm: number) => {
    const samples: Sample[] = [];
    let dropped = 0;
    for (const fr of frames) {
      const e = trunkAt(fr, hCm / 100); if (!e) continue;
      const turn = turnOf.get(fr.i)! * Math.PI / 180;
      for (const line of e) { if (line.ok) samples.push(sample(line.l, line.side, axis, turn)); else dropped++; }
    }
    return { fit: fitSupport(samples), dropped };
  };
  const measureLeg = (hCm: number, which: "l" | "r") => {
    const samples: Sample[] = [];
    for (const fr of frames) {
      if (!still.has(fr.i)) continue;
      const turn = turnOf.get(fr.i)! * Math.PI / 180, e = legsAt(fr, hCm / 100, turn); if (!e) continue;
      for (const line of e[which]) samples.push(sample(line.l, line.side, axis, turn));
    }
    return { fit: fitSupport(samples, 4), dropped: 0 };
  };
  const girth = (m: { fit: ReturnType<typeof fitSupport> }, limb: boolean): Girth => {
    const f = m.fit, seen = Math.round(f.seen * 100) / 100, agree = Math.round(f.rms * 1000) / 10;
    const cm = Math.round(f.perimeter * 1000) / 10, area = Math.round(f.area * 1e4 * 10) / 10;
    if (f.n < 12 || f.seen < SEEN_MIN + (limb ? 0.05 : 0)) return { cm: null, seen, agree, withheld: `only ${Math.round(f.seen * 100)}% of the outline was seen${limb ? " (the legs cross each other while you turn)" : ""}` };
    if (f.rms * 100 > AGREE_MAX * (limb ? 0.8 : 1) || (limb && f.droppedBins > 1)) return { cm: null, seen, agree, withheld: `the frames disagreed by ${agree} cm` };
    return { cm, seen, agree, area_cm2: area };
  };
  const girths: Record<string, Girth> = {};
  for (const name of ["chest", "waist", "hips", "neck"] as const) girths[name] = girth(measureTrunk(L[name]), false);
  progress(0.4);
  for (const name of ["thigh", "calf"] as const) for (const side of ["l", "r"] as const) girths[`${name}_${side}`] = girth(measureLeg(L[name], side), true);
  progress(0.6);
  // the trunk's volume between landmarks (2 cm slices), and the rings for the model
  const rings: Ring[] = [], slab = 2;
  const areaAt = new Map<number, number>();
  for (let h = slab; h < H - 1; h += slab) {
    if (h >= L.crotch + 1) {
      const m = measureTrunk(h);
      if (m.fit.n >= 12 && m.fit.seen >= SEEN_MIN) { rings.push({ h, part: "trunk", pts: outlineOf(m.fit) }); areaAt.set(h, m.fit.area); }
    } else if (h <= L.crotch - 2) {
      for (const side of ["l", "r"] as const) { const m = measureLeg(h, side); if (m.fit.n >= 12 && m.fit.seen >= SEEN_MIN) rings.push({ h, part: side === "l" ? "leg_l" : "leg_r", pts: outlineOf(m.fit) }); }
    }
  }
  progress(0.95);
  const volume = (from: number, to: number) => {
    let v = 0, missing = 0;
    for (let h = Math.ceil(from / slab) * slab; h < to; h += slab) { const a = areaAt.get(h); if (a === undefined) missing++; else v += a * slab / 100; }
    return missing > 2 ? null : Math.round(v * 1000 * 10) / 10; // litres
  };
  const volumes: Record<string, number> = {};
  for (const [name, a, b] of [["trunk", L.crotch, L.armpit], ["lower_trunk", L.crotch, L.waist], ["upper_trunk", L.waist, L.armpit]] as const) { const v = volume(a, b); if (v !== null) volumes[name] = v; }
  const turns = frames.map(fr => turnOf.get(fr.i)!), turned = turns.length ? Math.round(Math.max(...turns) - Math.min(...turns)) : null;
  if (turned !== null && turned < 300) notes.push(`You turned about ${turned} degrees; a whole turn gives every girth.`);
  const withheld = Object.entries(girths).filter(([, x]) => x.withheld).map(([k]) => k);
  if (withheld.length) notes.push(`Withheld rather than guessed: ${withheld.join(", ").replace(/_l/g, " (left)").replace(/_r/g, " (right)")}.`);
  const model: Model = {
    version: 1, height: H, rings,
    girths: Object.fromEntries(Object.entries(girths).filter(([, x]) => x.cm !== null).map(([k]) => [k, L[k.replace(/_[lr]$/, "") as keyof typeof L]])),
    landmarks: { ...L },
  };
  return { girths, volumes, turned, notes, model };
}

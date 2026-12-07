// Measuring a skin spot on the phone, in plain arithmetic on the photo's own pixels: no picture library, and nothing
// is sent anywhere. Three steps, each a pure function of a picture's RGBA numbers, so the tests run them on made-up
// pictures without a browser, and another way of outlining the spot could replace the third later without touching the
// rest:
//   1. the coin, from a tap inside it: rays out from the tap find where the coin's colour gives way to the skin's, a
//      circle is chosen by consensus (most rays agreeing), and an ellipse is fitted to those edge points by least
//      squares (a coin at a slant is an ellipse; its long axis is its true diameter);
//   2. pixels per mm from that long axis and the coin's known size (src/body/skin-figures.ts);
//   3. the spot, from a tap in its middle: each pixel's colour difference from the skin around it in CIELAB, a
//      threshold chosen by Otsu's method on the local patch, an opening that cuts hairs and other thin lines, the
//      region joined to the tap, its holes filled, and its outline traced and smoothed.
// The widths are then measured on that outline (src/body/skin-figures.ts). Nothing here says what a spot is.
export * from "../../../../src/body/skin-figures.js";
import type { Ellipse, Pt } from "../../../../src/body/skin-figures.js";

/** A picture's pixels, four numbers each (red, green, blue, alpha), row by row: an ImageData or the same shape. */
export type Picture = { width: number; height: number; data: ArrayLike<number> };
export type Lab = [number, number, number];

/* ---------- colour ---------- */

const linear = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const LINEAR = Float64Array.from({ length: 256 }, (_, i) => linear(i));
const f = (t: number) => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116;
function labOfLinear(r: number, g: number, b: number): Lab {
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const fy = f(y);
  return [116 * fy - 16, 500 * (f(x) - fy), 200 * (fy - f(z))];
}
/** sRGB (0 to 255 a channel, D65 white) as CIELAB: lightness 0 to 100, then a (green to red) and b (blue to yellow). */
export const lab = (r: number, g: number, b: number): Lab =>
  Number.isInteger(r) && Number.isInteger(g) && Number.isInteger(b) && r >= 0 && g >= 0 && b >= 0 && r < 256 && g < 256 && b < 256
    ? labOfLinear(LINEAR[r], LINEAR[g], LINEAR[b]) : labOfLinear(linear(r), linear(g), linear(b));
/** The plain distance between two colours in CIELAB (ΔE 1976). */
export const deltaE = (p: Lab, q: Lab) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

const median = (v: number[]) => { if (!v.length) return NaN; const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const medianLab = (list: Lab[]): Lab => [median(list.map(c => c[0])), median(list.map(c => c[1])), median(list.map(c => c[2]))];

/** The mean colour of the 3 x 3 pixels around a point, as CIELAB; null off the picture. */
function labAt(pic: Picture, x: number, y: number): Lab | null {
  const i = Math.floor(x), j = Math.floor(y);
  if (i < 1 || j < 1 || i >= pic.width - 1 || j >= pic.height - 1) return null;
  let r = 0, g = 0, b = 0;
  for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { const k = ((j + v) * pic.width + i + u) * 4; r += pic.data[k]; g += pic.data[k + 1]; b += pic.data[k + 2]; }
  return lab(r / 9, g / 9, b / 9);
}

/* ---------- small solvers ---------- */

/** Solves a small square system by elimination with partial pivoting; null when it has no single answer. */
export function solve(m: number[][], rhs: number[]): number[] | null {
  const n = rhs.length, a = m.map((row, i) => [...row, rhs[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
    if (Math.abs(a[p][c]) < 1e-12) return null;
    [a[c], a[p]] = [a[p], a[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const k = a[r][c] / a[c][c]; for (let q = c; q <= n; q++) a[r][q] -= k * a[c][q]; }
  }
  return a.map((row, i) => row[n] / row[i]);
}
/** A made-up but repeatable random source, so the same photo and tap always give the same answer. */
function seeded(seed: number) { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32; }

export type Circle = { cx: number; cy: number; r: number };
/** The circle through three points; null when they lie on a line. */
export function circleThrough(p: Pt, q: Pt, s: Pt): Circle | null {
  const d = 2 * (p[0] * (q[1] - s[1]) + q[0] * (s[1] - p[1]) + s[0] * (p[1] - q[1]));
  if (Math.abs(d) < 1e-9) return null;
  const p2 = p[0] ** 2 + p[1] ** 2, q2 = q[0] ** 2 + q[1] ** 2, s2 = s[0] ** 2 + s[1] ** 2;
  const cx = (p2 * (q[1] - s[1]) + q2 * (s[1] - p[1]) + s2 * (p[1] - q[1])) / d;
  const cy = (p2 * (s[0] - q[0]) + q2 * (p[0] - s[0]) + s2 * (q[0] - p[0])) / d;
  return { cx, cy, r: Math.hypot(p[0] - cx, p[1] - cy) };
}
/** The circle that best fits the points by least squares (Kåsa's algebraic fit, about their mean). */
export function fitCircle(points: readonly Pt[]): Circle | null {
  if (points.length < 3) return null;
  const mx = points.reduce((s, p) => s + p[0], 0) / points.length, my = points.reduce((s, p) => s + p[1], 0) / points.length;
  let xx = 0, xy = 0, yy = 0, x = 0, y = 0, xz = 0, yz = 0, z = 0;
  for (const p of points) {
    const u = p[0] - mx, v = p[1] - my, w = u * u + v * v;
    xx += u * u; xy += u * v; yy += v * v; x += u; y += v; xz += u * w; yz += v * w; z += w;
  }
  const k = solve([[xx, xy, x], [xy, yy, y], [x, y, points.length]], [-xz, -yz, -z]);
  if (!k) return null;
  const cx = -k[0] / 2, cy = -k[1] / 2, r2 = cx * cx + cy * cy - k[2];
  return r2 > 0 ? { cx: cx + mx, cy: cy + my, r: Math.sqrt(r2) } : null;
}

/** How far a point is outside (+) or inside (-) an ellipse, measured along the line from its centre. */
export function radialGap(e: Ellipse, p: Pt) {
  const c = Math.cos(e.angle), s = Math.sin(e.angle), dx = p[0] - e.cx, dy = p[1] - e.cy;
  const u = dx * c + dy * s, v = -dx * s + dy * c, rho = Math.hypot(u, v);
  if (rho === 0) return -e.b;
  return rho - (e.a * e.b) / Math.hypot(e.b * (u / rho), e.a * (v / rho));
}
/** The ellipse that best fits the points by least squares on their gaps along lines from its centre (Levenberg-Marquardt), started from the best circle. */
export function fitEllipse(points: readonly Pt[]): Ellipse | null {
  const circle = fitCircle(points);
  if (!circle || points.length < 5) return null;
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of points) { const u = p[0] - circle.cx, v = p[1] - circle.cy; sxx += u * u; syy += v * v; sxy += u * v; }
  const asE = (k: number[]): Ellipse => ({ cx: k[0], cy: k[1], a: k[2], b: k[3], angle: k[4] });
  const gaps = (k: number[]) => points.map(p => radialGap(asE(k), p));
  const cost = (r: number[]) => r.reduce((s, v) => s + v * v, 0);
  let k = [circle.cx, circle.cy, circle.r * 1.01, circle.r * 0.99, 0.5 * Math.atan2(2 * sxy, sxx - syy)];
  let r = gaps(k), now = cost(r), lambda = 1e-3;
  const step = [1e-4 * circle.r, 1e-4 * circle.r, 1e-4 * circle.r, 1e-4 * circle.r, 1e-6];
  for (let round = 0; round < 80 && lambda < 1e10; round++) {
    const jac = step.map((h, q) => { const up = [...k], down = [...k]; up[q] += h; down[q] -= h; const a = gaps(up), b = gaps(down); return a.map((v, i) => (v - b[i]) / (2 * h)); });
    const jtj = jac.map(a => jac.map(b => a.reduce((s, v, i) => s + v * b[i], 0)));
    const jtr = jac.map(a => a.reduce((s, v, i) => s + v * r[i], 0));
    const scale = jtj.reduce((s, row, i) => s + row[i], 0) / 5;
    let better = false;
    while (lambda < 1e10) {
      const m = jtj.map((row, i) => row.map((v, j) => i === j ? v * (1 + lambda) + lambda * 1e-6 * scale : v));
      const d = solve(m, jtr.map(v => -v));
      if (!d) { lambda *= 10; continue; }
      const next = k.map((v, i) => v + d[i]);
      if (next[2] > 0 && next[3] > 0) {
        const nr = gaps(next), nc = cost(nr);
        if (nc < now) { better = now - nc > 1e-10 * (now + 1e-12); k = next; r = nr; now = nc; lambda = Math.max(1e-12, lambda / 3); break; }
      }
      lambda *= 4;
    }
    if (!better) break;
  }
  let [cx, cy, a, b, angle] = k;
  if (b > a) { [a, b] = [b, a]; angle += Math.PI / 2; }
  angle = Math.atan2(Math.sin(angle), Math.cos(angle));
  if (angle > Math.PI / 2) angle -= Math.PI; else if (angle <= -Math.PI / 2) angle += Math.PI;
  return { cx, cy, a, b, angle };
}

/* ---------- 1. the coin ---------- */

const RAYS = 96;
export type CoinFound = { ok: true; coin: Ellipse; flat: number; rays: number } | { ok: false };

/**
 * The coin around a tap inside it. Its own colour is the median of a small patch at the tap (its relief and shine
 * vary; the median holds) and the skin's is the median of the whole photo (mostly skin). Along each ray out from the
 * tap, every point is placed between the two (0 the coin's colour, 1 the skin's) and an edge is where that rises
 * through a half and stays risen: the coin's own relief, shine and rim stay nearer the coin. Of all the edges, the
 * circle most rays agree on is kept (a few hundred tries of three edges each, repeatable), then an ellipse is fitted to
 * the agreeing edges and fitted again to those close to it. Fewer than half the rays agreeing, or a gap of more than a
 * quarter turn between them, is "couldn't find the edge", never a guess.
 */
export function findCoin(pic: Picture, tap: Pt): CoinFound {
  const { width: w, height: h } = pic, short = Math.min(w, h);
  const near: Lab[] = [], reach = Math.max(2, Math.round(short * 0.01));
  for (let v = -reach; v <= reach; v += 1) for (let u = -reach; u <= reach; u += 1) {
    if (u * u + v * v > reach * reach) continue;
    const c = labAt(pic, tap[0] + u, tap[1] + v); if (c) near.push(c);
  }
  if (near.length < 5) return { ok: false };
  const coin = medianLab(near), all: Lab[] = [], grid = Math.max(1, Math.floor(Math.sqrt(w * h / 4000)));
  for (let y = 1 + grid / 2; y < h - 1; y += grid) for (let x = 1 + grid / 2; x < w - 1; x += grid) { const c = labAt(pic, x, y); if (c) all.push(c); }
  const skin = medianLab(all), axis = [skin[0] - coin[0], skin[1] - coin[1], skin[2] - coin[2]], len2 = axis[0] ** 2 + axis[1] ** 2 + axis[2] ** 2;
  if (Math.sqrt(len2) < 5) return { ok: false };
  const place = (c: Lab) => Math.max(-0.5, Math.min(1.5, ((c[0] - coin[0]) * axis[0] + (c[1] - coin[1]) * axis[1] + (c[2] - coin[2]) * axis[2]) / len2));
  const far = Math.round(short * 0.6);
  const edges: { ray: number; p: Pt }[] = [];
  for (let k = 0; k < RAYS; k++) {
    const t = (2 * Math.PI * k) / RAYS, dx = Math.cos(t), dy = Math.sin(t), raw: number[] = [];
    for (let r = 0; r <= far; r++) { const c = labAt(pic, tap[0] + r * dx, tap[1] + r * dy); if (!c) break; raw.push(place(c)); }
    const p = raw.map((v, i) => (raw[Math.max(0, i - 1)] + 2 * v + raw[Math.min(raw.length - 1, i + 1)]) / 4);
    let found = 0;
    for (let r = 2; r < p.length && found < 4; r++) {
      if (!(p[r - 1] < 0.5 && p[r] >= 0.5)) continue;
      const n = Math.max(3, Math.round(0.05 * r));
      if (r + n >= p.length) break;
      const after = p.slice(r, r + n + 1).reduce((s, v) => s + v, 0) / (n + 1), before = p.slice(Math.max(0, r - n), r).reduce((s, v) => s + v, 0) / Math.min(n, r);
      if (after < 0.65 || before > 0.35) continue;
      const at = r - 1 + (0.5 - p[r - 1]) / (p[r] - p[r - 1]);
      edges.push({ ray: k, p: [tap[0] + at * dx, tap[1] + at * dy] }); found++;
    }
  }
  if (edges.length < RAYS / 2) return { ok: false };
  // The circle most rays agree on, the tap inside it.
  const random = seeded(edges.length * 7919 + Math.round(tap[0]) * 31 + Math.round(tap[1])), byRay = new Map<number, Pt[]>();
  for (const e of edges) byRay.set(e.ray, [...(byRay.get(e.ray) ?? []), e.p]);
  const agreeing = (gap: (p: Pt) => number, tol: number) => {
    const kept: Pt[] = [];
    for (const list of byRay.values()) { let best: Pt | null = null, bestGap = tol; for (const p of list) { const g = Math.abs(gap(p)); if (g < bestGap) { bestGap = g; best = p; } } if (best) kept.push(best); }
    return kept;
  };
  let best: Circle | null = null, bestCount = 0;
  for (let i = 0; i < 400; i++) {
    const a = edges[Math.floor(random() * edges.length)], b = edges[Math.floor(random() * edges.length)], c = edges[Math.floor(random() * edges.length)];
    if (a.ray === b.ray || a.ray === c.ray || b.ray === c.ray) continue;
    const circle = circleThrough(a.p, b.p, c.p);
    if (!circle || circle.r < 6 || circle.r > far || Math.hypot(tap[0] - circle.cx, tap[1] - circle.cy) > 0.97 * circle.r) continue;
    const count = agreeing(p => Math.hypot(p[0] - circle.cx, p[1] - circle.cy) - circle.r, Math.max(1.5, 0.1 * circle.r)).length;
    if (count > bestCount) { bestCount = count; best = circle; }
  }
  if (!best || bestCount < RAYS / 2) return { ok: false };
  const around = best;
  let points = agreeing(p => Math.hypot(p[0] - around.cx, p[1] - around.cy) - around.r, Math.max(1.5, 0.1 * around.r));
  let ellipse = fitEllipse(points);
  for (let again = 0; again < 2 && ellipse; again++) {
    const e: Ellipse = ellipse;
    points = agreeing(p => radialGap(e, p), Math.max(1.5, 0.035 * e.a));
    if (points.length < RAYS / 2) return { ok: false };
    ellipse = fitEllipse(points);
  }
  if (!ellipse || Math.hypot(tap[0] - ellipse.cx, tap[1] - ellipse.cy) > ellipse.a) return { ok: false };
  const angles = points.map(p => Math.atan2(p[1] - ellipse!.cy, p[0] - ellipse!.cx)).sort((a, b) => a - b);
  const widest = Math.max(...angles.map((t, i) => (i ? t - angles[i - 1] : t + 2 * Math.PI - angles[angles.length - 1])));
  if (widest > Math.PI / 2) return { ok: false };
  return { ok: true, coin: ellipse, flat: ellipse.b / ellipse.a, rays: points.length };
}

/** A coin's ellipse with its long axis's end moved to a point (the size handle): the flatness stays as it was. */
export function coinTo(coin: Ellipse, handle: Pt): Ellipse {
  const a = Math.max(4, Math.hypot(handle[0] - coin.cx, handle[1] - coin.cy)), flat = coin.b / coin.a;
  return { cx: coin.cx, cy: coin.cy, a, b: a * flat, angle: Math.atan2(handle[1] - coin.cy, handle[0] - coin.cx) };
}
/** Where the size handle sits: the end of the long axis. */
export const coinHandle = (coin: Ellipse): Pt => [coin.cx + coin.a * Math.cos(coin.angle), coin.cy + coin.a * Math.sin(coin.angle)];

/* ---------- 3. the spot ---------- */

export type SpotPatch = {
  ok: true;
  /** The patch, in photo pixels. */
  x0: number; y0: number; w: number; h: number;
  /** Each patch pixel's colour difference from the skin (ΔE); 1 in `use` where it may be part of the spot. */
  d: Float32Array; use: Uint8Array;
  /** The tap and the working disc's radius, in patch pixels. */
  tap: Pt; limit: number;
  /** Otsu's threshold (never below the skin's own unevenness), the lowest one allowed, and the opening's radius. */
  threshold: number; floor: number; open: number;
};
export type SpotFound = { ok: true; outline: Pt[]; threshold: number } | { ok: false };

/** Plain separable box blur of radius r on a w x h grid. */
function blur(src: Float32Array, w: number, h: number, r: number) {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, n = 0; for (let u = Math.max(0, x - r); u <= Math.min(w - 1, x + r); u++) { s += src[y * w + u]; n++; } tmp[y * w + x] = s / n; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, n = 0; for (let v = Math.max(0, y - r); v <= Math.min(h - 1, y + r); v++) { s += tmp[v * w + x]; n++; } out[y * w + x] = s / n; }
  return out;
}
/** Otsu's threshold on a list of values: the cut that best separates them into two groups. */
export function otsu(values: ArrayLike<number>, bins = 256): number {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < values.length; i++) { lo = Math.min(lo, values[i]); hi = Math.max(hi, values[i]); }
  if (!(hi > lo)) return lo;
  const count = new Float64Array(bins), width = (hi - lo) / bins;
  for (let i = 0; i < values.length; i++) count[Math.min(bins - 1, Math.floor((values[i] - lo) / width))]++;
  const total = values.length;
  let sum = 0; for (let i = 0; i < bins; i++) sum += i * count[i];
  let below = 0, sumBelow = 0, best = 0, cut = 0;
  for (let i = 0; i < bins - 1; i++) {
    below += count[i]; sumBelow += i * count[i];
    const above = total - below; if (!below || !above) continue;
    const between = below * above * (sumBelow / below - (sum - sumBelow) / above) ** 2;
    if (between > best) { best = between; cut = i; }
  }
  return lo + (cut + 1) * width;
}

/**
 * Gets the patch around a tap in the spot's middle ready: its colours as CIELAB (smoothed a little), the skin's colour
 * from a ring well outside the spot, each pixel's difference from it, and the threshold. The coin, when given, is left
 * out. How far the spot reaches is first judged along rays from the tap (where the difference falls to half the
 * tap's), and the skin is then sampled in a ring outside that, so a big spot and a small one both get skin close by.
 */
export function prepareSpot(pic: Picture, tap: Pt, o: { ppmm: number; coin?: Ellipse }): SpotPatch | { ok: false } {
  const R = Math.max(24, Math.min(Math.round(15 * o.ppmm), Math.round(0.45 * Math.min(pic.width, pic.height))));
  const x0 = Math.max(0, Math.floor(tap[0] - R)), y0 = Math.max(0, Math.floor(tap[1] - R));
  const w = Math.min(pic.width, Math.ceil(tap[0] + R) + 1) - x0, h = Math.min(pic.height, Math.ceil(tap[1] + R) + 1) - y0;
  if (w < 8 || h < 8 || tap[0] < 0 || tap[1] < 0 || tap[0] >= pic.width || tap[1] >= pic.height) return { ok: false };
  const L = new Float32Array(w * h), A = new Float32Array(w * h), B = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = ((y + y0) * pic.width + x + x0) * 4, c = lab(pic.data[k], pic.data[k + 1], pic.data[k + 2]);
    L[y * w + x] = c[0]; A[y * w + x] = c[1]; B[y * w + x] = c[2];
  }
  const rb = Math.max(1, Math.min(3, Math.round(0.08 * o.ppmm)));
  const l = blur(L, w, h, rb), a = blur(A, w, h, rb), b = blur(B, w, h, rb);
  const tx = tap[0] - x0, ty = tap[1] - y0, dist = new Float32Array(w * h), use = new Uint8Array(w * h);
  const coin = o.coin, grow = coin ? { a: coin.a * 1.02 + 2, b: coin.b * 1.02 + 2, c: Math.cos(coin.angle), s: Math.sin(coin.angle) } : null;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, px = x + 0.5, py = y + 0.5;
    dist[i] = Math.hypot(px - tx, py - ty);
    let on = dist[i] <= R;
    if (on && coin && grow) {
      const dx = px + x0 - coin.cx, dy = py + y0 - coin.cy, u = dx * grow.c + dy * grow.s, v = -dx * grow.s + dy * grow.c;
      if ((u / grow.a) ** 2 + (v / grow.b) ** 2 <= 1) on = false;
    }
    use[i] = on ? 1 : 0;
  }
  const at = (i: number): Lab => [l[i], a[i], b[i]];
  const ring = (r1: number, r2: number) => { const out: number[] = []; for (let i = 0; i < w * h; i++) if (use[i] && dist[i] >= r1 && dist[i] <= r2) out.push(i); return out; };
  const differences = (skin: Lab) => { const d = new Float32Array(w * h); for (let i = 0; i < w * h; i++) d[i] = deltaE(at(i), skin); return d; };
  const centre = ring(0, Math.max(1.2, 0.3 * o.ppmm));
  const firstRing = ring(0.65 * R, R);
  if (centre.length < 1 || firstRing.length < 50) return { ok: false };
  const first = differences(medianLab(firstRing.map(at)));
  const atTap = median(centre.map(i => first[i]));
  if (!(atTap >= 4)) return { ok: false };
  // How far the spot reaches, along rays: where the difference falls to half the tap's.
  const reach: number[] = [];
  for (let k = 0; k < 48; k++) {
    const t = (2 * Math.PI * k) / 48, dx = Math.cos(t), dy = Math.sin(t);
    let r = 0;
    for (; r < R; r++) {
      const x = Math.floor(tx + r * dx), y = Math.floor(ty + r * dy);
      if (x < 0 || y < 0 || x >= w || y >= h || !use[y * w + x] || first[y * w + x] < atTap / 2) break;
    }
    reach.push(r);
  }
  const e = [...reach].sort((p, q) => p - q)[Math.floor(0.75 * (reach.length - 1))];
  if (e >= 0.8 * R) return { ok: false };
  const r1 = Math.max(1.8 * e, e + 0.8 * o.ppmm, 3), r2 = Math.min(R, r1 + Math.max(1.5 * o.ppmm, e, 3));
  let skinRing = ring(Math.min(r1, r2 - 2), r2);
  if (skinRing.length < 30) skinRing = firstRing;
  const d = differences(medianLab(skinRing.map(at)));
  const ringD = skinRing.map(i => d[i]), m = median(ringD), spread = 1.4826 * median(ringD.map(v => Math.abs(v - m)));
  const limit = r2, inDisc: number[] = [];
  for (let i = 0; i < w * h; i++) if (use[i] && dist[i] <= limit) inDisc.push(d[i]);
  const floor = Math.max(2.5, m + 3 * spread);
  return { ok: true, x0, y0, w, h, d, use, tap: [tx, ty], limit, threshold: Math.max(otsu(inDisc), floor), floor, open: Math.max(1, Math.min(5, Math.round(0.2 * o.ppmm))) };
}

const discOffsets = (r: number) => { const out: [number, number][] = []; for (let v = -r; v <= r; v++) for (let u = -r; u <= r; u++) if (u * u + v * v <= r * r + r) out.push([u, v]); return out; };
/** Erosion (every offset must be set) or dilation (any offset set) of a mask by a disc, inside a box. */
function morph(src: Uint8Array, w: number, box: [number, number, number, number], r: number, every: boolean) {
  const out = new Uint8Array(src.length), offsets = discOffsets(r), [bx0, by0, bx1, by1] = box, h = src.length / w;
  for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) {
    let set = every;
    for (const [u, v] of offsets) {
      const xx = x + u, yy = y + v, on = xx >= 0 && yy >= 0 && xx < w && yy < h && src[yy * w + xx] === 1;
      if (every ? !on : on) { set = !every; break; }
    }
    out[y * w + x] = set ? 1 : 0;
  }
  return out;
}
/** The pixels joined to a start (8 neighbours), within a mask. */
function joined(mask: Uint8Array, w: number, h: number, start: number) {
  const out = new Uint8Array(mask.length), stack = [start];
  out[start] = 1;
  while (stack.length) {
    const i = stack.pop()!, x = i % w, y = (i - x) / w;
    for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) {
      const xx = x + u, yy = y + v; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const j = yy * w + xx; if (mask[j] && !out[j]) { out[j] = 1; stack.push(j); }
    }
  }
  return out;
}

/**
 * The spot's outline at a threshold level: 0 is Otsu's; "larger" (up to 1) lowers it and "smaller" (down to -1)
 * raises it, never below the skin's own unevenness. The pixels at or over it are opened by a disc of about 0.2 mm (a
 * hair or other thin line through the spot is cut away there), the region joined to the tap is kept with its holes
 * filled, and its edge traced. A region that runs out to the edge of the working patch, a tap outside any region and a
 * tiny one are all "couldn't find the edge".
 */
export function spotOutline(patch: SpotPatch, level = 0): SpotFound {
  const { w, h, d, use, limit, open } = patch, [tx, ty] = patch.tap;
  const t = Math.max(patch.floor * 0.9, patch.threshold * 2 ** (-0.8 * Math.max(-1, Math.min(1, level))));
  const bx0 = Math.max(0, Math.floor(tx - limit - 2)), by0 = Math.max(0, Math.floor(ty - limit - 2));
  const bx1 = Math.min(w, Math.ceil(tx + limit + 3)), by1 = Math.min(h, Math.ceil(ty + limit + 3));
  const box: [number, number, number, number] = [bx0, by0, bx1, by1];
  const mask = new Uint8Array(w * h);
  for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) {
    const i = y * w + x;
    if (use[i] && Math.hypot(x + 0.5 - tx, y + 0.5 - ty) <= limit && d[i] >= t) mask[i] = 1;
  }
  const opened = morph(morph(mask, w, box, open, true), w, box, open, false);
  let start = -1, nearest = Math.max(2, open + 1.5);
  for (let y = Math.max(by0, Math.floor(ty - nearest)); y <= Math.min(by1 - 1, Math.ceil(ty + nearest)); y++)
    for (let x = Math.max(bx0, Math.floor(tx - nearest)); x <= Math.min(bx1 - 1, Math.ceil(tx + nearest)); x++) {
      const gap = Math.hypot(x + 0.5 - tx, y + 0.5 - ty);
      if (opened[y * w + x] && gap <= nearest) { nearest = gap; start = y * w + x; }
    }
  if (start < 0) return { ok: false };
  const region = joined(opened, w, h, start);
  let count = 0;
  for (let i = 0; i < w * h; i++) {
    if (!region[i]) continue;
    count++;
    const x = i % w, y = (i - x) / w;
    if (Math.hypot(x + 0.5 - tx, y + 0.5 - ty) >= limit - 1.5 || x === 0 || y === 0 || x === w - 1 || y === h - 1) return { ok: false };
  }
  if (count < Math.max(6, Math.PI * (open + 1) ** 2)) return { ok: false };
  // Holes filled: anything not reachable from the box's edge without crossing the region is inside it.
  const outside = new Uint8Array(w * h), stack: number[] = [];
  const push = (x: number, y: number) => { const i = y * w + x; if (!region[i] && !outside[i]) { outside[i] = 1; stack.push(i); } };
  for (let x = bx0; x < bx1; x++) { push(x, by0); push(x, by1 - 1); }
  for (let y = by0; y < by1; y++) { push(bx0, y); push(bx1 - 1, y); }
  while (stack.length) {
    const i = stack.pop()!, x = i % w, y = (i - x) / w;
    if (x > bx0) push(x - 1, y); if (x < bx1 - 1) push(x + 1, y); if (y > by0) push(x, y - 1); if (y < by1 - 1) push(x, y + 1);
  }
  for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) if (!outside[y * w + x]) region[y * w + x] = 1;
  const loop = traceOutline(region, w, h);
  if (loop.length < 6) return { ok: false };
  return { ok: true, outline: smoothOutline(loop).map(p => [p[0] + patch.x0, p[1] + patch.y0] as Pt), threshold: t };
}
/** Steps 1 to 3 for a tap in a spot's middle, at Otsu's threshold. */
export function findSpot(pic: Picture, tap: Pt, o: { ppmm: number; coin?: Ellipse; level?: number }): SpotFound {
  const patch = prepareSpot(pic, tap, o);
  return patch.ok ? spotOutline(patch, o.level ?? 0) : { ok: false };
}

/**
 * The edge of the set pixels of a mask, as one closed line (marching squares, the longest loop). A pixel (x, y)
 * covers x to x + 1 and y to y + 1, so the line runs along the pixels' edges; diagonal neighbours count as joined.
 */
export function traceOutline(mask: Uint8Array, w: number, h: number): Pt[] {
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] ? 1 : 0;
  // An edge between two pixel centres: kind 0 runs right from (x, y), kind 1 runs down. Its middle is a point on the line.
  const W = w + 2, key = (x: number, y: number, kind: number) => ((y + 1) * W + (x + 1)) * 2 + kind;
  const point = (k: number): Pt => { const kind = k % 2, n = (k - kind) / 2, x = (n % W) - 1, y = Math.floor(n / W) - 1; return kind === 0 ? [x + 1, y + 0.5] : [x + 0.5, y + 1]; };
  const links = new Map<number, number[]>();
  const link = (p: number, q: number) => { links.set(p, [...(links.get(p) ?? []), q]); links.set(q, [...(links.get(q) ?? []), p]); };
  for (let y = -1; y < h; y++) for (let x = -1; x < w; x++) {
    const tl = at(x, y), tr = at(x + 1, y), br = at(x + 1, y + 1), bl = at(x, y + 1), c = tl * 8 + tr * 4 + br * 2 + bl;
    if (c === 0 || c === 15) continue;
    const top = key(x, y, 0), right = key(x + 1, y, 1), bottom = key(x, y + 1, 0), left = key(x, y, 1);
    switch (c) {
      case 1: case 14: link(left, bottom); break;
      case 2: case 13: link(bottom, right); break;
      case 3: case 12: link(left, right); break;
      case 4: case 11: link(top, right); break;
      case 6: case 9: link(top, bottom); break;
      case 7: case 8: link(left, top); break;
      case 5: link(left, top); link(bottom, right); break; // the two set corners are joined across the middle
      case 10: link(top, right); link(left, bottom); break;
    }
  }
  const seen = new Set<number>();
  let best: Pt[] = [];
  for (const startKey of links.keys()) {
    if (seen.has(startKey)) continue;
    const loop: Pt[] = [];
    let prev = -1, cur = startKey;
    while (!seen.has(cur)) {
      seen.add(cur); loop.push(point(cur));
      const next = (links.get(cur) ?? []).find(n => n !== prev && !seen.has(n)) ?? -1;
      if (next < 0) break;
      prev = cur; cur = next;
    }
    if (loop.length > best.length) best = loop;
  }
  return best;
}
/** A traced outline with its pixel steps smoothed (two light passes) and points closer than 0.75 px dropped. */
export function smoothOutline(loop: readonly Pt[], passes = 2): Pt[] {
  let p = loop.map(q => [q[0], q[1]] as Pt);
  for (let k = 0; k < passes; k++) { const n = p.length; p = p.map((q, i) => { const a = p[(i - 1 + n) % n], b = p[(i + 1) % n]; return [(a[0] + 2 * q[0] + b[0]) / 4, (a[1] + 2 * q[1] + b[1]) / 4] as Pt; }); }
  const out: Pt[] = [];
  for (const q of p) if (!out.length || Math.hypot(q[0] - out[out.length - 1][0], q[1] - out[out.length - 1][1]) >= 0.75) out.push(q);
  const step = Math.ceil(out.length / 1500);
  return step > 1 ? out.filter((_, i) => i % step === 0) : out;
}
/** A finger-drawn outline, tidied: points closer than 1 px dropped; null when it is too small to be a spot's edge. */
export function drawnOutline(points: readonly Pt[]): Pt[] | null {
  const out: Pt[] = [];
  for (const q of points) if (!out.length || Math.hypot(q[0] - out[out.length - 1][0], q[1] - out[out.length - 1][1]) >= 1) out.push([q[0], q[1]]);
  const step = Math.ceil(out.length / 1500), kept = step > 1 ? out.filter((_, i) => i % step === 0) : out;
  if (kept.length < 6) return null;
  let s = 0;
  for (let i = 0, j = kept.length - 1; i < kept.length; j = i++) s += kept[j][0] * kept[i][1] - kept[i][0] * kept[j][1];
  return Math.abs(s) / 2 >= 12 ? kept : null;
}

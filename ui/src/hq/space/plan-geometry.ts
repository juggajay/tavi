// The plan beside the model (the project space): the model seen flat from above, worked out from its parts' corners
// alone (pure, so the unit tests read it). Each part's footprint is the outline of its corners on the ground (their
// convex hull); a piece's is the outline of all its parts'. The plan fits the model's box in its pane, y up the page
// (the front of the model at the bottom, as on a drawing). A point on the plan picks the part seen from above there:
// the highest one whose footprint holds the point. A cut hides the parts wholly on its hidden side, so a cut across the
// height shows what is at that level (the studs under a top plate).
export type P2 = [number, number];
/** A part on the plan: its outline (anticlockwise), the box around that, and how low and high it reaches. */
export type Foot = { poly: P2[]; min: P2; max: P2; bottom: number; top: number };
/** Model millimetres to pane pixels: x right, y up the page. */
export type PlanView = { k: number; ox: number; oy: number };
export type PlanCut = { axis: 0 | 1 | 2; at: number; keep: -1 | 1 };

const cross = (o: P2, a: P2, b: P2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** The outline around a set of points (their convex hull), anticlockwise, with no point on a straight run between two others. */
export function hull(points: P2[]): P2[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]).filter((q, i, all) => i === 0 || Math.abs(q[0] - all[i - 1][0]) > 1e-6 || Math.abs(q[1] - all[i - 1][1]) > 1e-6);
  if (p.length < 3) return p;
  const half = (list: P2[]) => {
    const out: P2[] = [];
    for (const q of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], q) <= 1e-9) out.pop();
      out.push(q);
    }
    out.pop();
    return out;
  };
  return [...half(p), ...half([...p].reverse())];
}

const boxOf = (poly: P2[]): { min: P2; max: P2 } => {
  const min: P2 = [Infinity, Infinity], max: P2 = [-Infinity, -Infinity];
  for (const [x, y] of poly) { if (x < min[0]) min[0] = x; if (y < min[1]) min[1] = y; if (x > max[0]) max[0] = x; if (y > max[1]) max[1] = y; }
  return { min, max };
};

/** A part's footprint from its corners (x, y, z after x, y, z); null for a part with nothing solid. */
export function footprint(corners: ArrayLike<number>): Foot | null {
  if (corners.length < 9) return null;
  const pts: P2[] = [];
  let bottom = Infinity, top = -Infinity;
  for (let i = 0; i + 2 < corners.length; i += 3) {
    pts.push([corners[i], corners[i + 1]]);
    if (corners[i + 2] < bottom) bottom = corners[i + 2];
    if (corners[i + 2] > top) top = corners[i + 2];
  }
  const poly = hull(pts);
  return poly.length ? { poly, ...boxOf(poly), bottom, top } : null;
}

/** The outline around several footprints (a whole piece, such as a wall). */
export function outline(feet: (Foot | null)[]): Foot | null {
  const all = feet.filter((f): f is Foot => !!f);
  if (!all.length) return null;
  const poly = hull(all.flatMap((f) => f.poly));
  return { poly, ...boxOf(poly), bottom: Math.min(...all.map((f) => f.bottom)), top: Math.max(...all.map((f) => f.top)) };
}

/** Whether a point is inside an outline (or on its edge, within tol mm). A footprint thinner than tol still counts along its line. */
export function inside(f: Foot, x: number, y: number, tol = 0): boolean {
  if (x < f.min[0] - tol || x > f.max[0] + tol || y < f.min[1] - tol || y > f.max[1] + tol) return false;
  const p = f.poly, q: P2 = [x, y];
  if (p.length < 3) return true;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    if (cross(a, b, q) / len < -tol) return false;
  }
  return true;
}

/** Whether a cut hides the whole of a part (none of it is on the side that is kept). */
export function cutAway(f: Foot, cut: PlanCut | null): boolean {
  if (!cut) return false;
  const lo = cut.axis === 2 ? f.bottom : f.min[cut.axis], hi = cut.axis === 2 ? f.top : f.max[cut.axis];
  return cut.keep > 0 ? hi <= cut.at + 0.01 : lo >= cut.at - 0.01;
}

/** The part seen from above at a point on the plan: the highest one drawn there, or -1. tol: how near counts, in mm. */
export function partAt(feet: (Foot | null)[], x: number, y: number, drawn: (n: number) => boolean, tol = 0): number {
  let best = -1, top = -Infinity;
  for (let n = 0; n < feet.length; n++) {
    const f = feet[n];
    if (!f || f.top <= top || !inside(f, x, y, tol) || !drawn(n)) continue;
    best = n; top = f.top;
  }
  return best;
}

/** The order to draw parts in so that what is higher covers what is lower, as seen from above. */
export function drawOrder(feet: (Foot | null)[]): number[] {
  return feet.map((f, n) => (f ? n : -1)).filter((n) => n >= 0).sort((a, b) => feet[a]!.top - feet[b]!.top || a - b);
}

/** Fit a box of the model into a pane of w by h pixels with pad around it, centred. */
export function fitPlan(min: P2, max: P2, w: number, h: number, pad: number): PlanView {
  const sx = Math.max(1, max[0] - min[0]), sy = Math.max(1, max[1] - min[1]);
  const k = Math.max(1e-6, Math.min((w - 2 * pad) / sx, (h - 2 * pad) / sy));
  return { k, ox: (w - sx * k) / 2 - min[0] * k, oy: (h + sy * k) / 2 + min[1] * k };
}
export const toPane = (v: PlanView, p: P2): P2 => [v.ox + p[0] * v.k, v.oy - p[1] * v.k];
export const toModel = (v: PlanView, p: P2): P2 => [(p[0] - v.ox) / v.k, (v.oy - p[1]) / v.k];

/**
 * Where each piece's name goes: beside the middle of its outline, on the side nearer the middle of the model (inside a
 * room, as a drawing tags its walls), each kept clear of the ones before it. In pane pixels; r: half a tag's size.
 */
export function tagSpots(pieces: { name: string; foot: Foot }[], middle: P2, view: PlanView, r = 14): { name: string; x: number; y: number }[] {
  const placed: { name: string; x: number; y: number }[] = [];
  for (const pc of pieces) {
    const f = pc.foot, c: P2 = [(f.min[0] + f.max[0]) / 2, (f.min[1] + f.max[1]) / 2];
    const w = f.max[0] - f.min[0], d = f.max[1] - f.min[1];
    // a long thin piece (a wall): step off its line toward the middle; anything else: on its own middle
    const thin = Math.min(w, d) * view.k < 3 * r && Math.max(w, d) > 3 * Math.min(w, d);
    let [x, y] = toPane(view, c);
    if (thin) {
      const off = (Math.min(w, d) * view.k) / 2 + r + 6, side = w >= d ? (middle[1] >= c[1] ? -1 : 1) : (middle[0] >= c[0] ? 1 : -1);
      if (w >= d) y += side * off; else x += side * off;
    }
    for (let tries = 0; tries < 12 && placed.some((p) => Math.hypot(p.x - x, p.y - y) < 2 * r + 4); tries++) y += 2 * r + 6;
    placed.push({ name: pc.name, x, y });
  }
  return placed;
}

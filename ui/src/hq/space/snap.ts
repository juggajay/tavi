// Measuring in the project space (pure, so the unit tests read it): where a point snaps to (a corner or the end of a
// member when the pointer is near one, else the nearest edge, else the face under the pointer), the true distance with
// its parts along the model's x, y and z, and where a label sits so it never covers the point being aimed at.
export type V3 = [number, number, number];
export type P2 = { x: number; y: number };
export type SnapKind = "corner" | "end" | "edge" | "face";
export type Snap = { kind: SnapKind; p: V3; part: number; screen: P2 };
export type Candidate = { kind: "corner" | "end" | "edge"; p: V3; part: number; screen: P2 };

/** Snap within this many screen px of a corner or an end, and this many of an edge. */
export const CORNER_PX = 12, EDGE_PX = 8;

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const along = (a: V3, d: V3, t: number): V3 => [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];
export const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const px = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.y - b.y);

/** The point of segment a to b nearest a line of sight (from o, way d): the point and how far it is from the line. */
export function nearestOnSegment(o: V3, d: V3, a: V3, b: V3): { p: V3; gap: number } {
  const u = sub(b, a), w = sub(a, o);
  const uu = dot(u, u), ud = dot(u, d), dd = dot(d, d), uw = dot(u, w), dw = dot(d, w);
  const den = uu * dd - ud * ud;
  let t = den > 1e-9 ? (ud * dw - dd * uw) / den : 0;
  t = Math.max(0, Math.min(1, uu > 1e-12 ? t : 0));
  const p = along(a, u, t);
  // the line's nearest point to p, for the gap
  const s = dot(sub(p, o), d) / (dd || 1);
  return { p, gap: dist(p, along(o, d, s)) };
}

/**
 * The snap for a pointer: the nearest corner or end within CORNER_PX that can be seen wins; failing that the nearest
 * edge point within EDGE_PX that can be seen; failing that the face point under the pointer (or nothing when the
 * pointer is over no part). seen: whether a candidate is in sight (not behind a part), asked only of the near ones.
 */
export function chooseSnap(pointer: P2, candidates: Candidate[], face: Snap | null, seen: (c: Candidate) => boolean = () => true): Snap | null {
  for (const [kinds, radius] of [[["corner", "end"], CORNER_PX], [["edge"], EDGE_PX]] as const) {
    const near = candidates.map((c) => ({ c, d: px(c.screen, pointer) })).filter((x) => (kinds as readonly string[]).includes(x.c.kind) && x.d <= radius).sort((a, b) => a.d - b.d);
    const best = near.find((x) => seen(x.c))?.c;
    if (best) return { kind: best.kind, p: best.p, part: best.part, screen: best.screen };
  }
  return face;
}

/** The ends of a straight member: the middle of each end, along its longest side (only for a box square to the axes). */
export function endsOf(min: V3, max: V3): V3[] {
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const k = size.indexOf(Math.max(...size)), mid: V3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const a = [...mid] as V3, b = [...mid] as V3;
  a[k] = min[k];
  b[k] = max[k];
  return [a, b];
}

/** A measurement: the straight distance and its parts along x, y and z; skew when it runs along more than one of them. */
export function measure(a: V3, b: V3) {
  const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]), dz = Math.abs(b[2] - a[2]), d = Math.hypot(dx, dy, dz);
  const skew = [dx, dy, dz].filter((v) => v >= 0.5).length > 1;
  return { d, dx, dy, dz, skew };
}

export type Rect = { x: number; y: number; w: number; h: number };
/**
 * Where a label of size w x h goes for a line from a to b on the screen: beside the line's middle, or further along it
 * either way, on either side; the first place that keeps it clear of the pointer (by 24 px), clear of labels already
 * placed (taken), and inside the screen (width x height); failing that, the place furthest from the pointer that
 * overlaps the fewest. Returns its top left corner.
 */
export function labelSpot(a: P2, b: P2, w: number, h: number, pointer: P2 | null, width: number, height: number, taken: Rect[] = []): P2 {
  const L = px(a, b) || 1, nx = -(b.y - a.y) / L, ny = (b.x - a.x) / L, off = h / 2 + 6;
  const spots: P2[] = [];
  for (const t of [0.5, 0.3, 0.7, 0.15, 0.85]) for (const s of [1, -1]) spots.push({ x: a.x + (b.x - a.x) * t + nx * off * s - w / 2, y: a.y + (b.y - a.y) * t + ny * off * s - h / 2 });
  const clear = (r: P2) => {
    if (!pointer) return Infinity;
    const dx = Math.max(r.x - pointer.x, 0, pointer.x - (r.x + w)), dy = Math.max(r.y - pointer.y, 0, pointer.y - (r.y + h));
    return Math.hypot(dx, dy);
  };
  const overlaps = (r: P2) => taken.filter((t) => r.x < t.x + t.w + 4 && t.x < r.x + w + 4 && r.y < t.y + t.h + 4 && t.y < r.y + h + 4).length;
  const inside = (r: P2) => r.x >= 4 && r.y >= 4 && r.x + w <= width - 4 && r.y + h <= height - 4;
  return spots.find((r) => clear(r) >= 24 && !overlaps(r) && inside(r)) ?? spots.reduce((p, q) => (overlaps(q) < overlaps(p) || (overlaps(q) === overlaps(p) && clear(q) > clear(p)) ? q : p));
}

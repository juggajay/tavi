// Roof planes: the roof frame maker's engine (roof-frame.ts builds the members on it). A roof is a set of planes over a
// plan outline. Each plane has an eave line in plan (its heel line: the outside top corner of the wall plate it bears
// on, where its rafters' birdsmouths sit), the height of that line, and a pitch; its set-out line rises square off the
// eave line at the pitch, through every birdsmouth's heel. Where two planes' set-out lines meet is a ridge (two eaves
// facing each other), a hip or a valley (two eaves at a corner: shared/calc/roof.ts planesMeet has their
// angles). Rafters lie on a plane square to its eave at centres along it; each is cut where the plane ends (a tail at
// an eave overhang, a plumb cut against a ridge's face, a skillion's high tail, a hip's or valley's edge cut), and
// gets a birdsmouth over every plate it crosses. A gable is two planes and a ridge; a skillion is one plane over two
// plates. roof-skeleton.ts finds the rectilinear plane faces; roof-hips.ts applies the compound end cuts to the same
// profiles as vertical half-spaces in each member's own frame. Pure; millimetres.
//
// A plane's section coordinates: u is level distance up the slope from the eave line (negative outside it), w height
// above the eave line's plate top. A member's own frame (its 3D part): a along its length from its furthest low point,
// b up from its underside (square to it), its thickness across.

export type P2 = [number, number];
const EPS = 1e-6;
export const RAD = Math.PI / 180;

/** A plane in the roof's own plan frame: a point on its eave line, the unit along the eave, the unit square to it up the
 *  slope (in plan), the eave line's height (its plate's top) and the pitch in degrees. */
export type Plane = { id: string; a: P2; dir: P2; up: P2; z0: number; pitch: number };

export const dot2 = (p: P2, q: P2) => p[0] * q[0] + p[1] * q[1];
/** Level distance up the slope from the plane's eave line to a plan point. */
export const uOf = (p: Plane, q: P2) => dot2([q[0] - p.a[0], q[1] - p.a[1]], p.up);
/** The set-out line's height over a plan point (through every birdsmouth's heel). */
export const setOutZ = (p: Plane, q: P2) => p.z0 + uOf(p, q) * Math.tan(p.pitch * RAD);
/** The plane's direction up the slope as a turn about the vertical, in degrees (0 along +x, 90 along +y). */
export const upAngle = (p: Plane) => (Math.atan2(p.up[1], p.up[0]) * 180) / Math.PI;

/**
 * Two planes whose eaves face each other across the roof meet at a ridge: the level line where their set-out lines are
 * at one height. Returns each one's run (level, eave line to the ridge's centre line) and the set-out line's height
 * there; null when they don't face each other (roof-skeleton.ts finds their hip or valley segment).
 */
export function ridgeOf(p: Plane, q: Plane): { run: [number, number]; z: number } | null {
  if (dot2(p.up, q.up) > -1 + 1e-9) return null;
  const across = uOf(p, q.a); // eave line to eave line
  const tp = Math.tan(p.pitch * RAD),
    tq = Math.tan(q.pitch * RAD);
  const u1 = (q.z0 - p.z0 + across * tq) / (tp + tq);
  return { run: [u1, across - u1], z: p.z0 + u1 * tp };
}

/** Where a rafter ends or bears, on its plane: a cut's kind and where it is (u). */
export type Cut =
  /** the low end: its outermost point u (negative: outside the eave line), cut plumb or square to the rafter */
  | { kind: "tail"; u: number; shape: "plumb" | "square" }
  /** a skillion's high end: its outermost point u, plumb or square */
  | { kind: "high_tail"; u: number; shape: "plumb" | "square" }
  /** a plumb cut against a ridge's face at u */
  | { kind: "ridge"; u: number }
  /** a birdsmouth: its heel (where the seat meets the plumb cut) at u, on a plate whose top is plate above the eave line */
  | { kind: "birdsmouth"; u: number; plate: number };

export type Profile = {
  /** The outline in the member's own frame (a, b), counter-clockwise. */
  pts: P2[];
  /** Long point to long point. */
  length: number;
  /** Section (u, w) of the own frame's origin, and the own frame's axes in the section. */
  origin: P2;
  /** A section point in the own frame. */
  own: (u: number, w: number) => P2;
  /** The same points in the section, (u, w). */
  sec: P2[];
  /** Each cut's points: at the low end (bottom and top corner), each birdsmouth (heel, top of its plumb cut, its seat's
   *  end), at the high end (bottom and top corner), in the own frame. */
  low: { bottom: P2; top: P2 };
  high: { bottom: P2; top: P2 };
  birds: { heel: P2; foot: P2; seatEnd: P2; topAbove: P2; seat: number; plumb: number; square: number }[];
};

/** Heel and topAbove lie on the same plumb line, expressed in the member's orthonormal frame. */
export const heightAbovePlate = (bird: Profile["birds"][number]) => Math.hypot(bird.topAbove[0] - bird.heel[0], bird.topAbove[1] - bird.heel[1]);

/**
 * A member lying in a plane square to its eave (a rafter, a fly rafter), between its two end cuts with a birdsmouth
 * over each plate it bears on. top0: its top edge's height above the eave line at u 0; depth square to it. Refuses (a
 * sentence) what can't be cut: a birdsmouth that wouldn't bear, or would take the rafter's whole depth.
 */
export function rafterProfile(pitch: number, depth: number, top0: number, cuts: Cut[]): Profile | string {
  const c = Math.cos(pitch * RAD),
    s = Math.sin(pitch * RAD),
    t = Math.tan(pitch * RAD);
  const top = (u: number) => top0 + u * t;
  const under = (u: number) => top(u) - depth / c;
  const low = cuts.find((x) => x.kind === "tail") as Extract<Cut, { kind: "tail" }> | undefined;
  const high = cuts.find((x) => x.kind === "ridge" || x.kind === "high_tail") as Extract<Cut, { kind: "ridge" | "high_tail" }> | undefined;
  if (!low || !high) return "a rafter needs a cut at each end";
  const birds = cuts.filter((x): x is Extract<Cut, { kind: "birdsmouth" }> => x.kind === "birdsmouth").sort((p, q) => p.u - q.u);
  // the low end: plumb, both corners at u; square, its top corner (the long point) at u
  const lb: P2 = low.shape === "plumb" ? [low.u, under(low.u)] : [low.u + depth * s, top(low.u) - depth * c];
  const lt: P2 = [low.u, top(low.u)];
  // the high end: a ridge's face or a plumb tail, both corners at u; a square tail, its bottom corner (the long point) at u
  const hb: P2 = [high.u, under(high.u)];
  const ht: P2 = high.kind === "high_tail" && high.shape === "square" ? [high.u - depth * s, under(high.u) + depth * c] : [high.u, top(high.u)];
  const sec: P2[] = [];
  const notes: Profile["birds"] = [];
  const birdSec: { heel: P2; foot: P2; seatEnd: P2; topAbove: P2; seat: number; plumb: number }[] = [];
  // (a tail cut plumb at the heel, with no eave: the tail cut is the birdsmouth's plumb cut, so only its seat is cut)
  const flush = low.shape === "plumb" && birds.length > 0 && Math.abs(birds[0].u - low.u) < 0.5;
  if (!flush) sec.push(lb);
  for (const b of birds) {
    const first = flush && b === birds[0];
    if (!first && (b.u < lb[0] + EPS || b.u > hb[0] - EPS)) return "a birdsmouth falls outside the rafter (a square-cut tail needs more eave)";
    const foot: P2 = [b.u, under(b.u)];
    if (b.plate <= foot[1] + 0.05) return "a plate sits below the rafter there, so it wouldn't bear on it";
    if (b.plate >= top(b.u) - 0.05) return "a birdsmouth would cut right through the rafter";
    const seat = (b.plate - foot[1]) / t;
    const end: P2 = [b.u + seat, b.plate];
    if (end[0] > hb[0] + EPS) return "a birdsmouth's seat runs past the rafter's end";
    sec.push(...(first ? [] : [foot]), [b.u, b.plate], end);
    birdSec.push({ heel: [b.u, b.plate], foot: first ? [b.u, b.plate] : foot, seatEnd: end, topAbove: [b.u, top(b.u)], seat, plumb: first ? 0 : b.plate - foot[1] });
  }
  sec.push(hb, ht, lt);
  // (a seat that ends on the rafter's end, a skillion's high plate with no overhang: one corner, not two)
  for (let i = sec.length - 1; i > 0; i--) if (Math.hypot(sec[i][0] - sec[i - 1][0], sec[i][1] - sec[i - 1][1]) < 1e-6) sec.splice(i, 1);
  // into the own frame: a along the rafter, b square up from its underside; a 0 at its furthest low point
  const raw = sec.map(([u, w]): P2 => [u * c + w * s, -u * s + w * c]);
  const a0 = Math.min(...raw.map((p) => p[0])),
    b0 = top0 * c - depth; // every underside point's b
  const own = (u: number, w: number): P2 => [u * c + w * s - a0, -u * s + w * c - b0];
  const pts = sec.map(([u, w]) => own(u, w));
  for (const b of birdSec) notes.push({ heel: own(...b.heel), foot: own(...b.foot), seatEnd: own(...b.seatEnd), topAbove: own(...b.topAbove), seat: b.seat, plumb: b.plumb, square: b.plumb ? b.seat * s : 0 });
  const length = Math.max(...pts.map((p) => p[0]));
  const lowBottom: P2 = flush ? [birds[0].u, birds[0].plate] : lb;
  return { pts, length, origin: [a0 * c - b0 * s, a0 * s + b0 * c], own, sec, low: { bottom: own(...lowBottom), top: own(...lt) }, high: { bottom: own(...hb), top: own(...ht) }, birds: notes };
}

/** A convex outline's overlap with another, where they overlap least (at or below 0: they don't). */
export function overlapDepth(A: P2[], B: P2[]) {
  let least = Infinity;
  for (const poly of [A, B])
    for (let i = 0; i < poly.length; i++) {
      const e: P2 = [poly[(i + 1) % poly.length][0] - poly[i][0], poly[(i + 1) % poly.length][1] - poly[i][1]],
        l = Math.hypot(e[0], e[1]);
      if (l < 1e-9) continue;
      const ax: P2 = [-e[1] / l, e[0] / l],
        pa = A.map((p) => dot2(p, ax)),
        pb = B.map((p) => dot2(p, ax));
      least = Math.min(least, Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb)));
    }
  return least;
}

/** The convex hull of some points (counter-clockwise). */
export function hull(pts: P2[]): P2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: P2, a: P2, b: P2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: P2[] = [],
    upper: P2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

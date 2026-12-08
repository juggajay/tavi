// Equal-speed rectilinear offsets. Their arrival time is the distance to the boundary in the square metric.
// Partition at plane intersections, then retain the face reached by each eave. Unlike a lower envelope of infinite
// planes, the finite edges retain re-entrant corners and therefore valleys. Gable ends are stationary boundaries.
import { type P2, type Plane, RAD, dot2, uOf, setOutZ } from "./roof-planes.js";
import type { Vec3 } from "../shared/protocol.js";
import { OutlineRefusal, angledSkeleton, needsAngled } from "./roof-angled.js";

const E = 1e-7;
/** A hip end finished in a Dutch gable (a gablet), as he gives it on its wall's edge: by the gable's width, its setback
 *  from the end wall's outside, or its barge length (foot to ridge along the rafter); one of them. */
export type DutchGableInput = { width?: number; setback?: number; barge?: number; trimmer?: { size: [number, number] } };
export type RoofEdge = { kind: "eave" | "gable"; pitch?: number; plate_height?: number; wall?: string; overhang?: number; dutch_gable?: DutchGableInput };
/** A Dutch gable as the skeleton has it: the hip end's plane (on edge) stops at its gable line, d in from that wall's
 *  outside; its side planes run on to that line, the ridge with them (gable: the ridge's end on it), and the hips stop at
 *  the gable's feet (d in from both walls, at the gable's foot height). */
export type DutchGable = { edge: number; plane: string; sides: [string, string]; d: number; width: number; feet: [Vec3, Vec3]; gable: Vec3; ridge: string };
export type RoofLine = { id: string; kind: "ridge" | "hip" | "valley"; planes: [string, string]; a: Vec3; b: Vec3; length: number };
export type RoofFace = { plane: string; points: P2[] };
/** Where two plate heights meet (roofSkeletonHeights): a lower plane's face beside a line where a higher plane is at its
 *  plate, from a to b. wall: the outline edge that is that higher wall (the lower roof runs into it); null where the
 *  line is a higher wall's line carried on past a corner, or square across a step in one wall line: the higher roof's
 *  rafters bear there on a wall or beam the outline doesn't have, and the lower roof runs under its eave beside it. */
export type RoofStep = { low: string; high: string; a: P2; b: P2; wall: number | null };
/** A place two planes' rafters both run: above, the higher roof's eave carried on over the lower roof (other); not
 *  above, the lower roof's own eave under the higher one's (other). */
export type RoofOver = { plane: string; other: string; above: boolean; points: P2[] };
/** heights: each edge's plate height, where they differ; corners: a plane made at a step in one wall line (the
 *  outline's corner at), the higher roof's end over it. */
export type RoofSkeleton = { outline: P2[]; edges: RoofEdge[]; planes: Plane[]; faces: RoofFace[]; lines: RoofLine[]; heights?: number[]; steps?: RoofStep[]; over?: RoofOver[]; corners?: { at: number; plane: string; high: number; low: number }[]; sides?: number[]; dutch?: DutchGable[] };
/** Where a Dutch gable's hip end stops: edge, and its setback d from that wall's outside. */
export type DutchAt = { edge: number; d: number };
/** The gable line of each Dutch gable, as a partition line n . q = d (n made unique the way the plane lines are). */
function gableLines(planes: Plane[], dutch: DutchAt[]): { n: P2; d: number }[] {
  return dutch.flatMap((g) => {
    const p = planes.find((q) => q.id === `P${g.edge + 1}`);
    if (!p) return [];
    const sg = p.up[0] < -E || (Math.abs(p.up[0]) < E && p.up[1] < 0) ? -1 : 1;
    return [{ n: [p.up[0] * sg, p.up[1] * sg] as P2, d: (dot2(p.up, p.a) + g.d) * sg }];
  });
}
/** Each Dutch gable as the made skeleton has it: its hips' tops (the gable's feet) and the ridge's end on its line. */
function dutchOf(lines: RoofLine[], planes: Plane[], dutch: DutchAt[]): DutchGable[] {
  return dutch.flatMap((g) => {
    const p = planes.find((q) => q.id === `P${g.edge + 1}`);
    if (!p) return [];
    const hips = lines.filter((l) => l.kind === "hip" && l.planes.includes(p.id) && Math.abs(uOf(p, [l.b[0], l.b[1]]) - g.d) < 1e-4);
    if (hips.length !== 2) return [];
    const along = (q: Vec3) => dot2([q[0] - p.a[0], q[1] - p.a[1]], p.dir);
    hips.sort((a, b) => along(a.b) - along(b.b));
    const sides = hips.map((h) => h.planes.find((id) => id !== p.id)!) as [string, string];
    const ridge = lines.find((l) => l.kind === "ridge" && sides.every((id) => l.planes.includes(id)) && [l.a, l.b].some((q) => Math.abs(uOf(p, [q[0], q[1]]) - g.d) < 1e-4));
    if (!ridge) return [];
    const gable = [ridge.a, ridge.b].find((q) => Math.abs(uOf(p, [q[0], q[1]]) - g.d) < 1e-4)!;
    return [{ edge: g.edge, plane: p.id, sides, d: g.d, width: Math.hypot(hips[1].b[0] - hips[0].b[0], hips[1].b[1] - hips[0].b[1]), feet: [hips[0].b, hips[1].b], gable, ridge: ridge.id }];
  });
}
/** Where no plane of the roof is the roof's own at a place in plan, so no face can be placed there: the outline's eave
 *  edges (by index) whose walls are nearest that place. The maker refuses it in words naming them. */
export class SkeletonError extends Error {
  constructor(readonly edges: number[], readonly at: P2) {
    super(`No plane of the roof is the roof's own near edge${edges.length > 1 ? "s" : ""} ${edges.map(i => i + 1).join(", ")}.`);
  }
}
/** The eave edges whose walls are nearest a place (square measure, past a wall's ends too): the nearest, and any other
 *  within the widest eave of it. */
function edgesNear(points: P2[], edges: RoofEdge[], each: number[], q: P2): number[] {
  const away = edges.map((e, i) => {
    if (e.kind !== "eave") return Infinity;
    const a = points[i], b = points[(i + 1) % points.length], k = Math.abs(a[1] - b[1]) < E ? 0 : 1, v = 1 - k;
    return Math.max(Math.abs(q[v] - a[v]), Math.min(a[k], b[k]) - q[k], q[k] - Math.max(a[k], b[k]));
  });
  const least = Math.min(...away), within = Math.max(1, ...each);
  return away.flatMap((d, i) => (d <= least + within ? [i] : []));
}
/** The lines of the walls (x or y of each corner), as partition lines n . q = d. */
const wallLines = (points: P2[]): { n: P2; d: number }[] => [0, 1].flatMap(axis => [...new Set(points.map(q => q[axis]))].map(d => ({ n: (axis === 0 ? [1, 0] : [0, 1]) as P2, d })));
/** Does a piece cross the line (some of it each side)? */
const crosses = (p: P2[], { n, d }: { n: P2; d: number }) => p.some(q => dot2(n, q) < d - E) && p.some(q => dot2(n, q) > d + E);
/** Pieces cut on each line they cross. */
function cutOn(pieces: P2[][], lines: { n: P2; d: number }[]): P2[][] {
  let out = pieces;
  for (const l of lines) out = out.flatMap(p => (crosses(p, l) ? [clip(p, l.n, l.d), clip(p, [-l.n[0], -l.n[1]], -l.d)].filter(q => q.length >= 3 && Math.abs(area(q)) > E) : [p]));
  return out;
}
/** A piece of the roof in plan, with the plane that owns it: the one whose height is the roof's at its middle. With a
 *  different eave on each wall (byParts) the cells are cut on the eaves' lines, not the walls', and over the walls a
 *  place is owned by the walls, in an eave by that eave's strip: a piece across a wall's line has its middle on that
 *  line or either side of it, so it is the plane that owns each of its parts cut on the walls' lines (the piece is kept
 *  whole, so its edges still meet its neighbours'; one whose parts two planes own is cut beforehand). A piece no plane
 *  owns, or one whose parts two planes own, is refused (SkeletonError), naming the edges nearest it. */
function placed(piece: P2[], ownerOf: (q: P2) => Plane | undefined, points: P2[], edges: RoofEdge[], each: number[], byParts = false): RoofFace {
  const walls = wallLines(points), owner = byParts && walls.some(l => crosses(piece, l)) ? undefined : ownerOf(mid(piece));
  if (owner) return { plane: owner.id, points: piece };
  const parts = cutOn([piece], walls), owners = parts.map(p => ownerOf(mid(p)));
  if (owners.some(o => !o || o !== owners[0])) { const m = mid(parts[owners.findIndex(o => !o || o !== owners[0])] ?? piece); throw new SkeletonError(edgesNear(points, edges, each, m), m); }
  return { plane: owners[0]!.id, points: piece };
}
/** Is the outline's corner at point k a straight one (its two edges in one line)? Only a step between two plate heights. */
export const straightCorner = (points: P2[], k: number) => {
  const n = points.length, a = points[(k + n - 1) % n], b = points[k], c = points[(k + 1) % n];
  return (Math.abs(a[1] - b[1]) < E && Math.abs(b[1] - c[1]) < E) || (Math.abs(a[0] - b[0]) < E && Math.abs(b[0] - c[0]) < E);
};
export const area = (p: P2[]) => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - a[1] * b[0]; }, 0) / 2;
export const mid = (p: P2[]): P2 => [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length];
export function inside(p: P2[], q: P2) {
  let yes = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const a = p[i], b = p[j];
    if ((a[1] > q[1]) !== (b[1] > q[1]) && q[0] < (b[0] - a[0]) * (q[1] - a[1]) / (b[1] - a[1]) + a[0]) yes = !yes;
  }
  return yes;
}
/** Keep n dot point <= d. */
export function clip(p: P2[], n: P2, d: number): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length], da = dot2(n, a) - d, db = dot2(n, b) - d;
    if (da <= E) out.push(a);
    if ((da < -E && db > E) || (da > E && db < -E)) { const t = da / (da - db); out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]); }
  }
  return out.filter((q, i) => !i || Math.hypot(q[0] - out[i - 1][0], q[1] - out[i - 1][1]) > E);
}
/** A corner within this many degrees of a right angle, of straight on or of turning back is refused (outlineError). */
const NEAR = 0.5;
/** Do segments ab and uv cross, or come within E of each other? */
function segmentsMeet(a: P2, b: P2, u: P2, v: P2): boolean {
  const o = (p: P2, q: P2, r: P2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  if (o(a, b, u) * o(a, b, v) < 0 && o(u, v, a) * o(u, v, b) < 0) return true;
  const to = (q: P2, p: P2, r: P2) => { const d: P2 = [r[0] - p[0], r[1] - p[1]], l2 = d[0] * d[0] + d[1] * d[1], t = l2 ? Math.max(0, Math.min(1, ((q[0] - p[0]) * d[0] + (q[1] - p[1]) * d[1]) / l2)) : 0; return Math.hypot(q[0] - p[0] - t * d[0], q[1] - p[1] - t * d[1]); };
  return Math.min(to(a, u, v), to(b, u, v), to(u, a, b), to(v, a, b)) <= E;
}
/** heights: each edge's plate height; where they're given, two eaves in one line at different heights (a step) may
 *  meet at a straight corner. An outline whose corners aren't all square is taken (roof-angled.ts builds it); one
 *  nearly square, nearly straight or nearly turned back is refused. */
export function outlineError(points: P2[], edges: RoofEdge[], heights?: number[]): string | null {
  if (points.length < 4 || points.length > 24 || edges.length !== points.length) return "give four to 24 corners and one eave or gable value for each edge";
  if (Math.abs(area(points)) < 1) return "the outline needs an area";
  const coordinateScale = Math.max(1, ...points.flat().map(Math.abs));
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length], c = points[(i + 2) % points.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], ex = c[0] - b[0], ey = c[1] - b[1];
    const length = Math.hypot(dx, dy), nextLength = Math.hypot(ex, ey);
    // (a step between two plate heights: two eaves in one line, going on the same way)
    const next = (i + 1) % points.length;
    const step = heights !== undefined && edges[i].kind === "eave" && edges[next].kind === "eave" && Math.abs(heights[i] - heights[next]) > E && straightCorner(points, next) && dx * ex + dy * ey > 0;
    // Perpendicularity is dimensionless. Bound arithmetic round-off on unit
    // directions rather than comparing a dot product in square millimetres.
    // Subtracting nearby coordinates also costs precision: include that error
    // for short edges in a large outline before normalising their directions.
    const angularRoundoff = 32 * Number.EPSILON * (1 + coordinateScale / length + coordinateScale / nextLength);
    if (length < 1 || nextLength < 1) return "every edge must be 1 mm long at least";
    // A corner that isn't square goes to the weighted skeleton (roof-angled.ts). One that is nearly square, nearly
    // straight or nearly turned back on itself is refused: its lines would run off a hair from where they are meant.
    const cos = dx / length * (ex / nextLength) + dy / length * (ey / nextLength), sin = dx / length * (ey / nextLength) - dy / length * (ex / nextLength);
    if (!step && Math.abs(cos) > angularRoundoff) {
      const turn = Math.atan2(Math.abs(sin), cos) / RAD, at = `corner ${next + 1}`, say = (v: number) => (v >= 0.1 ? `${Math.round(v * 10) / 10}` : `${Number(v.toPrecision(2))}`);
      if (Math.abs(sin) <= angularRoundoff) return cos > 0 ? `${at} is straight: edges ${i + 1} and ${next + 1} run on in one line at one height, so they are one edge; leave that corner out` : "the outline must not cross or touch itself";
      if (turn < NEAR) return `${at} turns only ${say(turn)} degrees: give edges ${i + 1} and ${next + 1} in one line (leave that corner out), or turn it ${NEAR} degrees at least`;
      if (turn > 180 - NEAR) return `${at} is too sharp (${say(180 - turn)} degrees between its walls): open it to ${NEAR} degrees at least`;
      if (Math.abs(turn - 90) < NEAR) return `${at} is ${say(Math.abs(turn - 90))} degrees off a right angle: give it right-angled if its walls are square, or ${NEAR} degrees off at least`;
    }
    const axis = (p: P2, q: P2) => Math.abs(p[0] - q[0]) <= E || Math.abs(p[1] - q[1]) <= E;
    for (let j = i + 2; j < points.length; j++) {
      if ((j + 1) % points.length === i) continue;
      const u = points[j], v = points[(j + 1) % points.length];
      // (two edges along the axes: their boxes; any other two, whether they cross or come within E)
      if (axis(a, b) && axis(u, v) ? Math.max(Math.min(a[0], b[0]), Math.min(u[0], v[0])) <= Math.min(Math.max(a[0], b[0]), Math.max(u[0], v[0])) + E &&
          Math.max(Math.min(a[1], b[1]), Math.min(u[1], v[1])) <= Math.min(Math.max(a[1], b[1]), Math.max(u[1], v[1])) + E : segmentsMeet(a, b, u, v)) return "the outline must not cross or touch itself: give one ring round the outside of the walls (a roof round a courtyard isn't built)";
    }
    // A stationary end is supported by the two continuing side planes.
    const nextEdge = edges[(i + 1) % edges.length];
    if ((edges[i].kind === "gable" || nextEdge.kind === "gable") && (dx * ey - dy * ex) * area(points) < 0) return "a gable must be an outside end between two eaves";
    if (nextEdge.kind === "gable" && (edges[i].kind !== "eave" || edges[(i + 2) % edges.length].kind !== "eave")) return "a gable must be an outside end between two eaves";
  }
  if (edges.filter(e => e.kind === "eave").length < 2) return "the outline needs at least two eaves";
  return null;
}

/** Each edge's overhang: one for every eave, or a list with one for each edge. A gable has none. */
export const edgeOverhangs = (edges: RoofEdge[], overhang: number | number[]): number[] => edges.map((e, i) => e.kind === "gable" ? 0 : typeof overhang === "number" ? overhang : overhang[i] ?? 0);
/** Is the outline's corner at point i an outside corner (the roof turns round it), not an inside one? */
export const outsideCorner = (points: P2[], i: number) => {
  const a = points[(i + points.length - 1) % points.length], b = points[i], c = points[(i + 1) % points.length];
  return ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) * area(points) > 0;
};

/** Outward offset of the eaves, each by its own overhang; gables stay at their stated line. At a corner the eave line
 *  turns where the two walls' eave lines cross. */
export function eaveOutline(points: P2[], edges: RoofEdge[], overhang: number | number[]): P2[] {
  const sign = Math.sign(area(points)), each = edgeOverhangs(edges, overhang);
  return points.map((p, i) => {
    const before = points[(i + points.length - 1) % points.length], after = points[(i + 1) % points.length];
    const move = (a: P2, b: P2, o: number): P2 => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [sign * (b[1] - a[1]) / l * o, -sign * (b[0] - a[0]) / l * o]; };
    const a = move(before, p, each[(i + edges.length - 1) % edges.length]), b = move(p, after, each[i]);
    // (a step between two plate heights in one wall line: one eave line, both edges' overhang the same)
    if (straightCorner(points, i)) return [p[0] + b[0], p[1] + b[1]];
    // (a corner that isn't square: where the two moved lines cross, a . x = |a|^2 and b . x = |b|^2 from the corner)
    const axis = (u: P2, v: P2) => Math.abs(u[0] - v[0]) < E || Math.abs(u[1] - v[1]) < E;
    if (!axis(before, p) || !axis(p, after)) {
      const d1 = Math.hypot(p[0] - before[0], p[1] - before[1]), d2 = Math.hypot(after[0] - p[0], after[1] - p[1]);
      const m1: P2 = [sign * (p[1] - before[1]) / d1, -sign * (p[0] - before[0]) / d1], m2: P2 = [sign * (after[1] - p[1]) / d2, -sign * (after[0] - p[0]) / d2];
      const o1 = each[(i + edges.length - 1) % edges.length], o2 = each[i], det = m1[0] * m2[1] - m1[1] * m2[0];
      if (Math.abs(det) > 1e-12) return [p[0] + (o1 * m2[1] - m1[1] * o2) / det, p[1] + (m1[0] * o2 - o1 * m2[0]) / det];
    }
    return [p[0] + a[0] + b[0], p[1] + a[1] + b[1]];
  });
}

/**
 * overhang: one for every eave, or one for each edge. With different overhangs the planes over the walls are the
 * same; outside the walls each eave is its own strip. At an outside corner the two strips meet on the hip's line as
 * far as the narrower one goes, and the wider one runs on to the narrower eave's line. At an inside corner beside a
 * wall with no eave the other wall's strip runs up to that wall's outside face.
 */
export function roofSkeleton(points: P2[], edges: RoofEdge[], pitch: number, plates: number | number[], overhang: number | number[] = 0, dutch: DutchAt[] = []): RoofSkeleton {
  // (an edge off the plan's axes, or an eave at a pitch of its own: the weighted straight skeleton, roof-angled.ts)
  if (needsAngled(points, edges, pitch)) {
    const heights = typeof plates === "number" ? [plates] : plates.filter((_, i) => edges[i].kind === "eave");
    if (heights.some(h => Math.abs(h - heights[0]) > E)) throw new OutlineRefusal("a roof whose corners aren't all right angles, or whose pitches differ, is built at one plate height so far: give every edge the same plate height");
    if (dutch.length) throw new OutlineRefusal("a Dutch gable isn't built on a roof whose corners aren't all right angles, or whose pitches differ, yet: leave dutch_gable out");
    return angledSkeleton(points, edges, pitch, heights[0] ?? (typeof plates === "number" ? plates : plates[0]), overhang);
  }
  // (each edge's own plate height: where the eaves' differ, roofSkeletonHeights; one height all round, as it always was)
  let plate = typeof plates === "number" ? plates : plates[0];
  if (typeof plates !== "number") {
    const eaveHeights = plates.filter((_, i) => edges[i].kind === "eave");
    if (eaveHeights.some(h => Math.abs(h - eaveHeights[0]) > E)) return roofSkeletonHeights(points, edges, pitch, plates, overhang, dutch);
    plate = eaveHeights[0] ?? plate;
  }
  const each = edgeOverhangs(edges, overhang), eaveOnes = each.filter((_, i) => edges[i].kind !== "gable");
  const even = eaveOnes.every(v => Math.abs(v - eaveOnes[0]) < E), one = even ? eaveOnes[0] ?? 0 : 0;
  const boundary = eaveOutline(points, edges, each), sign = Math.sign(area(points));
  const planes: Plane[] = points.flatMap((a, i) => {
    if (edges[i].kind === "gable") return [];
    const b = points[(i + 1) % points.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]), dir: P2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    return [{ id: `P${i + 1}`, a, dir, up: [-sign * dir[1], sign * dir[0]] as P2, z0: plate, pitch }];
  });
  // Collinear eaves share a plane. Keep their edge ids in the input, but one face owner avoids false seams.
  const unique = planes.filter((p, i) => !planes.slice(0, i).some(q => dot2(p.up, q.up) > 1 - E && Math.abs(uOf(p, q.a)) < E));
  const lines: { n: P2; d: number }[] = [];
  for (let i = 0; i < unique.length; i++) for (const q of unique.slice(i + 1)) {
    const p = unique[i], n: P2 = [p.up[0] - q.up[0], p.up[1] - q.up[1]], l = Math.hypot(...n);
    if (l < E) continue;
    const d = dot2(p.up, p.a) - dot2(q.up, q.a), sign = n[0] < -E || (Math.abs(n[0]) < E && n[1] < 0) ? -1 : 1;
    const N: P2 = [n[0] / l * sign, n[1] / l * sign], D = d / l * sign;
    if (!lines.some(v => Math.hypot(v.n[0] - N[0], v.n[1] - N[1]) < E && Math.abs(v.d - D) < E)) lines.push({ n: N, d: D });
  }
  // (a Dutch gable's line splits the faces there too)
  for (const g of gableLines(unique, dutch)) if (!lines.some(v => Math.hypot(v.n[0] - g.n[0], v.n[1] - g.n[1]) < E && Math.abs(v.d - g.d) < E)) lines.push(g);
  // A Dutch gable's hip end reaches no further in from its wall than the gable's line.
  const reachOf = (i: number) => dutch.find(g => g.edge === i)?.d;
  // A rigid turn and its inverse leave round-off on otherwise identical axes.
  // Those values describe one partition line, never a sliver cell.
  const coordinates = (axis: number) => boundary.map(q => q[axis]).sort((a, b) => a - b).filter((v, i, all) => !i || v - all[i - 1] > E);
  const xs = coordinates(0), ys = coordinates(1);
  const cells: P2[][] = [];
  for (let i = 1; i < xs.length; i++) for (let j = 1; j < ys.length; j++) {
    const a = xs[i - 1], b = xs[i], c = ys[j - 1], d = ys[j];
    if (b - a > E && d - c > E && inside(boundary, [(a + b) / 2, (c + d) / 2])) cells.push([[a, c], [b, c], [b, d], [a, d]]);
  }
  let pieces = cells;
  for (const { n, d } of lines) pieces = pieces.flatMap(p => {
    if (!p.some(q => dot2(n, q) < d - E) || !p.some(q => dot2(n, q) > d + E)) return [p];
    return [clip(p, n, d), clip(p, [-n[0], -n[1]], -d)].filter(q => q.length >= 3 && Math.abs(area(q)) > E);
  });
  const arrivalFrom = (line: P2[], out: number) => (q: P2) => Math.min(...edges.flatMap((e, i) => {
    if (e.kind === "gable") return [];
    const a = line[i], b = line[(i + 1) % line.length], prev = edges[(i + edges.length - 1) % edges.length], next = edges[(i + 1) % edges.length];
    const horizontal = Math.abs(a[1] - b[1]) < E, k = horizontal ? 0 : 1, v = horizontal ? 1 : 0;
    let lo = Math.min(a[k], b[k]), hi = Math.max(a[k], b[k]);
    if (prev.kind === "gable") { if (a[k] < b[k]) lo = -Infinity; else hi = Infinity; }
    if (next.kind === "gable") { if (b[k] < a[k]) lo = -Infinity; else hi = Infinity; }
    const reach = dutch.length ? reachOf(i) : undefined;
    if (reach !== undefined && Math.abs(q[v] - a[v]) - out > reach + E) return [];
    return [Math.max(Math.abs(q[v] - a[v]), lo - q[k], q[k] - hi) - out];
  }));
  const byArrival = (arrival: (q: P2) => number) => (q: P2) => { const height = arrival(q); return unique.find(p => Math.abs(uOf(p, q) - height) < 1e-5); };
  // One overhang all round: the offset outline's own arrival. Different overhangs: over the walls the plate outline's
  // arrival; in an eave, the edge whose strip the place is in (outside its plate by no more than its overhang, along
  // it from corner to corner and round an outside corner as far as the next eave goes). Two strips share a corner:
  // at an outside corner the lower plane has the place, at an inside corner the higher.
  const planeOfEdge = (i: number) => { const a = points[i], b = points[(i + 1) % points.length]; return unique.find(p => Math.abs(uOf(p, a)) < E && Math.abs(uOf(p, b)) < E && dot2([b[0] - a[0], b[1] - a[1]], p.dir) > 0); };
  const inEave = (q: P2) => {
    const found = edges.flatMap((e, i) => {
      if (e.kind === "gable" || each[i] < E) return [];
      const a = points[i], b = points[(i + 1) % points.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]), dir: P2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
      const d = dot2([q[0] - a[0], q[1] - a[1]], [sign * dir[1], -sign * dir[0]]), w = dot2([q[0] - a[0], q[1] - a[1]], dir), next = (i + 1) % points.length;
      if (d <= E || d > each[i] + E) return [];
      if (w < (outsideCorner(points, i) ? -each[(i + edges.length - 1) % edges.length] : 0) - E || w > l + (outsideCorner(points, next) ? each[next] : 0) + E) return [];
      return [{ i, d }];
    });
    if (found.length < 2) return found[0] && planeOfEdge(found[0].i);
    const [p, q2] = found, n = points.length, corner = (p.i + 1) % n === q2.i ? q2.i : (q2.i + 1) % n === p.i ? p.i : -1;
    const lower = p.d > q2.d ? p : q2, higher = p.d > q2.d ? q2 : p;
    return planeOfEdge((corner < 0 || outsideCorner(points, corner) ? lower : higher).i);
  };
  const overWalls = byArrival(arrivalFrom(points, 0));
  const ownerOf = even ? byArrival(arrivalFrom(boundary, one)) : (q: P2) => inside(points, q) ? overWalls(q) : inEave(q);
  // (different eaves: the cells are cut on the eaves' lines, not the walls'. A piece across a wall's line whose parts
  // either side are two planes' can't be one plane's; every piece is then cut on that line too, so all the cells still
  // see the same lines. A roof with no such piece keeps its pieces as they were)
  if (!even) {
    const need = new Set<{ n: P2; d: number }>(), walls = wallLines(points);
    for (const piece of pieces) {
      const across = walls.filter(l => crosses(piece, l));
      if (!across.length) continue;
      const owners = cutOn([piece], across).map(p => ownerOf(mid(p)));
      if (owners.some(o => o !== owners[0])) for (const l of across) need.add(l);
    }
    if (need.size) pieces = cutOn(pieces, walls.filter(l => need.has(l)));
  }
  const faces: RoofFace[] = pieces.filter(piece => piece.length >= 3 && Math.abs(area(piece)) > E).map(piece => placed(piece, ownerOf, points, edges, each, !even));
  // All cells saw the same lines, so their shared edges have the same end points.
  const key = (p: P2) => p.map(x => Math.round(x * 1e5)).join(",");
  const map = new Map<string, { f: RoofFace; a: P2; b: P2 }[]>();
  for (const f of faces) for (let i = 0; i < f.points.length; i++) {
    const a = f.points[i], b = f.points[(i + 1) % f.points.length];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < E) continue;
    const k = [key(a), key(b)].sort().join("/");
    map.set(k, [...(map.get(k) ?? []), { f, a, b }]);
  }
  const groups = new Map<string, { kind: RoofLine["kind"]; planes: [string, string]; segments: [P2, P2][] }>();
  for (const pair of map.values()) {
    if (pair.length !== 2 || pair[0].f.plane === pair[1].f.plane) continue;
    const ids = [pair[0].f.plane, pair[1].f.plane].sort() as [string, string], p = unique.find(p => p.id === ids[0])!, q = unique.find(p => p.id === ids[1])!;
    // (beside a wall with no eave another wall's eave ends against its face: a step between two planes, not a line where
    // they meet; and a Dutch gable's face, between its hip end and the side planes running on above it)
    if ((!even || dutch.length) && [pair[0].a, pair[0].b].some(c => Math.abs(uOf(p, c) - uOf(q, c)) > 1e-4)) continue;
    const inP = mid(pair.find(v => v.f.plane === p.id)!.f.points);
    const kind = dot2(p.up, q.up) < -1 + E ? "ridge" : uOf(p, inP) < uOf(q, inP) ? "hip" : "valley";
    const k = `${kind}-${ids.join("-")}`, g = groups.get(k) ?? { kind, planes: ids, segments: [] };
    g.segments.push([pair[0].a, pair[0].b]); groups.set(k, g);
  }
  const result: RoofLine[] = [];
  for (const [id, g] of groups) {
    const [a, b] = g.segments[0], len = Math.hypot(b[0] - a[0], b[1] - a[1]), dir: P2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const ranges = g.segments.map(s => s.map(p => dot2(p, dir)).sort((a, b) => a - b) as [number, number]).sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const range of ranges) { const last = merged.at(-1); if (last && range[0] <= last[1] + E) last[1] = Math.max(last[1], range[1]); else merged.push([...range]); }
    merged.forEach(([lo, hi], i) => {
      const point = (s: number): Vec3 => { const v: P2 = [a[0] + dir[0] * (s - dot2(a, dir)), a[1] + dir[1] * (s - dot2(a, dir))]; return [...v, setOutZ(unique.find(p => p.id === g.planes[0])!, v)]; };
      let u = point(lo), v = point(hi);
      if (u[2] > v[2] + E || (Math.abs(u[2] - v[2]) < E && (u[0] > v[0] + E || (Math.abs(u[0] - v[0]) < E && u[1] > v[1])))) [u, v] = [v, u];
      result.push({ id: `${id}${merged.length > 1 ? `-${i + 1}` : ""}`, kind: g.kind, planes: g.planes, a: u, b: v, length: Math.hypot(...u.map((x, k) => x - v[k])) });
    });
  }
  const sorted = result.sort((a, b) => a.id.localeCompare(b.id));
  return { outline: boundary, edges, planes: unique, faces, lines: sorted, ...(dutch.length ? { dutch: dutchOf(sorted, unique, dutch) } : {}) };
}

/** Merge the pieces of each meeting line between two planes into lines with 3D ends (both roofSkeleton paths, and
 *  roof-angled.ts). */
export function mergeLines(groups: Map<string, { kind: RoofLine["kind"]; planes: [string, string]; segments: [P2, P2][] }>, planes: Plane[]): RoofLine[] {
  const result: RoofLine[] = [];
  for (const [id, g] of groups) {
    const [a, b] = g.segments[0], len = Math.hypot(b[0] - a[0], b[1] - a[1]), dir: P2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const ranges = g.segments.map(s => s.map(p => dot2(p, dir)).sort((a, b) => a - b) as [number, number]).sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const range of ranges) { const last = merged.at(-1); if (last && range[0] <= last[1] + E) last[1] = Math.max(last[1], range[1]); else merged.push([...range]); }
    merged.forEach(([lo, hi], i) => {
      const point = (s: number): Vec3 => { const v: P2 = [a[0] + dir[0] * (s - dot2(a, dir)), a[1] + dir[1] * (s - dot2(a, dir))]; return [...v, setOutZ(planes.find(p => p.id === g.planes[0])!, v)]; };
      let u = point(lo), v = point(hi);
      if (u[2] > v[2] + E || (Math.abs(u[2] - v[2]) < E && (u[0] > v[0] + E || (Math.abs(u[0] - v[0]) < E && u[1] > v[1])))) [u, v] = [v, u];
      result.push({ id: `${id}${merged.length > 1 ? `-${i + 1}` : ""}`, kind: g.kind, planes: g.planes, a: u, b: v, length: Math.hypot(...u.map((x, k) => x - v[k])) });
    });
  }
  return result.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * The same, with each eave edge's own plate height (plates, one for each edge). Each plane rises at the pitch from the
 * outside top of its own wall's plate: its height at a place is its plate height plus tan(pitch) times the level
 * distance in from its wall. Worked in "time" (height over tan(pitch), the lowest plate at 0): each eave starts moving in
 * at its own plate's time and moves in at one speed, so where its plane is at a place is that time plus the distance in.
 *
 * An eave's reach along its wall: past an outside corner, never (its neighbour has that place); past an inside corner,
 * only once its neighbour has moved that far in (the neighbour's time plus the distance past): until a higher wall has
 * started moving, its line carried on past the corner is a wall the lower roof runs against, and then the valley runs
 * from that line, the height difference over tan(pitch) past the corner. Two eaves in one wall line at different
 * heights (a step) make a plane square across the step: the higher roof's end over that line, at the higher plate (its
 * hip from the step's corner); the lower eave reaches past the step as past an inside corner. The roof at a place is the
 * least time over the eaves; its plane is the one whose own height that is.
 *
 * Over the walls that is the roof's frame (faces); outside them, the top surface: the same worked from the line of the
 * eaves, each eave starting at its plate's time less its overhang (a step's corner moved along it by the overhang, to the
 * higher end's eave line). Where the top surface is a higher plane over a lower plane's face (the higher eave carried on
 * over the lower roof), or a lower plane's own eave lies under a higher one's, over says so: both planes' rafters run
 * there. steps lists where a lower face meets a higher plane at its plate.
 */
function roofSkeletonHeights(points: P2[], edges: RoofEdge[], pitch: number, plates: number[], overhang: number | number[], dutch: DutchAt[] = []): RoofSkeleton {
  const n = points.length, T = Math.tan(pitch * RAD), sign = Math.sign(area(points)), each = edgeOverhangs(edges, overhang);
  const eaves = edges.flatMap((e, i) => (e.kind === "eave" ? [i] : []));
  const lowest = Math.min(...eaves.map(i => plates[i])), tOf = (z: number) => (z - lowest) / T;
  const boundary = eaveOutline(points, edges, each);
  const ownPlane = (i: number): Plane => {
    const a = points[i], b = points[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]), dir: P2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    return { id: `P${i + 1}`, a, dir, up: [-sign * dir[1], sign * dir[0]], z0: plates[i], pitch };
  };
  // Eaves whose planes coincide share a plane: in one line at one height, as ever; or a wall stepped out (or in) from
  // another under the same slope, its plate lower (or higher) by the step times tan(pitch), to a millimetre.
  const same = (p: Plane, q: Plane) => dot2(p.up, q.up) > 1 - E && Math.abs(p.z0 - q.z0 - T * uOf(q, p.a)) < (Math.abs(uOf(q, p.a)) < E ? E : 1);
  const collinear = (p: Plane, q: Plane) => dot2(p.up, q.up) > 1 - E && Math.abs(uOf(q, p.a)) < E;
  // (a stepped-out wall's two short side walls, between two eaves on one plane: under that slope, no slope of their own)
  const sides = eaves.filter(i => {
    const prev = (i + n - 1) % n, next = (i + 1) % n;
    if (edges[prev].kind !== "eave" || edges[next].kind !== "eave" || straightCorner(points, i) || straightCorner(points, next)) return false;
    const p = ownPlane(prev), q = ownPlane(next);
    return same(p, q) && !collinear(p, q);
  });
  const own = new Map<number, Plane>();
  for (const i of eaves) if (!sides.includes(i)) own.set(i, ownPlane(i));
  const unique: Plane[] = [];
  for (const p of own.values()) if (!unique.some(q => same(p, q))) unique.push(p);
  const planeOf = new Map<number, Plane>([...own].map(([i, p]) => [i, unique.find(q => same(p, q))!]));
  // A step: the higher roof's end square across it (it may be a plane already there, a wall in that line at that height)
  const corners: NonNullable<RoofSkeleton["corners"]> = [];
  for (let k = 0; k < n; k++) {
    const prev = (k + n - 1) % n;
    if (edges[prev].kind !== "eave" || edges[k].kind !== "eave" || !straightCorner(points, k) || Math.abs(plates[prev] - plates[k]) < E) continue;
    const high = plates[prev] > plates[k] ? prev : k, s = points[k], toward = high === prev ? points[prev] : points[(k + 1) % n];
    const l = Math.hypot(toward[0] - s[0], toward[1] - s[1]), up: P2 = [(toward[0] - s[0]) / l, (toward[1] - s[1]) / l];
    const end: Plane = { id: `S${k + 1}`, a: s, dir: [sign * up[1], -sign * up[0]], up, z0: plates[high], pitch };
    const found = unique.find(q => same(q, end));
    if (!found) unique.push(end);
    corners.push({ at: k, plane: (found ?? end).id, high, low: high === prev ? k : prev });
  }
  type End = { kind: "gable" } | { kind: "convex" } | { kind: "reflex"; t: number };
  /** max: a Dutch gable's hip end reaches no further in from its line than this. */
  type Arm = { k: number; v: number; at: number; s: number; lo: number; hi: number; t: number; ends: [End, End]; max?: number };
  const endAt = (k: number, me: number, nb: number, times: number[]): End =>
    edges[nb].kind === "gable" || sides.includes(nb) ? { kind: "gable" } : straightCorner(points, k) ? (plates[me] < plates[nb] ? { kind: "reflex", t: times[nb] } : { kind: "convex" }) : outsideCorner(points, k) ? { kind: "convex" } : { kind: "reflex", t: times[nb] };
  // (out: how far each line is out from its wall, so a Dutch gable's reach in from the wall is the same on both)
  const armsOf = (line: P2[], times: number[], out?: number[]): Arm[] => {
    const arms: Arm[] = [];
    for (const i of eaves) {
      if (sides.includes(i)) continue;
      const a = line[i], b = line[(i + 1) % n], k = Math.abs(a[1] - b[1]) < E ? 0 : 1, v = 1 - k;
      const first = endAt(i, i, (i + n - 1) % n, times), last = endAt((i + 1) % n, i, (i + 1) % n, times);
      const reach = dutch.find(g => g.edge === i)?.d;
      arms.push({ k, v, at: a[v], s: Math.sign(own.get(i)!.up[v]), lo: Math.min(a[k], b[k]), hi: Math.max(a[k], b[k]), t: times[i], ends: a[k] < b[k] ? [first, last] : [last, first], ...(reach !== undefined ? { max: reach + (out?.[i] ?? 0) } : {}) });
    }
    // (a step's plane: no length at first, at the step's corner; past the wall outward never, inward once the lower eave is there)
    for (const c of corners) {
      const s = line[c.at], pl = unique.find(p => p.id === c.plane)!, wall = own.get(c.low)!, kw = Math.abs(wall.dir[0]) > 0.5 ? 0 : 1, vw = 1 - kw;
      const out: End = { kind: "convex" }, inward: End = { kind: "reflex", t: times[c.low] };
      arms.push({ k: vw, v: kw, at: s[kw], s: Math.sign(pl.up[kw]), lo: s[vw], hi: s[vw], t: times[c.high], ends: wall.up[vw] > 0 ? [out, inward] : [inward, out] });
    }
    return arms;
  };
  const term = (p: number, e: End) => (e.kind === "gable" ? -Infinity : e.kind === "convex" ? (p > E ? Infinity : -Infinity) : p > 0 ? p + e.t : -Infinity);
  const arrival = (arms: Arm[]) => (q: P2) => Math.min(...arms.map(a => {
    const u = (q[a.v] - a.at) * a.s;
    return u < -E || (a.max !== undefined && u > a.max + E) ? Infinity : Math.max(a.t + u, term(a.lo - q[a.k], a.ends[0]), term(q[a.k] - a.hi, a.ends[1]));
  }));
  const hAt = (p: Plane, q: P2) => tOf(p.z0) + uOf(p, q);
  const ownerBy = (f: (q: P2) => number) => (q: P2) => { const h = f(q); return Number.isFinite(h) ? unique.find(p => Math.abs(hAt(p, q) - h) < 1e-5) : undefined; };
  // The line of the eaves for the top surface: a step's corner moved to the higher end's eave line.
  const top = boundary.map((q, k): P2 => { const c = corners.find(c => c.at === k); if (!c) return q; const up = unique.find(p => p.id === c.plane)!.up, o = each[c.high]; return [q[0] - up[0] * o, q[1] - up[1] * o]; });
  // (each eave's plate as its plane has it: a wall stepped out under one slope, given to a millimetre, is on that slope)
  const onPlane = plates.map((z, i) => { const pl = planeOf.get(i); return pl ? pl.z0 + T * uOf(pl, points[i]) : z; });
  const wallOwner = ownerBy(arrival(armsOf(points, onPlane.map(tOf)))), topOwner = ownerBy(arrival(armsOf(top, onPlane.map((z, i) => tOf(z) - each[i]), each)));
  const cutLines: { n: P2; d: number }[] = [];
  for (let i = 0; i < unique.length; i++) for (const q of unique.slice(i + 1)) {
    const p = unique[i], nn: P2 = [p.up[0] - q.up[0], p.up[1] - q.up[1]], l = Math.hypot(...nn);
    if (l < E) continue;
    const d = dot2(p.up, p.a) - dot2(q.up, q.a) + tOf(q.z0) - tOf(p.z0), sg = nn[0] < -E || (Math.abs(nn[0]) < E && nn[1] < 0) ? -1 : 1;
    const N: P2 = [nn[0] / l * sg, nn[1] / l * sg], D = d / l * sg;
    if (!cutLines.some(v => Math.hypot(v.n[0] - N[0], v.n[1] - N[1]) < E && Math.abs(v.d - D) < E)) cutLines.push({ n: N, d: D });
  }
  // (a Dutch gable's line splits the faces there too)
  for (const g of gableLines(unique, dutch)) if (!cutLines.some(v => Math.hypot(v.n[0] - g.n[0], v.n[1] - g.n[1]) < E && Math.abs(v.d - g.d) < E)) cutLines.push(g);
  // (the walls' lines too: the frame over the walls and the eaves outside them are told apart cell by cell)
  const coordinates = (axis: number) => [...top, ...points].map(q => q[axis]).sort((a, b) => a - b).filter((v, i, all) => !i || v - all[i - 1] > E);
  const xs = coordinates(0), ys = coordinates(1);
  let pieces: P2[][] = [];
  for (let i = 1; i < xs.length; i++) for (let j = 1; j < ys.length; j++) {
    const a = xs[i - 1], b = xs[i], c = ys[j - 1], d = ys[j];
    if (b - a > E && d - c > E && inside(top, [(a + b) / 2, (c + d) / 2])) pieces.push([[a, c], [b, c], [b, d], [a, d]]);
  }
  for (const { n: nn, d } of cutLines) pieces = pieces.flatMap(p => {
    if (!p.some(q => dot2(nn, q) < d - E) || !p.some(q => dot2(nn, q) > d + E)) return [p];
    return [clip(p, nn, d), clip(p, [-nn[0], -nn[1]], -d)].filter(q => q.length >= 3 && Math.abs(area(q)) > E);
  });
  const faces: RoofFace[] = [], inner: RoofFace[] = [], over: RoofOver[] = [];
  for (const piece of pieces) {
    if (piece.length < 3 || Math.abs(area(piece)) <= E) continue;
    const m = mid(piece), within = inside(points, m), owner = within ? wallOwner(m) : topOwner(m);
    if (!owner) throw new SkeletonError(edgesNear(points, edges, each, m), m);
    const face = { plane: owner.id, points: piece };
    faces.push(face);
    if (within) {
      inner.push(face);
      const above = topOwner(m);
      if (above && above !== owner && above.z0 > owner.z0 + E && hAt(above, m) > hAt(owner, m) + E) over.push({ plane: above.id, other: owner.id, above: true, points: piece });
      continue;
    }
    // (outside the walls: a lower wall's own eave strip under a higher roof's eave; where two eaves at one height meet
    // at an inside corner, each stops at the valley as ever)
    for (const i of eaves) {
      if (sides.includes(i)) continue;
      const pl = planeOf.get(i)!, a = points[i], b = points[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]), dir: P2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
      const d = dot2([m[0] - a[0], m[1] - a[1]], [sign * dir[1], -sign * dir[0]]), w = dot2([m[0] - a[0], m[1] - a[1]], dir);
      if (pl === owner || pl.z0 >= owner.z0 - E || d <= E || d > each[i] + E || w < -E || w > l + E || hAt(pl, m) >= hAt(owner, m) - E || over.some(o => o.points === piece && o.plane === pl.id)) continue;
      over.push({ plane: pl.id, other: owner.id, above: false, points: piece });
    }
  }
  const key = (p: P2) => p.map(x => Math.round(x * 1e5)).join(",");
  const edgesOf = (list: RoofFace[]) => {
    const map = new Map<string, { f: RoofFace; a: P2; b: P2 }[]>();
    for (const f of list) for (let i = 0; i < f.points.length; i++) {
      const a = f.points[i], b = f.points[(i + 1) % f.points.length];
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) < E) continue;
      const k = [key(a), key(b)].sort().join("/");
      map.set(k, [...(map.get(k) ?? []), { f, a, b }]);
    }
    return map;
  };
  const planeById = (id: string) => unique.find(p => p.id === id)!;
  const groups = new Map<string, { kind: RoofLine["kind"]; planes: [string, string]; segments: [P2, P2][] }>();
  for (const pair of edgesOf(faces).values()) {
    if (pair.length !== 2 || pair[0].f.plane === pair[1].f.plane) continue;
    const ids = [pair[0].f.plane, pair[1].f.plane].sort() as [string, string], p = planeById(ids[0]), q = planeById(ids[1]);
    // (two planes at different heights either side: a step, not a line where they meet)
    if ([pair[0].a, pair[0].b].some(c => Math.abs(hAt(p, c) - hAt(q, c)) > 1e-4)) continue;
    const inP = mid(pair.find(v => v.f.plane === p.id)!.f.points);
    const kind = dot2(p.up, q.up) < -1 + E ? "ridge" : hAt(p, inP) < hAt(q, inP) ? "hip" : "valley";
    const k = `${kind}-${ids.join("-")}`, g = groups.get(k) ?? { kind, planes: ids, segments: [] };
    g.segments.push([pair[0].a, pair[0].b]); groups.set(k, g);
  }
  // Steps over the walls: between two faces at different heights, or a face and another, higher, wall.
  const onEdge = (c: P2, i: number) => { const a = points[i], b = points[(i + 1) % n]; return Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < 1e-6 * Math.hypot(b[0] - a[0], b[1] - a[1]) && dot2([c[0] - a[0], c[1] - a[1]], [b[0] - a[0], b[1] - a[1]]) >= -E && dot2([c[0] - b[0], c[1] - b[1]], [a[0] - b[0], a[1] - b[1]]) >= -E; };
  const raw: RoofStep[] = [];
  for (const list of edgesOf(inner).values()) {
    const { a, b } = list[0], c: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (list.length === 2) {
      if (list[0].f.plane === list[1].f.plane) continue;
      const p = planeById(list[0].f.plane), q = planeById(list[1].f.plane), hp = hAt(p, c), hq = hAt(q, c);
      if (Math.abs(hp - hq) <= 1e-4) continue;
      // (a Dutch gable's face, its hip end below the side planes running on above it: the gable, not a step)
      if (dutch.some(g => [p, q].some(pl => pl.id === `P${g.edge + 1}` && [a, b].every(e => Math.abs(uOf(pl, e) - g.d) < 1e-4)))) continue;
      raw.push({ low: (hp < hq ? p : q).id, high: (hp < hq ? q : p).id, a, b, wall: null });
    } else if (list.length === 1) {
      const p = planeById(list[0].f.plane), i = eaves.find(i => !sides.includes(i) && onEdge(c, i));
      if (i === undefined || planeOf.get(i) === p || tOf(plates[i]) <= hAt(p, c) + 1e-4) continue;
      raw.push({ low: p.id, high: planeOf.get(i)!.id, a, b, wall: i });
    }
  }
  // (each step in one piece along its line)
  const steps: RoofStep[] = [];
  for (const s of raw.sort((s, t) => Math.min(s.a[0], s.b[0]) + Math.min(s.a[1], s.b[1]) - Math.min(t.a[0], t.b[0]) - Math.min(t.a[1], t.b[1]))) {
    const axis = Math.abs(s.a[0] - s.b[0]) < E ? 1 : 0, at = s.a[1 - axis];
    const lo = Math.min(s.a[axis], s.b[axis]), hi = Math.max(s.a[axis], s.b[axis]);
    const on = steps.find(t => t.low === s.low && t.high === s.high && t.wall === s.wall && Math.abs(t.a[1 - axis] - at) < 1e-6 && Math.abs(t.b[1 - axis] - at) < 1e-6 && Math.min(t.a[axis], t.b[axis]) <= hi + 1e-6 && Math.max(t.a[axis], t.b[axis]) >= lo - 1e-6);
    const point = (v: number): P2 => (axis === 0 ? [v, at] : [at, v]);
    if (!on) { steps.push({ ...s, a: point(lo), b: point(hi) }); continue; }
    const l2 = Math.min(lo, on.a[axis], on.b[axis]), h2 = Math.max(hi, on.a[axis], on.b[axis]);
    on.a = point(l2); on.b = point(h2);
  }
  const lines = mergeLines(groups, unique);
  return { outline: boundary, edges, planes: unique, faces, lines, heights: plates, steps, over, corners, ...(sides.length ? { sides } : {}), ...(dutch.length ? { dutch: dutchOf(lines, unique, dutch) } : {}) };
}

/** Intervals along a rafter, merging the internal cell boundaries. v is measured from the eave edge's start. Where
 *  two plate heights meet, its eave carried over a lower roof, or under a higher one's, counts too. */
export function faceRuns(sk: RoofSkeleton, p: Plane, v: number): [number, number][] {
  const base: P2 = [p.a[0] + v * p.dir[0], p.a[1] + v * p.dir[1]], ranges: [number, number][] = [];
  for (const f of [...sk.faces, ...(sk.over ?? [])].filter(f => f.plane === p.id)) {
    const hits: number[] = [];
    for (let i = 0; i < f.points.length; i++) {
      const a = f.points[i], b = f.points[(i + 1) % f.points.length], av = dot2([a[0] - base[0], a[1] - base[1]], p.dir), bv = dot2([b[0] - base[0], b[1] - base[1]], p.dir);
      if (Math.abs(av) < E) hits.push(uOf(p, a));
      if ((av < -E && bv > E) || (av > E && bv < -E)) { const t = av / (av - bv); hits.push(uOf(p, [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])])); }
    }
    if (hits.length >= 2) { const lo = Math.min(...hits), hi = Math.max(...hits); if (hi - lo > E) ranges.push([lo, hi]); }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) { const prev = merged.at(-1); if (prev && r[0] <= prev[1] + E) prev[1] = Math.max(prev[1], r[1]); else merged.push([...r]); }
  return merged;
}

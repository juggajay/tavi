// Equal-speed rectilinear offsets. Their arrival time is the distance to the boundary in the square metric.
// Partition at plane intersections, then retain the face reached by each eave. Unlike a lower envelope of infinite
// planes, the finite edges retain re-entrant corners and therefore valleys. Gable ends are stationary boundaries.
import { type P2, type Plane, dot2, uOf, setOutZ } from "./roof-planes.js";
import type { Vec3 } from "../shared/protocol.js";

const E = 1e-7;
export type RoofEdge = { kind: "eave" | "gable"; pitch?: number; plate_height?: number; wall?: string; overhang?: number };
export type RoofLine = { id: string; kind: "ridge" | "hip" | "valley"; planes: [string, string]; a: Vec3; b: Vec3; length: number };
export type RoofFace = { plane: string; points: P2[] };
export type RoofSkeleton = { outline: P2[]; edges: RoofEdge[]; planes: Plane[]; faces: RoofFace[]; lines: RoofLine[] };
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
export function outlineError(points: P2[], edges: RoofEdge[]): string | null {
  if (points.length < 4 || points.length > 24 || edges.length !== points.length) return "give four to 24 corners and one eave or gable value for each edge";
  if (Math.abs(area(points)) < 1) return "the outline needs an area";
  const coordinateScale = Math.max(1, ...points.flat().map(Math.abs));
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length], c = points[(i + 2) % points.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], ex = c[0] - b[0], ey = c[1] - b[1];
    const length = Math.hypot(dx, dy), nextLength = Math.hypot(ex, ey);
    // Perpendicularity is dimensionless. Bound arithmetic round-off on unit
    // directions rather than comparing a dot product in square millimetres.
    // Subtracting nearby coordinates also costs precision: include that error
    // for short edges in a large outline before normalising their directions.
    const angularRoundoff = 32 * Number.EPSILON * (1 + coordinateScale / length + coordinateScale / nextLength);
    if (length < 1 || nextLength < 1 || Math.abs(dx / length * (ex / nextLength) + dy / length * (ey / nextLength)) > angularRoundoff || (Math.abs(dx) > E && Math.abs(dy) > E)) return "only right-angled outlines are built";
    for (let j = i + 2; j < points.length; j++) {
      if ((j + 1) % points.length === i) continue;
      const u = points[j], v = points[(j + 1) % points.length];
      if (Math.max(Math.min(a[0], b[0]), Math.min(u[0], v[0])) <= Math.min(Math.max(a[0], b[0]), Math.max(u[0], v[0])) + E &&
          Math.max(Math.min(a[1], b[1]), Math.min(u[1], v[1])) <= Math.min(Math.max(a[1], b[1]), Math.max(u[1], v[1])) + E) return "the outline must not cross or touch itself";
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
    return [p[0] + a[0] + b[0], p[1] + a[1] + b[1]];
  });
}

/**
 * overhang: one for every eave, or one for each edge. With different overhangs the planes over the walls are the
 * same; outside the walls each eave is its own strip. At an outside corner the two strips meet on the hip's line as
 * far as the narrower one goes, and the wider one runs on to the narrower eave's line. At an inside corner beside a
 * wall with no eave the other wall's strip runs up to that wall's outside face.
 */
export function roofSkeleton(points: P2[], edges: RoofEdge[], pitch: number, plate: number, overhang: number | number[] = 0): RoofSkeleton {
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
  const faces: RoofFace[] = pieces.filter(points => points.length >= 3 && Math.abs(area(points)) > E).map(points => {
    const owner = ownerOf(mid(points));
    if (!owner) throw new Error("The roof offset has no plane at a face.");
    return { plane: owner.id, points };
  });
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
    // (beside a wall with no eave another wall's eave ends against its face: a step between two planes, not a line where they meet)
    if (!even && [pair[0].a, pair[0].b].some(c => Math.abs(uOf(p, c) - uOf(q, c)) > 1e-4)) continue;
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
  return { outline: boundary, edges, planes: unique, faces, lines: result.sort((a, b) => a.id.localeCompare(b.id)) };
}

/** Intervals along a rafter, merging the internal cell boundaries. v is measured from the eave edge's start. */
export function faceRuns(sk: RoofSkeleton, p: Plane, v: number): [number, number][] {
  const base: P2 = [p.a[0] + v * p.dir[0], p.a[1] + v * p.dir[1]], ranges: [number, number][] = [];
  for (const f of sk.faces.filter(f => f.plane === p.id)) {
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

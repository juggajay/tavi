// A hip roof's planes for an outline whose corners are not all right angles (a 45-degree splay, a bay window, a
// hexagon end, any convex or reflex angle), and for a pitch of its own on each wall: the weighted straight skeleton of
// vendor/xdze2-straight-skeleton.ts (MIT, copied unchanged) read into the app's own RoofSkeleton shape, so roof-hips.ts
// builds its members on it exactly as on roof-skeleton.ts's own. Right-angled outlines at one pitch keep roof-skeleton.ts.
//
// The rules this reading keeps, each checked against the geometry in a trial before it came in:
//   - Each wall's plane rises square off its wall line at its own pitch: weight = tan(roof pitch) / tan(its pitch), so a
//     node's time is its height above the eave line on a roof-pitch plane, and every plane at the roof's pitch moves at
//     one speed (weight 1, the plain skeleton).
//   - A node's height is never "its distance to the nearest wall times tan(pitch)": a node is on the planes of the faces
//     it bounds, and its height is theirs (setOutZ on the line's own plane). The nearest-wall rule was 279.8 mm out at
//     the node where a bump-out's valleys meet the main roof.
//   - A line between two faces is classed by the geometry, never by whether it touches a corner: level (the two planes
//     face each other) is a ridge; otherwise a hip where, beside it, its own plane is below the other plane carried on
//     (the planes fold down away from it), and a valley where it is above. A broken hip that touches no corner is a hip.
//   - Walls in one line facing the same way at one pitch are one plane (either side of a bump-out or a notch): their
//     faces are that plane's, and the seam between them is no line at all.
//   - Faces go to the roof's members cut into convex pieces (each skeleton face is monotone along its own eave, so it is
//     cut square to that eave at each of its corners), as roof-skeleton.ts's cells are convex.
//   - The eave line is the walls' outline moved out square to each wall by its overhang. Every eave must be at one
//     height (the overhang times tan(pitch) the same all round), so the skeleton of the eave line is the roof's.
// A skeleton that comes out with a gap, a face off its eave, or two planes that disagree on a node's height by more than
// 0.05 mm is refused in plain words, never built.
import { straightSkeleton } from "./vendor/xdze2-straight-skeleton.js";
import { type P2, type Plane, RAD, dot2, uOf, setOutZ } from "./roof-planes.js";
import { type RoofEdge, type RoofFace, type RoofLine, type RoofSkeleton, area, clip, edgeOverhangs, eaveOutline, mergeLines } from "./roof-skeleton.js";

const E = 1e-7;
/** Skeleton points closer than this (mm) are one node; the eave corners are seeded first, so they are exact. */
const SNAP = 0.05;

/** A refusal in plain words: roof-hips.ts says it as it is. */
export class OutlineRefusal extends Error {}

const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const cross = (a: P2, b: P2) => a[0] * b[1] - a[1] * b[0];
const segDist = (q: P2, a: P2, b: P2) => {
  const d = sub(b, a), l2 = dot2(d, d), t = l2 === 0 ? 0 : Math.max(0, Math.min(1, dot2(sub(q, a), d) / l2));
  return dist(q, [a[0] + t * d[0], a[1] + t * d[1]]);
};
const list = (xs: number[]) => (xs.length > 1 ? `edges ${xs.slice(0, -1).map((i) => i + 1).join(", ")} and ${xs.at(-1)! + 1}` : `edge ${xs[0] + 1}`);
const r1 = (v: number) => Math.round(v * 10) / 10;

/** Is every edge along the plan's x or y axis (the outlines roof-skeleton.ts's own path takes)? */
export const squareOutline = (points: P2[]) => points.every((a, i) => { const b = points[(i + 1) % points.length]; return Math.abs(a[0] - b[0]) < E || Math.abs(a[1] - b[1]) < E; });

/** Each edge's pitch: its own, else the roof's. */
export const edgePitches = (edges: RoofEdge[], pitch: number) => edges.map((e) => e.pitch ?? pitch);

/** Does this roof go to the skeleton here (an edge not along an axis, or an eave at a pitch of its own)? */
export const needsAngled = (points: P2[], edges: RoofEdge[], pitch: number) => !squareOutline(points) || edges.some((e) => e.kind === "eave" && e.pitch !== undefined && Math.abs(e.pitch - pitch) > E);

/** Convex pieces of a face, cut square to its plane's eave at each corner (a face is monotone along its eave); a face
 *  that isn't comes apart in triangles instead. */
export function convexPieces(poly: P2[], pl: Plane): P2[][] {
  const v = (q: P2) => dot2(sub(q, pl.a), pl.dir), base = dot2(pl.dir, pl.a);
  const at = [...poly.map(v)].sort((a, b) => a - b).filter((s, i, all) => !i || s - all[i - 1] > 1e-6);
  const pieces: P2[][] = [];
  for (let k = 1; k < at.length; k++) {
    const piece = tidy(clip(clip(poly, pl.dir, base + at[k]), [-pl.dir[0], -pl.dir[1]], -(base + at[k - 1])));
    if (piece.length >= 3 && Math.abs(area(piece)) > E) pieces.push(piece);
  }
  const total = pieces.reduce((s, q) => s + Math.abs(area(q)), 0);
  if (pieces.every(convex) && Math.abs(total - Math.abs(area(poly))) < 1e-6 * Math.max(1, Math.abs(area(poly)))) return pieces;
  return triangles(poly);
}
/** A polygon without repeated or straight-through points. */
function tidy(p: P2[]): P2[] {
  let out = p.filter((q, i) => dist(q, p[(i + p.length - 1) % p.length]) > 1e-6);
  for (let changed = true; changed && out.length > 3;) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[(i + out.length - 1) % out.length], b = out[i], c = out[(i + 1) % out.length];
      if (Math.abs(cross(sub(b, a), sub(c, b))) <= 1e-9 * Math.max(1, dist(a, b) * dist(b, c)) && dot2(sub(b, a), sub(c, b)) > 0) { out = out.filter((_, j) => j !== i); changed = true; break; }
    }
  }
  return out;
}
const convex = (p: P2[]) => {
  const s = Math.sign(area(p));
  return p.every((b, i) => { const a = p[(i + p.length - 1) % p.length], c = p[(i + 1) % p.length]; return cross(sub(b, a), sub(c, b)) * s >= -1e-9 * Math.max(1, dist(a, b) * dist(b, c)); });
};
/** Ear-clipped triangles of a simple polygon, each the polygon's way round. */
function triangles(poly: P2[]): P2[][] {
  const s = Math.sign(area(poly)), idx = poly.map((_, i) => i), out: P2[][] = [];
  const corner = (k: number): [number, number, number] => [idx[(k + idx.length - 1) % idx.length], idx[k], idx[(k + 1) % idx.length]];
  const turn = (k: number) => { const [a, b, c] = corner(k).map((j) => poly[j]); return cross(sub(b, a), sub(c, b)) * s; };
  const inTri = (q: P2, a: P2, b: P2, c: P2) => cross(sub(b, a), sub(q, a)) * s > 0 && cross(sub(c, b), sub(q, b)) * s > 0 && cross(sub(a, c), sub(q, c)) * s > 0;
  while (idx.length > 3) {
    const ear = idx.findIndex((_, k) => { const [a, b, c] = corner(k); return turn(k) > 1e-12 && !idx.some((j) => j !== a && j !== b && j !== c && inTri(poly[j], poly[a], poly[b], poly[c])); });
    if (ear >= 0) { out.push(corner(ear).map((j) => poly[j])); idx.splice(ear, 1); continue; }
    // (no ear: a point in a straight line with its neighbours goes, and the rest is cut)
    const flat = idx.findIndex((_, k) => Math.abs(turn(k)) <= 1e-9);
    if (flat < 0) break;
    idx.splice(flat, 1);
  }
  if (idx.length === 3) out.push(idx.map((j) => poly[j]));
  return out.filter((q) => Math.abs(area(q)) > E);
}

/**
 * The roof's planes, faces and lines for an outline the skeleton takes (needsAngled): one plate height, every edge an
 * eave, and every eave at one height (the same overhang where the pitches are equal). overhang: one for every eave, or
 * one for each edge. The outline is the eave line; its edges are the outline's.
 */
export function angledSkeleton(points: P2[], edges: RoofEdge[], pitch: number, plate: number, overhang: number | number[] = 0): RoofSkeleton {
  const n = points.length, sign = Math.sign(area(points));
  const pitches = edgePitches(edges, pitch), T = pitches.map((p) => Math.tan(p * RAD)), T0 = Math.tan(pitch * RAD);
  const each = edgeOverhangs(edges, overhang), gable = (i: number) => edges[i].kind === "gable";
  // (every eave at one height: the skeleton of the eave line is then the roof's. A gable stands still on its line,
  // weight 0, and has no plane)
  const first = edges.findIndex((_, i) => !gable(i)), drop = each.map((o, i) => (gable(i) ? each[first] * T[first] : o * T[i]));
  if (drop.some((d) => Math.abs(d - drop[first]) > 1e-6)) {
    const by = new Map<string, number[]>();
    edges.forEach((_, i) => { if (gable(i)) return; const k = `${r1(drop[first] / T[i])}`; by.set(k, [...(by.get(k) ?? []), i]); });
    throw new OutlineRefusal(new Set(pitches).size > 1
      ? `with unequal pitches every eave must be at one height so far (its overhang times tan(pitch) the same on every edge), and these are ${r1(Math.min(...drop))} to ${r1(Math.max(...drop))} below the plates: with edge ${first + 1}'s overhang of ${r1(each[first])}, give ${[...by].map(([o, xs]) => `${list(xs)} ${o}`).join("; ")}`
      : "an outline whose corners aren't all right angles takes one eave overhang for every eave so far: give every eave the same overhang");
  }
  // the planes: one for each eave's wall, walls in one line facing one way at one pitch sharing the first one's
  const own: (Plane | undefined)[] = points.map((a, i) => {
    if (gable(i)) return undefined;
    const b = points[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]), dir: P2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    return { id: `P${i + 1}`, a, dir, up: [-sign * dir[1], sign * dir[0]] as P2, z0: plate, pitch: pitches[i] };
  });
  const unique: Plane[] = [];
  const planeOf = own.map((p) => {
    if (!p) return undefined;
    const same = unique.find((q) => dot2(p.up, q.up) > 1 - E && Math.abs(uOf(q, p.a)) < E && Math.abs(q.pitch - p.pitch) < E);
    if (same) return same;
    unique.push(p);
    return p;
  });

  // the skeleton of the eave line, anticlockwise (edge k of the ring is the outline's edgeOf(k))
  const eave = eaveOutline(points, edges, each);
  const ccw = sign > 0, ring = ccw ? eave.map((q): P2 => [q[0], q[1]]) : [...eave].reverse().map((q): P2 => [q[0], q[1]]);
  const edgeOf = (k: number) => (ccw ? k : (2 * n - 2 - k) % n);
  let raw: ReturnType<typeof straightSkeleton>;
  try {
    raw = straightSkeleton(ring, ring.map((_, k) => (gable(edgeOf(k)) ? 0 : T0 / T[edgeOf(k)])));
  } catch {
    throw new OutlineRefusal("the roof's planes can't be worked out for this outline: change the outline");
  }

  // nodes, seeded with the eave corners so the skeleton's own points snap to them
  const nodes: P2[] = ring.map((q) => [q[0], q[1]]);
  const node = (p: P2) => {
    for (let i = 0; i < nodes.length; i++) if (dist(nodes[i], p) < SNAP) return i;
    nodes.push([p[0], p[1]]);
    return nodes.length - 1;
  };
  type Face = { edge: number; ids: number[] };
  const faces: Face[] = [];
  for (const f of raw.faces) {
    let ids = f.map((p) => node([p.x, p.y])).filter((v, i, all) => v !== all[(i + all.length - 1) % all.length]);
    if (ids.length < 3) continue;
    // (labelled by the eave edge it stands on, found by its two corners, never by the skeleton's own numbering)
    let edge = -1;
    for (let k = 0; k < n && edge < 0; k++) {
      const a = k, b = (k + 1) % n;
      if (ids.some((p, i) => { const q = ids[(i + 1) % ids.length]; return (p === a && q === b) || (p === b && q === a); })) edge = edgeOf(k);
    }
    if (edge < 0) throw new OutlineRefusal("the roof's planes can't be worked out for this outline (a face stands on no eave): change the outline");
    // (a gable's face is its own line and nothing else: no plane)
    if (gable(edge)) { if (Math.abs(area(ids.map((i) => nodes[i]))) > 1) throw new OutlineRefusal(`the roof's planes can't be worked out at gable ${list([edge])}: give it as an eave`); continue; }
    if (faces.some((x) => x.edge === edge)) throw new OutlineRefusal(`the roof's planes can't be worked out near ${list([edge])} (two faces on its eave): change the outline there`);
    if (area(ids.map((i) => nodes[i])) < 0) ids = ids.reverse();
    faces.push({ edge, ids });
  }
  const missing = edges.flatMap((_, i) => (gable(i) || faces.some((f) => f.edge === i) ? [] : [i]));
  if (missing.length) throw new OutlineRefusal(`the roof's planes can't be worked out near ${list(missing)} (no face on its eave): change the outline there`);
  // (a node lying inside another face's edge, where a third face meets it, splits that edge)
  for (const f of faces) {
    const out: number[] = [];
    f.ids.forEach((a, i) => {
      const b = f.ids[(i + 1) % f.ids.length], A = nodes[a], B = nodes[b], L2 = dot2(sub(B, A), sub(B, A));
      out.push(a);
      const on = nodes.map((p, j) => ({ j, t: dot2(sub(p, A), sub(B, A)) / L2 })).filter(({ j, t }) => j !== a && j !== b && t > 1e-9 && t < 1 - 1e-9 && segDist(nodes[j], A, B) < SNAP).sort((x, y) => x.t - y.t);
      for (const { j } of on) out.push(j);
    });
    // (two edges of the skeleton that collapse at one instant can leave a face a spike out and back along one line, of no
    // width, where a zero-length edge travelled on: the spike is no part of it)
    for (let changed = true; changed && out.length > 3;) {
      changed = false;
      for (let i = 0; i < out.length; i++) {
        const prev = out[(i + out.length - 1) % out.length], next = out[(i + 1) % out.length];
        if (out[i] === prev) { out.splice(i, 1); changed = true; break; }
        if (prev === next) { out.splice(i, 1); out.splice(i % out.length, 1); changed = true; break; }
      }
    }
    f.ids = out;
  }
  // (the faces cover the eave line once, no gap or overlap: their areas sum to its own)
  const covered = faces.reduce((s, f) => s + Math.abs(area(f.ids.map((i) => nodes[i]))), 0), whole = Math.abs(area(ring));
  if (Math.abs(covered - whole) > 1e-6 * whole) throw new OutlineRefusal("the roof's planes can't be worked out for this outline (its faces don't cover it once): change the outline");
  // every node at one height on each plane it bounds: else the skeleton has gone wrong, and nothing is built on it
  const zs = new Map<number, number[]>();
  for (const f of faces) for (const i of f.ids) zs.set(i, [...(zs.get(i) ?? []), setOutZ(planeOf[f.edge]!, nodes[i])]);
  for (const [i, z] of zs) if (Math.max(...z) - Math.min(...z) > 0.05) throw new OutlineRefusal(`the roof's planes can't be worked out near (${Math.round(nodes[i][0])}, ${Math.round(nodes[i][1])}): change the outline there`);

  // the lines: each face edge two faces share, between two planes; a seam inside one plane is no line
  const segs = new Map<string, { a: number; b: number; faces: Face[] }>();
  for (const f of faces) f.ids.forEach((a, i) => {
    const b = f.ids[(i + 1) % f.ids.length], k = a < b ? `${a}/${b}` : `${b}/${a}`;
    const s = segs.get(k) ?? { a, b, faces: [] };
    s.faces.push(f);
    segs.set(k, s);
  });
  const onEave = (p: P2, q: P2) => ring.some((a, k) => { const b = ring[(k + 1) % n]; return segDist(p, a, b) < SNAP && segDist(q, a, b) < SNAP; });
  const groups = new Map<string, { kind: RoofLine["kind"]; planes: [string, string]; segments: [P2, P2][] }>();
  for (const s of segs.values()) {
    const A = nodes[s.a], B = nodes[s.b];
    if (s.faces.length === 1) {
      if (!onEave(A, B)) throw new OutlineRefusal(`the roof's planes can't be worked out near (${Math.round((A[0] + B[0]) / 2)}, ${Math.round((A[1] + B[1]) / 2)}) (a gap between its faces): change the outline there`);
      continue;
    }
    if (s.faces.length > 2) throw new OutlineRefusal(`the roof's planes can't be worked out near (${Math.round((A[0] + B[0]) / 2)}, ${Math.round((A[1] + B[1]) / 2)}): change the outline there`);
    const [f, g] = s.faces, pf = planeOf[f.edge]!, pg = planeOf[g.edge]!;
    if (pf === pg) continue;
    const ids = [pf.id, pg.id].sort() as [string, string], p = pf.id === ids[0] ? pf : pg, q = p === pf ? pg : pf, pFace = p === pf ? f : g;
    let kind: RoofLine["kind"];
    if (dot2(p.up, q.up) < -1 + E) kind = "ridge";
    else {
      // (beside the line on p's side: p below q carried on is a hip, above it a valley; the difference is linear across
      // the line, so any point that side tells. A face runs anticlockwise, so it is on the left of the way it runs along
      // the line; a far corner of it can be either side, a face not being convex)
      const d = sub(B, A), ids2 = pFace.ids, side = ids2.some((v, k) => v === s.a && ids2[(k + 1) % ids2.length] === s.b) ? 1 : -1;
      const l = Math.hypot(d[0], d[1]), m: P2 = [(A[0] + B[0]) / 2 - (side * d[1]) / l, (A[1] + B[1]) / 2 + (side * d[0]) / l];
      kind = setOutZ(p, m) < setOutZ(q, m) ? "hip" : "valley";
    }
    const k = `${kind}-${ids.join("-")}`, g2 = groups.get(k) ?? { kind, planes: ids, segments: [] };
    g2.segments.push([A, B]);
    groups.set(k, g2);
  }
  const lines = mergeLines(groups, unique);
  const roofFaces: RoofFace[] = faces.flatMap((f) => convexPieces(f.ids.map((i) => nodes[i]), planeOf[f.edge]!).map((points) => ({ plane: planeOf[f.edge]!.id, points })));
  return { outline: eave, edges, planes: unique, faces: roofFaces, lines };
}

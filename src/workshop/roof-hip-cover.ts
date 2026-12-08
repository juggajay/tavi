// What goes on a hip roof's frame when he gives it (roof-hips.ts makes the frame, then calls hipCover):
//   - a fascia board along every stretch of eave, its back face on the plumb tails' line and its top level with the top
//     of the rafters there (as a gable's is); two that meet at a corner at one height are mitred 45 degrees in plan (an
//     outside corner's long point on the outside face, an inside corner's on the back face); any other end is cut square
//     where its eave ends. One that would hang into another plane's roof stops short of it; one that would still run
//     into a member is left out and said.
//   - battens in level rows at their spacing up the slope from the tails (the first at `first`), on every plane: each
//     row cut into one piece for each stretch of the plane at that height, its ends cut plumb on the hip and valley
//     lines, stopping at a ridge's face and at a Dutch gable's line, and on a lower roof where a higher one's eave covers
//     it. A piece under MIN_BATTEN is left out and counted. As parts when the whole roof stays within MAX_ROOF_PARTS,
//     else counted rows (said).
// The rows are worked from each plane's own faces, never from an assumed triangle or trapezoid: across a row's strip
// the faces are swept along the row, a piece is where the strip is full width, with the tapered ends where a hip or a
// valley crosses it; a boundary running along the row inside the strip (a ridge's face, a Dutch gable's line, a higher
// wall) stops a piece there square. Pure; millimetres; the roof's own plan frame (roof-hips.ts places the parts).
import type { ModelMaterial, ModelPart, Solid, Vec3 } from "../shared/protocol.js";
import { applyDir, dot, invert, xf } from "../shared/model3d/math.js";
import { buildPart } from "../shared/model3d/build.js";
import { intersect, volumeOf } from "../shared/model3d/csg.js";
import { MAX_ROOF_PARTS } from "../store/model.js";
import { MIN_BATTEN, type MemberCutting, type Resolved, type RoofFacts, type RoofMember } from "./roof-frame.js";
import { type P2, type Plane, RAD, dot2, hull, uOf } from "./roof-planes.js";
import { type RoofSkeleton, area, clip, eaveOutline, outsideCorner } from "./roof-skeleton.js";
import { squareOutline } from "./roof-angled.js";
import { halfSpace } from "./roof-hips.js";

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
const words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));
const xy = (v: Vec3): P2 => [v[0], v[1]];

export type CoverInput = {
  r: Resolved;
  /** the roof as made without its eaves (its plate outline, lines and Dutch gables) and with them (faces, over) */
  sk: RoofSkeleton;
  faces: RoofSkeleton;
  top0: number;
  material: ModelMaterial;
  /** each outline edge's overhang */
  each: number[];
  /** where a plane's eave line is (the plumb face of its tails), as u on it; its overhang there; its outline edges */
  eaveU: (pl: Plane) => number;
  eaveO: (pl: Plane) => number;
  edgesOf: (pl: Plane) => number[];
  /** the members made so far, which a fascia must not run into, and how many parts they are */
  made: { part: ModelPart; member: RoofMember }[];
};
export type Cover = {
  parts: ModelPart[];
  members: RoofMember[];
  leftOut: string[];
  fascias?: NonNullable<RoofFacts["fascias"]>;
  battens?: string;
  battenPlanes?: NonNullable<RoofFacts["batten_planes"]>;
  /** battens counted, not modelled: their pieces and metres, for the metres by section */
  counted?: { pieces: number; metres: number };
};

/** A plane's own terms: s along its eave (to the right looking up the slope), u up the slope (level, from its line). */
export type Local = { pl: Plane; e: P2; s: (q: P2) => number; u: (q: P2) => number; at: (s: number, u: number) => P2; toPlan: (n: P2, d: number) => [P2, number] };
export function local(pl: Plane): Local {
  const e: P2 = [pl.up[1], -pl.up[0]];
  return {
    pl,
    e,
    s: (q) => dot2([q[0] - pl.a[0], q[1] - pl.a[1]], e),
    u: (q) => uOf(pl, q),
    at: (s, u) => [pl.a[0] + e[0] * s + pl.up[0] * u, pl.a[1] + e[1] * s + pl.up[1] * u],
    // (a half-plane n . (s, u) > d in its own terms, as one in plan)
    toPlan: (n, d) => {
      const m: P2 = [n[0] * e[0] + n[1] * pl.up[0], n[0] * e[1] + n[1] * pl.up[1]];
      return [m, d + dot2(m, pl.a)];
    },
  };
}
/** The part of convex A inside convex B. */
function inter(A: P2[], B: P2[]): P2[] {
  const sg = Math.sign(area(B));
  let out = A;
  for (let i = 0; i < B.length && out.length; i++) {
    const a = B[i], b = B[(i + 1) % B.length], n: P2 = [sg * (b[1] - a[1]), -sg * (b[0] - a[0])];
    out = clip(out, n, dot2(n, a));
  }
  return out;
}
const merge = (xs: [number, number][], tol: number): [number, number][] => {
  const out: [number, number][] = [];
  for (const x of [...xs].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && x[0] <= last[1] + tol) last[1] = Math.max(last[1], x[1]);
    else out.push([x[0], x[1]]);
  }
  return out;
};
/** Convex p less convex K: up to one convex piece for each of K's edges. */
function minusConvex(p: P2[], K: P2[]): P2[][] {
  const sg = Math.sign(area(K)), out: P2[][] = [];
  let rest = p;
  for (let i = 0; i < K.length && rest.length >= 3; i++) {
    const a = K[i], b = K[(i + 1) % K.length], n: P2 = [sg * (b[1] - a[1]), -sg * (b[0] - a[0])];
    out.push(clip(rest, [-n[0], -n[1]], -dot2(n, a)));
    rest = clip(rest, n, dot2(n, a));
  }
  return out.filter((q) => q.length >= 3 && Math.abs(area(q)) > 1e-6);
}
/** Where a plane's top surface comes down to its eave line: the stretches along it (s from..to), in its own terms. */
function eaveRuns(L: Local, ue: number, cells: P2[][]): [number, number][] {
  const segs: [number, number][] = [];
  for (const q of cells) for (let i = 0; i < q.length; i++) {
    const a = q[i], b = q[(i + 1) % q.length];
    if (Math.abs(L.u(a) - ue) > 1e-3 || Math.abs(L.u(b) - ue) > 1e-3 || Math.abs(L.s(a) - L.s(b)) < 1e-3) continue;
    segs.push([Math.min(L.s(a), L.s(b)), Math.max(L.s(a), L.s(b))]);
  }
  return merge(segs, 1e-3);
}
/** Convex p less the box s0..s1 by u0..u1: up to four convex pieces. */
function minusBox(p: P2[], s0: number, s1: number, u0: number, u1: number): P2[][] {
  const band = clip(clip(p, [0, -1], -u0), [0, 1], u1);
  return [clip(p, [0, 1], u0), clip(p, [0, -1], -u1), clip(band, [1, 0], s0), clip(band, [-1, 0], -s1)].filter((q) => q.length >= 3 && Math.abs(area(q)) > 1e-6);
}

export function hipCover(I: CoverInput): Cover {
  const { r, faces, top0 } = I, T = Math.tan(r.pitch * RAD);
  const over = faces.over ?? [];
  /** Where a plane's top surface is, in plan: its faces, but where a higher roof's eave covers it; and where its own
   *  eave covers a lower roof. Convex pieces. */
  const regionOf = (pl: Plane): P2[][] => [
    ...faces.faces.filter((f) => f.plane === pl.id && !over.some((o) => o.above && o.other === pl.id && o.points === f.points)).map((f) => f.points),
    ...over.filter((o) => o.above && o.plane === pl.id).map((o) => o.points),
  ].filter((q) => q.length >= 3 && Math.abs(area(q)) > 1e-3);
  const regions = new Map(faces.planes.map((pl) => [pl.id, regionOf(pl)]));
  const topAt = (pl: Plane, u: number) => pl.z0 + top0 + u * T;
  const out: Cover = { parts: [], members: [], leftOut: [] };
  if (r.fascia) fascias(I, regions, topAt, out);
  if (r.battens) battens(I, regions, topAt, out, MAX_ROOF_PARTS - I.made.length - out.parts.length);
  return out;
}

/* ---------------- fascias ---------------- */

type FEnd = { s: number; out: number; kind: "square" | "outside" | "inside"; partner?: string; short?: string };
type Board = { pl: Plane; L: Local; ue: number; ends: [FEnd, FEnd]; id?: string; gone?: string };

function fascias(I: CoverInput, regions: Map<string, P2[][]>, topAt: (pl: Plane, u: number) => number, out: Cover) {
  const { r, faces, top0 } = I, fa = r.fascia!, ft = fa.t, fD = fa.D, T = Math.tan(r.pitch * RAD), c = Math.cos(r.pitch * RAD);
  // each stretch of each plane's eave: where its top surface comes down to its eave line
  type Run = { pl: Plane; L: Local; ue: number; sa: number; sb: number; why: [string | undefined, string | undefined] };
  const runs: Run[] = [];
  for (const pl of faces.planes) {
    const L = local(pl), ue = I.eaveU(pl);
    // (where another plane's roof stands within the board's depth under it, beside it, the board stops short of it, and
    // of that roof's battens, whose front face leans out over its eave line by their thickness times sin(pitch))
    const rise = r.battens ? r.battens.t / c : 0, lean = r.battens ? r.battens.t * Math.sin(r.pitch * RAD) : 0, zb = topAt(pl, ue) - fD;
    for (const [sa, sb] of eaveRuns(L, ue, regions.get(pl.id)!)) {
      const strip = [L.at(sa, ue - ft), L.at(sb, ue - ft), L.at(sb, ue), L.at(sa, ue)];
      const bad: [number, number, string][] = [];
      for (const Q of faces.planes) {
        if (Q.id === pl.id) continue;
        for (const q of regions.get(Q.id)!) {
          let ov = inter(strip, q);
          if (ov.length < 3 || Math.abs(area(ov)) < 1) continue;
          const uq = (zb - 0.5 - rise - Q.z0 - top0) / T;
          ov = clip(ov, [-Q.up[0], -Q.up[1]], -(dot2(Q.up, Q.a) + uq));
          if (ov.length < 3 || Math.abs(area(ov)) < 1) continue;
          bad.push([Math.min(...ov.map(L.s)) - lean, Math.max(...ov.map(L.s)) + lean, Q.id]);
        }
      }
      let at = sa, why: string | undefined;
      for (const [b0, b1, q] of bad.sort((x, y) => x[0] - y[0])) {
        if (b1 <= at + 1e-3) continue;
        if (b0 > at + 1) runs.push({ pl, L, ue, sa: at, sb: b0, why: [why, q] });
        at = Math.max(at, b1);
        why = q;
      }
      if (sb > at + 1) runs.push({ pl, L, ue, sa: at, sb, why: [why, undefined] });
    }
  }
  // the ends: two runs that end at one point at one height are mitred; any other end is square
  const point = (x: Run, k: 0 | 1) => x.L.at(k ? x.sb : x.sa, x.ue);
  const boards: Board[] = runs.map((x) => ({ pl: x.pl, L: x.L, ue: x.ue, ends: [{ s: x.sa, out: x.sa, kind: "square", ...(x.why[0] ? { short: x.why[0] } : {}) }, { s: x.sb, out: x.sb, kind: "square", ...(x.why[1] ? { short: x.why[1] } : {}) }] }));
  runs.forEach((x, i) => {
    for (const k of [0, 1] as const) {
      if (x.why[k]) continue;
      const E = point(x, k), z = topAt(x.pl, x.ue);
      // (two eaves meeting at a corner of any angle; square on plan, the old 45-degree mitre)
      const j = runs.findIndex((y, n) => n !== i && y.pl.id !== x.pl.id && Math.abs(dot2(y.pl.up, x.pl.up)) < 1 - 1e-6 && Math.abs(topAt(y.pl, y.ue) - z) < 0.5 && ([0, 1] as const).some((m) => !y.why[m] && Math.hypot(point(y, m)[0] - E[0], point(y, m)[1] - E[1]) < 0.5));
      if (j < 0) continue;
      // (the outside faces, ft out from each eave line, cross ft (b - 1) / a along this board from the back faces' corner:
      // a = the other's up along this board's eave, b = the other's up along this one's; square on plan, -ft a)
      const qs = dot2(runs[j].pl.up, x.L.e), qb = dot2(runs[j].pl.up, x.pl.up), end = boards[i].ends[k];
      end.out = Math.abs(qb) < 1e-6 ? end.s - ft * qs : end.s + (ft * (qb - 1)) / qs;
      end.kind = (k ? end.out > end.s : end.out < end.s) ? "outside" : "inside";
      end.partner = String(j);
    }
  });
  // ids: P1-fascia, or numbered along the plane's eave from its first corner when it has more than one
  const along = (b: Board) => dot2([b.L.at((b.ends[0].s + b.ends[1].s) / 2, b.ue)[0] - b.pl.a[0], b.L.at((b.ends[0].s + b.ends[1].s) / 2, b.ue)[1] - b.pl.a[1]], b.pl.dir);
  for (const pl of faces.planes) {
    const mine = boards.filter((b) => b.pl.id === pl.id).sort((a, b) => along(a) - along(b));
    mine.forEach((b, i) => (b.id = mine.length > 1 ? `${pl.id}-fascia-${i + 1}` : `${pl.id}-fascia`));
  }
  for (const b of boards) for (const e of b.ends) if (e.partner !== undefined) e.partner = boards[Number(e.partner)].id;
  // the board in plan: its back face on the eave line, its outside face ft out; and as a part
  const polyOf = (b: Board): P2[] => [b.L.at(b.ends[0].out, b.ue - ft), b.L.at(b.ends[1].out, b.ue - ft), b.L.at(b.ends[1].s, b.ue), b.L.at(b.ends[0].s, b.ue)];
  const zOf = (b: Board): [number, number] => [topAt(b.pl, b.ue) - fD, topAt(b.pl, b.ue)];
  // (two boards that aren't mitred together but still cross: the lower one stops short of the higher, square)
  for (let i = 0; i < boards.length; i++) for (let j = i + 1; j < boards.length; j++) {
    const A = boards[i], B = boards[j];
    if (A.gone || B.gone || A.ends.some((e) => e.partner === B.id)) continue;
    const [a0, a1] = zOf(A), [b0, b1] = zOf(B);
    if (Math.min(a1, b1) - Math.max(a0, b0) < 0.5) continue;
    const ov = inter(polyOf(A), polyOf(B));
    if (ov.length < 3 || Math.abs(area(ov)) < 1) continue;
    const lose = a1 < b1 - 0.5 ? A : b1 < a1 - 0.5 ? B : B, win = lose === A ? B : A;
    const lo = Math.min(...ov.map(lose.L.s)), hi = Math.max(...ov.map(lose.L.s)), mid = (lose.ends[0].s + lose.ends[1].s) / 2;
    const k = (lo + hi) / 2 < mid ? 0 : 1, e = lose.ends[k];
    e.s = e.out = k ? Math.min(lo, e.s) : Math.max(hi, e.s);
    e.kind = "square";
    e.short = win.pl.id;
    delete e.partner;
    if (lose.ends[1].s - lose.ends[0].s < 1) lose.gone = `it would run into ${win.id}`;
  }
  // as parts, each checked against the members made: one that would still run into one is left out, and said
  const made: { b: Board; part: ModelPart; member: RoofMember }[] = [];
  const built = new Map<string, ReturnType<typeof buildPart>>();
  const solidOf = (q: ModelPart) => { let x = built.get(q.id); if (!x) built.set(q.id, (x = buildPart(q))); return x; };
  for (const b of boards) {
    if (b.gone) { out.leftOut.push(`${b.id}: left out, ${b.gone}`); continue; }
    const { L, ue, pl } = b, [e0, e1] = b.ends, smin = Math.min(e0.s, e0.out), smax = Math.max(e1.s, e1.out), [zb, zt] = zOf(b);
    const o = L.at(smin, ue - ft), theta = (Math.atan2(L.e[1], L.e[0]) * 180) / Math.PI;
    const pts: P2[] = [[e0.out - smin, 0], [e1.out - smin, 0], [e1.s - smin, ft], [e0.s - smin, ft]];
    const part: ModelPart = { id: b.id!, name: "Fascia", material: I.material, grain: "x", stock: { type: "prism", points: pts, plane: "xy", depth: fD }, at: [o[0], o[1], zb], rot: [0, 0, theta], apart: [0, 0, 250] };
    const solid = buildPart(part), plan0 = polyOf(b);
    const [x0, x1, y0, y1] = [Math.min(...plan0.map((q) => q[0])), Math.max(...plan0.map((q) => q[0])), Math.min(...plan0.map((q) => q[1])), Math.max(...plan0.map((q) => q[1]))];
    const hit = I.made.find((m) => {
      // (only a member whose plan comes near the board: no need to build the others)
      if (m.member.plan.every((q) => q[0] < x0 - 1) || m.member.plan.every((q) => q[0] > x1 + 1) || m.member.plan.every((q) => q[1] < y0 - 1) || m.member.plan.every((q) => q[1] > y1 + 1)) return false;
      const h = solidOf(m.part);
      if (h.bbox.min.some((v, i) => v > solid.bbox.max[i] - 0.05 || h.bbox.max[i] < solid.bbox.min[i] + 0.05)) return false;
      return volumeOf(intersect(solid.polys, h.polys)) > 1;
    });
    if (hit) { out.leftOut.push(`${b.id}: left out, it would run into ${hit.member.id}`); b.gone = "clash"; continue; }
    const plan = polyOf(b), mitres = b.ends.flatMap((e, k) => (e.partner ? [{ end: k ? "end" : "start", against: e.partner, off_square_deg: (Math.atan2(Math.abs(e.out - e.s), ft) * 180) / Math.PI, to_side_deg: 90 - (Math.atan2(Math.abs(e.out - e.s), ft) * 180) / Math.PI }] : []));
    const ends3 = [L.at(e0.s, ue), L.at(e1.s, ue)].map((q): Vec3 => [q[0], q[1], zt]) as [Vec3, Vec3];
    const cutting: MemberCutting = {
      id: b.id!, kind: "fascia", length_mm: smax - smin, top_edge_mm: smax - smin, setout_length_mm: e1.s - e0.s,
      measured: "Long point to long point along the board. Its back face is on the plumb line of the tails, its top level with the top of the rafters there; a mitre is cut plumb through its depth, at the angle said in plan.",
      to_each_cut_mm: { "start long point": 0, "end long point": smax - smin }, pitch_deg: 0, plumb_to_edge_deg: 90, plumb_off_square_deg: 0, seat_to_edge_deg: 0, edge_cuts: mitres, tail: "",
      drop_mm: 0, convention: "level; back face on the tails' plumb line, top in the roof's plane there", ridge_reduction_mm: 0, ridge_reductions_mm: {}, meets: mitres.map((m) => m.against), setout_ends: ends3, eave_mm: I.eaveO(pl),
    };
    const member: RoofMember = { id: b.id!, name: "Fascia", kind: "fascia", plane: pl.id, plan: hull(plan), sec: hull(plan.flatMap((q): P2[] => [[q[1], zb], [q[1], zt]])), x: [Math.min(...plan.map((q) => q[0])), Math.max(...plan.map((q) => q[0]))], size: [fD, ft], length: smax - smin, cutting, runs: "a" };
    made.push({ b, part, member });
  }
  // (a partner left out: its mitre stays, as cut; said)
  for (const m of made) for (const e of m.b.ends) if (e.partner && !made.some((x) => x.b.id === e.partner)) out.leftOut.push(`${m.b.id}: its mitre with ${e.partner} is cut, but ${e.partner} is left out`);
  for (const m of made) (out.parts.push(m.part), out.members.push(m.member));
  // the facts: each board and its ends, each square end corner by corner
  const sec = `${r1(fD)} x ${r1(ft)}`, corners: string[] = [];
  const boardsSaid = made.map(({ b, member }) => {
    const ends = b.ends.map((e, k) => {
      // (half the corner's angle off square: 45 on a square corner)
      const mitre = r1((Math.atan2(Math.abs(e.out - e.s), ft) * 180) / Math.PI);
      if (e.kind === "outside") return `${k ? "end" : "start"}: mitred ${mitre}° in plan with ${e.partner} at the outside corner, its long point on the outside face`;
      if (e.kind === "inside") return `${k ? "end" : "start"}: an internal mitre, ${mitre}° in plan, with ${e.partner}, its long point on the back face`;
      const said = squareWhy(I, b, e);
      corners.push(`${member.id} (${r1(member.length)} long) ends square ${said}`);
      return `${k ? "end" : "start"}: square, ${said}`;
    });
    return { id: member.id, plane: b.pl.id, length_mm: r1(member.length), ends };
  });
  if (made.length) {
    const metres = r2(made.reduce((t, m) => t + m.member.length, 0) / 1000);
    const outside = made.flatMap((m) => m.b.ends).filter((e) => e.kind === "outside").length / 2, inside = made.flatMap((m) => m.b.ends).filter((e) => e.kind === "inside").length / 2;
    // (every mitre 45° on a square outline; else each at half its corner's angle, as its board says)
    const square = made.flatMap((m) => m.b.ends).every((e) => !e.partner || Math.abs(Math.abs(e.out - e.s) - ft) < 1e-6), how = square ? "45° in plan" : "in plan at half the corner's angle (each board says its own)";
    out.fascias = {
      size: sec,
      said: `${made.length} fascia board${made.length > 1 ? "s" : ""}, ${sec} (depth x thickness), ${metres} m in all, each one length long point to long point (not joined for stock lengths): fixed to the plumb cuts of the rafter tails and the hips' tails, the back face on the tails' line and the top level with the top of the rafters there (as on a gable), the outside face ${r1(ft)} out. ${outside ? `${outside} outside corner${outside > 1 ? "s" : ""} mitred ${how} (long point outside)` : "No outside corner mitred"}${inside ? `; ${inside} inside corner${inside > 1 ? "s" : ""} (at a valley) an internal mitre, ${how} (long point on the back face)` : ""}; any other end cut square where its eave ends${corners.length ? ", as corners says" : ""}.`,
      boards: boardsSaid,
      corners,
      metres,
    };
  }
}

/** Why a fascia's end is square, in words: at which corner, and what happens there. */
function squareWhy(I: CoverInput, b: Board, e: FEnd): string {
  const { sk, r, each } = I, n = sk.outline.length, E = b.L.at(e.s, b.ue), at = `(${Math.round(E[0])}, ${Math.round(E[1])})`;
  // (the outline corner it is beside: within its eave and the board of it)
  const reach = Math.max(0, ...each) + (r.fascia?.t ?? 0) + 5;
  // (square, the eave's corner is at most reach sqrt 2 from it; at any other angle, as far as its own eave corner is)
  const eaves = eaveOutline(sk.outline, sk.edges, each), square = squareOutline(sk.outline);
  const within = (i: number) => (square ? reach * Math.SQRT2 + 1 : Math.hypot(eaves[i][0] - sk.outline[i][0], eaves[i][1] - sk.outline[i][1]) + reach + 1);
  const ks = sk.outline.map((q, i) => ({ i, d: Math.hypot(q[0] - E[0], q[1] - E[1]) })).filter((x) => x.d <= within(x.i)).sort((x, y) => x.d - y.d);
  const said = (o: number) => (o > 1e-6 ? `${r1(o)}` : "none");
  if (e.short) return `at ${at}, short of ${e.short}'s roof, which stands within the board's depth there`;
  const k0 = ks[0]?.i;
  if (k0 === undefined) return `at ${at}, where its eave ends`;
  const i = (k0 + n - 1) % n, j = k0, name = `corner ${k0 + 1} (edges ${i + 1} and ${j + 1})`, mine = I.edgesOf(b.pl);
  const [ei, ej] = [sk.edges[i], sk.edges[j]];
  if (ei.kind === "gable" || ej.kind === "gable") return `at ${name}, on the line of gable edge ${(ei.kind === "gable" ? i : j) + 1}, where its eave ends`;
  if (r.plates && Math.abs(r.plates[i] - r.plates[j]) > 1e-6) return `at ${name}, ${at}, where edge ${(mine.includes(i) ? i : j) + 1}'s eave ends (edge ${i + 1}'s plate at ${r1(r.plates[i])}, edge ${j + 1}'s at ${r1(r.plates[j])})`;
  if (Math.abs(each[i] - each[j]) > 1e-6) {
    const wide = each[i] > each[j] ? i : j, narrow = wide === i ? j : i;
    if (!outsideCorner(sk.outline, k0)) return mine.includes(wide) ? `at ${name}, against the face of edge ${narrow + 1}'s wall, which has no eave: edge ${wide + 1}'s eave (${said(each[wide])}) runs on to it` : `at ${name}, where edge ${wide + 1}'s eave runs past it to this wall`;
    const hip = sk.lines.find((l) => l.kind === "hip" && Math.hypot(l.a[0] - sk.outline[k0][0], l.a[1] - sk.outline[k0][1]) < 1e-3);
    return mine.includes(wide)
      ? `at ${name}, where edge ${wide + 1}'s eave (${said(each[wide])}) has run on past edge ${narrow + 1}'s (${said(each[narrow])}) to that eave's line; the end of its eave between there and ${each[narrow] > 1e-6 ? `${hip?.id ?? "the hip"}'s tail` : "the plate corner"} has no fascia (frame it by hand)`
      : `at ${name}, at ${each[narrow] > 1e-6 ? `${hip?.id ?? "the hip"}'s tail` : "the plate corner"}, where edge ${narrow + 1}'s eave (${said(each[narrow])}) meets edge ${wide + 1}'s wider one (${said(each[wide])})`;
  }
  return `at ${name}, ${at}, where its eave ends`;
}

/* ---------------- battens ---------------- */

/** One half-plane n . (s, u) > d taken off a batten's end, in its plane's own terms; on which roof line, its slope. */
export type Half = { n: P2; d: number; seg: [P2, P2]; m: number };
export type Piece = { sa: number; sb: number; halves: Half[]; length: number; solid: P2[]; smin: number; smax: number };

/** The pieces of one row: the strip u0..u1 across a plane's faces (convex, in its own terms), swept along the row
 *  (the battens' rows here; a hip roof's underpurlins too, roof-hip-ties.ts). */
export function rowPieces(cells: P2[][], u0: number, u1: number, lean: number): Piece[] {
  const polys = cells.map((q) => clip(clip(q, [0, 1], u1), [0, -1], -u0)).filter((q) => q.length >= 3 && Math.abs(area(q)) > 1e-4);
  if (!polys.length) return [];
  const xs = polys.flatMap((q) => q.map((v) => v[0])).sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 1e-6);
  const across = (sv: number): [number, number][] => {
    const iv: [number, number][] = [];
    for (const q of polys) {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < q.length; i++) {
        const a = q[i], b = q[(i + 1) % q.length];
        if ((a[0] - sv) * (b[0] - sv) > 0 || Math.abs(b[0] - a[0]) < 1e-12) continue;
        const uu = a[1] + ((sv - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
        lo = Math.min(lo, uu);
        hi = Math.max(hi, uu);
      }
      if (hi > lo + 1e-9) iv.push([lo, hi]);
    }
    return merge(iv, 1e-6);
  };
  // each slab between two corners: empty, full width, a part touching one edge of the strip (its other bound, free, a
  // straight line across it), or anything else
  type Slab = { a: number; b: number; kind: "empty" | "full" | "part" | "other"; free?: "lo" | "hi"; at?: [number, number]; fa?: number; fb?: number };
  const tol = 1e-4;
  const slabs: Slab[] = xs.slice(1).map((b, i) => {
    const a = xs[i], d = Math.min(1e-4, (b - a) / 10), A = across(a + d), M = across((a + b) / 2), B = across(b - d);
    if (!M.length) return { a, b, kind: "empty" };
    if (M.length > 1 || A.length !== 1 || B.length !== 1) return { a, b, kind: "other" };
    const lowOn = M[0][0] <= u0 + tol, highOn = M[0][1] >= u1 - tol;
    if (lowOn && highOn) return { a, b, kind: "full" };
    if (!lowOn && !highOn) return { a, b, kind: "other" };
    return { a, b, kind: "part", free: lowOn ? "hi" : "lo", at: [a + d, b - d], fa: lowOn ? A[0][1] : A[0][0], fb: lowOn ? B[0][1] : B[0][0] };
  });
  const n = slabs.length, used = slabs.map(() => false), pieces: Piece[] = [];
  const valueAt = (S: Slab, sv: number) => S.fa! + ((S.fb! - S.fa!) * (sv - S.at![0])) / (S.at![1] - S.at![0]);
  const crossAt = (S: Slab, sv: number): [number, number] => (S.kind === "full" ? [u0, u1] : S.free === "hi" ? [u0, valueAt(S, sv)] : [valueAt(S, sv), u1]);
  const sloped = (S: Slab) => S.kind === "part" && Math.abs(S.fb! - S.fa!) > 1e-5;
  /** From slab i outward (way -1 or 1), the last slab that tapers this piece's end: a line across the strip, each
   *  slab's width inside the last's, no step and nothing running along the row. */
  const extend = (i: number, way: -1 | 1) => {
    let last = i;
    for (let j = i + way; j >= 0 && j < n; j += way) {
      const S = slabs[j];
      if (used[j] || !sloped(S)) break;
      const edge = way < 0 ? S.b : S.a, far = way < 0 ? S.a : S.b, inner = crossAt(slabs[last], edge), near = crossAt(S, edge), end = crossAt(S, far);
      if (Math.abs(near[0] - inner[0]) > 1e-3 || Math.abs(near[1] - inner[1]) > 1e-3) break;
      if (end[0] < near[0] - 1e-6 || end[1] > near[1] + 1e-6) break;
      last = j;
    }
    return last;
  };
  const make = (lo: number, i: number, j: number, hi: number) => {
    const sa = slabs[lo].a, sb = slabs[hi].b, halves: Half[] = [];
    const lineOf = (S: Slab): Half => {
      const m = (S.fb! - S.fa!) / (S.at![1] - S.at![0]), c0 = S.fa! - m * S.at![0], seg: [P2, P2] = [[S.a, valueAt(S, S.a)], [S.b, valueAt(S, S.b)]];
      const l = Math.hypot(m, 1);
      return S.free === "hi" ? { n: [-m / l, 1 / l], d: c0 / l, seg, m } : { n: [m / l, -1 / l], d: -c0 / l, seg, m };
    };
    for (const k of [...Array(i - lo).keys()].map((x) => lo + x).concat([...Array(hi - j).keys()].map((x) => j + 1 + x))) {
      const h = lineOf(slabs[k]), same = halves.find((q) => Math.abs(q.n[0] - h.n[0]) < 1e-6 && Math.abs(q.n[1] - h.n[1]) < 1e-6 && Math.abs(q.d - h.d) < 1e-3);
      if (same) same.seg = [same.seg[0][0] < h.seg[0][0] ? same.seg[0] : h.seg[0], same.seg[1][0] > h.seg[1][0] ? same.seg[1] : h.seg[1]];
      else halves.push(h);
    }
    // (where the piece still has width at its end, it is cut square there)
    const x0 = crossAt(slabs[lo], sa), x1 = crossAt(slabs[hi], sb);
    if (x0[1] - x0[0] > 1e-3) halves.push({ n: [-1, 0], d: -sa, seg: [[sa, x0[0]], [sa, x0[1]]], m: Infinity });
    if (x1[1] - x1[0] > 1e-3) halves.push({ n: [1, 0], d: sb, seg: [[sb, x1[0]], [sb, x1[1]]], m: Infinity });
    const box = (ulo: number) => halves.reduce<P2[]>((q, h) => clip(q, h.n, h.d), [[sa - 1e5, ulo], [sb + 1e5, ulo], [sb + 1e5, u1], [sa - 1e5, u1]]);
    const under = box(u0), solid = box(u0 - lean);
    if (under.length < 3 || solid.length < 3) return;
    // (its own footprint must be inside the cuts: a convex end, as every end here is)
    const inside = polys.flatMap((q) => clip(clip(q, [1, 0], sb), [-1, 0], -sa)).every((v) => halves.every((h) => dot2(h.n, v) <= h.d + 1e-4));
    if (!inside) return;
    const ss = under.map((q) => q[0]), sv = solid.map((q) => q[0]);
    pieces.push({ sa, sb, halves, length: Math.max(...ss) - Math.min(...ss), solid, smin: Math.min(...sv), smax: Math.max(...sv) });
  };
  for (let i = 0; i < n; i++) {
    if (used[i] || slabs[i].kind !== "full") continue;
    let j = i;
    while (j + 1 < n && slabs[j + 1].kind === "full") j++;
    const lo = extend(i, -1);
    for (let k = lo; k <= j; k++) used[k] = true;
    const hi = extend(j, 1);
    for (let k = j; k <= hi; k++) used[k] = true;
    make(lo, i, j, hi);
    i = j;
  }
  // (a stretch with no full width anywhere, the top of a hip end: from its widest slab, what tapers away each side)
  for (;;) {
    const k = slabs.map((S, x) => ({ S, x })).filter(({ S, x }) => !used[x] && sloped(S)).sort((p, q) => {
      const w = (S: Slab) => Math.max(...[S.a, S.b].map((v) => crossAt(S, v)[1] - crossAt(S, v)[0]));
      return w(q.S) - w(p.S);
    })[0]?.x;
    if (k === undefined) break;
    used[k] = true;
    const lo = extend(k, -1);
    for (let x = lo; x <= k; x++) used[x] = true;
    const hi = extend(k, 1);
    for (let x = k; x <= hi; x++) used[x] = true;
    make(lo, k, k - 1, hi);
  }
  return pieces.sort((a, b) => a.sa - b.sa);
}

function battens(I: CoverInput, regions: Map<string, P2[][]>, topAt: (pl: Plane, u: number) => number, out: Cover, room: number) {
  const { r, faces } = I, bt = r.battens!, p = r.pitch, c = Math.cos(p * RAD), s = Math.sin(p * RAD);
  const wc = bt.w * c, lean = bt.t * s, half = (r.ridge?.t ?? 0) / 2;
  type Row = { k: number; u0: number; pieces: Piece[] };
  const planes: { pl: Plane; L: Local; rows: Row[]; short: number; top: string; cuts: Map<string, number> }[] = [];
  // (each plane's bottom row leans out over its eave line, its front face square to the roof: where that eave is carried
  // over a lower roof, the lower roof's battens stop clear of it)
  const leans: P2[][] = faces.planes.flatMap((pl) => {
    const L = local(pl), ue = I.eaveU(pl), out0 = ue + bt.first * c - lean;
    return out0 < ue - 1e-6 ? eaveRuns(L, ue, regions.get(pl.id)!).map(([sa, sb]) => [L.at(sa, out0), L.at(sb, out0), L.at(sb, ue), L.at(sa, ue)]) : [];
  });
  for (const pl of faces.planes) {
    const L = local(pl), ue = I.eaveU(pl);
    let plan = regions.get(pl.id)!;
    for (const K of leans) plan = plan.flatMap((q) => { const ov = inter(q, K); return ov.length >= 3 && Math.abs(area(ov)) > 1e-3 ? minusConvex(q, K) : [q]; });
    let cells = plan.map((q) => q.map((v): P2 => [L.s(v), L.u(v)]));
    // (no batten over a ridge: each plane's stop at the ridge's face)
    const ridges = faces.lines.filter((l) => l.kind === "ridge" && l.planes.includes(pl.id)).map((l) => {
      const a = [L.s(xy(l.a)), L.u(xy(l.a))], b = [L.s(xy(l.b)), L.u(xy(l.b))];
      return { s0: Math.min(a[0], b[0]), s1: Math.max(a[0], b[0]), u: (a[1] + b[1]) / 2 };
    });
    for (const g of ridges) cells = cells.flatMap((q) => minusBox(q, g.s0, g.s1, g.u - half, g.u + half));
    if (!cells.length) continue;
    const uTop = Math.max(...cells.flatMap((q) => q.map((v) => v[1])));
    const rows: Row[] = [];
    let short = 0;
    const cuts = new Map<string, number>();
    for (let k = 0; ; k++) {
      const u0 = ue + (bt.first + k * bt.S) * c, u1 = u0 + wc;
      if (u1 > uTop + 1e-6) break;
      const got = rowPieces(cells, u0, u1, lean), kept = got.filter((q) => q.length >= MIN_BATTEN - 1e-6);
      short += got.length - kept.length;
      if (!kept.length) continue;
      rows.push({ k, u0, pieces: kept });
      for (const q of kept) for (const h of q.halves) {
        if (!Number.isFinite(h.m)) { cuts.set("square", 0); continue; }
        const [a, b] = h.seg.map(([sv, uv]) => L.at(sv, uv)), line = faces.lines.find((l) => l.kind !== "ridge" && [a, b].every((q2) => onSeg(q2, xy(l.a), xy(l.b))));
        cuts.set(line?.kind ?? "angled", (Math.atan(c / Math.abs(h.m)) * 180) / Math.PI);
      }
    }
    // (where the top row stops: short of the ridge's face over it, else of a Dutch gable's line, else of the plane's top)
    const last = rows.at(-1), u1 = last ? last.u0 + wc : 0, face = ridges.map((g) => g.u - half).filter((v) => v >= u1 - 1e-6).sort((a, b) => a - b)[0];
    const what = face !== undefined ? "the ridge's face" : I.sk.dutch?.some((g) => g.plane === pl.id) ? "the Dutch gable's line" : "the plane's highest point";
    const gap = last ? ((face ?? uTop) - u1) / c : 0;
    planes.push({ pl, L, rows, short, cuts, top: last ? `row ${last.k + 1}'s top edge ${gap > 0.05 ? `stops ${r1(gap)} short of ${what}` : `reaches ${what}`}, measured up the slope` : "no row fits" });
  }
  const pieces = planes.reduce((t, x) => t + x.rows.reduce((a, row) => a + row.pieces.length, 0), 0);
  const metres = r2(planes.reduce((t, x) => t + x.rows.reduce((a, row) => a + row.pieces.reduce((b, q) => b + q.length, 0), 0), 0) / 1000);
  const rowsAll = planes.reduce((t, x) => t + x.rows.length, 0), short = planes.reduce((t, x) => t + x.short, 0);
  const modelled = pieces <= room;
  // as parts: a box laid on the rafters along the row, its ends cut plumb
  if (modelled) for (const { pl, L, rows } of planes) for (const row of rows) {
    const order = row.pieces.map((q, i) => ({ q, v: dot2([L.at((q.sa + q.sb) / 2, row.u0)[0] - pl.a[0], L.at((q.sa + q.sb) / 2, row.u0)[1] - pl.a[1]], pl.dir), i })).sort((a, b) => a.v - b.v);
    order.forEach(({ q }, i) => {
      const id = `${pl.id}-B${row.k + 1}${order.length > 1 ? `-${i + 1}` : ""}`, len = q.smax - q.smin;
      const theta = (Math.atan2(L.e[1], L.e[0]) * 180) / Math.PI, rot: Vec3 = [p, 0, theta];
      const o = L.at(q.smin, row.u0), at: Vec3 = [o[0], o[1], topAt(pl, row.u0)];
      const frame = xf(rot, at), inv = invert(frame), cutsOf: Solid[] = [];
      const stock: P2[] = [[q.smin, row.u0 - lean], [q.smax, row.u0 - lean], [q.smax, row.u0 + wc], [q.smin, row.u0 + wc]];
      for (const h of q.halves) {
        // (only a cut that takes something off: a square end at the stock's end takes nothing)
        const off = clip(stock, [-h.n[0], -h.n[1]], -h.d);
        if (off.length < 3 || (Math.abs(area(off)) * bt.t) / c < 2) continue;
        const [m, d] = L.toPlan(h.n, h.d), n3: Vec3 = [m[0], m[1], 0];
        cutsOf.push(halfSpace(applyDir(inv, n3), d - dot(n3, at), [len / 2, bt.w / 2, bt.t / 2]));
      }
      const part: ModelPart = { id, name: "Batten", material: I.material, grain: "x", stock: { type: "box", size: [len, bt.w, bt.t] }, at, rot, apart: [0, 0, 600], ...(cutsOf.length ? { cuts: cutsOf } : {}) };
      const plan = q.solid.map(([sv, uv]) => L.at(sv, uv)), z0 = topAt(pl, row.u0);
      out.parts.push(part);
      out.members.push({ id, name: "Batten", kind: "batten", plane: pl.id, plan: hull(plan), sec: hull(plan.flatMap((v): P2[] => [[v[1], z0], [v[1], z0 + bt.t / c + bt.w * s]])), x: [Math.min(...plan.map((v) => v[0])), Math.max(...plan.map((v) => v[0]))], size: [bt.w, bt.t], length: q.length, runs: "a" });
    });
  }
  if (!modelled) out.counted = { pieces, metres };
  const cutWords = (m: Map<string, number>) => {
    const said: string[] = [];
    for (const kind of ["hip", "valley", "angled"]) if (m.has(kind)) said.push(`plumb on the ${kind === "angled" ? "lines it meets" : `${kind}s' lines`}, ${r1(m.get(kind)!)}° off square across its face (${r1(90 - m.get(kind)!)}° to its edge)`);
    if (m.has("square")) said.push("square where a row ends against a ridge's face, a gable's or a Dutch gable's line, a wall or the end of an eave");
    return said.length ? `cut ${said.join("; ")}` : "no cut ends";
  };
  out.battenPlanes = planes.map(({ pl, rows, short: sh, top, cuts }) => ({
    plane: pl.id,
    rows: rows.length,
    pieces: rows.reduce((a, row) => a + row.pieces.length, 0),
    metres: r2(rows.reduce((a, row) => a + row.pieces.reduce((b, q) => b + q.length, 0), 0) / 1000),
    row_lengths_mm: rows.map((row) => row.pieces.map((q) => r1(q.length))),
    end_cuts: cutWords(cuts),
    top_row: top,
    ...(sh ? { left_out: `${sh} piece${sh > 1 ? "s" : ""} under ${MIN_BATTEN} left out` } : {}),
  }));
  const per = words(planes.filter((x) => x.rows.length).map((x) => `${x.rows.length} on ${x.pl.id}`));
  out.battens = `${rowsAll} rows (${per}), ${pieces} pieces, ${metres} m of ${r1(bt.w)} x ${r1(bt.t)} battens at ${r1(bt.S)} centres up the slope, the bottom row ${bt.first ? `${r1(bt.first)} up from` : "at"} the tails; each row cut to the plane it is on, a piece for each stretch, long point to long point as it lies on the rafters: ${modelled ? "modelled one by one" : `counted, not modelled one by one, so the model stays within ${MAX_ROOF_PARTS} members`}`;
  if (short) out.leftOut.push(`${short} batten piece${short > 1 ? "s" : ""} under ${MIN_BATTEN} long (at the tops of hip ends and beside valleys and ridge ends): left out, too short to fix`);
}

/** Is a plan point on a segment, within a hundredth of a millimetre? */
function onSeg(q: P2, a: P2, b: P2) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
  if (l < 1e-9) return false;
  const t = ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (l * l);
  return t >= -1e-3 && t <= 1 + 1e-3 && Math.abs((q[0] - a[0]) * dy - (q[1] - a[1]) * dx) / l < 0.01;
}

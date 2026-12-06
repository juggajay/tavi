// Collar ties and underpurlins on a hip roof's frame, when he gives them (roof-hips.ts makes the frame, then calls these
// before the fascias and battens):
//   - a collar tie beside a pair of common rafters that stand opposite each other across a ridge (one each side, at the
//     same place along it, both running plate to ridge): every `every`-th pair along each ridge, counted from its end at
//     the roof's set-out start, on the side of the pair toward the middle of that ridge, as a gable's are. Level, its
//     underside `h` above the top of the plate (the higher plate where the two sides bear at different heights), its
//     ends cut to the two rafters' top line, id CT-<the first plane's rafter>. None beside a crown end rafter, a creeper
//     or a Dutch gable's gable rafter. One that would run into another member is left out and said; a height that runs
//     them into every ridge, or puts them below the rafters, is refused as on a gable.
//   - underpurlins: on each plane, a level beam under the rafters at a level distance in from the outside of its wall
//     (or half way up its run, "mid"; rows dividing it equally), seated square to the rafters (its section turned to the
//     pitch, its depth square to the roof, its top face flat on the rafters' undersides; the rafters are not notched).
//     Each runs as far as the plane is wide at that line, worked from the plane's faces as the batten rows are: cut
//     plumb on a hip's or valley's line (two planes' meeting there in a mitre), square where the plane just ends. A hip
//     or valley deeper than the rafters hangs below their undersides: it is notched over the underpurlins under it, a
//     flat notch across its underside (one deeper than a third of its depth is not made: those underpurlins are left
//     out and said). A piece under MIN_UNDERPURLIN, or one that would run into another member, is left out and said.
//     Struts are not modelled.
// Pure; millimetres; the roof's own plan frame (roof-hips.ts places the parts).
import type { ModelPart, Solid, Vec3 } from "../shared/protocol.js";
import { apply, applyDir, dot, invert, xf, type Xf } from "../shared/model3d/math.js";
import { buildPart } from "../shared/model3d/build.js";
import { intersect, volumeOf } from "../shared/model3d/csg.js";
import { MIN_UNDERPURLIN, RoofError, type MemberCutting, type MemberKind, type Resolved, type RoofFacts, type RoofMember } from "./roof-frame.js";
import { type P2, type Plane, RAD, dot2, hull } from "./roof-planes.js";
import { type RoofLine, type RoofSkeleton, area, clip } from "./roof-skeleton.js";
import { halfSpace } from "./roof-hips.js";
import { local, rowPieces } from "./roof-hip-cover.js";

const E = 1e-6, M = 22000, r1 = (v: number) => Math.round(v * 10) / 10, r2 = (v: number) => Math.round(v * 100) / 100;
const words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));
const xy = (v: Vec3): P2 => [v[0], v[1]];
const fail = (tag: string, s: string): never => { throw new RoofError(`${tag}: ${s}.`); };
const ORDINAL = ["", "", "second", "third", "fourth", "fifth", "sixth"];
type Built = ReturnType<typeof buildPart>;

/** A member of the frame as made: its part and member, its own axes to the roof's plan frame, and what the maker knows
 *  of it (its kind and name, its plane and centre along that plane's eave, what its end faces were cut against, and its
 *  roof line for a ridge, hip or valley). */
export type Framed = { part: ModelPart; member: RoofMember; frame: Xf; kind: MemberKind; name: string; plane?: string; centre?: number; against: string[]; line?: RoofLine };
export type TieInput = {
  r: Resolved;
  sk: RoofSkeleton;
  /** the roof with its eaves: its planes and faces, which the underpurlins are worked from */
  faces: RoofSkeleton;
  top0: number;
  made: Framed[];
  /** the ridge a member is, by its id, with its line */
  ridges: { id: string; line: RoofLine }[];
  /** the end of a ridge at the roof's set-out start (where its commons are set out from) */
  startOf: (line: RoofLine) => Vec3;
  solidOf: (part: ModelPart) => Built;
};
export type Added = { parts: ModelPart[]; members: RoofMember[]; leftOut: string[]; cutting: MemberCutting[] };

/** The first of others whose solid runs into this part's (more than a cubic millimetre), or undefined. */
function clashWith(part: ModelPart, solid: Built, others: { part: ModelPart; member: { id: string } }[], solidOf: (p: ModelPart) => Built): string | undefined {
  return others.find((o) => {
    if (o.part === part) return false;
    const h = solidOf(o.part);
    if (h.bbox.min.some((v, i) => v > solid.bbox.max[i] - 0.05 || h.bbox.max[i] < solid.bbox.min[i] + 0.05)) return false;
    return volumeOf(intersect(solid.polys, h.polys)) > 1;
  })?.member.id;
}
/** A member from its built solid, as the frame's are (plan and section the hulls of its vertices). */
function memberOf(m: Omit<RoofMember, "plan" | "sec" | "x" | "runs">, solid: Built): RoofMember {
  const v = solid.polys.flatMap((p) => p.v);
  return { ...m, plan: hull(v.map((q): P2 => [q[0], q[1]])), sec: hull(v.map((q): P2 => [q[1], q[2]])), x: [Math.min(...v.map((q) => q[0])), Math.max(...v.map((q) => q[0]))], runs: "a" };
}
/** Is a plan point on the segment a..b (within tol mm)? */
function onSegment(q: P2, a: P2, b: P2, tol = 0.05) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
  if (l < 1e-9) return false;
  const t = ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (l * l);
  return t >= -tol / l && t <= 1 + tol / l && Math.abs((q[0] - a[0]) * dy - (q[1] - a[1]) * dx) / l < tol;
}

/* ---------------- collar ties ---------------- */

export function hipTies(I: TieInput): Added & { facts?: NonNullable<RoofFacts["collar_ties"]> } {
  const { r, sk, top0 } = I, tt = r.ties!, tag = r.input.tag, p = r.pitch, T = Math.tan(p * RAD), t = r.rafters.t;
  const out: Added = { parts: [], members: [], leftOut: [], cutting: [] };
  if (tt.h < top0 - E) fail(tag, `collar ties ${r1(tt.h)} above the plate are below the rafters there; they need to be ${r1(top0)} up at least`);
  const planeById = (id: string) => sk.planes.find((q) => q.id === id)!;
  const ties: NonNullable<RoofFacts["collar_ties"]>["ties"] = [];
  const tooHigh: { id: string; most: number }[] = [];
  let paired = 0, fits = 0;
  for (const { id, line } of I.ridges) {
    const P = planeById(line.planes[0]), Q = planeById(line.planes[1]);
    if (!P || !Q || dot2(P.up, Q.up) > -1 + 1e-6) continue;
    // (a place along the ridge: d square to P's up, so the pair's own frame is P's up, d and z)
    const d: P2 = [-P.up[1], P.up[0]];
    const station = (f: Framed) => { const pl = f.plane === P.id ? P : Q; return dot2([pl.a[0] + pl.dir[0] * f.centre!, pl.a[1] + pl.dir[1] * f.centre!], d); };
    const commons = (pl: Plane) => I.made.filter((f) => f.kind === "rafter" && f.name === "Common rafter" && f.plane === pl.id && f.centre !== undefined && f.against.includes(id));
    const across = commons(Q).map((f) => ({ f, s: station(f) }));
    const pairs = commons(P).flatMap((f) => { const s = station(f), q = across.find((x) => Math.abs(x.s - s) < 0.5); return q ? [{ s, p: f, q: q.f }] : []; });
    if (!pairs.length) continue;
    paired += pairs.length;
    // (measured from the higher plate where the two sides bear at different heights)
    const base = Math.max(P.z0, Q.z0), zc = base + tt.h, ztop = zc + tt.D;
    const ridge = I.made.find((f) => f.member.id === id), under = ridge ? I.solidOf(ridge.part).bbox.min[2] : Infinity;
    if (ztop > under + E) { tooHigh.push({ id, most: under - base }); continue; }
    fits++;
    // the tie in the pair's section: x along P's up from P's wall line, each end on its own rafter's top line
    const W = dot2([Q.a[0] - P.a[0], Q.a[1] - P.a[1]], P.up);
    const xP = (z: number) => (z - P.z0 - top0) / T, xQ = (z: number) => W - (z - Q.z0 - top0) / T;
    const len = xQ(zc) - xP(zc), top = xQ(ztop) - xP(ztop);
    const start = dot2(xy(I.startOf(line)), d), mid = (dot2(xy(line.a), d) + dot2(xy(line.b), d)) / 2;
    pairs.sort((a, b) => Math.abs(a.s - start) - Math.abs(b.s - start));
    pairs.forEach((pr, k) => {
      if (k % tt.every) return;
      const toward = pr.s < mid ? 1 : -1, y0 = toward > 0 ? pr.s + t / 2 : pr.s - t / 2 - tt.t, tid = `CT-${pr.p.member.id}`;
      const off = y0 - dot2(P.a, d), x0 = xP(zc);
      const at: Vec3 = [P.a[0] + d[0] * off + P.up[0] * x0, P.a[1] + d[1] * off + P.up[1] * x0, zc];
      const points: P2[] = [[0, 0], [len, 0], [xQ(ztop) - x0, tt.D], [xP(ztop) - x0, tt.D]];
      const part: ModelPart = { id: tid, name: "Collar tie", material: r.material, grain: "x", stock: { type: "prism", points, plane: "xz", depth: tt.t }, at, rot: [0, 0, Math.atan2(P.up[1], P.up[0]) / RAD], apart: [0, 0, -150] };
      const solid = buildPart(part), hit = clashWith(part, solid, [...I.made, ...out.parts.map((q, i) => ({ part: q, member: out.members[i] }))], I.solidOf);
      if (hit) return void out.leftOut.push(`${tid}: left out, it would run into ${hit}`);
      const end = (x: number): Vec3 => [P.a[0] + d[0] * (off + tt.t / 2) + P.up[0] * x, P.a[1] + d[1] * (off + tt.t / 2) + P.up[1] * x, zc];
      const cutting: MemberCutting = {
        id: tid, kind: "collar_tie", length_mm: len, top_edge_mm: top, setout_length_mm: len,
        measured: "Long point to long point along its underside, its longest edge. Each end is cut on the line of that rafter's top edge, so the top edge is shorter by the tie's depth over the tangent of the pitch at each end.",
        to_each_cut_mm: { [`${P.id} end, long point on the underside`]: 0, [`${Q.id} end, long point on the underside`]: len }, pitch_deg: 0, plumb_to_edge_deg: 90, plumb_off_square_deg: 0, seat_to_edge_deg: 0, edge_cuts: [], tail: "",
        drop_mm: 0, convention: `level, beside the pair; each end cut to its rafter's top line, ${r1(p)}° to the tie's edge (${r1(90 - p)}° off square)`, ridge_reduction_mm: 0, ridge_reductions_mm: {}, meets: [pr.p.member.id, pr.q.member.id], setout_ends: [end(x0), end(xQ(zc))],
      };
      out.parts.push(part);
      out.members.push(memberOf({ id: tid, name: "Collar tie", kind: "collar_tie", size: [tt.D, tt.t], length: len, cutting }, solid));
      out.cutting.push(cutting);
      ties.push({ id: tid, ridge: id, rafters: [pr.p.member.id, pr.q.member.id], length_mm: r1(len), underside_mm: r1(zc) });
    });
  }
  // (a height that runs them into every ridge they would go under is refused, as on a gable; into a lower one only,
  // that ridge's are left out and said)
  if (tooHigh.length && !fits) fail(tag, `collar ties ${r1(tt.h)} above the plate would run into the ridge; their top must be at ${r1(Math.max(...tooHigh.map((x) => x.most)))} above the plate or lower`);
  for (const x of tooHigh) out.leftOut.push(`the collar ties under ${x.id}: left out, ${r1(tt.h)} above the plate their top would run into that ridge (their top must be at ${r1(x.most)} above the plate or lower there)`);
  if (!paired) out.leftOut.push("no collar ties: no two common rafters stand opposite each other across a ridge");
  if (!ties.length) return out;
  const metres = r2(out.members.reduce((a, x) => a + x.length, 0) / 1000), every = tt.every === 1 ? "every pair" : `every ${ORDINAL[tt.every] ?? `${tt.every}th`} pair`;
  const said = `${ties.length} collar tie${ties.length > 1 ? "s" : ""}, ${r1(tt.D)} x ${r1(tt.t)}, ${metres} m in all: one beside ${every} of common rafters that stand opposite each other across a ridge (one each side, plate to ridge), counted along each ridge from its end at the roof's ${r.rafters.setOut} (where its commons are set out from), on the side of the pair toward the middle of that ridge. Each is level, its underside ${r1(tt.h)} above the top of the plate${r.plates ? " (where the two sides of a ridge bear at different heights, above the higher plate)" : ""}, its ends cut to the two rafters' top line (${r1(p)}° to its edge), one length long point to long point on its underside. No ties go beside crown end rafters, creepers or a Dutch gable's gable rafters in this version.`;
  return { ...out, facts: { size: `${r1(tt.D)} x ${r1(tt.t)}`, said, ties, metres } };
}

/* ---------------- underpurlins ---------------- */

/** An underpurlin's end: a mitre on a hip's or valley's line (that member, if it is one) or square; where its top face's
 *  centre line ends; its angle off square in plan, and on the canted member across its top face and the saw's tilt. */
type End = { kind: "mitre" | "square"; line?: Framed; at: Vec3; plan: number; face: number; tilt: number };
type Purlin = { id: string; pl: Plane; row: number; a: number; part: ModelPart; solid: Built; length: number; top: number; ends: [End, End]; all: End[]; left?: string };
type Notch = { over: string[]; lo: number; hi: number; depth: number };

export function hipUnderpurlins(I: TieInput & { others: { part: ModelPart; member: RoofMember }[] }): Added & { facts?: NonNullable<RoofFacts["underpurlins"]>; notched: Map<string, ModelPart> } {
  const { r, sk, faces, top0 } = I, U = r.purlins!, p = r.pitch, c = Math.cos(p * RAD), s = Math.sin(p * RAD), T = Math.tan(p * RAD);
  const out: Added & { notched: Map<string, ModelPart> } = { parts: [], members: [], leftOut: [], cutting: [], notched: new Map() };
  const Dp = U.D, tp = U.t, half = (tp * c) / 2, D = r.rafters.D;
  const lines = I.made.filter((f) => (f.kind === "hip" || f.kind === "valley") && f.line);
  const made: Purlin[] = [], rowsSaid = new Map<number, string[]>();
  for (const pl of faces.planes) {
    const L = local(pl);
    // (the rafters' undersides on this plane, at a level distance u in from its wall's line)
    const under = (u: number) => pl.z0 + top0 - D / c + u * T;
    const cells = faces.faces.filter((f) => f.plane === pl.id && Math.abs(area(f.points)) > 1e-3).map((f) => f.points.map((v): P2 => [L.s(v), L.u(v)]));
    if (!cells.length) continue;
    const uTop = Math.max(...cells.flatMap((q) => q.map((v) => v[1])));
    const ats = U.at === "mid" ? Array.from({ length: U.rows }, (_, k) => (uTop * (k + 1)) / (U.rows + 1)) : [U.at];
    ats.forEach((a, k) => {
      const row = k + 1;
      rowsSaid.set(row, [...(rowsSaid.get(row) ?? []), `${pl.id} ${r1(a)}`]);
      // (nothing where the plane is lower all along than that line)
      if (!cells.some((q) => Math.min(...q.map((v) => v[1])) < a - E && Math.max(...q.map((v) => v[1])) > a + E)) return;
      const got = rowPieces(cells, a - half, a + half, 0);
      if (!got.length) return void out.leftOut.push(`${pl.id}-UP${row}: left out, ${r1(a)} in its top face would run past the top of ${pl.id} there`);
      const order = got.map((q) => ({ q, v: dot2([L.at((q.sa + q.sb) / 2, a)[0] - pl.a[0], L.at((q.sa + q.sb) / 2, a)[1] - pl.a[1]], pl.dir) })).sort((x, y) => x.v - y.v);
      order.forEach(({ q }, i) => {
        const id = `${pl.id}-UP${row}${order.length > 1 ? `-${i + 1}` : ""}`;
        // its plan footprint (the top face's downhill arris to the bottom face's uphill one), cut by its ends
        const u0 = a - half, u1 = a + half + Dp * s;
        const foot = q.halves.reduce<P2[]>((poly, h) => clip(poly, h.n, h.d), [[q.sa - 1e5, u0], [q.sb + 1e5, u0], [q.sb + 1e5, u1], [q.sa - 1e5, u1]]);
        if (foot.length < 3) return;
        const smin = Math.min(...foot.map((v) => v[0])), smax = Math.max(...foot.map((v) => v[0]));
        // its own frame: x along the plane's eave (s), y up its top face, z square to the roof; the origin on its bottom
        // face's downhill arris at smin
        const o = L.at(smin, u0 + Dp * s), at: Vec3 = [o[0], o[1], under(u0) - Dp * c], rot: Vec3 = [p, 0, (Math.atan2(L.e[1], L.e[0]) * 180) / Math.PI];
        const inv = invert(xf(rot, at)), cuts: Solid[] = [], all: End[] = [];
        const centre: Vec3 = [(smax - smin) / 2, tp / 2, Dp / 2];
        for (const h of q.halves) {
          const [m, dd] = L.toPlan(h.n, h.d), n3: Vec3 = [m[0], m[1], 0];
          cuts.push(halfSpace(applyDir(inv, n3), dd - dot(n3, at), centre));
          // where the cut's line crosses the top face's centre line; its angles in plan and on the member
          if (Math.abs(h.n[0]) < E) continue;
          const sAt = (h.d - h.n[1] * a) / h.n[0], e2 = L.at(sAt, a);
          const own = applyDir(inv, n3), planAngle = Number.isFinite(h.m) ? (Math.atan2(1, Math.abs(h.m)) * 180) / Math.PI : 0;
          const seg = h.seg.map(([sv, uv]) => L.at(sv, uv)), line = Number.isFinite(h.m) ? lines.find((f) => seg.every((v) => onSegment(v, xy(f.line!.a), xy(f.line!.b)))) : undefined;
          all.push({ kind: Number.isFinite(h.m) ? "mitre" : "square", line, at: [e2[0], e2[1], under(a)], plan: planAngle, face: (Math.atan2(Math.abs(own[1]), Math.abs(own[0])) * 180) / Math.PI, tilt: (Math.asin(Math.min(1, Math.abs(own[2]))) * 180) / Math.PI });
        }
        // each end: of its cuts, the one its centre line meets (the innermost); the start end, the smaller s, first
        const sOf = (e: End) => L.s(xy(e.at)), midS = (smin + smax) / 2;
        const lo = all.filter((e) => sOf(e) < midS).sort((x, y) => sOf(y) - sOf(x))[0], hi = all.filter((e) => sOf(e) >= midS).sort((x, y) => sOf(x) - sOf(y))[0];
        if (!lo || !hi) return void out.leftOut.push(`${id}: left out, its ends can't be cut as one piece there`);
        let part: ModelPart = { id, name: "Underpurlin", material: r.material, grain: "x", stock: { type: "box", size: [smax - smin, tp, Dp] }, at, rot, apart: [0, 0, -500], cuts };
        let solid = buildPart(part);
        if (solid.cutEffects.some((x) => x.problem === "removes nothing")) {
          const idle = new Set(solid.cutEffects.filter((x) => x.problem === "removes nothing").map((x) => x.cut - 1));
          part = { ...part, cuts: cuts.filter((_, j) => !idle.has(j)) };
          solid = buildPart(part);
        }
        if (!part.cuts!.length) delete part.cuts;
        if (!solid.polys.length || solid.volume < 1) return void out.leftOut.push(`${id}: left out, nothing is left of it after its end cuts`);
        const ownV = solid.polys.flatMap((poly) => poly.v).map((v) => apply(inv, v));
        const length = Math.max(...ownV.map((v) => v[0])) - Math.min(...ownV.map((v) => v[0]));
        const topV = ownV.filter((v) => Math.abs(v[2] - Dp) < 0.01), top = topV.length ? Math.max(...topV.map((v) => v[0])) - Math.min(...topV.map((v) => v[0])) : length;
        made.push({ id, pl, row, a, part, solid, length, top, ends: [lo, hi], all });
      });
    });
  }
  // What is left out: a piece too short; one that would run into another member (the frame, but for the hips and valleys
  // it ends on, the ties, an underpurlin already kept); one under a hip or valley that would need too deep a notch.
  const pending: Purlin[] = [];
  for (const x of made) {
    if (x.length < MIN_UNDERPURLIN - E) x.left = `only ${r1(x.length)} long (under ${MIN_UNDERPURLIN})`;
    else {
      const own = new Set(x.all.flatMap((e) => (e.line ? [e.line.member.id] : [])));
      const hit = clashWith(x.part, x.solid, [...I.others.filter((o) => !own.has(o.member.id)), ...pending.map((k) => ({ part: k.part, member: { id: k.id } }))], I.solidOf);
      if (hit) x.left = `it would run into ${hit}`;
    }
    if (x.left) out.leftOut.push(`${x.id}: left out, ${x.left}`);
    else pending.push(x);
  }
  // Each hip and valley deeper than the rafters hangs below their undersides: where underpurlins meet under one, a flat
  // notch across its underside (square to it) as deep as the highest of them reaches into it, over their width along it.
  const notches = new Map<string, Notch>();
  for (const f of lines) {
    const here = pending.filter((x) => x.all.some((e) => e.line === f));
    if (!here.length) continue;
    const inv = invert(f.frame), Dh = f.member.size[0], th = f.member.size[1];
    const strip = buildPart({ id: `${f.member.id}-strip`, name: "Strip", material: r.material, grain: "x", stock: { type: "box", size: [2 * M, th, 2 * M], at: [-M, 0, -M] }, at: f.part.at, rot: f.part.rot });
    const n: Notch = { over: [], lo: Infinity, hi: -Infinity, depth: 0 };
    for (const x of here) {
      const v = intersect(x.solid.polys, strip.polys).flatMap((q) => q.v).map((q) => apply(inv, q));
      const z = v.length ? Math.max(...v.map((q) => q[2])) : 0;
      if (z <= 0.05) continue;
      if (z > Dh / 3 + E) { x.left = `${f.member.id} hangs below the rafters' undersides there and would need a notch ${r1(z)} deep over it (square to its underside), more than a third of its ${r1(Dh)} depth`; continue; }
      n.over.push(x.id); n.lo = Math.min(n.lo, ...v.map((q) => q[0])); n.hi = Math.max(n.hi, ...v.map((q) => q[0])); n.depth = Math.max(n.depth, z);
    }
    if (!n.over.length) continue;
    const part: ModelPart = { ...f.part, cuts: [...(f.part.cuts ?? []), { type: "box", size: [n.hi - n.lo, th + 2, M + n.depth], at: [n.lo, -1, -M] }] };
    if (buildPart(part).cutEffects.some((e) => e.cut === part.cuts!.length)) continue;
    out.notched.set(f.member.id, part);
    notches.set(f.member.id, n);
  }
  // (with the notches cut, nothing kept may still run into them)
  const others = I.others.map((o) => ({ part: out.notched.get(o.member.id) ?? o.part, member: o.member }));
  const kept: Purlin[] = [];
  for (const x of pending) {
    if (!x.left) {
      const hit = clashWith(x.part, x.solid, others.filter((o) => out.notched.has(o.member.id)), I.solidOf);
      if (hit) x.left = `it would run into ${hit}`;
    }
    if (x.left) out.leftOut.push(`${x.id}: left out, ${x.left}`);
    else kept.push(x);
  }
  // each notched member's cutting facts: where along it from its low long point (as its other stations), and how deep
  for (const [id, n] of notches) {
    const f = lines.find((g) => g.member.id === id)!, depth = f.member.size[0], own = buildPart(out.notched.get(id)!).polys.flatMap((q) => q.v).map((q) => apply(invert(f.frame), q));
    const start = Math.min(...own.filter((q) => Math.abs(q[2] - depth) < 0.01).map((q) => q[0]));
    f.member.cutting!.notches = [{ over: n.over.filter((x) => kept.some((k) => k.id === x)), from_mm: n.lo - start, to_mm: n.hi - start, depth_mm: n.depth }];
  }
  if (!kept.length) return out;
  // the words for each end: mitred with the one that meets it under a hip or valley, or cut on that line alone; square
  const partnerOf = (x: Purlin, e: End) => (e.line ? kept.find((y) => y !== x && y.ends.some((g) => g.line === e.line && Math.hypot(g.at[0] - e.at[0], g.at[1] - e.at[1], g.at[2] - e.at[2]) < 1)) : undefined);
  const gableAt = (q: Vec3) => sk.edges.findIndex((edge, i) => edge.kind === "gable" && onSegment(xy(q), sk.outline[i], sk.outline[(i + 1) % sk.outline.length], 1));
  const onDutch = (x: Purlin, q: Vec3) => (sk.dutch ?? []).some((g) => { const P = sk.planes.find((pl) => pl.id === g.plane); return P && P.id !== x.pl.id && Math.abs(dot2([q[0] - P.a[0], q[1] - P.a[1]], P.up) - g.d) < 1; });
  const angles = (e: End) => `${r1(e.plan)}° in plan (on the canted underpurlin that is ${r1(e.face)}° off square across its top face, the saw tilted ${r1(e.tilt)}°)`;
  const pieces: NonNullable<RoofFacts["underpurlins"]>["pieces"] = [];
  for (const x of kept) {
    const said = x.ends.map((e, k) => {
      const which = k ? "end" : "start";
      if (e.kind === "square") {
        const g = gableAt(e.at);
        return `${which}: square, ${g >= 0 ? `on the line of gable edge ${g + 1}` : onDutch(x, e.at) ? "on the Dutch gable's line, under its gable rafter" : `where ${x.pl.id} ends`}`;
      }
      const other = partnerOf(x, e), name = e.line?.member.id ?? "the line it meets", kind = e.line?.kind ?? "hip", n = e.line ? notches.get(e.line.member.id) : undefined;
      const notch = n ? ` (${name} is notched ${r1(n.depth)} deep over ${n.over.length > 1 ? "them" : "it"}, square to its underside)` : "";
      return other ? `${which}: mitred with ${other.id} under ${name}${notch}, cut plumb on its line, ${angles(e)}` : `${which}: cut plumb on ${name}'s line under the ${kind}${notch}, ${angles(e)}; no underpurlin meets it there`;
    });
    const mitres = x.ends.flatMap((e, k) => (e.kind === "mitre" ? [{ end: k ? "end" : "start", against: e.line?.member.id ?? "a roof line", off_square_deg: e.plan, to_side_deg: 90 - e.plan }] : []));
    const cutting: MemberCutting = {
      id: x.id, kind: "underpurlin", length_mm: x.length, top_edge_mm: x.top, setout_length_mm: Math.hypot(x.ends[1].at[0] - x.ends[0].at[0], x.ends[1].at[1] - x.ends[0].at[1]),
      measured: "Long point to long point along the member. It is level, seated square to the rafters: its section turned to the pitch, its depth square to the roof and its top face flat on their undersides. An end on a hip's or valley's line is cut plumb on that line, at the angle said in plan; any other end square. setout_ends are the ends of its top face's centre line.",
      to_each_cut_mm: { "start long point": 0, "end long point": x.length }, pitch_deg: 0, plumb_to_edge_deg: 90, plumb_off_square_deg: 0, seat_to_edge_deg: 0, edge_cuts: mitres, tail: "",
      drop_mm: 0, convention: `level, seated square to the rafters (turned ${r1(p)}° to the pitch), its top face on their undersides`, ridge_reduction_mm: 0, ridge_reductions_mm: {},
      meets: [...new Set(x.ends.flatMap((e) => [...(e.line ? [e.line.member.id] : []), ...(partnerOf(x, e) ? [partnerOf(x, e)!.id] : [])]))], setout_ends: [x.ends[0].at, x.ends[1].at],
    };
    out.parts.push(x.part);
    out.members.push(memberOf({ id: x.id, name: "Underpurlin", kind: "underpurlin", plane: x.pl.id, size: [Dp, tp], length: x.length, cutting }, x.solid));
    out.cutting.push(cutting);
    pieces.push({ id: x.id, plane: x.pl.id, row: x.row, at_mm: r1(x.a), top_mm: r1(x.ends[0].at[2]), length_mm: r1(x.length), ends: said });
  }
  const metres = r2(kept.reduce((t, x) => t + x.length, 0) / 1000), sec = `${r1(Dp)} x ${r1(tp)}`;
  const rows = [...rowsSaid].map(([row, xs]) => ({ row, at: U.at === "mid" ? `${U.rows > 1 ? `${row} of ${U.rows + 1} equal parts` : "half"} of each plane's run, from the outside of its wall to its highest point, measured level: ${words(xs)}` : `${r1(U.at)} in from the outside of each plane's wall, measured level` }));
  const said = `${kept.length} underpurlin${kept.length > 1 ? "s" : ""}, ${sec} (depth x thickness), ${metres} m in all, each one length long point to long point (not joined or lapped for stock lengths): level beams under the rafters of each plane, seated square to them, the section turned to the ${r1(p)}° pitch so its ${r1(Dp)} depth is square to the roof and its ${r1(tp)} top face sits flat against the rafters' undersides; the rafters are not notched. ${U.at === "mid" ? `Placed ${U.rows > 1 ? `in ${U.rows} rows dividing` : "half way along"} each plane's run from the outside of its wall to its highest point, measured level, at the centre of the top face` : `The centre of the top face ${r1(U.at)} in from the outside of each plane's wall, measured level`}; rows says where on each plane. Each runs as far as its plane is wide at that line: where two planes' underpurlins meet at a hip or a valley they are mitred, each cut plumb on its line in plan; any other end is cut square.${notches.size ? " A hip or valley deeper than the rafters hangs below their undersides, so where underpurlins meet under one it is notched over them, a flat notch across its underside (each end says how deep; that member's cutting facts say where)." : ""} Struts, strutting beams and the underpurlins' fixings are not modelled: each underpurlin must be strutted to a wall or beam below, and how and where is for him and the span tables; each piece's length is given so he can count its struts.`;
  return { ...out, facts: { size: sec, said, rows, pieces, metres } };
}

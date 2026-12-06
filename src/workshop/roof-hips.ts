// The same plane/profile maker for rectilinear hips and valleys. All joint faces are real half-space cuts in the
// member's own frame. Lengths are measured from the finished solid, including compound long points.
import type { ModelPart, Solid, Vec3, RecipeValue } from "../shared/protocol.js";
import { apply, applyDir, compose, dot, invert, rotation, xf, type Xf } from "../shared/model3d/math.js";
import { buildPart } from "../shared/model3d/build.js";
import { intersect, volumeOf } from "../shared/model3d/csg.js";
import { contactOf } from "../shared/drawing/joints.js";
import { MAX_ROOF_PARTS, ROOF_RECIPE, modelProblem } from "../store/model.js";
import { planesMeet } from "../shared/calc/roof.js";
import { MIN_CREEPER, RoofError, type RoofInput, type Resolved, type RoofMade, type RoofMember, type MemberKind, type MemberCutting, type OverrideResult } from "./roof-frame.js";
import { type P2, type Plane, type Cut, type Profile, RAD, dot2, uOf, rafterProfile, heightAbovePlate, hull } from "./roof-planes.js";
import { type RoofLine, type RoofEdge, area, clip, outlineError, eaveOutline, edgeOverhangs, outsideCorner, roofSkeleton, faceRuns } from "./roof-skeleton.js";

const E = 1e-6, r1 = (v: number) => Math.round(v * 10) / 10;
const fail = (tag: string, s: string): never => { throw new RoofError(`${tag}: ${s}.`); };
const consumedBeams = new WeakSet<RoofError>();
/** Each different eave overhang with the outline edges that have it: "edges 1, 2 and 6: 450; edges 3, 4 and 5: none". */
export function eaveWords(edges: RoofEdge[], each: number[]): string {
  const by = new Map<number, number[]>();
  edges.forEach((e, i) => { if (e.kind === "eave") by.set(each[i], [...(by.get(each[i]) ?? []), i + 1]); });
  const list = (xs: number[]) => (xs.length > 1 ? `edges ${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : `edge ${xs[0]}`);
  return [...by].map(([o, xs]) => `${list(xs)}: ${o > 0 ? r1(o) : "none"}`).join("; ");
}

export function resolveHipRoof(w: RoofInput, kind: "hip" | "hip-and-valley"): { r: Resolved; missing: string[] } {
  const missing: string[] = [], from: Record<string, string> = {}, assumed: string[] = [], tag = w.tag, st = w.style?.roof;
  const pick = <T>(key: string, own: T | undefined, styled: T | undefined, need?: string): T | undefined => {
    if (own !== undefined) { from[key] = "given"; return own; }
    if (styled !== undefined) { from[key] = `style ${w.style!.name}`; return styled; }
    if (need) missing.push(need);
    return undefined;
  };
  if (w.site) fail(tag, "give the hip roof as an outline polygon and one plate height");
  if (w.low_plate_height !== undefined || w.high_plate_height !== undefined || w.low_beam || w.high_beam) fail(tag, "hip roofs need one plate height");
  if (w.high_overhang !== undefined) fail(tag, "give one eave_overhang for a hip roof");
  const pitch = w.pitch;
  if (pitch === undefined) missing.push("the pitch");
  if (w.plate_height === undefined) missing.push("the wall plates' height");
  if (w.plate_width === undefined) missing.push("the wall plates' width");
  let points: P2[] = [], edges: RoofEdge[] = [];
  let inverseTurn = false;
  let origin: P2 = w.outline?.at ?? [0, 0], roofDir: P2 = [1, 0];
  if (!w.outline) missing.push("the outline's points and an eave or gable value for each edge");
  else if (w.outline.points) {
    if (w.outline.length !== undefined || w.outline.width !== undefined) fail(tag, "give points or length and width for the outline");
    points = w.outline.points;
    if (!w.outline.edges) missing.push("an eave or gable value for each outline edge");
    else edges = w.outline.edges.map(e => typeof e === "string" ? { kind: e } : e);
  } else if (w.outline.length !== undefined && w.outline.width !== undefined) {
    const { length: l, width: b } = w.outline;
    points = [[0, 0], [l, 0], [l, b], [0, b]];
    edges = w.outline.edges?.map(e => typeof e === "string" ? { kind: e } : e) ?? points.map(() => ({ kind: "eave" }));
  } else missing.push("the outline's points or its length and width");
  if (points.length && Math.abs(points[1][0] - points[0][0]) > E && Math.abs(points[1][1] - points[0][1]) > E) {
    inverseTurn = true;
    const a = points[0], dx = points[1][0] - a[0], dy = points[1][1] - a[1], len = Math.hypot(dx, dy);
    roofDir = [dx / len, dy / len];
    origin = [origin[0] + a[0], origin[1] + a[1]];
    points = points.map(q => [(q[0] - a[0]) * roofDir[0] + (q[1] - a[1]) * roofDir[1], -(q[0] - a[0]) * roofDir[1] + (q[1] - a[1]) * roofDir[0]]);
    points = points.map(q => q.map(v => Math.abs(v) < E ? 0 : v) as P2);
  }
  if (edges.length) { const why = outlineError(points, edges); if (why) fail(tag, why); }
  if (inverseTurn) {
    // Equal axes and exact coordinate limits must survive a rigid turn. Only
    // canonicalise machine round-off, after validating the unsnapped angles.
    const roundoff = 32 * Number.EPSILON * Math.max(1, ...points.flat().map(Math.abs));
    const axes: number[][] = [[], []];
    points = points.map(q => q.map((value, axis) => {
      const limit = Math.sign(value) * 30000;
      const v = Math.abs(value - limit) <= roundoff ? limit : value;
      const same = axes[axis].find(x => Math.abs(x - v) <= roundoff);
      if (same !== undefined) return same;
      axes[axis].push(v); return v;
    }) as P2);
  }
  const pitches = [...(w.pitches ?? []), ...edges.flatMap(e => e.pitch === undefined ? [] : [e.pitch]), ...(pitch === undefined ? [] : [pitch])];
  if (pitches.some(p => Math.abs(p - pitches[0]) > E)) fail(tag, "unequal pitches aren't built yet");
  const heights = [...(w.plate_heights ?? []), ...edges.flatMap(e => e.plate_height === undefined ? [] : [e.plate_height]), ...(w.plate_height === undefined ? [] : [w.plate_height])];
  if (heights.some(h => Math.abs(h - heights[0]) > E)) fail(tag, "different plate heights aren't built yet");
  if (points.some(q => q.some(v => Math.abs(v) > 30000))) fail(tag, "outline coordinates must be within 30000 mm");
  const skeleton = points.length && edges.length && pitch !== undefined && w.plate_height !== undefined ? roofSkeleton(points, edges, pitch, w.plate_height) : undefined;
  const D = pick("rafter_size", w.rafters?.size, st?.rafters?.size, "the rafters' size"), S = pick("spacing", w.rafters?.spacing, st?.rafters?.spacing, "the rafter spacing");
  const ridge = pick("ridge", w.ridge?.size, st?.ridge?.size, skeleton && !skeleton.lines.some(l => l.kind === "ridge") ? undefined : "the ridge's size");
  const hip = pick("hip", w.hip?.size, st?.hip?.size, skeleton && !skeleton.lines.some(l => l.kind === "hip") ? undefined : "the hips' size");
  const hasReflexCorner = points.some((a, i) => {
    const b = points[(i + 1) % points.length], c = points[(i + 2) % points.length];
    return ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) * area(points) < 0;
  });
  const needsValley = skeleton ? skeleton.lines.some(l => l.kind === "valley") : kind === "hip-and-valley" || hasReflexCorner;
  const valley = pick("valley", w.valley?.size, st?.valley?.size, needsValley ? "the valleys' size" : undefined);
  // One overhang for every eave, and any edge's own over it (0: its rafters stop at the outside of the plate).
  for (const [i, e] of edges.entries()) if (e.kind === "gable" && e.overhang !== undefined) fail(tag, `edge ${i + 1} is a gable, which has no eave; leave its overhang out`);
  const everyEaveOwn = edges.length > 0 && edges.every(e => e.kind === "gable" || e.overhang !== undefined);
  const eave = pick("eave_overhang", w.eave_overhang, st?.eave_overhang, everyEaveOwn ? undefined : "the eave overhang (0 for none)");
  const eaves = edges.map(e => e.kind === "gable" ? 0 : e.overhang ?? eave ?? 0);
  const tail = pick("tail_cut", w.tail_cut, st?.tail_cut, eave || eaves.some(o => o > 0) ? "how the rafter tails are cut (plumb or square)" : undefined) ?? "plumb";
  const seat = pick("seat", w.seat, st?.seat) ?? w.plate_width ?? 0;
  if (w.seat === undefined && st?.seat === undefined && w.plate_width !== undefined) assumed.push(`the rafter seats are the plate's full ${seat} width`);
  if (seat > (w.plate_width ?? Infinity) + E) fail(tag, "the birdsmouth seat is wider than its plate");
  const setOut = pick("set_out_from", w.rafters?.set_out_from, st?.rafters?.set_out_from) ?? "start";
  const rule = pick("set_out", w.rafters?.set_out, st?.rafters?.set_out) ?? "ridge_ends";
  if (!w.rafters?.set_out_from && !st?.rafters?.set_out_from) assumed.push(rule === "corner" ? "the rafters are set out from each plane's representative directed eave edge's start; merged eaves share that datum" : "between the two ends of a ridge the commons are set out from the one at the start (toward the outline's first corner)");
  const verge = { ...st?.verge, ...w.verge };
  if (verge.overhang || verge.fly_rafter || verge.outriggers) fail(tag, "overhang framing at a mixed roof's gable ends isn't built yet");
  for (const key of ["ceiling_joists", "collar_ties", "gable_studs"] as const) if ((w[key] ?? st?.[key])) fail(tag, `${key.replace(/_/g, " ")} on hip roofs aren't built yet`);
  const bt = pick("battens", w.battens, st?.battens) || undefined, fa = pick("fascia", w.fascia, st?.fascia) || undefined;
  if (bt && !bt.size) missing.push("the battens' size");
  if (bt && bt.spacing === undefined) missing.push("the batten spacing");
  if (fa && !fa.size) missing.push("the fascia's size");
  if (fa && tail !== "plumb") fail(tag, "fascia needs plumb tails");
  const material = w.material ?? "pine";
  if (!w.material) assumed.push("the timber is shown as pine");
  const xs = points.map(q => q[0]), ys = points.map(q => q[1]);
  const size = (s: [number, number] | undefined) => s ? { D: s[0], t: s[1] } : undefined;
  return {
    missing: [...new Set(missing)],
    r: {
      input: w, kind, skeleton,
      L: points.length ? Math.max(...xs) - Math.min(...xs) : 0,
      B: points.length ? Math.max(...ys) - Math.min(...ys) : 0,
      origin, dir: roofDir, on: null,
      front: { z: w.plate_height ?? 0, w: w.plate_width ?? 0 },
      back: { z: w.plate_height ?? 0, w: w.plate_width ?? 0 },
      ends: [], pitch: pitch ?? 0, pitchFrom: "given",
      rafters: { D: D?.[0] ?? 0, t: D?.[1] ?? 0, S: S ?? 0, setOut, rule },
      ridge: size(ridge), hip: size(hip), valley: size(valley),
      eave: eave ?? 0, eaves, high: 0, tail, seat, verge: { o: 0 }, beams: {}, material, from, assumed,
      ...(bt?.size && bt.spacing !== undefined ? { battens: { w: bt.size[0], t: bt.size[1], S: bt.spacing, first: bt.first ?? 0 } } : {}),
      ...(fa && fa.size ? { fascia: size(fa.size) } : {}),
    },
  };
}

type EndFace = { n: P2; d: number; against: string; end: "low" | "high" };
type Beam = {
  id: string; kind: MemberKind; name: string;
  a: Vec3; b: Vec3; setout?: [Vec3, Vec3];
  depth: number; thick: number; top0: number; low: number; high: number;
  bird: boolean; drop: number; faces: EndFace[];
  roofCuts?: { n: Vec3; d: number; plane: string; end: "low" | "high" }[];
  plane?: string; centre?: number; line?: RoofLine; tail: "plumb" | "square"; step?: number;
  /** A common rafter at the end of a ridge, placed by the roof's shape: hips are cut to its side as to a crown's. */
  ridgeEnd?: boolean;
  /** The level overhang its tail runs out to, when its low end is at an eave. */
  eave?: number;
};
type Finished = { beam: Beam; part: ModelPart; member: RoofMember; frame: Xf; plateBearing: boolean };
const xy = (v: Vec3): P2 => [v[0], v[1]];
const distance = (a: Vec3, b: Vec3) => Math.hypot(...a.map((v, i) => v - b[i]));
const direction = (b: Beam): P2 => { const l = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]); return [(b.b[0] - b.a[0]) / l, (b.b[1] - b.a[1]) / l]; };
const atNode = (p: Vec3, line: RoofLine) => distance(p, line.a) < 1e-4 || distance(p, line.b) < 1e-4;
const onLine = (p: P2, a: P2, b: P2, tol = 1e-4) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy), t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (l * l);
  return t >= -tol / l && t <= 1 + tol / l && Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / l < tol;
};
const onRoofLine = (p: Vec3, line: RoofLine) => onLine(xy(p), xy(line.a), xy(line.b)) && Math.abs(p[2] - (line.a[2] + (line.b[2] - line.a[2]) * distance(p, line.a) / line.length)) < 1e-4;
/** The outside face of a host, on the side from which the new member approaches. */
function butt(host: Beam, point: Vec3, toward: P2, end: EndFace["end"]): EndFace {
  const dir = direction(host), across: P2 = [-dir[1], dir[0]];
  let n: P2, d: number;
  if (Math.abs(dot2(across, toward)) > 1e-4) {
    const sign = Math.sign(dot2(across, toward));
    n = [-sign * across[0], -sign * across[1]];
    d = dot2(n, xy(host.a)) - host.thick / 2;
  } else {
    const sign = Math.sign(dot2(dir, toward));
    n = [-sign * dir[0], -sign * dir[1]];
    // Ridge caps extend half a rafter thickness past their skeleton nodes.
    const v = dot2(dir, [point[0] - host.a[0], point[1] - host.a[1]]);
    const low = v < distance(host.a, host.b) / 2;
    // Outside a low cap is always behind the host; outside a high cap is beyond it.
    // An offset guest can overlap the cap from either end of its own short interval.
    n = low ? dir : [-dir[0], -dir[1]];
    let cap = low ? host.low : host.high;
    let finishedFace: EndFace | undefined;
    // Stock allowances are not finished caps. Include every existing vertical trim,
    // retaining its actual plane when an earlier joint made an oblique end.
    for (const face of host.faces) {
      const along = dot2(face.n, dir);
      if (low ? along >= -E : along <= E) continue;
      const at = (face.d - dot2(face.n, xy(host.a))) / along;
      if (low ? at > cap : at < cap) { cap = at; finishedFace = face; }
    }
    if (finishedFace) return { n: [-finishedFace.n[0], -finishedFace.n[1]], d: -finishedFace.d, against: host.id, end };
    d = dot2(n, [host.a[0] + dir[0] * cap, host.a[1] + dir[1] * cap]);
  }
  return { n, d, against: host.id, end };
}

/** A box representing the removed side of n dot x = w, in the part's own frame. */
function halfSpace(n: Vec3, w: number, centre: Vec3): Solid {
  const l = Math.hypot(...n), N = n.map(v => v / l) as Vec3, W = w / l;
  const rot: Vec3 = [0, -Math.atan2(N[2], Math.hypot(N[0], N[1])) / RAD, Math.atan2(N[1], N[0]) / RAD], R = rotation(rot);
  const Y: Vec3 = [R[1], R[4], R[7]], Z: Vec3 = [R[2], R[5], R[8]];
  const q = centre.map((v, i) => v + N[i] * (W - dot(N, centre))) as Vec3;
  const M = 22000;
  return { type: "box", size: [44000, 44000, 44000], at: q.map((v, i) => v - M * (Y[i] + Z[i])) as Vec3, rot };
}

function finish(r: Resolved, beam: Beam): Finished {
  const dir = direction(beam), plan = Math.hypot(beam.b[0] - beam.a[0], beam.b[1] - beam.a[1]), pitch = Math.atan2(beam.b[2] - beam.a[2], plan) / RAD;
  const c = Math.cos(pitch * RAD), t = Math.tan(pitch * RAD), cross: P2 = [-dir[1], dir[0]];
  const cuts: Cut[] = [{ kind: "tail", u: beam.low, shape: beam.tail }, ...(beam.bird ? [{ kind: "birdsmouth" as const, u: 0, plate: 0 }] : []), { kind: "ridge", u: beam.high }];
  const profile = rafterProfile(pitch, beam.depth, beam.top0, cuts);
  if (typeof profile === "string") fail(r.input.tag, `${beam.id}: ${profile}`);
  const pr = profile as Profile, [u, z] = pr.origin;
  const at: Vec3 = [beam.a[0] + dir[0] * u - cross[0] * beam.thick / 2, beam.a[1] + dir[1] * u - cross[1] * beam.thick / 2, beam.a[2] + z];
  const rot: Vec3 = [0, -pitch, Math.atan2(dir[1], dir[0]) / RAD], frame = xf(rot, at), inv = invert(frame);
  const localFaces = beam.faces.map(f => {
    const n = applyDir(inv, [...f.n, 0]), w = f.d - dot([...f.n, 0], at);
    return { ...f, normal: n, w };
  });
  const roofFaces = (beam.roofCuts ?? []).map(f => {
    const len = Math.hypot(...f.n), normal = applyDir(inv, f.n).map(v => v / len) as Vec3;
    return { ...f, normal, w: (f.d - dot(f.n, at)) / len };
  });
  const part: ModelPart = { id: beam.id, name: beam.name, material: r.material, grain: "x", stock: { type: "prism", points: pr.pts, plane: "xz", depth: beam.thick }, at, rot, apart: [0, 0, 300], cuts: [...roofFaces, ...localFaces].map(f => halfSpace(f.normal, f.w, [pr.length / 2, beam.thick / 2, beam.depth / 2])) };
  let built = buildPart(part);
  if (beam.bird && beam.kind !== "ridge") {
    // At a re-entrant corner a plate starts before the diagonal centre-line heel on one side
    // of the member. Extend the seat only over the real plate footprint, not a rectangular
    // notch across its whole width. The plate's underside is irrelevant to the seat at its top.
    const sk = r.skeleton!, sign = Math.sign(area(sk.outline));
    for (const [i, edge] of sk.edges.entries()) {
      if (edge.kind !== "eave") continue;
      const a = sk.outline[i], b = sk.outline[(i + 1) % sk.outline.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const along: P2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
      const offset = sign < 0 ? r.front.w : 0;
      const origin: Vec3 = [a[0] + along[1] * offset, a[1] - along[0] * offset, r.front.z - 22000];
      // (a plate whose footprint is nowhere near the member can't take anything off it: no trial needed)
      const foot = [0, length].flatMap(s => [0, r.front.w].map(w0 => [origin[0] + along[0] * s - along[1] * w0, origin[1] + along[1] * s + along[0] * w0]));
      if ([0, 1].some(i => Math.min(...foot.map(q => q[i])) > built.bbox.max[i] + 1 || Math.max(...foot.map(q => q[i])) < built.bbox.min[i] - 1) || built.bbox.min[2] > r.front.z + 1) continue;
      const placement = compose(inv, xf([0, 0, Math.atan2(along[1], along[0]) / RAD], origin)), R = placement.r;
      const cut: Solid = { type: "box", size: [length, r.front.w, 22000], at: placement.t, rot: [Math.atan2(R[7], R[8]) / RAD, Math.atan2(-R[6], Math.hypot(R[0], R[3])) / RAD, Math.atan2(R[3], R[0]) / RAD] };
      const trial = buildPart({ ...part, cuts: [...part.cuts!, cut] });
      if (built.volume - trial.volume > 0.1) { part.cuts!.push(cut); built = trial; }
    }
  }
  // Redundant half-spaces arise at multi-way nodes; keep only cuts which changed the solid.
  if (built.cutEffects.some(e => e.problem === "removes nothing")) {
    const redundant = new Set(built.cutEffects.filter(e => e.problem === "removes nothing").map(e => e.cut - 1));
    part.cuts = part.cuts!.filter((_, i) => !redundant.has(i));
    built = buildPart(part);
  }
  if (!built.polys.length) {
    const e = new RoofError(`${r.input.tag}: ${beam.id} has no length after its cuts.`);
    consumedBeams.add(e); throw e;
  }
  if (built.volume < 1 || built.size[0] < 1) fail(r.input.tag, `${beam.id} has no length after its cuts`);
  const verts = built.polys.flatMap(p => p.v), own = verts.map(q => apply(inv, q));
  const minX = Math.min(...own.map(q => q[0])), maxX = Math.max(...own.map(q => q[0]));
  const top = own.filter(q => Math.abs(q[2] - beam.depth) < 0.01), start = Math.min(...top.map(q => q[0])), end = Math.max(...top.map(q => q[0]));
  const toCut: Record<string, number> = { "low end long point on top": 0, "high end long point on top": end - start };
  for (const f of localFaces) {
    const xs = top.filter(q => Math.abs(dot(f.normal, q) - f.w) < 0.02).map(q => q[0] - start);
    if (xs.length) { toCut[`${f.end} ${f.against} short point`] = Math.min(...xs); toCut[`${f.end} ${f.against} long point`] = Math.max(...xs); }
  }
  const templateBird = pr.birds[0];
  const seatFaces = beam.bird ? built.polys.filter(poly => poly.p.n[2] < -0.999999 && poly.v.every(q => Math.abs(q[2] - beam.a[2]) < 0.001)) : [];
  // A horizontal cut in free space is not plate bearing. Intersect every seat
  // with each finite eave plate, including the plate's ends and inside edge.
  const sk = r.skeleton!, winding = Math.sign(area(sk.outline));
  const bearingFaces = seatFaces.flatMap(face => sk.edges.flatMap((edge, i) => {
    if (edge.kind !== "eave") return [];
    const a = sk.outline[i], b = sk.outline[(i + 1) % sk.outline.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const along: P2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length], inward: P2 = [-winding * along[1], winding * along[0]];
    let polygon = face.v.map(xy);
    for (const [n, d] of [[along, dot2(along, b)], [[-along[0], -along[1]], -dot2(along, a)], [inward, dot2(inward, a) + r.front.w], [[-inward[0], -inward[1]], -dot2(inward, a)]] as [P2, number][]) polygon = clip(polygon, n, d);
    return Math.abs(area(polygon)) > E ? [polygon.map(q => [...q, beam.a[2]] as Vec3)] : [];
  }));
  const bird = seatFaces.length ? templateBird : undefined;
  let remainingSeat = 0, bearing = 0, heelRemoved = false, notchSquare = bird?.square ?? 0;
  if (bird) {
    const stations: number[] = [];
    let minSeatU = Infinity;
    for (const face of seatFaces) for (let i = 0; i < face.v.length; i++) {
      const a = face.v[i], b = face.v[(i + 1) % face.v.length];
      const A: P2 = [a[0] - beam.a[0], a[1] - beam.a[1]], B: P2 = [b[0] - beam.a[0], b[1] - beam.a[1]];
      const acrossA = dot2(A, cross), acrossB = dot2(B, cross), uA = dot2(A, dir), uB = dot2(B, dir);
      minSeatU = Math.min(minSeatU, uA);
      if (Math.abs(acrossA) < E) stations.push(uA);
      if (acrossA * acrossB < 0) stations.push(uA + (uB - uA) * acrossA / (acrossA - acrossB));
    }
    if (stations.length) {
      const lo = Math.min(...stations), hi = Math.max(...stations);
      remainingSeat = hi - lo;
    }
    const intervals = bearingFaces.flatMap(face => {
      const stations: number[] = [];
      for (let i = 0; i < face.length; i++) {
        const a = face[i], b = face[(i + 1) % face.length];
        const A: P2 = [a[0] - beam.a[0], a[1] - beam.a[1]], B: P2 = [b[0] - beam.a[0], b[1] - beam.a[1]];
        const acrossA = dot2(A, cross), acrossB = dot2(B, cross), uA = dot2(A, dir), uB = dot2(B, dir);
        if (Math.abs(acrossA) < E) stations.push(uA);
        if (acrossA * acrossB < 0) stations.push(uA + (uB - uA) * acrossA / (acrossA - acrossB));
      }
      return stations.length ? [[Math.min(...stations), Math.max(...stations)]] : [];
    }).sort((a, b) => a[0] - b[0]);
    let last = -Infinity;
    for (const [lo, hi] of intervals) { bearing += Math.max(0, hi - Math.max(lo, last)); last = Math.max(last, hi); }
    heelRemoved = minSeatU > 0.001;
    notchSquare = Math.max(0, (beam.depth / c - beam.top0 - minSeatU * t) * c);
  }
  if (bird) { toCut["birdsmouth heel line"] = pr.own(0, beam.top0)[0] - start; toCut["birdsmouth seat end line"] = pr.own(bird.seat, beam.top0 + bird.seat * t)[0] - start; }
  const edgeCuts = localFaces.filter(f => Math.abs(f.normal[1]) > 1e-6).map(f => {
    const off = Math.atan2(Math.abs(f.normal[1]), Math.abs(f.normal[0])) / RAD;
    return { end: f.end, against: f.against, off_square_deg: off, to_side_deg: 90 - off };
  });
  // (a hip or valley cut into the corner of a ridge's end, against its crown or the rafters at that end, which stand
  // in for the ridge's side there: those cuts are its reduction at the ridge too)
  const ridgeFaces = localFaces.filter(f => f.against.startsWith("ridge") || (beam.line && beam.kind !== "ridge" && f.end === "high" && /^P\d+-/.test(f.against)));
  const setout = beam.setout ?? [beam.a, beam.b];
  const reductions = Object.fromEntries(ridgeFaces.map(f => {
    const point = setout[f.end === "high" ? 1 : 0];
    const n = f.n, centreU = dot2(n, xy(point)), delta = Math.abs(centreU - f.d) / Math.abs(dot2(n, dir));
    return [`${f.end} ${f.against}`, delta / c];
  }));
  const ridgeReduction = (["low", "high"] as const).reduce((sum, end) => sum + Math.max(0, ...Object.entries(reductions).filter(([key]) => key.startsWith(end)).map(([, value]) => value)), 0);
  const roofPlaneCuts = roofFaces.flatMap(f => built.polys.filter(poly => {
    const n = applyDir(inv, poly.p.n);
    return dot(n, f.normal) > 1 - E && poly.v.every(q => Math.abs(dot(f.normal, apply(inv, q)) - f.w) < 0.001);
  }).map(poly => ({ end: f.end, plane: f.plane, normal: f.normal, offset_mm: f.w - f.normal[0] * start, face_mm: poly.v.map(q => { const own = apply(inv, q); return [own[0] - start, own[1], own[2]] as Vec3; }) })));
  const lowMemberCut = beam.faces.some(f => f.end === "low" && !f.against.startsWith("tail-"));
  const tailNormal: Vec3 = beam.tail === "plumb" ? [-dir[0], -dir[1], 0] : [-dir[0] * c, -dir[1] * c, -Math.sin(pitch * RAD)];
  const tailPoint: Vec3 = [beam.a[0] + dir[0] * beam.low, beam.a[1] + dir[1] * beam.low, beam.a[2] + beam.top0 + beam.low * t];
  const keepsTail = beam.bird && built.polys.some(poly => dot(poly.p.n, tailNormal) > 1 - E && poly.v.every(q => Math.abs(dot(tailNormal, q) - dot(tailNormal, tailPoint)) < 0.001));
  const cutting: MemberCutting = { id: beam.id, kind: beam.kind, length_mm: maxX - minX, top_edge_mm: end - start, setout_length_mm: distance(setout[0], setout[1]),
    measured: "Overall is the finished long point to long point along the member axis; cut stations run along the top edge from its low long point, including each cheek's short and long point." + (bird ? " Birdsmouth seat_faces_mm gives every finished seat polygon, and bearing_faces_mm its intersections with finite eave plates, as [along axis from the low top long point, across from the stock's near face, depth above the stock's underside plane]. Bearing_mm is the union of plate contact intervals on the member centre line; partial-width contacts can have zero centre-line bearing." : "") + (roofPlaneCuts.length ? " Roof_plane_cuts gives the unit normal, plane offset and finished face vertices in member axes: [along from the low top long point, across from the stock's near face, depth above the stock's underside plane]; normal dot point = offset_mm." : ""),
    to_each_cut_mm: toCut, pitch_deg: pitch, plumb_to_edge_deg: 90 - pitch, plumb_off_square_deg: pitch, seat_to_edge_deg: pitch, edge_cuts: edgeCuts,
    ...(bird ? { birdsmouth: { heel_mm: toCut["birdsmouth heel line"], seat_end_mm: toCut["birdsmouth seat end line"], seat_mm: bird.seat, remaining_seat_mm: remainingSeat, heel_removed: heelRemoved, plumb_mm: heelRemoved ? 0 : bird.plumb, square_mm: notchSquare, bearing_mm: bearing, seat_faces_mm: seatFaces.map(f => f.v.map(q => { const own = apply(inv, q); return [own[0] - start, own[1], own[2]] as Vec3; })), bearing_faces_mm: bearingFaces.map(f => f.map(q => { const own = apply(inv, q); return [own[0] - start, own[1], own[2]] as Vec3; })), ...(!heelRemoved ? { height_above_plate_mm: heightAbovePlate(bird) } : {}) } } : {}),
    tail: lowMemberCut ? keepsTail ? `${beam.tail} tail with a member cheek cut` : "no tail: cut against a member" : beam.tail, drop_mm: beam.drop, convention: beam.kind === "hip" ? "dropped hip, square top; drop measured vertically" : beam.kind === "valley" ? "square top at the valley centre; no drop" : "top in its roof plane", ridge_reduction_mm: ridgeReduction, ridge_reductions_mm: reductions,
    ...(beam.step !== undefined ? { neighbour_difference_mm: beam.step } : {}), ...(roofPlaneCuts.length ? { roof_plane_cuts: roofPlaneCuts } : {}), meets: [...new Set(beam.faces.map(f => f.against))], setout_ends: setout as [Vec3, Vec3],
    ...(beam.eave !== undefined ? { eave_mm: beam.eave } : {}) };
  const member: RoofMember = { id: beam.id, name: beam.name, kind: beam.kind, plane: beam.plane, centre: beam.centre, plan: hull(verts.map(q => [q[0], q[1]])), sec: hull(verts.map(q => [q[1], q[2]])), x: [Math.min(...verts.map(q => q[0])), Math.max(...verts.map(q => q[0]))], size: [beam.depth, beam.thick], length: cutting.length_mm, profile: pr, cutting, runs: "a" };
  return { beam, part, member, frame, plateBearing: bearingFaces.length > 0 };
}

export function buildHipRoof(r: Resolved): RoofMade {
  const sk = r.skeleton!, tag = r.input.tag, { D, t, S } = r.rafters, p = r.pitch, T = Math.tan(p * RAD), c = Math.cos(p * RAD);
  if (r.battens || r.fascia) fail(tag, "battens and fascia on hip roofs aren't built yet");
  if (S < t + 20) fail(tag, "the rafters would nearly touch at those centres");
  const top0 = D / c - r.seat * T;
  if (top0 < D / c / 3) fail(tag, "the birdsmouth leaves too little rafter over the plate");
  // Each edge's own overhang. Two that differ meet at an outside corner (the hip's tail stops on the narrower eave's
  // line and the wider eave runs on to that line); at an inside corner only when one of them is none.
  const each = edgeOverhangs(sk.edges, r.eaves ?? r.eave), eaveOnes = each.filter((_, i) => sk.edges[i].kind !== "gable");
  const oneEave = eaveOnes.every(o => Math.abs(o - eaveOnes[0]) < E);
  sk.edges.forEach((edge, i) => {
    const before = (i + sk.edges.length - 1) % sk.edges.length, a = each[before], b = each[i];
    if (edge.kind === "gable" || sk.edges[before].kind === "gable" || outsideCorner(sk.outline, i) || Math.abs(a - b) < E || a < E || b < E) return;
    fail(tag, `edges ${before + 1} and ${i + 1} meet at an inside corner with overhangs of ${r1(a)} and ${r1(b)}, so one eave would run over the other; give the two the same overhang, or 0 on one of them`);
  });
  const boundary = eaveOutline(sk.outline, sk.edges, each);
  const bad = outlineError(boundary, sk.edges);
  if (bad || boundary.some((a, i) => {
    const b = boundary[(i + 1) % boundary.length], oldA = sk.outline[i], oldB = sk.outline[(i + 1) % boundary.length];
    return dot2([b[0] - a[0], b[1] - a[1]], [oldB[0] - oldA[0], oldB[1] - oldA[1]]) <= 0;
  })) fail(tag, "the eave overhang closes or reverses a recess or makes the outline cross itself; reduce eave_overhang");
  const faces = roofSkeleton(sk.outline, sk.edges, p, r.front.z, oneEave ? eaveOnes[0] ?? 0 : each);
  // A plane's eave edges (collinear eaves share a plane): where each runs along it, and its overhang.
  const planeEdges = new Map<string, { edge: number; lo: number; hi: number; o: number }[]>();
  sk.edges.forEach((edge, i) => {
    if (edge.kind !== "eave") return;
    const a = sk.outline[i], b = sk.outline[(i + 1) % sk.outline.length];
    const pl = sk.planes.find(pl => Math.abs(uOf(pl, a)) < E && Math.abs(uOf(pl, b)) < E && dot2([b[0] - a[0], b[1] - a[1]], pl.dir) > 0);
    if (!pl) return;
    const va = dot2([a[0] - pl.a[0], a[1] - pl.a[1]], pl.dir), vb = dot2([b[0] - pl.a[0], b[1] - pl.a[1]], pl.dir);
    planeEdges.set(pl.id, [...(planeEdges.get(pl.id) ?? []), { edge: i, lo: Math.min(va, vb), hi: Math.max(va, vb), o: each[i] }]);
  });
  // (eaves in one line, either side of a wing, are one roof plane: one overhang)
  for (const list of planeEdges.values()) {
    const other = list.find(e => Math.abs(e.o - list[0].o) > E);
    if (other) fail(tag, `edges ${list[0].edge + 1} and ${other.edge + 1} are in one line under one roof plane, so they take one overhang; give them the same`);
  }
  /** The overhang of a plane's eave at a place along it (the nearest of its edges, past their ends). */
  const eaveAt = (pl: Plane, v: number) => {
    const list = planeEdges.get(pl.id) ?? [];
    const away = (e: { lo: number; hi: number }) => Math.max(e.lo - v, v - e.hi, 0);
    return list.reduce((best, e) => (away(e) < away(best) - E ? e : best), list[0])?.o ?? 0;
  };
  // Beside a wall with no eave at an inside corner, the other wall's eave ends against that wall's outside face: a
  // rafter with a tail may not stand across that face.
  const wallFaces: { plane: string; v: number }[] = [];
  sk.edges.forEach((edge, i) => {
    const before = (i + sk.edges.length - 1) % sk.edges.length;
    if (edge.kind !== "eave" || sk.edges[before].kind !== "eave" || outsideCorner(sk.outline, i) || (each[i] < E) === (each[before] < E)) return;
    const eaved = each[i] < E ? before : i, corner = sk.outline[i];
    const pl = sk.planes.find(pl => (planeEdges.get(pl.id) ?? []).some(e => e.edge === eaved));
    if (pl) wallFaces.push({ plane: pl.id, v: dot2([corner[0] - pl.a[0], corner[1] - pl.a[1]], pl.dir) });
  });
  // A stationary boundary can carry the two continuing side slopes. A third
  // face or a diagonal arriving there needs end framing which this maker cannot describe.
  sk.edges.forEach((edge, i) => {
    if (edge.kind !== "gable") return;
    const a = sk.outline[i], b = sk.outline[(i + 1) % sk.outline.length];
    const truncates = sk.faces.some(f => {
      const pl = sk.planes.find(pl => pl.id === f.plane)!;
      if (Math.abs(dot2(pl.dir, [b[0] - a[0], b[1] - a[1]])) < E) return false;
      return f.points.some((q, j) => onLine(q, a, b) && onLine(f.points[(j + 1) % f.points.length], a, b) && Math.hypot(q[0] - f.points[(j + 1) % f.points.length][0], q[1] - f.points[(j + 1) % f.points.length][1]) > E);
    });
    const diagonal = sk.lines.some(l => l.kind !== "ridge" && [l.a, l.b].some(q => q[2] > r.front.z + E && onLine(xy(q), a, b)));
    if (truncates || diagonal) fail(tag, `gable edge ${i + 1} truncates a roof face or diagonal; its end framing isn't built yet`);
  });
  const finished: Finished[] = [], hosts: Beam[] = [], leftOut: string[] = [], results: OverrideResult[] = [], centres: Record<string, number> = {};
  /** A rafter the roof's shape places, which the others on its plane are set out from: a crown end rafter, a rafter at
   *  the end of a ridge, a gable's end rafter (its centres run from the gable's own line, datum). */
  type Anchor = { pl: Plane; v: number; datum: number; id: string; what: string; virtual?: boolean };
  const anchors: Anchor[] = [];
  // (a half-millimetre place has the same name after a rigid turn of the outline)
  const stationName = (v: number) => { const half = Math.round(v * 2) / 2; return Math.round(Math.abs(v - half) <= 32 * Number.EPSILON * Math.max(1, Math.abs(v)) ? half : v); };
  const solids = new WeakMap<ModelPart, ReturnType<typeof buildPart>>();
  // (two solids whose boxes are more than a touch apart can't overlap or touch: no need to test their faces)
  const apart = (a: ReturnType<typeof buildPart>, b: ReturnType<typeof buildPart>) => a.bbox.min.some((v, i) => v > b.bbox.max[i] + 0.05 || a.bbox.max[i] < b.bbox.min[i] - 0.05);
  const solidOf = (part: ModelPart) => { let solid = solids.get(part); if (!solid) { solid = buildPart(part); solids.set(part, solid); } return solid; };
  const add = (b: Beam) => { const f = fitRoofFaces(b, finished); finished.push(f); hosts.push(b); };
  function finiteButt(beam: Beam, host: Finished, preferred: EndFace): EndFace {
    const dir = direction(beam), sign = preferred.end === "high" ? 1 : -1;
    const hostSolid = solidOf(host.part);
    // A side plane may miss the finite cap entirely. Use a finished host face
    // only when the resulting guest really touches that face at the intended end.
    const alternatives = hostSolid.polys.filter(p => Math.abs(p.p.n[2]) < E).map(p => ({
      n: [-p.p.n[0], -p.p.n[1]] as P2, d: -p.p.w, against: host.beam.id, end: preferred.end,
    }));
    for (const face of [preferred, ...alternatives]) {
      if (dot2(face.n, dir) * sign <= E) continue;
      try {
        const trial = finish(r, { ...beam, faces: [...beam.faces, face] }), solid = solidOf(trial.part);
        if (volumeOf(intersect(solid.polys, hostSolid.polys)) > 0.1) continue;
        if (contactOf(solid.polys, hostSolid.polys)?.faces.some(f => dot2(xy(f.n), dir) * sign > E)) return face;
      } catch (e) { if (!(e instanceof RoofError) || !consumedBeams.has(e)) throw e; }
    }
    // Preserve the consumed-insert handling; the final contact check rejects a
    // surviving member whose end cannot be described by a finite butt face.
    return preferred;
  }
  function trimGables(beam: Beam) {
    if (!sk.edges.some(edge => edge.kind === "gable")) return;
    const plan = finish(r, beam).member.plan, winding = Math.sign(area(sk.outline)), dir = direction(beam);
    sk.edges.forEach((edge, i) => {
      if (edge.kind !== "gable") return;
      const a = sk.outline[i], b = sk.outline[(i + 1) % sk.outline.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const along: P2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
      const n: P2 = [winding * along[1], -winding * along[0]], d = dot2(n, a);
      const strip = clip(clip(plan, along, dot2(along, b)), [-along[0], -along[1]], -dot2(along, a));
      if (!strip.some(q => dot2(n, q) > d + E) || !strip.some(q => dot2(n, q) <= d + E)) return;
      if (!beam.faces.some(f => f.against === `gable-${i + 1}`)) beam.faces.push({ n, d, against: `gable-${i + 1}`, end: dot2(n, dir) > 0 ? "high" : "low" });
    });
  }
  function fitRoofFaces(beam: Beam, candidates: Finished[]): Finished {
    let result = fitAgainstHosts(beam, candidates);
    let changed = false;
    const owners: string[] = beam.line?.planes ?? (beam.plane ? [beam.plane] : []);
    const adjacent = new Set(faces.lines.filter(l => l.kind !== "valley" && l.planes.some(id => owners.includes(id))).flatMap(l => l.planes).filter(id => !owners.includes(id)));
    const dir = direction(beam), slope = (beam.b[2] - beam.a[2]) / Math.hypot(beam.b[0] - beam.a[0], beam.b[1] - beam.a[1]);
    // An explicitly extended cap can reach faces beyond its original node.
    // Test the finite footprint against every face it reaches, too.
    for (const other of sk.planes.filter(p => beam.kind === "ridge" ? !owners.includes(p.id) : adjacent.has(p.id))) {
      if (beam.roofCuts?.some(f => f.plane === other.id)) continue;
      const excess: P2[] = [];
      for (const f of faces.faces.filter(f => f.plane === other.id && Math.abs(area(f.points)) > E)) {
        let overlap = result.member.plan;
        const sign = Math.sign(area(f.points));
        for (let i = 0; i < f.points.length && overlap.length; i++) {
          const a = f.points[i], b = f.points[(i + 1) % f.points.length];
          const n: P2 = [sign * (b[1] - a[1]), -sign * (b[0] - a[0])];
          overlap = clip(overlap, n, dot2(n, a));
        }
        if (Math.abs(area(overlap)) > E) excess.push(...overlap.filter(q => beam.a[2] + beam.top0 + dot2([q[0] - beam.a[0], q[1] - beam.a[1]], dir) * slope > other.z0 + top0 + uOf(other, q) * T + E));
      }
      if (excess.length) {
        const station = excess.reduce((sum, q) => sum + dot2([q[0] - beam.a[0], q[1] - beam.a[1]], dir), 0) / excess.length;
        const end = station < Math.hypot(beam.b[0] - beam.a[0], beam.b[1] - beam.a[1]) / 2 ? "low" : "high";
        (beam.roofCuts ??= []).push({ n: [-T * other.up[0], -T * other.up[1], 1], d: other.z0 + top0 - T * dot2(other.up, other.a), plane: other.id, end });
        changed = true;
      }
    }
    if (changed) result = fitAgainstHosts(beam, candidates);
    return result;
  }
  function fitAgainstHosts(beam: Beam, candidates: Finished[]): Finished {
    trimGables(beam);
    let result = finish(r, beam), solid = buildPart(result.part);
    for (const host of candidates) {
      const hostSolid = solidOf(host.part);
      if (solid.bbox.min.some((v, i) => v >= hostSolid.bbox.max[i] || solid.bbox.max[i] <= hostSolid.bbox.min[i])) continue;
      const overlap = intersect(solid.polys, hostSolid.polys);
      if (volumeOf(overlap) <= 0.1) continue;
      const dir = direction(beam), station = (q: Vec3) => dot2([q[0] - beam.a[0], q[1] - beam.a[1]], dir);
      const ownStations = solid.polys.flatMap(p => p.v).map(station), jointStations = overlap.flatMap(p => p.v).map(station);
      // A long host's centre can be beside the opposite end of a short guest.
      // Classify the actual finite overlap in the guest's finished interval.
      const mid = (Math.min(...ownStations) + Math.max(...ownStations)) / 2;
      const jointU = jointStations.reduce((sum, u) => sum + u, 0) / jointStations.length;
      const ends = (beam.setout ?? [beam.a, beam.b]).map(station), lo = Math.min(...ends), hi = Math.max(...ends);
      // Stock extending past a node cannot move a low joint to the high end
      // (or the reverse). Within the set-out interval use the finite overlap.
      const end = jointU < lo - E ? "low" : jointU > hi + E ? "high" : jointU < mid ? "low" : "high";
      const point = beam.setout?.[end === "low" ? 0 : 1] ?? (end === "low" ? beam.a : beam.b);
      const face = butt(host.beam, point, end === "low" ? dir : [-dir[0], -dir[1]], end);
      if (Math.abs(dot2(face.n, dir)) < E) fail(tag, `${beam.id} overlaps ${host.beam.id} along its side; give a different rafter station`);
      face.end = dot2(face.n, dir) < 0 ? "low" : "high";
      beam.faces.push(finiteButt(beam, host, face));
      result = finish(r, beam); solid = buildPart(result.part);
    }
    return result;
  }
  const makeBeam = (line: RoofLine): Beam => {
    const sz = r[line.kind]!, len = Math.hypot(line.b[0] - line.a[0], line.b[1] - line.a[1]), pitchH = Math.atan2(line.b[2] - line.a[2], len) / RAD;
    const drop = line.kind === "hip" ? sz.t / 2 * planesMeet(p, p, 1).dropPer1 : 0;
    const bird = line.a[2] <= r.front.z + E && line.kind !== "ridge";
    if (line.kind !== "ridge" && sz.D / Math.cos(pitchH * RAD) - (top0 - drop) >= sz.D / Math.cos(pitchH * RAD) * 2 / 3) fail(tag, `${line.id}'s birdsmouth leaves too little depth`);
    // Construct the complete seat in stock, even when the finished peak trims it
    // part way along. The final end faces, rather than this allowance, define the length.
    const seatEnd = bird ? (sz.D / Math.cos(pitchH * RAD) - top0 + drop) / Math.tan(pitchH * RAD) : -Infinity;
    // (its stock runs out past the wider of the two eaves at its corner; its tail's cheeks are cut to each eave's own line)
    const out = bird ? Math.max(...cornerEaves(line)) : 0;
    return { id: line.id, name: line.kind === "ridge" ? "Ridge" : line.kind === "hip" ? "Hip" : "Valley", kind: line.kind, a: line.a, b: line.b, depth: sz.D, thick: sz.t, top0: line.kind === "ridge" ? top0 - sz.t / 2 * T : top0 - drop, low: line.kind === "ridge" ? -t / 2 : bird ? -out * Math.SQRT2 - sz.t : -sz.t * 2, high: Math.max(len + (line.kind === "ridge" ? t / 2 : sz.t * 2), seatEnd + 1), bird, drop, faces: [], line, tail: "plumb", ...(bird ? { eave: Math.min(...cornerEaves(line)) } : {}) };
  };
  /** The two eaves' overhangs at the plate corner a hip or a valley starts from. */
  const cornerEaves = (line: RoofLine) => line.planes.map(id => { const pl = sk.planes.find(p => p.id === id)!; return eaveAt(pl, dot2([line.a[0] - pl.a[0], line.a[1] - pl.a[1]], pl.dir)); });
  const valleysAt = (point: Vec3) => sk.lines.filter(l => l.kind === "valley" && atNode(point, l));
  const orderNumber = (a: number, b: number) => Math.abs(a - b) < 1e-4 ? 0 : a - b;
  const ridges = sk.lines.filter(l => l.kind === "ridge").sort((a, b) => orderNumber(b.a[2], a.a[2]) || orderNumber(b.length, a.length) || a.id.localeCompare(b.id));
  for (const [i, a] of ridges.entries()) for (const b of ridges.slice(i + 1)) {
    const da = [a.b[0] - a.a[0], a.b[1] - a.a[1]], db = [b.b[0] - b.a[0], b.b[1] - b.a[1]];
    const det = da[0] * db[1] - da[1] * db[0];
    if (Math.abs(det) < E) continue;
    const dx = b.a[0] - a.a[0], dy = b.a[1] - a.a[1];
    const u = (dx * db[1] - dy * db[0]) / det, v = (dx * da[1] - dy * da[0]) / det;
    if (u <= 0 || u >= 1 || v <= 0 || v >= 1) continue;
    const point = a.a.map((x, k) => x + u * (a.b[k] - x)) as Vec3;
    if (onRoofLine(point, b) && !atNode(point, a) && !atNode(point, b)) fail(tag, `interior ridge crossing ${a.id} / ${b.id} needs an explicit split ridge assembly; that assembly isn't built yet`);
  }
  const junctions: { through: RoofLine; incoming: RoofLine; point: Vec3 }[] = [];
  for (const through of ridges) for (const incoming of ridges.filter(l => l !== through)) for (const point of [incoming.a, incoming.b]) {
    if (!onRoofLine(point, through) || atNode(point, through)) continue;
    if (!r.input.ridge_junctions?.some(j => j.through === through.id && j.incoming === incoming.id)) fail(tag, `give ridge_junctions with through ${through.id} and incoming ${incoming.id} to confirm the T ridge assembly`);
    junctions.push({ through, incoming, point });
  }
  for (const j of r.input.ridge_junctions ?? []) if (!junctions.some(q => q.through.id === j.through && q.incoming.id === j.incoming)) fail(tag, `ridge junction ${j.through} / ${j.incoming} does not match a T with that through ridge; an interrupted through ridge isn't built yet`);
  // Build the explicitly continuous host first, even when its incoming ridge is longer.
  const pending = ridges.slice(), ordered: RoofLine[] = [];
  while (pending.length) {
    const index = pending.findIndex(l => !junctions.some(j => j.incoming === l && pending.includes(j.through)));
    if (index < 0) fail(tag, "the ridge junction choices form a cycle");
    ordered.push(pending.splice(index, 1)[0]);
  }
  for (const line of ordered) {
    const b = makeBeam(line), dir = direction(b);
    for (const [point, end] of [[line.a, "low"], [line.b, "high"]] as const) {
      if (r.input.compound_cap_extension_mm !== undefined && valleysAt(point).length >= 2) {
        if (end === "low") b.low = -r.input.compound_cap_extension_mm;
        else b.high = line.length + r.input.compound_cap_extension_mm;
      }
      const host = hosts.find(h => h.line && onRoofLine(point, h.line));
      if (host) b.faces.push(butt(host, point, end === "low" ? dir : [-dir[0], -dir[1]], end));
      // Stationary gable: trim the cap to the outline.
      sk.edges.forEach((edge, i) => {
        if (edge.kind !== "gable" || !onLine(xy(point), sk.outline[i], sk.outline[(i + 1) % sk.outline.length])) return;
        if (end === "low") b.low = 0; else b.high = line.length;
      });
      for (const pl of sk.planes) {
        if (line.planes.includes(pl.id) || dot2(pl.up, dir) * (end === "low" ? 1 : -1) < E) continue;
        const u = uOf(pl, xy(point)), v = dot2([point[0] - pl.a[0], point[1] - pl.a[1]], pl.dir);
        if (Math.abs(pl.z0 + u * T - point[2]) > E || !faceRuns(faces, pl, v).some(([lo, hi]) => u >= lo - E && u <= hi + E)) continue;
        (b.roofCuts ??= []).push({ n: [-T * pl.up[0], -T * pl.up[1], 1], d: pl.z0 + top0 - T * dot2(pl.up, pl.a), plane: pl.id, end });
      }
    }
    add(b);
  }
  // Crown ends sit square to an end eave on each ridge node. They also give the hips a real side to butt.
  const crowns = new Map<string, { plane: Plane; v: number; hi: number; ridge: Beam }>();
  for (const ridge of hosts.slice()) for (const node of [ridge.a, ridge.b]) for (const pl of sk.planes) {
    if (Math.abs(dot2(pl.up, direction(ridge))) < 1 - E) continue;
    const v = dot2([node[0] - pl.a[0], node[1] - pl.a[1]], pl.dir), hi = uOf(pl, xy(node));
    if (hi < 1 || !faceRuns(faces, pl, v).some(([lo, h]) => lo < E && Math.abs(h - hi) < 1e-4)) continue;
    // A half-millimetre tie has the same id after a rigid transform. Correct
    // machine round-off at the tie before applying the existing rounding rule.
    const half = Math.round(v * 2) / 2;
    const idStation = Math.abs(v - half) <= 32 * Number.EPSILON * Math.max(1, Math.abs(v)) ? half : v;
    const key = `${pl.id}-crown-${Math.round(idStation)}`;
    if (crowns.has(key)) continue;
    crowns.set(key, { plane: pl, v, hi, ridge });
    const a: Vec3 = [pl.a[0] + pl.dir[0] * v, pl.a[1] + pl.dir[1] * v, pl.z0], away: P2 = [-pl.up[0], -pl.up[1]], o = eaveAt(pl, v);
    add({ id: key, kind: "crown_rafter", name: "Crown end rafter", a, b: node, depth: D, thick: t, top0, low: -o, high: hi + t * 2, bird: true, drop: 0, faces: [butt(ridge, node, away, "high")], plane: pl.id, centre: v, tail: o > 0 ? r.tail : "plumb", eave: o });
    const crownCuts = finished.at(-1)!.member.cutting!;
    crownCuts.setout_ends = [[a[0] - pl.up[0] * o, a[1] - pl.up[1] * o, a[2] - o * T], node];
    crownCuts.setout_length_mm = distance(...crownCuts.setout_ends);
    anchors.push({ pl, v, datum: v, id: key, what: "crown end rafter" });
  }
  // A common rafter each side at each end of a ridge, square to it, where the plane runs from its eave to that end:
  // with the crown they are what the rest is set out from, and a hip is cut into the corner between them. Where two
  // ridges meet at a corner, the crown of one is already the rafter at the end of the other.
  if (r.rafters.rule !== "corner") for (const ridge of hosts.filter(h => h.kind === "ridge")) for (const node of [ridge.a, ridge.b]) for (const id of ridge.line!.planes) {
    const pl = sk.planes.find(p => p.id === id)!;
    if (sk.edges.some((edge, i) => edge.kind === "gable" && onLine(xy(node), sk.outline[i], sk.outline[(i + 1) % sk.outline.length]))) continue;
    const v = dot2([node[0] - pl.a[0], node[1] - pl.a[1]], pl.dir), hi = uOf(pl, xy(node));
    if (hi < 1 || !faceRuns(faces, pl, v).some(([lo, h]) => lo < E && Math.abs(h - hi) < 1e-4)) continue;
    // (its whole width runs up from the eave: not where a valley starts at an inside corner beside it)
    if ([-t / 2, t / 2].some(d => !faceRuns(faces, pl, v + d).some(([lo]) => lo < E))) continue;
    const key = `${pl.id}-r${stationName(v)}`, near = anchors.find(q => q.pl.id === pl.id && Math.abs(q.v - v) < Math.max(2 * t, t + 20) - E);
    // (the same place as a crown already there: that crown is this rafter; a short ridge's two ends too close: one)
    if (near) { if (Math.abs(near.v - v) > 0.5) leftOut.push(`${key}: left out, ${r1(Math.abs(near.v - v) - t)} mm clear of ${near.what} ${near.id} (less than one rafter, ${r1(t)} mm)`); continue; }
    const a: Vec3 = [pl.a[0] + pl.dir[0] * v, pl.a[1] + pl.dir[1] * v, pl.z0], away: P2 = [-pl.up[0], -pl.up[1]], o = eaveAt(pl, v);
    try {
      add({ id: key, kind: "rafter", name: "Common rafter", a, b: node, setout: [[a[0] - pl.up[0] * o, a[1] - pl.up[1] * o, a[2] - o * T], node], depth: D, thick: t, top0, low: -o, high: hi + t * 2, bird: true, drop: 0, faces: [butt(ridge, node, away, "high")], plane: pl.id, centre: v, tail: o > 0 ? r.tail : "plumb", ridgeEnd: true, eave: o, step: 0 });
    } catch (e) {
      // (an end no rafter can be fitted to as it stands: said, and the plane is set out from what else it has)
      if (!(e instanceof RoofError)) throw e;
      leftOut.push(`${key}: left out, a rafter does not fit at that end of ${ridge.id}`);
      continue;
    }
    centres[key] = v;
    anchors.push({ pl, v, datum: v, id: key, what: "ridge-end rafter" });
  }
  // Valleys first at a broken hip node. At all other nodes the ridge or crown has already claimed the joint.
  const diagonal = sk.lines.filter(l => l.kind !== "ridge").sort((a, b) => (a.kind === "valley" ? 0 : 1) - (b.kind === "valley" ? 0 : 1) || orderNumber(b.b[2], a.b[2]) || a.id.localeCompare(b.id));
  for (const line of diagonal) {
    try {
      const b = makeBeam(line), dir = direction(b);
      // (the member as it stands, made again only after a cut is added)
      let trialSolid: ReturnType<typeof buildPart> | null = null;
      for (const [point, end] of [[line.a, "low"], [line.b, "high"]] as const) {
        const toward: P2 = end === "low" ? dir : [-dir[0], -dir[1]];
        // (where rafters at a ridge's end stand, a hip is cut into the corner between them: the crown and those
        // rafters first, then the ridge, whose side is the crown's side there)
        const here = hosts.filter(h => h.line && onRoofLine(point, h.line) || (h.kind === "crown_rafter" || h.ridgeEnd) && distance(h.b, point) < 1e-4);
        for (const host of line.kind === "hip" && end === "high" && here.some(h => h.ridgeEnd) ? [...here.filter(h => !h.line), ...here.filter(h => h.line)] : here) {
          // A crown is contained in its ridge's strip at the node; their common side is one face.
          const face = butt(host, point, toward, end);
          if (b.faces.some(f => Math.hypot(f.n[0] - face.n[0], f.n[1] - face.n[1]) < E && Math.abs(f.d - face.d) < E)) continue;
          const actualHost = finished.find(f => f.beam === host)!;
          trialSolid ??= buildPart(finish(r, b).part);
          const hostSolid = solidOf(actualHost.part);
          if (!apart(trialSolid, hostSolid) && volumeOf(intersect(trialSolid.polys, hostSolid.polys)) > 0.1) { b.faces.push(finiteButt(b, actualHost, face)); trialSolid = null; }
        }
      }
      if (!b.faces.some(f => f.end === "high")) b.faces.push({ n: dir, d: dot2(dir, xy(line.b)), against: "peak", end: "high" });
      if (b.bird) {
        // The corner tail is cut against both eave faces, making its two real cheek cuts. With two different
        // overhangs each face is on its own eave's line: the tail stops on the narrower eave's.
        const outs = cornerEaves(line);
        for (const [k, id] of line.planes.entries()) {
          const pl = sk.planes.find(p => p.id === id)!;
          b.faces.push({ n: [-pl.up[0], -pl.up[1]], d: -dot2(pl.up, pl.a) + outs[k], against: `tail-${id}`, end: "low" });
        }
      }
      add(b);
    } catch (e) {
      // A short broken diagonal can be wholly inside one already fitted ridge's
      // footprint. Its end cuts then leave no insert, rather than an invalid roof.
      const covered = finished.some(f => f.beam.kind === "ridge" && [line.a, line.b].every(q => {
        const plan = f.member.plan, signs = plan.map((a, i) => {
          const b = plan[(i + 1) % plan.length];
          return (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]);
        });
        return signs.every(v => v >= -E) || signs.every(v => v <= E);
      }));
      if (!(e instanceof RoofError) || !consumedBeams.has(e) || !covered) throw e;
      leftOut.push(`${line.id}: diagonal is inside a fitted ridge joint; no timber remains after its end cuts`);
    }
  }
  for (const f of finished.filter(f => f.beam.kind !== "ridge")) {
    const axis = f.beam.b.map((v, i) => v - f.beam.a[i]) as Vec3, length = Math.hypot(...axis);
    const contacts = finished.filter(h => h !== f && !apart(solidOf(f.part), solidOf(h.part))).flatMap(h => contactOf(solidOf(f.part).polys, solidOf(h.part).polys)?.faces ?? []);
    for (const end of ["low", "high"] as const) {
      if (end === "low" && f.plateBearing) continue;
      if (!contacts.some(face => dot(axis, face.n) / length * (end === "low" ? -1 : 1) > E)) fail(tag, `${f.beam.id} has no finite member contact at its ${end} end${end === "low" ? " and no finite plate bearing" : ""}; its end assembly isn't built yet`);
    }
  }
  const hostFinished = finished.slice();
  /** own: placed by one of his own changes, which the set-out's leaving-out rules do not touch. */
  type Place = { id: string; pl: Plane; v: number; fixed?: boolean; own?: boolean };
  const places: Place[] = [];
  const ridgeEnds = r.rafters.rule !== "corner", fromStart = r.rafters.setOut === "start";
  const setOutPlanes: { plane: string; from: string; at_mm: number[] }[] = [];
  // Centres closer than this leave less than one rafter's thickness clear between two rafters (never less than 20).
  // (set out from each plane's corner, as before: 20 clear)
  const tooNear = ridgeEnds ? Math.max(2 * t, t + 20) : t + 20;
  const vOn = (pl: Plane, q: P2) => dot2([q[0] - pl.a[0], q[1] - pl.a[1]], pl.dir);
  // The roof's start end, whichever way the outline is turned or wound: along the first edge, toward its first corner;
  // square to it, toward that edge (in from it).
  const firstLen = Math.hypot(sk.outline[1][0] - sk.outline[0][0], sk.outline[1][1] - sk.outline[0][1]);
  const firstDir: P2 = [(sk.outline[1][0] - sk.outline[0][0]) / firstLen, (sk.outline[1][1] - sk.outline[0][1]) / firstLen];
  const inward: P2 = [-Math.sign(area(sk.outline)) * firstDir[1], Math.sign(area(sk.outline)) * firstDir[0]];
  // A gable gets an end rafter flush with the stationary boundary on both slopes.
  const gableEnds = new Map<string, Place[]>();
  for (const pl of sk.planes) {
    const index = Number(pl.id.slice(1)) - 1, ends: Place[] = [];
    sk.edges.forEach((edge, i) => {
      const a = sk.outline[i], b = sk.outline[(i + 1) % sk.outline.length];
      if (edge.kind !== "eave" || Math.abs(uOf(pl, a)) > E || Math.abs(uOf(pl, b)) > E || dot2([b[0] - a[0], b[1] - a[1]], pl.dir) < 0) return;
      for (const [q, end, neighbour, offset] of [[a, "start", (i + sk.edges.length - 1) % sk.edges.length, t / 2], [b, "end", (i + 1) % sk.edges.length, -t / 2]] as const) {
        if (sk.edges[neighbour].kind !== "gable") continue;
        const v = vOn(pl, q) + offset, id = `${pl.id}${i === index ? "" : `-edge${i + 1}`}-${end}`;
        if (ends.some(p => Math.abs(p.v - v) < E)) continue;
        ends.push({ id, pl, v, fixed: true });
        anchors.push({ pl, v, datum: v - offset, id, what: "end rafter" });
      }
    });
    gableEnds.set(pl.id, ends);
  }
  // A side of a ridge with a rafter at one end of it (or a gable there) but none at the other (a valley in the way):
  // its commons are still set out between the two ends, from the one at the roof's start, so they line up with the
  // other side's; and a rafter goes at that end where the plane runs up to it.
  const onGable = (node: Vec3) => sk.edges.some((edge, i) => edge.kind === "gable" && onLine(xy(node), sk.outline[i], sk.outline[(i + 1) % sk.outline.length]));
  if (ridgeEnds) for (const ridge of hosts.filter(h => h.kind === "ridge")) for (const [node, other] of [[ridge.a, ridge.b], [ridge.b, ridge.a]]) {
    if (onGable(node)) continue;
    for (const id of ridge.line!.planes) {
      const pl = sk.planes.find(p => p.id === id)!, v = vOn(pl, xy(node)), real = (w: number) => anchors.some(q => q.pl.id === pl.id && !q.virtual && Math.abs(q.v - w) < tooNear - E);
      if (!faces.faces.some(f => f.plane === pl.id && f.points.some(q => Math.hypot(q[0] - node[0], q[1] - node[1]) < 1e-3)) || real(v)) continue;
      if (!onGable(other) && !real(vOn(pl, xy(other)))) continue;
      anchors.push({ pl, v, datum: v, id: `${ridge.id}'s end`, what: "ridge end with no rafter of its own", virtual: true });
    }
  }
  // Each separate stretch of a plane along its eave (collinear eaves share a plane), with the places the roof's shape
  // gives it. A stretch with none of them takes its set-out from the plane across a hip at one of its corners, so
  // the creepers still meet that hip in pairs: from that plane's place nearest the corner, or from the set-out it took
  // the same way. Where neither side of such a hip has one, both are set out from the corner the hip starts at. A
  // stretch with no such hip is set out from its eave's corner.
  type Part = { pl: Plane; a: number; b: number; here: Anchor[]; datum?: number; from?: string };
  const partsOf = new Map<string, Part[]>();
  for (const pl of sk.planes) {
    const ranges: [number, number][] = [];
    for (const [a, b] of faces.faces.filter(f => f.plane === pl.id).map(f => { const vs = f.points.map(q => vOn(pl, q)); return [Math.min(...vs), Math.max(...vs)] as [number, number]; }).sort((p, q) => p[0] - q[0])) {
      const last = ranges.at(-1);
      if (last && a <= last[1] + E) last[1] = Math.max(last[1], b); else ranges.push([a, b]);
    }
    partsOf.set(pl.id, ranges.map(([a, b]) => ({ pl, a, b, here: anchors.filter(q => q.pl.id === pl.id && q.v >= a - E && q.v <= b + E).sort((p, q) => p.v - q.v) })));
  }
  const partAt = (pl: Plane, v: number) => partsOf.get(pl.id)!.find(p => v >= p.a - 1e-4 && v <= p.b + 1e-4);
  const cornerHips = sk.lines.filter(l => l.kind === "hip" && l.a[2] <= r.front.z + E).sort((p, q) => p.id.localeCompare(q.id));
  /** The hips from a plate corner at a stretch's ends, each with the stretch of the plane across it there. */
  const hipsOf = (part: Part) => cornerHips.flatMap(l => {
    if (!l.planes.includes(part.pl.id) || partAt(part.pl, vOn(part.pl, xy(l.a))) !== part) return [];
    const pl = sk.planes.find(p => p.id === l.planes.find(id => id !== part.pl.id))!, other = partAt(pl, vOn(pl, xy(l.a)));
    return other ? [{ l, other }] : [];
  });
  const known = (part: Part) => part.here.length > 0 || part.datum !== undefined;
  // (a creeper d from the corner along one plane meets the hip where the one d from it along the other does)
  const across = (part: Part, l: RoofLine, other: Part) => {
    const c = xy(l.a), top = xy(l.b), vc = vOn(part.pl, c), oc = vOn(other.pl, c);
    const datum = other.here.length ? other.here.reduce((best, q) => (Math.abs(q.v - oc) < Math.abs(best.v - oc) ? q : best)).datum : other.datum!;
    return vc + Math.sign(vOn(part.pl, top) - vc) * Math.sign(vOn(other.pl, top) - oc) * (datum - oc);
  };
  if (ridgeEnds) {
    const open = () => [...partsOf.values()].flat().filter(p => !known(p));
    for (;;) {
      let changed = false;
      for (const part of open()) {
        const by = hipsOf(part).find(h => known(h.other));
        if (!by) continue;
        part.datum = across(part, by.l, by.other);
        part.from = `the rafters on ${by.other.pl.id} across ${by.l.id}, so the creepers meet it in pairs`;
        changed = true;
      }
      if (changed) continue;
      const seed = open().find(p => hipsOf(p).length);
      if (!seed) break;
      const { l } = hipsOf(seed)[0];
      seed.datum = vOn(seed.pl, xy(l.a));
      seed.from = `the corner ${l.id} starts at (the plane across it has no ridge end or crown either)`;
    }
  }
  for (const pl of sk.planes) {
    const index = Number(pl.id.slice(1)) - 1, end = sk.outline[(index + 1) % sk.outline.length], edgeLen = Math.hypot(end[0] - pl.a[0], end[1] - pl.a[1]);
    const parts = partsOf.get(pl.id)!, ends = gableEnds.get(pl.id)!;
    const lo = Math.min(...parts.map(p => p.a)), hi = Math.max(...parts.map(p => p.b));
    const mine = anchors.filter(a => a.pl.id === pl.id && !a.virtual).sort((a, b) => a.v - b.v);
    // The places the stated centres give. Set out from the corner: along the plane's eave from its own first edge's
    // start or end. Set out from the ridge ends: on each stretch of the plane, from the rafters the roof's shape
    // places on it: both ways from one alone (a crown: creepers each side; a ridge end: commons one way, creepers the
    // other); between two, from the one at the roof's start (or end) to the other, the last space what is left; and
    // out past the first and the last. A stretch with none of them both ways from the set-out it took across a hip,
    // or from its eave's corner.
    const given: { id: string; v: number }[] = [];
    const fromCorner = (a: number, b: number) => {
      const first = fromStart ? a : edgeLen - b, last = fromStart ? b : edgeLen - a;
      for (let k = Math.floor(first / S) - 1; k * S <= last + S; k++) {
        const at = k * S, v = fromStart ? at : edgeLen - at;
        if (v >= a - E && v <= b + E) given.push({ id: ridgeEnds ? `${pl.id}-r${stationName(v)}` : `${pl.id}-r${at}`, v });
      }
    };
    if (!ridgeEnds) fromCorner(lo, hi);
    else for (const part of parts) {
      const { a, b, here } = part;
      const run = (from: number, way: 1 | -1, stop: number, first = 1) => {
        for (let k = first; way * (from + way * k * S - stop) < -0.5; k++) {
          const v = from + way * k * S;
          if (v >= a - E && v <= b + E) given.push({ id: `${pl.id}-r${stationName(v)}`, v });
        }
      };
      if (!here.length) {
        if (part.datum === undefined) { fromCorner(a, b); part.from = `its eave's ${fromStart ? "start" : "end"} corner (it has no ridge end or crown of its own, nor a hip at a corner)`; }
        else { run(part.datum, -1, a - S, 0); run(part.datum, 1, b + S); }
        setOutPlanes.push({ plane: pl.id, from: part.from!, at_mm: [r1(part.datum ?? (fromStart ? 0 : edgeLen))] });
        continue;
      }
      const world = (q: Anchor) => { const at: P2 = [pl.a[0] + pl.dir[0] * q.v, pl.a[1] + pl.dir[1] * q.v]; return dot2(at, Math.abs(dot2(pl.dir, firstDir)) > 0.5 ? firstDir : inward); };
      for (const q of here) if (q.virtual) given.push({ id: `${pl.id}-r${stationName(q.v)}`, v: q.v });
      run(here[0].datum, -1, a - S);
      run(here.at(-1)!.datum, 1, b + S);
      for (let i = 1; i < here.length; i++) {
        const p = here[i - 1], q = here[i], first = (world(p) < world(q)) === fromStart ? p : q, other = first === p ? q : p;
        run(first.datum, first === p ? 1 : -1, other.v);
      }
      const words = (s: string) => ({ "crown end rafter": "crown end rafters", "ridge-end rafter": "ridge-end rafters", "end rafter": "end rafters", "ridge end with no rafter of its own": "ridge ends with no rafter of their own" })[s] ?? s;
      setOutPlanes.push({ plane: pl.id, from: [...new Set(here.map(q => q.what))].map(s => `its ${here.filter(q => q.what === s).length > 1 ? words(s) : s}`).join(" and "), at_mm: here.map(q => r1(q.v)) });
    }
    // A place too near a rafter the roof's shape placed is left out, and said; so is one whose tail would stand
    // across the face of a wall with no eave.
    const out: { id: string; v: number; by: Anchor; gap: number }[] = [];
    for (const { id, v } of given) {
      if (v < lo + t / 2 + 20 || v > hi - t / 2 - 20 || !faceRuns(faces, pl, v).some(([a, b]) => b > Math.max(a, 0) + t)) continue;
      if (places.some(q => q.pl === pl && q.id === id)) continue;
      const by = mine.filter(q => Math.abs(q.v - v) < tooNear - E).sort((p, q) => Math.abs(p.v - v) - Math.abs(q.v - v))[0];
      if (by) { if (Math.abs(by.v - v) > 0.5) out.push({ id, v, by, gap: Math.abs(by.v - v) - t }); continue; }
      // (where two set-outs meet on one plane, the one that pairs creepers at a hip has its place first)
      const beside = places.find(q => q.pl === pl && Math.abs(q.v - v) < tooNear - E);
      if (beside) { leftOut.push(`${id}: left out, ${r1(Math.abs(beside.v - v) - t)} mm clear of rafter ${beside.id} (less than one rafter, ${r1(t)} mm)`); continue; }
      if (wallFaces.some(w => w.plane === pl.id && Math.abs(w.v - v) < t / 2 - E) && faceRuns(faces, pl, v).some(([a]) => a < -E)) { leftOut.push(`${id}: left out, its tail would run into the wall with no eave beside it at the inside corner`); continue; }
      places.push({ id, pl, v });
    }
    places.push(...ends);
    for (const { id, v, by, gap } of out) {
      const side = Math.sign(v - by.v), next = [...places.filter(q => q.pl === pl && !q.fixed).map(q => q.v), ...mine.map(q => q.v)].filter(x => (x - by.v) * side > 0.5).sort((p, q) => Math.abs(p - by.v) - Math.abs(q - by.v))[0];
      leftOut.push(`${id}: left out, ${gap < 0 ? `it would sit on ${by.what} ${by.id}` : `${r1(gap)} mm clear of ${by.what} ${by.id} (less than one rafter, ${r1(t)} mm)`}${next === undefined ? "" : `; the space from ${by.id} to the next rafter that side is ${r1(Math.abs(next - by.v))} mm centre to centre`}`);
    }
  }
  (r.input.overrides ?? []).forEach((o, i) => {
    const say = (result: string) => results.push({ n: i + 1, what: `${o.do} ${o.member ?? o.at ?? "rafter"}`, result });
    const named = o.member?.match(/^(P\d+)-(.+)$/), plane = o.plane ?? named?.[1];
    const targets = places.filter(q => (!plane || q.pl.id === plane) && (o.do === "add" || q.id === o.member || q.id.slice(q.id.indexOf("-") + 1) === o.member));
    if (o.do !== "add" && !targets.length && anchors.some(q => q.what === "ridge-end rafter" && (!plane || q.pl.id === plane) && (q.id === o.member || q.id.slice(q.id.indexOf("-") + 1) === o.member))) return say("not done: the rafter at the end of a ridge is placed by the roof's shape and stays");
    if (o.do !== "add" && !targets.length) return say(`no longer fits: there's no rafter ${o.member} now`);
    if (o.do !== "add" && targets.some(q => q.fixed) && o.do !== "double") return say("not done: an end rafter stays flush with the gable");
    if (o.do === "remove") { for (const q of targets) places.splice(places.indexOf(q), 1); return say("done"); }
    const newPlaces: Place[] = o.do === "add" ? sk.planes.filter(pl => !plane || pl.id === plane).map(pl => ({ id: `${pl.id}-a${o.at}`, pl, v: o.at ?? NaN })) : targets.map(q => ({ ...q, fixed: false, id: o.do === "double" ? `${q.id}-dbl` : q.id, v: q.v + (o.do === "move" ? o.by ?? 0 : (o.side === "start" ? -t : t)) }));
    if (!newPlaces.length) return say(`not done: there's no plane ${plane}`);
    const bad = newPlaces.find(q => !Number.isFinite(q.v) || !faceRuns(faces, q.pl, q.v).length || places.some(a => a.pl.id === q.pl.id && !(o.do === "move" && a.id === q.id) && Math.abs(a.v - q.v) < t - E) || anchors.some(a => a.what !== "end rafter" && !a.virtual && a.pl.id === q.pl.id && Math.abs(a.v - q.v) < t - E));
    if (bad) return say("no longer fits: the rafter is outside its plane or overlaps another rafter");
    // Validate the actual cut solids before changing any station. A rejected move retains its original member.
    try { for (const q of newPlaces) buildPlace(q); }
    catch (e) { if (e instanceof RoofError) return say(`no longer fits: ${e.message}`); throw e; }
    if (o.do === "move") for (const q of newPlaces) { const moved = targets.find(a => a.id === q.id)!; moved.v = q.v; moved.own = true; }
    else for (const q of newPlaces) { let id = q.id; for (let k = 2; places.some(a => a.id === id); k++) id = `${q.id}${k}`; places.push({ ...q, id, own: true }); }
    say("done");
  });
  function buildPlace(place: Place): Finished[] {
    const made: Finished[] = [];
    const { pl, v } = place, ranges = faceRuns(faces, pl, v);
    ranges.forEach(([lo, hi], index) => {
      const point = (u: number): Vec3 => [pl.a[0] + pl.dir[0] * v + pl.up[0] * u, pl.a[1] + pl.dir[1] * v + pl.up[1] * u, pl.z0 + u * T];
      const a = point(lo), b = point(hi), middle = xy(point((lo + hi) / 2));
      const bound: EndFace[] = [], meets: Beam[] = [];
      for (const [q, end] of [[a, "low"], [b, "high"]] as const) {
        // An eave and a valley can coincide at either a flush corner or an overhung tail; retain the valley cut.
        const cap = hosts.find(h => h.kind === "ridge" && h.line && !h.line.planes.includes(pl.id) && atNode(q, h.line) && Math.abs(dot2(direction(h), pl.up)) > 1 - E);
        if (cap) {
          const valleys = valleysAt(q);
          if (cap.thick < t - E && valleys.length >= 2) {
            // A square cap outside the two valley cheeks needs an explicit extension.
            // Choosing that assembly instead of a shouldered end belongs to the input.
            const needed = t / 2 + r.valley!.t / Math.SQRT2;
            if (r.input.compound_cap_extension_mm === undefined || r.input.compound_cap_extension_mm < needed - E) fail(tag, `give compound_cap_extension_mm of at least ${needed} to confirm the extended ridge cap assembly at ${cap.id}; a shouldered end isn't built yet`);
          }
          bound.push(butt(cap, q, end === "low" ? pl.up : [-pl.up[0], -pl.up[1]], end)); meets.push(cap);
          continue;
        }
        const at = hosts.filter(h => {
          const line = h.line && faces.lines.find(l => l.id === h.line!.id);
          // Exact face boundaries establish the initial ends. Width-only contacts
          // are handled by the finite solid intersection pass, not an extended line.
          return line && onLine(xy(q), xy(line.a), xy(line.b));
        });
        // Only lines bounding this plane; nearby lines on a different face must not cut through a rafter.
        for (const host of at.filter(h => h.line!.planes.includes(pl.id))) {
          const dir = direction(host), normal: P2 = [-dir[1], dir[0]], side = dot2(normal, [middle[0] - host.a[0], middle[1] - host.a[1]]);
          if (Math.abs(side) < E) continue;
          const sign = Math.sign(side), n: P2 = [-sign * normal[0], -sign * normal[1]];
          bound.push({ n, d: dot2(n, xy(host.a)) - host.thick / 2, against: host.id, end }); meets.push(host);
        }
      }
      const hip = meets.some(h => h.kind === "hip") && !bound.some(f => f.end === "high" && f.against.startsWith("ridge-")), valley = meets.some(h => h.kind === "valley");
      const kind: MemberKind = place.fixed ? "end_rafter" : hip && valley ? "cripple_creeper" : valley ? "valley_creeper" : hip ? "creeper" : "rafter";
      const name = kind === "end_rafter" ? "End rafter" : kind === "cripple_creeper" ? "Cripple creeper" : kind === "valley_creeper" ? "Valley creeper" : kind === "creeper" ? "Hip creeper" : "Common rafter";
      // Make the complete seat before compound cuts trim it, including a partial seat on a short creeper.
      // A cheek can reach the eave even when its centre starts at a valley.
      // Temporary stock must not become a finished tail beyond that boundary.
      // (its own eave's overhang: the tail is cut on that eave's line, and stops at the plate where there is none)
      const eave = eaveAt(pl, v), atEave = Math.abs(lo + eave) < 1e-4;
      const lowU = Math.max(-eave, atEave ? -eave : lo - t * 3);
      const bird = lowU <= E;
      const highU = Math.max(hi + t * 3, bird ? r.seat + 1 : -Infinity);
      const base: Vec3 = [pl.a[0] + pl.dir[0] * v, pl.a[1] + pl.dir[1] * v, pl.z0];
      const id = `${place.id}${ranges.length > 1 ? `-${index + 1}` : ""}`;
      const slope = (end: EndFace["end"]) => { const f = bound.find(f => f.end === end); return f ? -dot2(f.n, pl.dir) / dot2(f.n, pl.up) : 0; };
      const beam: Beam = { id, name, kind, a: base, b: point(Math.max(hi, 1)), setout: [a, b], depth: D, thick: t, top0, low: lowU, high: highU, bird, drop: 0, faces: bound, plane: pl.id, centre: v, tail: bird && Math.abs(lowU + eave) < 1e-4 && eave > 0 ? r.tail : "plumb", step: Math.abs(slope("high") - slope("low")) * S / c, ...(atEave ? { eave } : {}) };
      // Profile coordinates are from the eave, even for a valley creeper which starts further up the slope.
      const result = fitRoofFaces(beam, hostFinished);
      if (!result.plateBearing && (hi <= E || !beam.faces.some(f => f.end === "low"))) fail(tag, `${id} has no bearing remaining on its plate; give a different rafter station`);
      const solid = solidOf(result.part), axis: Vec3 = [pl.up[0] * c, pl.up[1] * c, Math.sin(p * RAD)];
      const contacts = hostFinished.flatMap(host => { const h = solidOf(host.part); return apart(solid, h) ? [] : contactOf(solid.polys, h.polys)?.faces ?? []; });
      for (const end of ["low", "high"] as const) {
        if (end === "low" && result.plateBearing) continue;
        if (!contacts.some(f => dot(axis, f.n) * (end === "low" ? -1 : 1) > E)) fail(tag, `${id} has no finite member contact at its ${end} end; give a different rafter station or an explicit end assembly`);
      }
      made.push(result);
    });
    return made;
  }
  for (const place of places) {
    try {
      const all = buildPlace(place);
      // A creeper too short to be worth cutting is left out, and said (one he placed himself stays).
      const made = place.own ? all : all.filter(f => !(/creeper$/.test(f.beam.kind) && f.member.length < MIN_CREEPER - E));
      for (const f of all) if (!made.includes(f)) leftOut.push(`${f.beam.id}: left out, a creeper only ${r1(f.member.length)} mm long (under ${MIN_CREEPER})`);
      finished.push(...made);
      const edgeEnd = sk.outline[Number(place.pl.id.slice(1)) % sk.outline.length];
      // (set out from the ridge ends: where it is along its plane's eave from the plane's first corner, as its plan shows it)
      for (const { member } of made) centres[member.id] = ridgeEnds || fromStart ? place.v : dot2([edgeEnd[0] - place.pl.a[0], edgeEnd[1] - place.pl.a[1]], place.pl.dir) - place.v;
    } catch (e) {
      if (e instanceof RoofError && /no length after/.test(e.message)) leftOut.push(`${place.id}: too short between the members`);
      // Set out from the ridge ends, the roof's shape decides where a rafter lands: one that cannot be made there
      // (no bearing left on its plate beside a corner, nothing to land on) is left out and said, not a refusal of
      // the whole roof. One he placed himself, and a gable's end rafter, still stop it.
      else if (e instanceof RoofError && ridgeEnds && !place.own && !place.fixed) leftOut.push(`${place.id}: left out, ${e.message.replace(`${tag}: `, "").replace(/^\S+ (has|overlaps) /, "it $1 ").replace(/; give a different rafter station.*$/, "").replace(/\.$/, "")}`);
      else throw e;
    }
  }
  if (finished.length > MAX_ROOF_PARTS) fail(tag, `this roof has ${finished.length} members and the limit is ${MAX_ROOF_PARTS}`);
  const members = finished.map(f => f.member), parts = finished.map(f => f.part), cutting = members.map(m => m.cutting!);
  const counts: Record<string, number> = {}, sections = new Map<string, { metres: number; members: number }>();
  for (const m of members) { counts[m.name] = (counts[m.name] ?? 0) + 1; const key = m.size.join(" x "), old = sections.get(key) ?? { metres: 0, members: 0 }; old.metres += m.length / 1000; old.members++; sections.set(key, old); }
  /** What happens where two eaves of different overhang meet, corner by corner. */
  function cornerWords(): string[] {
    const said = (o: number) => (o > E ? `${r1(o)}` : "none");
    return sk.edges.flatMap((edge, j) => {
      const i = (j + sk.edges.length - 1) % sk.edges.length;
      if (edge.kind !== "eave" || sk.edges[i].kind !== "eave" || Math.abs(each[i] - each[j]) < E) return [];
      const head = `Edges ${i + 1} and ${j + 1} (${said(each[i])} and ${said(each[j])})`, wide = each[i] > each[j] ? i : j, narrow = wide === i ? j : i;
      if (!outsideCorner(sk.outline, j)) return [`${head} meet at an inside corner: the valley stops at the plate corner, and edge ${wide + 1}'s eave runs on to edge ${narrow + 1}'s wall and ends against its outside face`];
      // (the wider eave runs on past the corner by the narrower overhang; what carries its end there)
      const pl = sk.planes.find(p => (planeEdges.get(p.id) ?? []).some(e => e.edge === wide))!, out = wide === i ? 1 : -1;
      const end = vOn(pl, sk.outline[j]) + out * each[narrow];
      const last = finished.filter(f => f.beam.plane === pl.id && f.beam.eave !== undefined && f.beam.eave > E && f.member.centre !== undefined && (f.member.centre - end) * out < 0).sort((a, b) => Math.abs(a.member.centre! - end) - Math.abs(b.member.centre! - end))[0];
      const hip = sk.lines.find(l => l.kind === "hip" && Math.hypot(l.a[0] - sk.outline[j][0], l.a[1] - sk.outline[j][1]) < 1e-3);
      const name = hip?.id ?? "the hip", back = last ? Math.abs(last.member.centre! - end) : 0;
      const how = each[narrow] > E
        ? `${name}'s tail stops on edge ${narrow + 1}'s eave line, ${r1(each[narrow])} out; edge ${wide + 1}'s eave runs on past it to that line and ends square there (its end ${r1(each[wide] - each[narrow])} long, sloping up to the hip's tail)`
        : `${name} has no tail: it stops at the plate corner; edge ${wide + 1}'s eave runs on to the line of edge ${narrow + 1}'s wall and ends square there (its end ${r1(each[wide])} long, sloping up to the plate corner)`;
      const carry = !last ? "" : back <= 2 * t ? `; the last rafter under it, ${last.member.id}, ${r1(back)} back from that end, carries the fascia's end` : `; the last rafter under it, ${last.member.id}, is ${r1(back)} back from that end, so fix a trimmer from its tail to the ${each[narrow] > E ? "hip's tail" : "hip at the plate corner"} to carry the fascia's end`;
      return [`${head} meet at an outside corner: ${how}${carry}`];
    });
  }
  const angle = Math.atan2(r.dir[1], r.dir[0]) / RAD;
  for (const part of parts) { const at = part.at!; part.at = [at[0] * r.dir[0] - at[1] * r.dir[1] + r.origin[0], at[0] * r.dir[1] + at[1] * r.dir[0] + r.origin[1], at[2]]; part.rot![2] += angle; }
  const payload: RoofMade["payload"] = {
    // Match the saved JSON exactly, including normalising negative zero.
    parts: JSON.parse(JSON.stringify(parts)) as ModelPart[],
    note: `${tag}: ${r.kind} at ${p} degrees, ${parts.length} members`,
    made_by: { recipe: ROOF_RECIPE, params: JSON.parse(JSON.stringify(r.input)) as Record<string, RecipeValue> },
  };
  const problem = modelProblem(payload);
  if (problem) throw new RoofError(`${tag}: ${problem}`);
  return {
    payload,
    geom: { r, planes: sk.planes, members, skeleton: sk, faces, top0, xs: [0, r.L], centres },
    facts: {
      roof: tag, kind: r.kind,
      geometry: "The skeleton and cutting positions use the roof's own plan frame; r.origin and r.dir place that frame in the model; z is height above the floor.",
      measured: "Skeleton lengths are centre line to centre line on the plate set-out planes; every cutting length is finished long point to long point along its member axis; cut stations run along the top edge from its low long point.",
      outline_mm: { length: r.L, width: r.B },
      planes: sk.planes.map(pl => {
        const run = Math.max(...sk.faces.filter(f => f.plane === pl.id).flatMap(f => f.points.map(q => uOf(pl, q))));
        return {
          plane: pl.id,
          bears_on: `${sk.edges[Number(pl.id.slice(1)) - 1].wall ?? "plate"} at ${r.front.z} (${r.front.w} wide)`,
          pitch_deg: p, rise_per_1000_run: T * 1000, run_mm: run, rise_mm: run * T, eave_overhang_mm: each[Number(pl.id.slice(1)) - 1],
        };
      }),
      heights_mm: { "top of plates": r.front.z, "highest set-out ridge": Math.max(...sk.lines.flatMap(l => [l.a[2], l.b[2]])) },
      set_out: ridgeEnds
        ? `${D} x ${t} rafters at ${S} centres, set out from the rafters the roof's shape places: a common each side at each end of a ridge, square to it, a crown end rafter from a ridge's end to the middle of a hip end, a gable's end rafters flush with it. Between a ridge's two ends the commons run from the one at the roof's ${r.rafters.setOut} (${fromStart ? "toward" : "away from"} the outline's first corner along its first edge, ${fromStart ? "toward" : "away from"} that edge across it), on both sides alike, and the last space is what is left; past each end the creepers run out to the corner; from a crown they run both ways, so the creepers each side of a hip meet it in pairs. Valley creepers stay on their plane's commons. A plane with no ridge end or crown of its own takes its set-out across a hip at one of its corners from the plane there, so the pairs still match; with no such hip, from its eave's corner. No rafter is kept less than one thickness clear of another: it is left out and said; so is a creeper under ${MIN_CREEPER} long. set_out_planes says what each plane is set out from; rafter_centres_mm is where each rafter is along its plane's eave, from the plane's first corner`
        : `${D} x ${t} rafters at ${S} centres from each plane's representative directed eave edge's ${r.rafters.setOut}; merged eaves share that datum, including signed stations beyond it; crown ends at ridge nodes; gable end rafters flush with the gable`,
      rafter_centres_mm: centres, ...(setOutPlanes.length ? { set_out_planes: setOutPlanes } : {}), rafters: [], members: counts,
      metres_by_section: [...sections].map(([section, data]) => ({ section, ...data, metres: r1(data.metres) })),
      overhangs: {
        eaves: oneEave ? `${eaveOnes[0] ?? 0} level, rafter tails ${r.tail}; hip and valley corner tails cut against both eave faces` : `each edge its own, level from the outside of its wall frame: ${eaveWords(sk.edges, each)}; rafter tails ${r.tail} where there is an eave, cut plumb at the outside of the plate where there is none`,
        ...(oneEave || !cornerWords().length ? {} : { corners: `${cornerWords().join(". ")}.` }),
      },
      bears: ["Birdsmouth bearing_faces_mm gives actual finite plate contacts; a seat cut alone does not establish plate bearing. Ends without plate contact butt the real sides or ends of hips, valleys and ridges; hips are dropped with square tops; valley tops follow their centre line. Roof-plane cuts trim corners and extended caps to the finite roof faces; use the reported roof_plane_cuts for those finished faces."],
      cutting, skeleton: sk, frame: { origin: r.origin, dir: r.dir },
      ...(leftOut.length ? { left_out: leftOut } : {}),
      ...(results.length ? { overrides: results } : {}),
      ...(r.assumed.length ? { assumed: r.assumed } : {}),
      parts: parts.length,
    },
  };
}

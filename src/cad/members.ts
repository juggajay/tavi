// An arrangement of models that use the CAD fields, through the engine a piece at a time (CAD follow-up 2). Each piece
// that uses the fields is a job of its own, in its own frame: no place, no pulled-apart move, its ids without the
// piece's common prefix ("Left/side-l" is "side-l"), so two of the same cabinet are the same job, worked out once and
// kept once, and each piece keeps to one model's limits (its 60 parts, its own time). Its parts are then placed where
// the piece stands and put into one file, as if the engine had made the whole arrangement: the same file, the same
// readers (the viewer, the cut list, labels, layouts, the checks, the 3D files, the shop drawings). A piece without the
// fields, and the base, are not in the file: their plain boards stand for them, as for any plain model.
// The pieces are then measured against each other on their finished shapes (between): a part of one piece passing into
// a part of another, by intersecting the engine's meshes where they stand (not its dowels and splines: they are in
// their holes, inside the parts they join). Within a piece the engine measured them, as for any model.
import { CLASH_MM3 } from "../shared/model3d/check.js";
import { usesCad } from "../shared/model3d/cadFields.js";
import { type CadBetween, type CadCheck, type CadJointFacts, type CadModelData, type CadPartArrays, type CadPartData, MADE_ID, decodeCad, encodeCad } from "../shared/model3d/cadWire.js";
import { type Poly, intersect, makePoly, volumeOf } from "../shared/model3d/csg.js";
import { type Box3, IDENTITY, type V3, type Xf, apply, boxSize, compose, emptyBox, grow, xf } from "../shared/model3d/math.js";
import type { ModelPart, ModelPayload } from "../shared/protocol.js";

/** One piece as the engine is given it. prefix: taken off its ids, and put back on its results; place: where it stands. */
export type Member = { piece: number; name: string; prefix: string; payload: ModelPayload; place: Xf; apart: Map<string, V3> };

/** Parts whose boxes overlap by less than this along any axis only touch (two cabinets side by side): not measured. */
const TOUCH = 0.01;

/** The longest start every id shares, ending at a "/" (the arrangement tools' "<piece>/<id>"); "" when there is none. */
function prefixOf(ids: string[]): string {
  let p = ids[0] ?? "";
  for (const id of ids) while (!id.startsWith(p)) p = p.slice(0, -1);
  p = p.slice(0, p.lastIndexOf("/") + 1);
  return ids.some((id) => id.length === p.length) ? "" : p;
}

/**
 * The pieces of an arrangement that use the CAD fields, each as its own model; null when it can't be split that way (a
 * joint naming a part in another piece, or a piece whose parts are placed differently): it then goes to the engine whole,
 * as before.
 */
export function membersOf(m: ModelPayload): Member[] | null {
  const A = m.arrangement;
  if (!A) return null;
  const byId = new Map(m.parts.map((p) => [p.id, p]));
  const out: Member[] = [];
  for (const [n, pc] of A.pieces.entries()) {
    const parts = pc.parts.map((id) => byId.get(id)).filter((p): p is ModelPart => !!p);
    if (!usesCad({ parts })) continue;
    const ids = new Set(parts.map((p) => p.id));
    if (parts.some((p) => p.joints?.some((j) => !ids.has(j.mate)))) return null;
    if (new Set(parts.map((p) => JSON.stringify(p.place ?? null))).size > 1) return null;
    const prefix = prefixOf(parts.map((p) => p.id));
    const own = (id: string) => id.slice(prefix.length);
    const place = parts[0].place ? xf([0, 0, parts[0].place.turn], parts[0].place.at as V3) : IDENTITY;
    out.push({
      piece: n,
      name: pc.name,
      prefix,
      place,
      apart: new Map(parts.map((p) => [own(p.id), (p.apart ?? [0, 0, 0]) as V3])),
      payload: { parts: parts.map(({ place: _place, apart: _apart, ...p }) => ({ ...p, id: own(p.id), ...(p.joints ? { joints: p.joints.map((j) => ({ ...j, mate: own(j.mate) })) } : {}) })) },
    });
  }
  return out;
}

/** The payload part a made part (a dowel, a spline) belongs to, in its piece's own ids: the longest that fits. */
function ownerIn(id: string, ids: Iterable<string>): string | undefined {
  if (!MADE_ID.test(id)) return undefined;
  let best: string | undefined;
  for (const pid of ids) if (id.startsWith(`${pid}~`) && (!best || pid.length > best.length)) best = pid;
  return best;
}

const frameXf = (f: number[]): Xf => ({ r: f.slice(0, 9), t: [f[9], f[10], f[11]] });
const r1 = (v: number) => Math.round(v * 10) / 10;

/**
 * Each piece's engine file put into one, its parts placed where the piece stands (ids with the piece's prefix back on,
 * frames composed with its place, pulled-apart moves the arrangement's), and the pieces measured against each other.
 */
export function mergeMembers(members: Member[], files: Uint8Array[]): Uint8Array {
  const parts: CadPartData[] = [];
  const arrays: (CadPartArrays | null)[] = [];
  const joints: CadJointFacts[] = [];
  const checks: CadCheck[] = [];
  const warnings: string[] = [];
  const ms = { build: 0, mesh: 0 };
  let engine = "";
  // where each placed part's mesh stands, for measuring the pieces against each other
  const placed: { member: number; id: string; arrays: CadPartArrays; frame: Xf; box: Box3 }[] = [];
  members.forEach((mb, k) => {
    const { info, arrays: own } = decodeCad(files[k]);
    engine = info.engine;
    const given = info.parts.filter((p) => !p.made).map((p) => p.id);
    info.parts.forEach((p, i) => {
      const { mesh: _mesh, edges: _edges, ...data } = p;
      const frame = compose(mb.place, frameXf(p.frame));
      const owner = p.made ? ownerIn(p.id, given) : p.id;
      parts.push({ ...data, id: mb.prefix + p.id, frame: [...frame.r, ...frame.t], apart: mb.apart.get(owner ?? "") ?? p.apart });
      arrays.push(own[i]);
      const a = own[i];
      // (a dowel or spline is in its holes, inside the parts it joins: a part of another piece reaching it reaches them)
      if (a && a.index.length && !p.made) {
        const box = emptyBox();
        for (let v = 0; v < a.positions.length; v += 3) grow(box, apply(frame, [a.positions[v], a.positions[v + 1], a.positions[v + 2]]));
        placed.push({ member: k, id: mb.prefix + p.id, arrays: a, frame, box });
      }
    });
    joints.push(...info.joints);
    checks.push(...info.checks);
    warnings.push(...info.warnings.map((w) => `${mb.name}: ${w}`));
    ms.build += info.ms.build;
    ms.mesh += info.ms.mesh;
  });
  const between = measureBetween(placed);
  checks.push({ check: "no two pieces pass into each other", got: between.length, want: 0, ok: !between.length });
  const model: CadModelData = { v: 1, engine, parts, joints, checks, warnings, ms: { build: r1(ms.build), mesh: r1(ms.mesh) }, between };
  return encodeCad(model, arrays);
}

/** A placed mesh as closed polygons (each triangle), for the solids' intersection. */
function polysOf(a: CadPartArrays, frame: Xf): Poly[] {
  const out: Poly[] = [];
  const at = (i: number): V3 => apply(frame, [a.positions[i * 3], a.positions[i * 3 + 1], a.positions[i * 3 + 2]]);
  for (let t = 0; t + 2 < a.index.length; t += 3) {
    const p = makePoly([at(a.index[t]), at(a.index[t + 1]), at(a.index[t + 2])]);
    if (p) out.push(p);
  }
  return out;
}

/** Every part of one piece passing into a part of another by more than a whisker (CLASH_MM3), on the finished meshes. */
function measureBetween(placed: { member: number; id: string; arrays: CadPartArrays; frame: Xf; box: Box3 }[]): CadBetween[] {
  const out: CadBetween[] = [];
  const polys = new Map<number, Poly[]>();
  const polysAt = (i: number) => polys.get(i) ?? polys.set(i, polysOf(placed[i].arrays, placed[i].frame)).get(i)!;
  for (let i = 0; i < placed.length; i++)
    for (let j = i + 1; j < placed.length; j++) {
      const A = placed[i],
        B = placed[j];
      if (A.member === B.member) continue;
      if (![0, 1, 2].every((k) => Math.min(A.box.max[k], B.box.max[k]) - Math.max(A.box.min[k], B.box.min[k]) > TOUCH)) continue;
      const both = intersect(polysAt(i), polysAt(j));
      const v = volumeOf(both);
      if (v <= CLASH_MM3) continue;
      const box = emptyBox();
      for (const p of both) for (const q of p.v) grow(box, q);
      const size = boxSize(box);
      out.push({ a: A.id, b: B.id, mm3: Math.round(v), size: [r1(size[0]), r1(size[1]), r1(size[2])] });
    }
  return out;
}

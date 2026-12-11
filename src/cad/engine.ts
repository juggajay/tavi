// The CAD engine: a model's parts as exact solids (OpenCascade, through Replicad), with joints worked out where two
// parts meet, edges rounded, chamfered or rebated, rows of holes and curved outlines; then each part's finished size
// (with what its joints added), the checks that prove each joint, and a mesh with its sharp edge lines for the viewer.
// It runs only in its worker (src/cad/worker.ts), which hands it the loaded library; nothing else imports it.
// Ported from the CAD trial of 8 December 2026 (its engine.mjs). Millimetres, z up; a part's sides are left -x,
// right +x, front -y, back +y, bottom -z, top +z, in its own frame.
//
// Placement: every part is placed as it looks finished from outside (a rail butts against its stile, a shelf against
// its side; half-lapped and dovetailed parts both run to the outside and cross). A part's profile, cuts, edges and
// holes are made in its own frame; then it is turned and moved into the model, and the joints are made there, where
// the parts meet; then each part is taken back to its own frame for its size and mesh, and placed by its frame.
import type * as Replicad from "replicad";
import type { CadEdge, CadHoles, CadJoint, CadProfile, ModelMaterial, ModelPart, ModelPayload, Solid as SolidSpec, Vec3 } from "../shared/protocol.js";
import { FACE_AXIS, GROOVE_DEPTH, usesCad } from "../shared/model3d/cadFields.js";
import { type V3, type Xf, IDENTITY, apply, compose, invert, rotation, xf } from "../shared/model3d/math.js";
import type { CadAxis, CadBox, CadCheck, CadFeat, CadJointFacts, CadMade, CadModelData, CadOutline, CadOutlineAsk, CadOutlineItem, CadPartArrays, CadPartData, CadStepCheck, CadView, CadViewAsk, CadViewItem } from "../shared/model3d/cadWire.js";

type R = typeof Replicad;
type Shape = Replicad.Shape3D;
type Box = { min: V3; max: V3 };

/** A plain sentence about a model that can't be made as asked: said to the bot as it is. */
export class CadError extends Error {}

/** Faces this close count as touching (mm). */
const TOL = 0.05;
/**
 * How finely curves are meshed: at most 0.2 mm off the true surface, which is what sets the facets on anything curved
 * more gently than about a 10 mm radius (the arch, a round top, a 40 round corner). The angle (0.8 radians, which
 * OpenCascade turns into facets of about 0.4, sixteen round a hole) only stops small curves being meshed finer than
 * they need to be: at 0.3 a 5 mm shelf-pin hole took 42 facets each way round, and the bookcase's 96 holes made its
 * file 689 KB; now 280 KB, and every curve is still within the 0.2 mm.
 */
export const MESH = { tolerance: 0.2, angularTolerance: 0.8 };
/** Edges whose faces meet at more than this are outlined (as the app's own meshes do). */
const SHARP_DEG = 30;
export const MAX_HOLES_PER_PART = 300;
export const ENGINE_NAME = "Tavi CAD 1 (Replicad 1.2.1, OpenCascade)";
const AX: CadAxis[] = ["x", "y", "z"];
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r4 = (v: number) => Math.round(v * 10000) / 10000;
/** A STEP file's colours, as the room file's (ui/src/shared/model3d-viewer/room.ts). */
const COLOUR: Record<ModelMaterial, string> = { pine: "#e3c48f", hardwood: "#b07250", oak: "#cba779", walnut: "#6f4b33", ply: "#ddc79f", mdf: "#b08a60", steel: "#a9afb5", concrete: "#a3a19b", plain: "#d9d5cd" };
const ext =(b: Box, k: number) => b.max[k] - b.min[k];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const mm = (v: number) => String(r3(v));

type Part = {
  id: string;
  name: string;
  material: ModelMaterial;
  src?: ModelPart;
  made?: CadMade;
  /** In the model, before an arrangement's place. */
  shape: Shape;
  /** Its box as placed, before any joint: where the joints find what meets what. */
  box0: Box;
  /** Its box with everything its joints added. */
  extent: Box;
  stockSize: V3;
  stockVolume: number;
  added: { axis: number; mm: number; what: string }[];
  notes: string[];
  /** What was made on it, for its shop drawing, in its own frame (CadFeat). */
  feats: CadFeat[];
  /** Mortises cut in it so far, and whose tenon made each. */
  mortises: (Box & { by: string })[];
  /** Box-shaped cuts its joints have made in it so far (grooves, mortises, haunch slots, housings, laps), for what a
   *  later cut there should take: only what is still there. */
  removed: Box[];
  /** Panel grooves cut in it (cut before any other joint): a tenon into it is as thick as one and haunched to its
   *  depth; a tenon out of it keeps its shoulder clear of one. */
  grooves: Box[];
  /** A panel's growth into the grooves it sits in, made once they are all cut so its corners come out square. */
  growth: { k: number; s: -1 | 1; mm: number; depth: number; clearance: number; by: string; stopped?: { w: number; G: Box; ends: [string, string]; stop: [number, number]; mate: Box } }[];
  grain: CadAxis;
  apart: V3;
  /** Own frame to model (with an arrangement's place). */
  frame: Xf;
  /** Model before place to own frame is the inverse of this: xf(rot, at). */
  rot?: Vec3;
  at?: Vec3;
  /** The arrangement's place, the same for every part of one piece. */
  place: string;
};

export type CadBuilt = { model: CadModelData; arrays: (CadPartArrays | null)[] };

export function makeEngine(R: R) {
  const vol = (s: Shape) => R.measureVolume(s);
  const bb = (s: Shape): Box => {
    const b = s.boundingBox;
    const [lo, hi] = b.bounds;
    b.delete();
    return { min: [lo[0], lo[1], lo[2]], max: [hi[0], hi[1], hi[2]] };
  };
  const boxOf = (min: V3, max: V3) => R.makeBox(min, max);
  /** The next shape in place of the last, freeing the last's memory in OpenCascade. */
  const swap = (old: Shape, next: Shape) => {
    if (old !== next) old.delete();
    return next;
  };
  const overlapVol = (a: Shape, b: Shape) => {
    try {
      const c = a.intersect(b);
      const v = vol(c);
      c.delete();
      return v;
    } catch {
      return 0;
    }
  };
  const overlapBox = (A: Box, B: Box): Box | null => {
    const lo = [0, 1, 2].map((i) => Math.max(A.min[i], B.min[i])) as V3,
      hi = [0, 1, 2].map((i) => Math.min(A.max[i], B.max[i])) as V3;
    return [0, 1, 2].every((i) => hi[i] - lo[i] > TOL) ? { min: lo, max: hi } : null;
  };
  const union = (A: Box, B: Box): Box => ({ min: [0, 1, 2].map((i) => Math.min(A.min[i], B.min[i])) as V3, max: [0, 1, 2].map((i) => Math.max(A.max[i], B.max[i])) as V3 });
  const r3b = (b: Box): CadBox => ({ min: [r3(b.min[0]), r3(b.min[1]), r3(b.min[2])], max: [r3(b.max[0]), r3(b.max[1]), r3(b.max[2])] });
  const boxVol = (b: Box) => ext(b, 0) * ext(b, 1) * ext(b, 2);
  /** The volume the boxes fill together (worked out exactly, cell by cell between their faces). */
  function unionVol(boxes: Box[]): number {
    if (!boxes.length) return 0;
    const cs = [0, 1, 2].map((i) => [...new Set(boxes.flatMap((b) => [b.min[i], b.max[i]]))].sort((x, y) => x - y));
    let v = 0;
    for (let a = 0; a + 1 < cs[0].length; a++)
      for (let b = 0; b + 1 < cs[1].length; b++)
        for (let c = 0; c + 1 < cs[2].length; c++) {
          const p = [(cs[0][a] + cs[0][a + 1]) / 2, (cs[1][b] + cs[1][b + 1]) / 2, (cs[2][c] + cs[2][c + 1]) / 2];
          if (boxes.some((x) => [0, 1, 2].every((i) => p[i] > x.min[i] && p[i] < x.max[i]))) v += (cs[0][a + 1] - cs[0][a]) * (cs[1][b + 1] - cs[1][b]) * (cs[2][c + 1] - cs[2][c]);
        }
    return v;
  }
  /** What cutting these boxes (none overlapping another) out of a part takes away, worked out from the boxes alone:
   *  each one's volume within the part's placed box, less what the part's earlier box-shaped cuts already took there
   *  (a mortise cut in a groove, a groove run through a mortise). */
  function expectCut(part: Part, cutters: Box[]): number {
    let v = 0;
    for (const c of cutters) {
      const inside = overlapBox(c, part.box0);
      if (!inside) continue;
      v += boxVol(inside) - unionVol(part.removed.map((r) => overlapBox(inside, r)).filter((x): x is Box => !!x));
    }
    return v;
  }
  /** A box in the model (before an arrangement's place) in a part's own frame; null when the part is turned other than
   *  square (its box there would be no box of the part's). */
  function ownBox(part: Part, b: Box): CadBox | null {
    const inv = invert(xf(part.rot, part.at));
    if (!inv.r.every((v) => Math.abs(v) < 1e-9 || Math.abs(Math.abs(v) - 1) < 1e-9)) return null;
    const p = apply(inv, b.min),
      q = apply(inv, b.max);
    return r3b({ min: [0, 1, 2].map((i) => Math.min(p[i], q[i])) as V3, max: [0, 1, 2].map((i) => Math.max(p[i], q[i])) as V3 });
  }
  /** Which of a part's own axes a model axis runs along. */
  function ownAxisOf(part: Part, k: number): 0 | 1 | 2 {
    const r = rotation(part.rot);
    // (own to model is r; a model axis k in its own frame is r's row k read as a column: the transpose)
    const c = [r[k * 3], r[k * 3 + 1], r[k * 3 + 2]].map(Math.abs);
    return (c[0] >= c[1] && c[0] >= c[2] ? 0 : c[1] >= c[2] ? 1 : 2) as 0 | 1 | 2;
  }
  /** A feature that has a box: kept when the box can be had in the part's own frame. */
  function feat(part: Part, box: CadBox | null, f: Record<string, unknown>) {
    if (box) part.feats.push({ ...f, box } as CadFeat);
  }

  /* ---------- the existing solids, in a part's own frame ---------- */
  /** Turned by degrees about x, then y, then z (fixed axes), about a point: the same as math.ts's rotation. */
  function turn(s: Shape, rot: Vec3 | undefined, about: V3 = [0, 0, 0]): Shape {
    if (!rot) return s;
    const [ax, ay, az] = rot;
    if (ax) s = s.rotate(ax, about, [1, 0, 0]);
    if (ay) s = s.rotate(ay, about, [0, 1, 0]);
    if (az) s = s.rotate(az, about, [0, 0, 1]);
    return s;
  }
  function unturn(s: Shape, rot: Vec3 | undefined): Shape {
    if (!rot) return s;
    const [ax, ay, az] = rot;
    if (az) s = s.rotate(-az, [0, 0, 0], [0, 0, 1]);
    if (ay) s = s.rotate(-ay, [0, 0, 0], [0, 1, 0]);
    if (ax) s = s.rotate(-ax, [0, 0, 0], [1, 0, 0]);
    return s;
  }
  /** A drawing in a plane through `at` (u along the plane's first axis, v its second), pushed `depth` along its third. */
  function sketchPrism(drawing: Replicad.Drawing, plane: "xy" | "xz" | "yz", depth: number, at: V3): Shape {
    const u: V3 = plane === "yz" ? [0, 1, 0] : [1, 0, 0];
    const v: V3 = plane === "xy" ? [0, 1, 0] : [0, 0, 1];
    const e: V3 = plane === "xy" ? [0, 0, 1] : plane === "xz" ? [0, 1, 0] : [1, 0, 0];
    // Replicad's plane: x along u, its normal n; its y is n × x, so n = u × v puts y along v
    const n: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const sign = n[0] * e[0] + n[1] * e[1] + n[2] * e[2];
    const pl = new R.Plane(at, u, n);
    const sk = drawing.sketchOnPlane(pl) as unknown as { extrude(d: number): Shape };
    const out = sk.extrude(depth * sign);
    pl.delete();
    return out;
  }
  function solidOf(s: SolidSpec): Shape {
    if (s.type === "box") {
      const at: V3 = s.at ? [s.at[0], s.at[1], s.at[2]] : [0, 0, 0];
      return turn(boxOf(at, [at[0] + s.size[0], at[1] + s.size[1], at[2] + s.size[2]]), s.rot, at);
    }
    if (s.type === "cyl") return R.makeCylinder(s.r, s.h, s.at, s.axis === "x" ? [1, 0, 0] : s.axis === "y" ? [0, 1, 0] : [0, 0, 1]);
    // prism: the outline at depth 0, pushed along the plane's third axis (the same layout as src/shared/model3d/solids.ts)
    const u: V3 = s.plane === "yz" ? [0, 1, 0] : [1, 0, 0];
    const v: V3 = s.plane === "xy" ? [0, 1, 0] : [0, 0, 1];
    const e: V3 = s.plane === "xy" ? [0, 0, 1] : s.plane === "xz" ? [0, 1, 0] : [1, 0, 0];
    const at = s.at ?? [0, 0, 0];
    const P = (p: [number, number]): V3 => [at[0] + u[0] * p[0] + v[0] * p[1], at[1] + u[1] * p[0] + v[1] * p[1], at[2] + u[2] * p[0] + v[2] * p[1]];
    const face = R.makePolygon(s.points.map(P));
    const out = R.basicFaceExtrusion(face, new R.Vector([e[0] * s.depth, e[1] * s.depth, e[2] * s.depth]));
    face.delete();
    return out;
  }

  /* ---------- profile: a curved outline in place of the stock box's ---------- */
  function withProfile(shape: Shape, b: Box, profile: CadProfile, name: string, notes: string[], feats: CadFeat[]): Shape {
    const size = [0, 1, 2].map((k) => ext(b, k)) as V3;
    if (profile.shape === "round") {
      // the box's plan (x by y) becomes the circle or oval that fits it; its thickness along z is kept
      const round = Math.abs(size[0] - size[1]) < 1e-6;
      const d = round ? R.drawCircle(size[0] / 2) : size[0] >= size[1] ? R.drawEllipse(size[0] / 2, size[1] / 2) : R.drawEllipse(size[1] / 2, size[0] / 2).rotate(90, [0, 0]);
      notes.push(round ? `round, ${mm(size[0])} across` : `oval ${mm(size[0])} x ${mm(size[1])}`);
      feats.push({ k: "round", size: [r3(size[0]), r3(size[1])] });
      const disc = sketchPrism(d.translate((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2), "xy", size[2], [0, 0, b.min[2]]);
      return swap(shape, disc);
    }
    // arch: one long edge (bottom or top) becomes a circular arc across the part's length, rising `rise` at the middle
    const L = size[0] >= size[1] ? 0 : 1;
    const span = size[L],
      rise = profile.rise;
    const edge = profile.edge ?? "bottom";
    if (!(rise < size[2])) throw new CadError(`The arch's rise (${mm(rise)}) must be less than ${name}'s height (${mm(size[2])}).`);
    const radius = (span * span) / 4 / (2 * rise) + rise / 2;
    notes.push(`arched ${edge} edge: span ${mm(span)}, rise ${mm(rise)}, radius ${mm(radius)}`);
    feats.push({ k: "arch", edge, span: r3(span), rise: r3(rise), radius: r3(radius) });
    const z0 = edge === "bottom" ? b.min[2] : b.max[2];
    const s = edge === "bottom" ? 1 : -1;
    const u0 = b.min[L];
    // the piece taken away: between the straight edge and the arc, through the part's whole thickness and a little more
    const seg = R.draw([u0, z0]).threePointsArcTo([u0 + span, z0], [u0 + span / 2, z0 + s * rise]).close();
    const cutter = sketchPrism(seg, L === 0 ? "xz" : "yz", size[1 - L] + 2, L === 0 ? [0, b.min[1] - 1, 0] : [b.min[0] - 1, 0, 0]);
    const out = shape.cut(cutter);
    cutter.delete();
    return swap(shape, out);
  }

  /* ---------- edges: round, chamfer, rebate ---------- */
  function edgeFilter(words: string, b: Box): ((f: Replicad.EdgeFinder) => Replicad.EdgeFinder) | undefined {
    const w = words.trim().toLowerCase().split(/\s+/);
    if (w[0] === "all") return undefined;
    if (w[0] === "vertical") return (f) => f.inDirection("Z");
    return (f) => {
      for (const word of w) {
        const [k, s] = FACE_AXIS[word as keyof typeof FACE_AXIS];
        const origin: V3 = [0, 0, 0];
        origin[k] = s > 0 ? b.max[k] : b.min[k];
        const normal: V3 = [0, 0, 0];
        normal[k] = 1;
        f = f.inPlane(new R.Plane(origin, k === 0 ? [0, 1, 0] : [1, 0, 0], normal));
      }
      return f;
    };
  }
  function withEdge(shape: Shape, e: CadEdge, name: string, notes: string[], checks: CadCheck[], feats: CadFeat[]): Shape {
    const b = bb(shape);
    if (e.kind === "round" || e.kind === "chamfer") {
      const words = e.edge ?? "all";
      const size = e.size ?? 3;
      const filter = edgeFilter(words, b);
      const before = vol(shape);
      let next: Shape;
      try {
        next = e.kind === "round" ? (filter ? shape.fillet(size, filter) : shape.fillet(size)) : filter ? shape.chamfer(size, filter) : shape.chamfer(size);
      } catch (err) {
        if (/no edge was selected/.test(String((err as Error)?.message ?? err))) throw new CadError(`${name} has no ${words} edges for a ${e.kind}; name sides it has (top, front, vertical and so on, as it lies in its own frame).`);
        throw new CadError(`${name}'s ${mm(size)} ${e.kind} on its ${words} edges couldn't be made: it's probably bigger than the part allows there. Try a smaller size.`);
      }
      if (!(vol(next) < before - 1e-9)) {
        next.delete();
        throw new CadError(`${name} has no ${words} edges for a ${e.kind}; name sides it has (top, front, vertical and so on, as it lies in its own frame).`);
      }
      notes.push(`${e.kind === "round" ? "rounded" : "chamfered"} ${words} edges ${mm(size)}`);
      feats.push({ k: "edge", what: e.kind, size: r3(size), edges: words });
      return swap(shape, next);
    }
    // a rebate in a face, along one of its edges: width in from that edge, depth into the face, the whole run
    const [fk, fs] = FACE_AXIS[e.face];
    const [ak, as] = FACE_AXIS[e.along];
    if (!(e.depth < ext(b, fk))) throw new CadError(`A ${mm(e.depth)} deep rebate would go right through ${name} (${mm(ext(b, fk))} thick); make it shallower.`);
    if (!(e.width < ext(b, ak))) throw new CadError(`A ${mm(e.width)} wide rebate is as wide as ${name}'s ${e.face} face (${mm(ext(b, ak))}); make it narrower.`);
    const min = b.min.map((v) => v - 1) as V3,
      max = b.max.map((v) => v + 1) as V3;
    if (fs > 0) min[fk] = b.max[fk] - e.depth;
    else max[fk] = b.min[fk] + e.depth;
    if (as > 0) min[ak] = b.max[ak] - e.width;
    else max[ak] = b.min[ak] + e.width;
    const cutter = boxOf(min, max);
    const before = vol(shape);
    const next = shape.cut(cutter);
    cutter.delete();
    const removed = before - vol(next);
    const want = e.width * e.depth * ext(b, 3 - fk - ak);
    notes.push(`rebate ${mm(e.width)} x ${mm(e.depth)} in the ${e.face} face along the ${e.along} edge`);
    feats.push({ k: "rebate", box: r3b({ min: [0, 1, 2].map((i) => Math.max(min[i], b.min[i])) as V3, max: [0, 1, 2].map((i) => Math.min(max[i], b.max[i])) as V3 }) });
    checks.push({ part: name, check: `the rebate took out ${mm(e.width)} x ${mm(e.depth)} the whole length`, got: r3(removed), want: r3(want), ok: Math.abs(removed - want) < 1 });
    return swap(shape, next);
  }

  /* ---------- holes: rows on a face, running its long way ---------- */
  function withHoles(shape: Shape, h: CadHoles, name: string, notes: string[], checks: CadCheck[], count: { n: number }, feats: CadFeat[]): Shape {
    const b = bb(shape);
    const [fk, fs] = FACE_AXIS[h.face];
    const others = [0, 1, 2].filter((k) => k !== fk);
    const along = ext(b, others[0]) >= ext(b, others[1]) ? others[0] : others[1];
    const across = others.find((k) => k !== along)!;
    const d = h.d ?? 5,
      depth = h.depth ?? 10,
      step = h.step ?? 32;
    const length = ext(b, along),
      width = ext(b, across);
    const insets = Array.isArray(h.inset) ? h.inset : [h.inset ?? 37, width - (h.inset ?? 37)];
    const from = h.from ?? 96,
      to = h.to ?? length - 96;
    const n = Math.floor((to - from) / step + 1e-9) + 1;
    if (n < 1) throw new CadError(`No holes fit between ${mm(from)} and ${mm(to)} on ${name}; give a longer run (from, to).`);
    const last = from + (n - 1) * step;
    if (from - d / 2 < -1e-9) throw new CadError(`A hole at ${mm(from)} is past the end of ${name}; start the row further in (from).`);
    if (last + d / 2 > length + 1e-9) throw new CadError(`A hole at ${mm(last)} is past the end of ${name} (${mm(length)} long; a ${mm(d)} hole needs ${mm(d / 2)} clear); end the row sooner (to).`);
    for (const i of insets) if (i - d / 2 < -1e-9 || i + d / 2 > width + 1e-9) throw new CadError(`A row ${mm(i)} in is off ${name}'s ${h.face} face (${mm(width)} wide); give an inset inside it.`);
    count.n += insets.length * n;
    if (count.n > MAX_HOLES_PER_PART) throw new CadError(`That's ${count.n} holes in ${name}; a part takes ${MAX_HOLES_PER_PART} at most. Use fewer or shorter rows.`);
    const thick = ext(b, fk);
    const cyls: Shape[] = [];
    for (const inset of insets)
      for (let i = 0; i < n; i++) {
        const c: V3 = [0, 0, 0];
        c[along] = b.min[along] + from + i * step;
        c[across] = b.min[across] + inset;
        c[fk] = fs > 0 ? b.max[fk] + 1 : b.min[fk] - 1;
        const dir: V3 = [0, 0, 0];
        dir[fk] = -fs;
        cyls.push(R.makeCylinder(d / 2, depth + 1, c, dir));
      }
    const cutters = R.makeCompound(cyls as Replicad.AnyShape[]) as unknown as Shape;
    const before = vol(shape);
    const next = shape.cut(cutters);
    cutters.delete();
    for (const c of cyls) c.delete();
    const removed = before - vol(next);
    const k = insets.length * n;
    const want = k * Math.PI * (d / 2) ** 2 * Math.min(depth, thick);
    notes.push(`${k} holes ${mm(d)} across, ${depth >= thick ? "right through" : `${mm(depth)} deep`}, at ${mm(step)} centres in the ${h.face} face`);
    // for the drawing: each hole (its box, from the face in), and the rows as a pattern
    const deep = Math.min(depth, thick);
    for (const inset of insets)
      for (let i = 0; i < n; i++) {
        const lo = [0, 0, 0] as V3,
          hi = [0, 0, 0] as V3;
        lo[along] = b.min[along] + from + i * step - d / 2;
        hi[along] = lo[along] + d;
        lo[across] = b.min[across] + inset - d / 2;
        hi[across] = lo[across] + d;
        lo[fk] = fs > 0 ? b.max[fk] - deep : b.min[fk];
        hi[fk] = fs > 0 ? b.max[fk] : b.min[fk] + deep;
        feats.push({ k: "hole", box: r3b({ min: lo, max: hi }), axis: fk as 0 | 1 | 2, d: r3(d), depth: r3(deep) });
      }
    feats.push({ k: "row", along: along as 0 | 1 | 2, across: across as 0 | 1 | 2, axis: fk as 0 | 1 | 2, first: r3(b.min[along] + from), step: r3(step), n, at: insets.map((i) => r3(b.min[across] + i)), d: r3(d), depth: r3(deep) });
    checks.push({ part: name, check: `${k} holes took out ${k} x pi r² x their depth`, got: r3(removed), want: r3(want), ok: Math.abs(removed - want) < 1 });
    return swap(shape, next);
  }

  /* ---------- where two placed parts meet ---------- */
  function contact(A: Box, B: Box) {
    for (let k = 0; k < 3; k++)
      for (const s of [1, -1] as const) {
        const pa = s > 0 ? A.max[k] : A.min[k],
          pb = s > 0 ? B.min[k] : B.max[k];
        if (Math.abs(pa - pb) > TOL) continue;
        const lo = [0, 1, 2].map((i) => Math.max(A.min[i], B.min[i])) as V3,
          hi = [0, 1, 2].map((i) => Math.min(A.max[i], B.max[i])) as V3;
        const others = [0, 1, 2].filter((i) => i !== k);
        if (others.every((i) => hi[i] - lo[i] > TOL)) return { k, s, plane: pa, lo, hi, others };
      }
    return null;
  }

  /** One joint between a (this part) and m (its mate), both placed. Changes both shapes; returns its facts and checks. */
  function makeJoint(a: Part, m: Part, j: CadJoint, extra: Part[]): { facts: CadJointFacts; checks: CadCheck[] } {
    const A = a.box0,
      B = m.box0;
    const checks: CadCheck[] = [];
    const label = `${j.kind.replace("_", " ")} ${a.name} into ${m.name}`;
    const volA0 = vol(a.shape),
      volB0 = vol(m.shape);
    const facts = (sizes: CadJointFacts["sizes"]): CadJointFacts => ({ part: a.name, mate: m.name, kind: j.kind, sizes });

    if (j.kind === "tenon" || j.kind === "housing" || j.kind === "dowels" || j.kind === "groove") {
      const c = contact(A, B);
      if (!c) throw new CadError(j.kind === "groove" ? `${a.name} isn't against ${m.name}'s inside edge (it stops short of it or runs into it); place it touching that edge, as it looks finished, and the groove takes its edge.` : `${a.name} doesn't touch ${m.name} end-on; place it so its end butts against ${m.name}'s face.`);
      const { k, s, plane } = c;
      const depthB = ext(B, k); // how far the mate goes the way the joint goes in
      const [i1, i2] = c.others;
      // the member's thickness is its thinner side across the joint
      const t = ext(A, i1) <= ext(A, i2) ? i1 : i2;
      const w = t === i1 ? i2 : i1;
      if (j.kind === "groove") return panelGroove(a, m, j, { k, s, plane, t, w, depthB, label, checks, facts, volA0, volB0 });
      if (j.kind === "tenon") {
        const type = j.type ?? "blind";
        const tc = (A.min[t] + A.max[t]) / 2;
        // a panel groove in the mate where the tenon goes in, lined up with it: the mortise is cut in the groove, so the
        // tenon is the groove's width unless it says otherwise, and a haunch fills the groove's end
        const mateGroove = m.grooves.find((G) => Math.abs((s > 0 ? G.min[k] : G.max[k]) - plane) < TOL && G.min[t] < tc && G.max[t] > tc && G.min[w] < c.hi[w] && G.max[w] > c.lo[w]);
        const grooveThick = mateGroove && Math.abs((mateGroove.min[t] + mateGroove.max[t]) / 2 - tc) < TOL && ext(mateGroove, t) <= ext(A, t) - 6 ? ext(mateGroove, t) : undefined;
        const thick = j.thick ?? grooveThick ?? Math.max(6, Math.round(ext(A, t) / 3));
        if (thick >= ext(A, t)) throw new CadError(`A ${mm(thick)} tenon is as thick as ${a.name} or thicker (${mm(ext(A, t))}); give a thinner one (thick), a third of the rail is usual.`);
        let len = type === "through" ? depthB : (j.length ?? Math.round((2 * depthB) / 3));
        const tenonBox = (length: number): Box => {
          const min = [0, 0, 0] as V3,
            max = [0, 0, 0] as V3;
          min[k] = s > 0 ? plane : plane - length;
          max[k] = s > 0 ? plane + length : plane;
          min[t] = tc - thick / 2;
          max[t] = tc + thick / 2;
          min[w] = c.lo[w];
          max[w] = c.hi[w];
          return { min, max };
        };
        // a tenon that would meet one already in the mate (two aprons into a leg): a default one stops 2 short of it
        for (const mo of m.mortises) {
          if (type !== "blind" || !overlapBox(tenonBox(len), mo)) continue;
          const end = s > 0 ? mo.min[k] - 2 : mo.max[k] + 2;
          const shorter = Math.floor(Math.abs(end - plane));
          if (j.length !== undefined) throw new CadError(`${a.name}'s ${mm(len)} tenon would meet ${mo.by}'s tenon inside ${m.name}; make it ${shorter} or shorter, or leave length out and it is shortened to clear.`);
          if (shorter < 15) throw new CadError(`${a.name}'s tenon would meet ${mo.by}'s tenon inside ${m.name}; move one of them or give each a length.`);
          a.notes.push(`tenon into ${m.name} shortened to ${shorter} to clear the other tenon`);
          len = shorter;
        }
        if (len > depthB + TOL) throw new CadError(`A ${mm(len)} tenon is longer than ${m.name} is deep (${mm(depthB)}); make it through or shorter.`);
        if (tc - thick / 2 < B.min[t] + 3 || tc + thick / 2 > B.max[t] - 3) throw new CadError(`The mortise would break out of ${m.name}'s face: ${a.name} sits too near its edge for a ${mm(thick)} tenon; centre it on ${m.name} or give a thinner tenon (thick).`);
        // shoulders: at a corner (the member flush with the mate's end) a quarter of the width, at least 12, so the
        // mortise can't run out of the end; elsewhere a ninth, at least 5; on an edge with a panel groove, at least the
        // groove's depth (the tenon starts beyond it). A haunched tenon has none on the side at the mate's end: its
        // outer third there is the haunch, cut back short, which keeps the mortise in from the end.
        const wlo = c.lo[w],
          whi = c.hi[w];
        const width = whi - wlo;
        const atEnd = (edge: number, end: number) => Math.abs(edge - end) < TOL;
        const lowEnd = atEnd(wlo, B.min[w]),
          highEnd = atEnd(whi, B.max[w]);
        const haunched = j.haunch !== undefined;
        if (haunched && !lowEnd && !highEnd) throw new CadError(`A haunch is for a rail at the end of its mate (a door's top or bottom rail); ${a.name} isn't at ${m.name}'s end, so leave haunch out.`);
        const outerHigh = haunched && highEnd,
          outerLow = haunched && !highEnd && lowEnd;
        const grooveOn = (edge: number, low: boolean) => Math.max(0, ...a.grooves.filter((G) => Math.abs((low ? G.min[w] : G.max[w]) - edge) < TOL).map((G) => ext(G, w)));
        const shoulder = (edge: number, end: boolean, outer: boolean, low: boolean) => (outer ? 0 : Math.max(end ? Math.max(12, Math.round(width / 4)) : Math.max(5, Math.round(width / 9)), grooveOn(edge, low)));
        const shLo = j.shoulders?.[0] ?? shoulder(wlo, lowEnd, outerLow, true);
        const shHi = j.shoulders?.[1] ?? shoulder(whi, highEnd, outerHigh, false);
        if (width - shLo - shHi < 10) throw new CadError(`The shoulders leave less than 10 mm of tenon on ${a.name}; give smaller shoulders.`);
        const tb = tenonBox(len);
        tb.min[w] = wlo + shLo;
        tb.max[w] = whi - shHi;
        // the haunch: the outer third of the tenon, as thick as it, standing out its own length from the shoulder
        let hb: Box | null = null;
        let hw = 0,
          hl = 0;
        if (haunched) {
          hw = Math.round((tb.max[w] - tb.min[w]) / 3);
          hl = j.haunch === true ? (mateGroove ? ext(mateGroove, k) : 10) : (j.haunch as number);
          if (hl >= len - TOL) throw new CadError(`${a.name}'s haunch (${mm(hl)}) must be shorter than its tenon (${mm(len)}); give a shorter haunch, or a longer tenon.`);
          hb = { min: [...tb.min] as V3, max: [...tb.max] as V3 };
          if (s > 0) hb.max[k] = plane + hl;
          else hb.min[k] = plane - hl;
          if (outerHigh) (hb.min[w] = tb.max[w] - hw), (tb.max[w] -= hw);
          else (hb.max[w] = tb.min[w] + hw), (tb.min[w] += hw);
          if (tb.max[w] - tb.min[w] < 10) throw new CadError(`The haunch and shoulders leave less than 10 mm of tenon on ${a.name}; give smaller shoulders.`);
        }
        const cutters = hb ? [tb, hb] : [tb];
        const want = expectCut(m, cutters);
        const haunchTakes = hb ? expectCut(m, [hb]) : 0;
        let tenon = boxOf(tb.min, tb.max);
        if (hb) {
          const h = boxOf(hb.min, hb.max);
          tenon = swap(tenon, tenon.fuse(h));
          h.delete();
        }
        const tenonVol = vol(tenon);
        m.mortises.push({ ...tb, by: a.name });
        if (hb) m.mortises.push({ ...hb, by: a.name });
        a.shape = swap(a.shape, a.shape.fuse(tenon));
        m.shape = swap(m.shape, m.shape.cut(tenon));
        tenon.delete();
        m.removed.push(...cutters);
        a.extent = union(a.extent, hb ? union(tb, hb) : tb);
        const tw = r3(tb.max[w] - tb.min[w]);
        a.added.push({ axis: k, mm: len, what: `${haunched ? "haunched " : ""}${type} tenon ${mm(thick)} x ${mm(tw)} x ${mm(len)}${hb ? `, haunch ${mm(hw)} x ${mm(hl)}` : ""}` });
        feat(a, ownBox(a, tb), { k: "tenon", mate: m.name, type, thick: r3(thick), width: tw, length: r3(len), shoulders: [r3(shLo), r3(shHi)], ...(hb ? { haunch: { box: ownBox(a, hb)!, width: r3(hw), length: r3(hl) } } : {}) });
        feat(m, ownBox(m, tb), { k: "mortise", by: a.name, depth: r3(len) });
        // (the haunch's slot, unless the groove already took all of it)
        if (hb && haunchTakes > 0.5) feat(m, ownBox(m, hb), { k: "haunch", by: a.name, depth: r3(hl) });
        const took = volB0 - vol(m.shape),
          gained = vol(a.shape) - volA0;
        const inGroove = Math.abs(want - boxVol(tb) - (hb ? boxVol(hb) : 0)) > 1e-6;
        checks.push({ joint: label, check: inGroove ? "the mortise took out exactly the tenon, less what the groove had taken" : "the mortise took out exactly the tenon", got: r3(took), want: r3(want), ok: Math.abs(took - want) < 1 });
        checks.push({ joint: label, check: "the rail gained exactly the tenon", got: r3(gained), want: r3(tenonVol), ok: Math.abs(gained - tenonVol) < 1 });
        if (type === "through") {
          const far = s > 0 ? B.max[k] : B.min[k];
          const end = s > 0 ? a.extent.max[k] : a.extent.min[k];
          checks.push({ joint: label, check: "the through tenon finishes flush with the far face", got: r3(end - far), want: 0, ok: Math.abs(end - far) < 1e-6 });
        }
        return { facts: facts({ type, thick, width: tw, length: len, shoulders: [shLo, shHi], ...(hb ? { haunch: [hw, hl] } : {}) }), checks };
      }
      if (j.kind === "housing") {
        const depth = j.depth ?? Math.max(3, Math.round(depthB / 3));
        if (depth >= depthB - 3) throw new CadError(`A ${mm(depth)} housing leaves less than 3 mm of ${m.name}; make it shallower.`);
        const min = [...c.lo] as V3,
          max = [...c.hi] as V3;
        min[k] = s > 0 ? plane : plane - depth;
        max[k] = s > 0 ? plane + depth : plane;
        if (j.stopped) {
          // it stops short of the mate's front (low y), so the joint doesn't show from the front
          if (k === 1) throw new CadError(`A stopped housing stops short of ${m.name}'s front, so ${a.name} has to meet ${m.name} from the side, not from the front or back.`);
          min[1] = Math.max(min[1], B.min[1] + j.stopped);
          if (max[1] - min[1] < 1) throw new CadError(`Stopped ${mm(j.stopped)} short of the front leaves nothing of ${a.name} in the housing; stop it less.`);
        }
        const fill = boxOf(min, max);
        const fillVol = expectCut(m, [{ min, max }]);
        a.shape = swap(a.shape, a.shape.fuse(fill));
        m.shape = swap(m.shape, m.shape.cut(fill));
        fill.delete();
        m.removed.push({ min, max });
        a.extent = union(a.extent, { min, max });
        a.added.push({ axis: k, mm: depth, what: `housed ${mm(depth)} deep${j.stopped ? `, stopped ${mm(j.stopped)} from the front` : ""}` });
        feat(a, ownBox(a, { min, max }), { k: "housed", mate: m.name, depth: r3(depth), stopped: r3(j.stopped ?? 0) });
        feat(m, ownBox(m, { min, max }), { k: "housing", by: a.name, depth: r3(depth), stopped: r3(j.stopped ?? 0) });
        const took = volB0 - vol(m.shape);
        checks.push({ joint: label, check: "the housing took out exactly the shelf's end", got: r3(took), want: r3(fillVol), ok: Math.abs(took - fillVol) < 1 });
        return { facts: facts({ depth, stopped: j.stopped ?? 0 }), checks };
      }
      // dowels: holes across the joint, half in each part; the dowels are parts of their own
      const d = j.d ?? 8,
        L = j.length ?? 40,
        step = j.step ?? 32;
      const span = c.hi[w] - c.lo[w];
      const n = j.count ?? Math.max(2, Math.floor((span - 2 * 16) / step) + 1);
      if (L / 2 > depthB - 3) throw new CadError(`Dowels ${mm(L)} long go too far into ${m.name} (${mm(depthB)} deep); use shorter dowels (length).`);
      if (L / 2 > ext(A, k) - 3) throw new CadError(`Dowels ${mm(L)} long go too far into ${a.name} (${mm(ext(A, k))} long); use shorter dowels (length).`);
      if (d > ext(A, t) - 6) throw new CadError(`Dowels ${mm(d)} across need ${a.name} thicker than ${mm(d + 6)} (it is ${mm(ext(A, t))}); use thinner dowels (d).`);
      if ((n - 1) * step + d > span - 4) throw new CadError(`${n} dowels at ${mm(step)} don't fit across ${a.name}'s ${mm(span)}; use fewer (count) or a smaller step.`);
      const tc = (A.min[t] + A.max[t]) / 2;
      const wmid = (c.lo[w] + c.hi[w]) / 2;
      const pins: Shape[] = [];
      for (let q = 0; q < n; q++) {
        const at = [0, 0, 0] as V3;
        at[k] = plane - (s * L) / 2;
        at[t] = tc;
        at[w] = wmid + (q - (n - 1) / 2) * step;
        const dir = [0, 0, 0] as V3;
        dir[k] = s;
        pins.push(R.makeCylinder(d / 2, L, at, dir));
      }
      const holes = R.makeCompound(pins.map((p) => p.clone()) as Replicad.AnyShape[]) as unknown as Shape;
      a.shape = swap(a.shape, a.shape.cut(holes));
      m.shape = swap(m.shape, m.shape.cut(holes));
      holes.delete();
      const per = Math.PI * (d / 2) ** 2 * (L / 2);
      const tookA = volA0 - vol(a.shape),
        tookB = volB0 - vol(m.shape);
      checks.push({ joint: label, check: `${n} holes in each part take out ${n} x pi r² x half the dowel`, got: [r3(tookA), r3(tookB)], want: r3(n * per), ok: Math.abs(tookA - n * per) < 1 && Math.abs(tookB - n * per) < 1 });
      // a dowel stays where it was made (the model before an arrangement's place), so its frame is just that place
      const placed = a.src?.place ? xf([0, 0, a.src.place.turn], a.src.place.at) : IDENTITY;
      // each part's hole for each dowel, for the drawings: half the dowel, from the face where they meet
      for (let q = 0; q < n; q++)
        for (const [part, sign] of [
          [a, -s],
          [m, s],
        ] as const) {
          const lo = [0, 0, 0] as V3,
            hi = [0, 0, 0] as V3;
          lo[k] = Math.min(plane, plane + (sign * L) / 2);
          hi[k] = Math.max(plane, plane + (sign * L) / 2);
          lo[t] = tc - d / 2;
          hi[t] = tc + d / 2;
          lo[w] = wmid + (q - (n - 1) / 2) * step - d / 2;
          hi[w] = lo[w] + d;
          feat(part, ownBox(part, { min: lo, max: hi }), { k: "hole", axis: ownAxisOf(part, k), d: r3(d), depth: r3(L / 2), dowel: true });
        }
      pins.forEach((pin, q) => {
        const b = bb(pin);
        extra.push({ id: `${a.id}~${m.id}~dowel${q + 1}`, name: `Dowel ${mm(d)} x ${mm(L)}`, material: "hardwood", made: "dowel", shape: pin, box0: b, extent: b, stockSize: [ext(b, 0), ext(b, 1), ext(b, 2)], stockVolume: vol(pin), added: [], notes: ["fluted dowel"], feats: [], mortises: [], removed: [], grooves: [], growth: [], grain: AX[k], apart: a.apart, frame: placed, place: a.place });
      });
      return { facts: facts({ d, length: L, count: n, step }), checks };
    }

    // half lap and through dovetail: both parts run to the outside and cross
    const I = overlapBox(A, B);
    if (!I) throw new CadError(`${a.name} and ${m.name} don't overlap; for a ${j.kind.replace("_", " ")} place both running to the outside so they cross at the joint.`);
    const Ivol = ext(I, 0) * ext(I, 1) * ext(I, 2);
    if (j.kind === "mitre") return mitre(a, m, j, I, extra, { label, checks, facts, volA0, volB0 });
    if (j.kind === "half_lap") {
      // the lap is across the axis both parts are wholly through where they cross (their common thickness)
      const t = [0, 1, 2].find((k) => Math.abs(ext(I, k) - ext(A, k)) < TOL && Math.abs(ext(I, k) - ext(B, k)) < TOL);
      if (t === undefined) throw new CadError(`For a half lap ${a.name} and ${m.name} must be the same thickness where they cross.`);
      const mid = (I.min[t] + I.max[t]) / 2;
      const half = (upper: boolean) => {
        const min = [...I.min] as V3,
          max = [...I.max] as V3;
        if (upper) min[t] = mid;
        else max[t] = mid;
        return boxOf(min, max);
      };
      // this part is the lower one: its upper half of the crossing goes, and the mate's lower half
      const up = half(true),
        down = half(false);
      feat(a, ownBox(a, bb(up)), { k: "lap", by: m.name, depth: r3(ext(I, t) / 2) });
      feat(m, ownBox(m, bb(down)), { k: "lap", by: a.name, depth: r3(ext(I, t) / 2) });
      const halfBox = (upper: boolean): Box => ({ min: I.min.map((v, i) => (upper && i === t ? mid : v)) as V3, max: I.max.map((v, i) => (!upper && i === t ? mid : v)) as V3 });
      a.removed.push(halfBox(true));
      m.removed.push(halfBox(false));
      a.shape = swap(a.shape, a.shape.cut(up));
      m.shape = swap(m.shape, m.shape.cut(down));
      up.delete();
      down.delete();
      const tookA = volA0 - vol(a.shape),
        tookB = volB0 - vol(m.shape);
      checks.push({ joint: label, check: "each part loses half the crossing", got: [r3(tookA), r3(tookB)], want: r3(Ivol / 2), ok: Math.abs(tookA - Ivol / 2) < 1 && Math.abs(tookB - Ivol / 2) < 1 });
      return { facts: facts({ lap: r3(ext(I, t) / 2), axis: AX[t] }), checks };
    }
    // through dovetail: this part has the tails, the mate the pins
    const ka = [0, 1, 2].find((k) => ext(A, k) > ext(I, k) + TOL); // the tail board's length
    const kb = [0, 1, 2].find((k) => ext(B, k) > ext(I, k) + TOL); // the pin board's length
    if (ka === undefined || kb === undefined || ka === kb) throw new CadError(`For a dovetail ${a.name} and ${m.name} must meet at a corner, both running to the outside.`);
    const w = 3 - ka - kb;
    if (Math.abs(ext(I, w) - ext(A, w)) > TOL || Math.abs(ext(I, w) - ext(B, w)) > TOL) throw new CadError(`Dovetailed boards must be the same width at the corner; ${a.name} and ${m.name} aren't.`);
    const W = ext(I, w),
      Tb = ext(I, ka); // the pin board's thickness: how deep the tails go
    const endAtMin = A.max[ka] > I.max[ka] + TOL; // the tail board carries on past the corner towards +ka
    const n = j.tails ?? Math.max(1, Math.round(W / 60));
    const slope = j.slope ?? 7;
    const pitch = W / n;
    // half-blind (lapped): the pin board keeps lap on its outside face; the tails start that far in, so the tail board,
    // placed running to the outside as for a through dovetail, comes out shorter by it
    const lap = j.lap === undefined ? 0 : j.lap === true ? Math.max(5, Math.round(Tb / 4)) : j.lap;
    if (lap && Tb - lap < 6 - 1e-9) throw new CadError(`A ${mm(lap)} lap leaves the tails less than 6 mm into ${m.name} (${mm(Tb)} thick); give a smaller lap, or leave it out for through dovetails.`);
    const deep = Tb - lap;
    const p = j.pin ?? Math.max(6, Math.round(pitch / 4)); // the pins' narrow width, at the tails' end
    const tw0 = pitch - p,
      tw1 = tw0 - (2 * deep) / slope;
    if (tw1 < 4) throw new CadError(`The tails would be too narrow at the baseline; use fewer tails or a shallower slope (a bigger number than ${mm(slope)}).`);
    const tails: Shape[] = [];
    for (let q = 0; q < n; q++) {
      const cv = I.min[w] + (q + 0.5) * pitch;
      // the outline in (depth from the pin board's outside face, across the width), pushed through the tail board's
      // thickness: from the lap (0 for through dovetails) to the baseline
      const uv: [number, number][] = [
        [lap, cv - tw0 / 2],
        [Tb, cv - tw1 / 2],
        [Tb, cv + tw1 / 2],
        [lap, cv + tw0 / 2],
      ];
      const P3 = ([u, v]: [number, number]): V3 => {
        const x = [0, 0, 0] as V3;
        x[ka] = endAtMin ? I.min[ka] + u : I.max[ka] - u;
        x[w] = v;
        x[kb] = I.min[kb];
        return x;
      };
      const face = R.makePolygon(uv.map(P3));
      const dir = [0, 0, 0] as V3;
      dir[kb] = ext(I, kb);
      tails.push(R.basicFaceExtrusion(face, new R.Vector(dir)));
      face.delete();
    }
    const tailSet = R.makeCompound(tails as Replicad.AnyShape[]) as unknown as Shape;
    const corner = boxOf(I.min, I.max);
    const pinsShape = corner.cut(tailSet);
    const tailVol = vol(tailSet);
    // what earlier box-shaped cuts (a drawer bottom's grooves run through the corner) already took there, worked out
    // from those boxes and the tails alone: the tail board then loses less of the corner, the pin board less of the tails
    const inTails = (G: Box) => {
      const g = boxOf(G.min, G.max);
      const v = overlapVol(g, tailSet);
      g.delete();
      return v;
    };
    const gone = (part: Part) => part.removed.map((G) => overlapBox(G, I)).filter((x): x is Box => !!x);
    const goneA = gone(a).reduce((v, G) => v + boxVol(G) - inTails(G), 0),
      goneB = gone(m).reduce((v, G) => v + inTails(G), 0);
    a.shape = swap(a.shape, a.shape.cut(pinsShape));
    m.shape = swap(m.shape, m.shape.cut(tailSet));
    for (const x of [tailSet, corner, pinsShape, ...tails]) x.delete();
    const half = lap ? { lap: r3(lap), depth: r3(deep) } : {};
    // (half-blind: the tails and their sockets run from the lap to the baseline, not the whole corner)
    const tailsBox: Box = { min: [...I.min] as V3, max: [...I.max] as V3 };
    if (endAtMin) tailsBox.min[ka] += lap;
    else tailsBox.max[ka] -= lap;
    feat(a, ownBox(a, tailsBox), { k: "dovetail", mate: m.name, role: "tails", tails: n, slope: `1:${mm(slope)}`, ...half });
    feat(m, ownBox(m, tailsBox), { k: "dovetail", mate: a.name, role: "pins", tails: n, slope: `1:${mm(slope)}`, ...half });
    if (lap) {
      a.notes.push(`half-blind dovetails, ${mm(lap)} short of ${m.name}'s face`);
      m.notes.push(`half-blind dovetail sockets ${mm(deep)} deep, lap ${mm(lap)}`);
    }
    const tookA = volA0 - vol(a.shape),
      tookB = volB0 - vol(m.shape);
    const earlier = goneA + goneB > 1e-6 ? ", less what the grooves had taken" : "";
    checks.push({ joint: label, check: `the tails and pins fill the corner exactly${earlier}`, got: r3(tookA + tookB), want: r3(Ivol - goneA - goneB), ok: Math.abs(tookA + tookB - (Ivol - goneA - goneB)) < 1 });
    checks.push({ joint: label, check: `the pin board lost exactly the tails${earlier}`, got: r3(tookB), want: r3(tailVol - goneB), ok: Math.abs(tookB - (tailVol - goneB)) < 1 });
    return { facts: facts({ tails: n, slope: `1:${mm(slope)}`, pin_narrow: p, tail_wide: r3(tw0), tail_narrow: r3(tw1), depth: r3(deep), ...(lap ? { lap: r3(lap) } : {}) }), checks };
  }

  type JointCtx = { label: string; checks: CadCheck[]; facts: (sizes: CadJointFacts["sizes"]) => CadJointFacts; volA0: number; volB0: number };

  /** A piece made in its own frame, turned deg about the model's axis w and moved so its own middle lands at C: the
   *  shape in the model, and the turn and move that take its own frame there (a made part's rot and at). */
  function turnedPiece(own: Shape, ownMid: V3, w: number, deg: number, C: V3) {
    const rot = [0, 0, 0] as V3;
    rot[w] = deg;
    const m = apply({ r: rotation(rot), t: [0, 0, 0] }, ownMid);
    const at: V3 = [C[0] - m[0], C[1] - m[1], C[2] - m[2]];
    return { shape: turn(own, rot).translate([at[0], at[1], at[2]]) as Shape, rot, at };
  }

  /**
   * A mitre: two parts at right angles, both placed running out to the outside corner, so they cross in a square there
   * (I). Each is cut on the line from the square's inside corner to its outside corner, across the third way: across the
   * width for a frame (a picture frame, a face frame), through the thickness for a box corner. Equal widths give 45°;
   * unequal ones the true angle, corner to corner. Each keeps the half of the square on its own side of the line, so
   * its length is to the long point. Dowels or a loose spline across it are set square to the mitre face, half in each.
   */
  function mitre(a: Part, m: Part, j: Extract<CadJoint, { kind: "mitre" }>, I: Box, extra: Part[], x: JointCtx): { facts: CadJointFacts; checks: CadCheck[] } {
    const A = a.box0,
      B = m.box0;
    const beyond = (P: Box, k: number) => [P.min[k] < I.min[k] - TOL, P.max[k] > I.max[k] + TOL];
    const over = (P: Box, k: number) => ext(P, k) - ext(I, k);
    const longest = (P: Box) => [0, 1, 2].reduce((b, k) => (over(P, k) > over(P, b) ? k : b), 0);
    const corner = () => new CadError(`For a mitre ${a.name} and ${m.name} must meet at a corner, each running out to it and stopping there (their ends cross in a square); place them so, or use another joint.`);
    const ka = longest(A),
      kb = longest(B);
    if (ka === kb || over(A, ka) <= TOL || over(B, kb) <= TOL) throw corner();
    const w = 3 - ka - kb;
    if (beyond(A, w).some(Boolean) || beyond(B, w).some(Boolean)) {
      const word = ext(A, w) <= Math.min(ext(A, ka), ext(A, kb)) + TOL ? "thickness" : "width";
      throw new CadError(`Mitred parts must be the same ${word} and flush where they meet; ${a.name} is ${mm(ext(A, w))} and ${m.name} ${mm(ext(B, w))} there, or one is set back.`);
    }
    if (beyond(A, kb).some(Boolean) || beyond(B, ka).some(Boolean) || beyond(A, ka).every(Boolean) || beyond(B, kb).every(Boolean)) throw corner();
    const sa = beyond(A, ka)[1] ? 1 : -1,
      sb = beyond(B, kb)[1] ? 1 : -1;
    // the square's outside corner (where both parts' outer edges meet) and its inside corner, in (ka, kb)
    const O: [number, number] = [sa > 0 ? I.min[ka] : I.max[ka], sb > 0 ? I.min[kb] : I.max[kb]];
    const Q: [number, number] = [sa > 0 ? I.max[ka] : I.min[ka], sb > 0 ? I.max[kb] : I.min[kb]];
    const H = ext(I, w);
    const pt = (u: number, v: number, z = I.min[w]): V3 => {
      const p = [0, 0, 0] as V3;
      p[ka] = u;
      p[kb] = v;
      p[w] = z;
      return p;
    };
    const prism = (pts: [number, number][]) => {
      const face = R.makePolygon(pts.map(([u, v]) => pt(u, v)));
      const dir = [0, 0, 0] as V3;
      dir[w] = H;
      const s = R.basicFaceExtrusion(face, new R.Vector(dir)) as unknown as Shape;
      face.delete();
      return s;
    };
    // each gives up the triangle on the other's side of the line
    const offA = prism([O, [O[0], Q[1]], Q]),
      offB = prism([O, [Q[0], O[1]], Q]);
    const how: "frame" | "box" = ext(A, w) <= Math.min(ext(A, ka), ext(A, kb)) + TOL ? "frame" : "box";
    const angA = (Math.atan2(ext(I, ka), ext(I, kb)) * 180) / Math.PI,
      angB = 90 - angA;
    // what earlier box-shaped cuts there (a panel groove run through) already took, from those boxes and the triangles
    const gone = (part: Part, off: Shape) =>
      part.removed.reduce((v, G0) => {
        const G = overlapBox(G0, I);
        if (!G) return v;
        const g = boxOf(G.min, G.max);
        const took = overlapVol(g, off);
        g.delete();
        return v + took;
      }, 0);
    const goneA = gone(a, offA),
      goneB = gone(m, offB);
    a.shape = swap(a.shape, a.shape.cut(offA));
    m.shape = swap(m.shape, m.shape.cut(offB));
    offA.delete();
    offB.delete();

    // dowels or a spline across the mitre, square to its face, half in each part
    const D = Math.hypot(ext(I, ka), ext(I, kb));
    const g = Math.max(ext(I, ka) / ext(I, kb), ext(I, kb) / ext(I, ka)); // how fast the outside edges close on the line
    const a2 = (w + 1) % 3,
      b2 = (w + 2) % 3;
    const along = [0, 0, 0] as V3;
    along[ka] = (Q[0] - O[0]) / D;
    along[kb] = (Q[1] - O[1]) / D;
    const deg = (Math.atan2(along[b2], along[a2]) * 180) / Math.PI; // the turn about w taking own a2 along the mitre
    const on = (s: number, z: number) => pt(O[0] + along[ka] * s, O[1] + along[kb] * s, z);
    const zMid = I.min[w] + H / 2;
    const tMin = Math.min(...[0, 1, 2].map((k) => ext(A, k)), ...[0, 1, 2].map((k) => ext(B, k)));
    const placed = a.src?.place ? xf([0, 0, a.src.place.turn], a.src.place.at) : IDENTITY;
    const pieces: { made: CadMade; name: string; material: ModelMaterial; shape: Shape; rot: V3; at: V3; size: V3; notes: string[] }[] = [];
    const sizes: CadJointFacts["sizes"] = {};
    let strong: Pick<Extract<CadFeat, { k: "mitre" }>, "dowels" | "spline"> = {};
    if (j.spline) {
      const t = j.thick ?? Math.max(3, Math.round(tMin / 4));
      let dep: number, own: V3;
      if (how === "frame") {
        // along the mitre, stopped clear of both corners (where the outside edges close in on it), across the thickness
        if (t > H - 6 + 1e-9) throw new CadError(`A ${mm(t)} spline is too thick for ${mm(H)} parts: it needs 3 mm either side; give a thinner one (thick).`);
        const most = Math.floor(((D - 10) / 2 - 2) / g);
        dep = j.depth ?? Math.min(10, most);
        if (dep > most + 1e-9 || (j.depth === undefined && dep < 3)) throw new CadError(j.depth === undefined ? `This mitre (${mm(r3(D))} long) is too short for a spline; use dowels, or none.` : `A spline ${mm(dep)} deep leaves too little of it along this ${mm(Math.round(D * 10) / 10)} mitre (it stops clear of both corners); make it ${most} deep or less (depth).`);
        const Ls = Math.floor(D - 2 * (dep * g + 2));
        own = [0, 0, 0];
        own[a2] = Ls;
        own[b2] = 2 * dep;
        own[w] = t;
      } else {
        // a box corner: along the joint, stopped 10 short of each end; across the mitre face at its middle
        const Ls = H - 20;
        if (Ls < 20) throw new CadError(`This mitre is too short (${mm(H)}) for a spline stopped 10 from each end; use none, or dowels.`);
        const most = Math.floor((D / 2 - t / 2 - 2) / g);
        dep = j.depth ?? Math.min(10, most);
        if (dep > most + 1e-9 || (j.depth === undefined && dep < 3)) throw new CadError(j.depth === undefined ? `${a.name} and ${m.name} are too thin for a ${mm(t)} spline across this mitre; give a thinner one (thick), or none.` : `A spline ${mm(dep)} deep would break out of the boards' faces at this mitre; make it ${most} deep or less (depth).`);
        own = [0, 0, 0];
        own[a2] = t;
        own[b2] = 2 * dep;
        own[w] = Ls;
      }
      const Ls = how === "frame" ? own[a2] : own[w];
      const p = turnedPiece(boxOf([0, 0, 0], own), [own[0] / 2, own[1] / 2, own[2] / 2], w, deg, on(D / 2, zMid));
      const text = `${mm(t)} x ${mm(2 * dep)} x ${mm(Ls)}`;
      pieces.push({ made: "spline", name: `Spline ${text}`, material: a.material, ...p, size: own, notes: ["loose spline, grain across the joint"] });
      sizes.spline = text;
      strong = { spline: { thick: r3(t), depth: r3(dep), length: r3(Ls) } };
    } else if (j.dowels) {
      const n = j.dowels;
      const d = j.d ?? (tMin < 20 ? 6 : 8),
        r = d / 2;
      let h: number;
      const at: [number, number][] = [];
      if (how === "frame") {
        // along the mitre, clear of both corners, in the middle of the thickness
        if (d > H - 6 + 1e-9) throw new CadError(`Dowels ${mm(d)} across need parts thicker than ${mm(d + 6)} (these are ${mm(H)}); use thinner dowels (d).`);
        const most = Math.floor(((D - (n - 1) * (d + 4)) / 2 - r - 2) / g);
        h = j.length !== undefined ? j.length / 2 : Math.min(20, most);
        if (j.length === undefined && h < 8) throw new CadError(`This mitre (${mm(Math.round(D * 10) / 10)} long) is too short for ${n} dowel${n > 1 ? "s" : ""}; use fewer, or a spline.`);
        if (h > most + 1e-9) throw new CadError(`${n} dowel${n > 1 ? "s" : ""} ${mm(2 * h)} long don't fit along this ${mm(Math.round(D * 10) / 10)} mitre; use fewer or shorter ones (length ${2 * most} at most).`);
        const e = h * g + r + 2;
        for (let q = 0; q < n; q++) at.push([n === 1 ? D / 2 : e + (q * (D - 2 * e)) / (n - 1), zMid]);
      } else {
        // a box corner: in the middle of the mitre face, spread along the joint
        const most = Math.floor((D / 2 - r - 2) / g);
        h = j.length !== undefined ? j.length / 2 : Math.min(20, most);
        if (j.length === undefined && h < 8) throw new CadError(`Dowels across this mitre would go only ${Math.max(0, most)} into each board; use a spline instead.`);
        if (h > most + 1e-9) throw new CadError(`Dowels ${mm(2 * h)} long would break out of the boards' faces at this mitre; use shorter ones (length ${2 * most} at most), or a spline.`);
        if (H / n < d + 4) throw new CadError(`${n} dowels don't fit along this ${mm(H)} mitre; use fewer.`);
        for (let q = 0; q < n; q++) at.push([D / 2, I.min[w] + (H * (q + 0.5)) / n]);
      }
      const axis = [0, 0, 0] as V3;
      axis[b2] = 1;
      const mid = [0, 0, 0] as V3;
      mid[b2] = h;
      const size = [d, d, d] as V3;
      size[b2] = 2 * h;
      for (const [s, z] of at) {
        const p = turnedPiece(R.makeCylinder(r, 2 * h, [0, 0, 0], axis) as unknown as Shape, mid, w, deg, on(s, z));
        pieces.push({ made: "dowel", name: `Dowel ${mm(d)} x ${mm(2 * h)}`, material: "hardwood", ...p, size, notes: ["fluted dowel"] });
      }
      Object.assign(sizes, { count: n, d, length: r3(2 * h) });
      strong = { dowels: { n, d: r3(d), depth: r3(h) } };
    }
    // each piece wholly in the two parts (the defaults always are; given sizes are checked)
    let pieceVol = 0;
    for (const p of pieces) {
      const v = vol(p.shape);
      pieceVol += v;
      if (overlapVol(p.shape, a.shape) + overlapVol(p.shape, m.shape) < v - 0.5) {
        for (const q of pieces) q.shape.delete();
        throw new CadError(`The ${p.made === "spline" ? "spline" : "dowels"} would break out of ${a.name} or ${m.name} at this mitre; make ${p.made === "spline" ? "it shallower (depth) or thinner (thick)" : "them shorter (length) or fewer"}.`);
      }
    }
    if (pieces.length) {
      const slots = R.makeCompound(pieces.map((p) => p.shape.clone()) as Replicad.AnyShape[]) as unknown as Shape;
      a.shape = swap(a.shape, a.shape.cut(slots));
      m.shape = swap(m.shape, m.shape.cut(slots));
      slots.delete();
    }
    pieces.forEach((p, q) => {
      const b = bb(p.shape);
      extra.push({ id: `${a.id}~${m.id}~${p.made}${q + 1}`, name: p.name, material: p.material, made: p.made, shape: p.shape, box0: b, extent: b, stockSize: p.size, stockVolume: vol(p.shape), added: [], notes: p.notes, feats: [], mortises: [], removed: [], grooves: [], growth: [], grain: AX[b2], apart: a.apart, frame: compose(placed, xf(p.rot, p.at)), rot: p.rot, at: p.at, place: a.place });
    });
    const angle = (v: number) => (Math.abs(v - 45) < 0.05 ? "45°" : `${Math.round(v * 10) / 10}° off square`);
    a.notes.push(`mitre ${angle(angA)}, long point`);
    m.notes.push(`mitre ${angle(angB)}, long point`);
    feat(a, ownBox(a, I), { k: "mitre", mate: m.name, angle: Math.round(angA * 10) / 10, along: ownAxisOf(a, ka), cut: r3(ext(I, ka)), how, ...strong });
    feat(m, ownBox(m, I), { k: "mitre", mate: a.name, angle: Math.round(angB * 10) / 10, along: ownAxisOf(m, kb), cut: r3(ext(I, kb)), how, ...strong });
    const tookA = x.volA0 - vol(a.shape),
      tookB = x.volB0 - vol(m.shape);
    const Ivol = boxVol(I);
    const wantA = Ivol / 2 - goneA + pieceVol / 2,
      wantB = Ivol / 2 - goneB + pieceVol / 2;
    const words = `each part loses half the corner square${pieces.length ? ` and half the ${pieces[0].made === "spline" ? "spline" : "dowels"}` : ""}${goneA + goneB > 1e-6 ? ", less what the grooves had taken" : ""}`;
    x.checks.push({ joint: x.label, check: words, got: [r3(tookA), r3(tookB)], want: r3(wantA), ok: Math.abs(tookA - wantA) < 1 && Math.abs(tookB - wantB) < 1 });
    return { facts: x.facts({ how, angle: Math.round(angA * 10) / 10, mate_angle: Math.round(angB * 10) / 10, mitre: Math.round(D * 10) / 10, ...sizes }), checks: x.checks };
  }

  /**
   * A panel in grooves (the joint on the panel, its mate a part of the frame round it): the panel is placed touching the
   * mate's inside edge, as it looks finished; the mate gets a groove its whole length where the panel touches it, as
   * wide as the panel is thick (width) and 10 deep or half the mate's thickness when that is less (depth); the panel
   * grows into it, less the clearance (1). The growth is made once all of a panel's grooves are cut (growPanels), as
   * one rectangle, so its corners come out square in the corners of the grooves. stopped: the groove stops that far
   * short of the mate's ends (one size for both, or [low end, high end] along it: its left, front or bottom end first),
   * so it doesn't show there (a cabinet side's groove for its back, below the bottom); the panel must stay inside it.
   */
  function panelGroove(a: Part, m: Part, j: Extract<CadJoint, { kind: "groove" }>, c: { k: number; s: -1 | 1; plane: number; t: number; w: number; depthB: number } & JointCtx): { facts: CadJointFacts; checks: CadCheck[] } {
    const A = a.box0,
      B = m.box0;
    const { k, s, plane, t, w, depthB } = c;
    const depth = j.depth ?? Math.min(GROOVE_DEPTH, Math.round(depthB / 2));
    if (depth >= depthB - 3) throw new CadError(`A ${mm(depth)} deep groove leaves less than 3 mm of ${m.name} (${mm(depthB)}); make it shallower (depth).`);
    const width = j.width ?? ext(A, t);
    if (width < ext(A, t) - 1e-9) throw new CadError(`A ${mm(width)} wide groove is narrower than ${a.name} is thick (${mm(ext(A, t))}); make it at least as wide, or leave width out.`);
    const clear = j.clearance ?? 1;
    if (clear >= depth) throw new CadError(`A clearance of ${mm(clear)} leaves ${a.name} nothing in a ${mm(depth)} deep groove; make it smaller (1 is usual).`);
    const tc = (A.min[t] + A.max[t]) / 2;
    const G: Box = { min: [0, 0, 0], max: [0, 0, 0] };
    G.min[k] = s > 0 ? plane : plane - depth;
    G.max[k] = s > 0 ? plane + depth : plane;
    G.min[t] = tc - width / 2;
    G.max[t] = tc + width / 2;
    // (stopped short of the mate's ends along it: the ends by the sides they are at, the low one first)
    const stop: [number, number] = j.stopped === undefined ? [0, 0] : typeof j.stopped === "number" ? [j.stopped, j.stopped] : [j.stopped[0], j.stopped[1]];
    const ends: [string, string] = [(["left", "front", "bottom"] as const)[w], (["right", "back", "top"] as const)[w]];
    const stopped = stop[0] > 0 || stop[1] > 0;
    G.min[w] = B.min[w] + stop[0];
    G.max[w] = B.max[w] - stop[1];
    for (const e of [0, 1] as const) {
      // the panel has to sit in the groove: it can't stop before the panel does
      const reach = e === 0 ? A.min[w] - B.min[w] : B.max[w] - A.max[w];
      if (stop[e] > reach + 1e-9) throw new CadError(`The groove in ${m.name} stopped ${mm(stop[e])} short of its ${ends[e]} end would stop before ${a.name} does (${a.name} comes to ${mm(Math.max(0, reach))} from that end); stop it ${mm(Math.max(0, reach))} short at most, or leave stopped out.`);
    }
    if (G.min[t] < B.min[t] + 3 - 1e-9 || G.max[t] > B.max[t] - 3 + 1e-9) throw new CadError(`The groove would break out of ${m.name}'s face: ${a.name} sits within 3 mm of it; place ${a.name} further in (centred is usual), or use a narrower groove (width).`);
    const want = expectCut(m, [G]);
    const cutter = boxOf(G.min, G.max);
    m.shape = swap(m.shape, m.shape.cut(cutter));
    cutter.delete();
    m.removed.push(G);
    m.grooves.push(G);
    a.growth.push({ k, s, mm: depth - clear, depth, clearance: clear, by: m.name, ...(stopped ? { stopped: { w, G, ends, stop, mate: B } } : {}) });
    const length = ext(G, w);
    // (in the drawing, the stops by the mate's own axis that way: how far short of its low and high end there)
    const own = ownBox(m, G),
      ownB = ownBox(m, B);
    const ownStops = own && ownB ? (() => { const x = ownAxisOf(m, w); return [r3(own.min[x] - ownB.min[x]), r3(ownB.max[x] - own.max[x])]; })() : undefined;
    feat(m, own, { k: "groove", by: a.name, depth: r3(depth), width: r3(width), ...(stopped && ownStops ? { stopped: ownStops } : {}) });
    const stopWords = stop[0] === stop[1] ? `stopped ${mm(stop[0])} short of each end` : [0, 1].filter((e) => stop[e] > 0).map((e) => `stopped ${mm(stop[e])} short of its ${ends[e]} end`).join(" and ");
    m.notes.push(stopped ? `groove ${mm(width)} x ${mm(depth)}, ${mm(length)} long, ${stopWords}, for ${a.name}` : `groove ${mm(width)} x ${mm(depth)} its whole length, for ${a.name}`);
    const took = c.volB0 - vol(m.shape);
    const whole = stopped ? "the groove took out its length" : "the groove took out its whole length";
    c.checks.push({ joint: c.label, check: Math.abs(want - boxVol(G)) > 1e-6 ? `${whole}, less what was cut there before` : whole, got: r3(took), want: r3(want), ok: Math.abs(took - want) < 1 });
    return { facts: c.facts({ width, depth, clearance: clear, into: r3(depth - clear), length: r3(length), ...(stopped ? { stopped: [r3(stop[0]), r3(stop[1])], low_end: ends[0], high_end: ends[1] } : {}) }), checks: c.checks };
  }

  /** Each panel grown into its grooves (less the clearance) as one rectangle: its placed box grown on each grooved side. */
  function growPanels(parts: Part[], checks: CadCheck[]) {
    for (const p of parts) {
      if (!p.growth.length) continue;
      const g: Box = { min: [...p.box0.min] as V3, max: [...p.box0.max] as V3 };
      for (const x of p.growth) if (x.s > 0) g.max[x.k] += x.mm;
      else g.min[x.k] -= x.mm;
      // a stopped groove has to take the panel as it grows into its other grooves too (along that groove)
      for (const x of p.growth) {
        if (!x.stopped) continue;
        const { w, G, ends, stop, mate } = x.stopped;
        for (const e of [0, 1] as const) {
          const reach = e === 0 ? g.min[w] - mate.min[w] : mate.max[w] - g.max[w];
          if (e === 0 ? g.min[w] < G.min[w] - 1e-9 : g.max[w] > G.max[w] + 1e-9) throw new CadError(`The groove in ${x.by} stopped ${mm(stop[e])} short of its ${ends[e]} end would stop before ${p.name} does once ${p.name} goes into its other grooves (it comes to ${mm(Math.max(0, reach))} from that end); stop it ${mm(Math.max(0, reach))} short at most, or leave stopped out.`);
        }
      }
      const outer = boxOf(g.min, g.max),
        inner = boxOf(p.box0.min, p.box0.max);
      const ring = outer.cut(inner);
      const before = vol(p.shape);
      p.shape = swap(p.shape, p.shape.fuse(ring));
      for (const s of [outer, inner, ring]) s.delete();
      const gained = vol(p.shape) - before,
        want = boxVol(g) - boxVol(p.box0);
      checks.push({ part: p.name, check: "the panel grew into its grooves, less the clearance, as one rectangle", got: r3(gained), want: r3(want), ok: Math.abs(gained - want) < 1 });
      p.extent = union(p.extent, g);
      for (const x of p.growth) p.added.push({ axis: x.k, mm: x.mm, what: `${mm(x.mm)} into a groove` });
      p.feats.push({ k: "panel", into: p.growth.map((x) => r3(x.mm)), clearance: p.growth.map((x) => r3(x.clearance)), by: p.growth.map((x) => x.by) });
    }
  }

  /* ---------- a whole model ---------- */
  function makePart(p: ModelPart, checks: CadCheck[]): Part {
    const notes: string[] = [];
    const feats: CadFeat[] = [];
    let own = solidOf(p.stock);
    const stockBox = bb(own);
    const stockSize = [0, 1, 2].map((k) => ext(stockBox, k)) as V3;
    const stockVolume = vol(own);
    if (p.profile) own = withProfile(own, stockBox, p.profile, p.name, notes, feats);
    (p.cuts ?? []).forEach((c, i) => {
      const cutter = solidOf(c);
      try {
        own = swap(own, own.cut(cutter));
      } catch {
        throw new CadError(`Cut ${i + 1} on ${p.name} couldn't be made; check its size and place.`);
      } finally {
        cutter.delete();
      }
    });
    for (const e of p.edges ?? []) own = withEdge(own, e, p.name, notes, checks, feats);
    const holes = { n: 0 };
    for (const h of p.holes ?? []) own = withHoles(own, h, p.name, notes, checks, holes, feats);
    let shape = turn(own, p.rot);
    if (p.at) shape = shape.translate([p.at[0], p.at[1], p.at[2]]);
    const box0 = bb(shape);
    const longest = stockSize[0] >= stockSize[1] && stockSize[0] >= stockSize[2] ? "x" : stockSize[1] >= stockSize[2] ? "y" : "z";
    const placeXf = p.place ? xf([0, 0, p.place.turn], p.place.at) : IDENTITY;
    return {
      id: p.id,
      name: p.name,
      material: p.material,
      src: p,
      shape,
      box0,
      extent: box0,
      stockSize,
      stockVolume,
      added: [],
      notes,
      feats,
      mortises: [],
      removed: [],
      grooves: [],
      growth: [],
      grain: p.grain ?? longest,
      apart: p.apart ?? [0, 0, 0],
      frame: compose(placeXf, xf(p.rot, p.at)),
      rot: p.rot,
      at: p.at,
      place: JSON.stringify(p.place ?? null),
    };
  }

  /**
   * Every part made and its joints cut, in the model before an arrangement's place, the whole-model check passed
   * (clashCheck false skips it: a STEP file of a model drawn as plain boards, which may overlap as drawn). Throws
   * CadError with a plain sentence when it can't. The caller frees the parts' shapes.
   */
  function assemble(payload: ModelPayload, clashCheck = true) {
    const t0 = performance.now();
    const checks: CadCheck[] = [];
    const joints: CadJointFacts[] = [];
    const parts: Part[] = [];
    try {
      for (const p of payload.parts) parts.push(makePart(p, checks));
      const byId = new Map(parts.map((x) => [x.id, x]));
      const extra: Part[] = [];
      // panel grooves first (a tenon or dovetail is then cut knowing where they run), then the rest in order
      for (const first of [true, false])
        for (const part of parts)
          for (const j of part.src?.joints ?? []) {
            if ((j.kind === "groove") !== first) continue;
            const mate = byId.get(j.mate);
            if (!mate || mate === part) throw new CadError(`${part.name}'s ${j.kind.replace("_", " ")} names "${j.mate}", which isn't another part.`);
            const r = makeJoint(part, mate, j, extra);
            joints.push(r.facts);
            checks.push(...r.checks);
          }
      growPanels(parts, checks);
      parts.push(...extra);
      // no two finished parts pass into each other (parts of one piece; an arrangement's pieces were each checked)
      const clashes: string[] = [];
      for (let i = 0; i < parts.length && clashCheck; i++)
        for (let k = i + 1; k < parts.length; k++) {
          const A = parts[i],
            B = parts[k];
          if (A.place !== B.place || !overlapBox(A.extent, B.extent)) continue;
          const v = overlapVol(A.shape, B.shape);
          if (v > 1) clashes.push(`${A.name} and ${B.name} pass into each other by about ${Math.round(v)} mm³ once the joints are made`);
        }
      checks.push({ check: "no two finished parts pass into each other", got: clashes.length, want: 0, ok: !clashes.length });
      if (clashes.length) throw new CadError(`${cap(clashes.slice(0, 3).join("; "))}. Place parts so they only meet (a half lap where they cross), or shorten a tenon that meets another.`);
      return { parts, checks, joints, ms: performance.now() - t0 };
    } catch (e) {
      for (const p of parts) p.shape.delete();
      throw e;
    }
  }

  /** A part's shape taken back to its own frame (a dowel made in place has none: it stays where it is in its piece; a
   *  spline or a dowel across a mitre is turned back square). Takes the shape given. */
  function toOwn(part: Part, s: Shape): Shape {
    if (part.at) s = s.translate([-part.at[0], -part.at[1], -part.at[2]]);
    return unturn(s, part.rot);
  }

  /** A part's shape (as assemble leaves it: before an arrangement's place) where it stands in the model, its piece
   *  turned and moved to its place. Takes the shape given. */
  function placed(part: Part, s: Shape): Shape {
    const place = JSON.parse(part.place) as { turn: number; at: Vec3 } | null;
    if (!place) return s;
    if (place.turn) s = swap(s, s.rotate(place.turn, [0, 0, 0], [0, 0, 1]));
    return swap(s, s.translate([place.at[0], place.at[1], place.at[2]]));
  }

  /** Builds the model; throws CadError with a plain sentence when it can't. */
  function build(payload: ModelPayload): CadBuilt {
    const { parts, checks, joints, ms: built } = assemble(payload);
    try {
      // each part back in its own frame: its finished size, volume and mesh
      const t1 = performance.now();
      const out: CadPartData[] = [];
      const arrays: (CadPartArrays | null)[] = [];
      for (const part of parts) {
        const own = toOwn(part, part.shape);
        part.shape = own;
        const b = bb(own);
        const volume = vol(own);
        // what the joints added, along the part's own axes
        const r = rotation(part.rot);
        const ownAxis = (k: number): CadAxis => AX[[0, 1, 2].reduce((best, i) => (Math.abs(r[k * 3 + i]) > Math.abs(r[k * 3 + best]) ? i : best), 0)];
        out.push({
          id: part.id,
          name: part.name,
          material: part.material,
          ...(part.made ? { made: part.made } : {}),
          grain: part.grain,
          frame: [...part.frame.r, ...part.frame.t],
          apart: part.apart,
          size: [r3(ext(b, 0)), r3(ext(b, 1)), r3(ext(b, 2))],
          stock_size: [r3(part.stockSize[0]), r3(part.stockSize[1]), r3(part.stockSize[2])],
          volume: r3(volume),
          stock_volume: r3(part.stockVolume),
          added: part.added.map((x) => ({ axis: ownAxis(x.axis), mm: x.mm, what: x.what })),
          notes: part.notes,
          min: [r3(b.min[0]), r3(b.min[1]), r3(b.min[2])],
          feats: part.feats,
        });
        arrays.push(volume > 1e-6 ? meshOf(own) : null);
      }
      const warnings = checks.filter((c) => !c.ok).map((c) => `${c.joint ?? c.part ?? "The model"}: ${c.check} came out ${JSON.stringify(c.got)} where ${c.want} was expected (another feature may be in the way).`);
      return { model: { v: 1, engine: ENGINE_NAME, parts: out, joints, checks, warnings, ms: { build: r3(built), mesh: r3(performance.now() - t1) } }, arrays };
    } finally {
      for (const p of parts) p.shape.delete();
    }
  }

  /**
   * The whole model as a STEP file (AP214, millimetres): each finished part a solid of its own, named and coloured,
   * where it stands in the model (an arrangement's pieces at their places). Read back before it is given out: the same
   * number of solids, each volume within 0.01 mm³ of what was written, else it is refused. A model without the CAD
   * fields is its plain boards as drawn, so its parts are not checked against each other here.
   */
  async function step(payload: ModelPayload): Promise<{ bytes: Uint8Array; check: CadStepCheck }> {
    const { parts } = assemble(payload, usesCad(payload));
    const placed: { shape: Shape; name: string; color: string }[] = [];
    let back: Replicad.AnyShape | null = null;
    try {
      for (const part of parts) {
        if (vol(part.shape) <= 1e-6) continue;
        let s = part.shape.clone();
        const place = JSON.parse(part.place) as { turn: number; at: Vec3 } | null;
        if (place?.turn) s = s.rotate(place.turn, [0, 0, 0], [0, 0, 1]);
        if (place) s = s.translate([place.at[0], place.at[1], place.at[2]]);
        placed.push({ shape: s, name: part.name, color: COLOUR[part.material] ?? COLOUR.plain });
      }
      const blob = R.exportSTEP(placed, { unit: "MM", modelUnit: "MM" });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      // read back: as many solids, each volume as written
      back = await R.importSTEP(new Blob([bytes]));
      const solids = (back as unknown as { solids: Shape[] }).solids;
      const want = placed.map((p) => vol(p.shape)).sort((a, b) => a - b);
      const got = solids.map((s) => vol(s)).sort((a, b) => a - b);
      for (const s of solids) s.delete();
      const worst = got.length === want.length ? Math.max(0, ...got.map((v, i) => Math.abs(v - want[i]))) : Infinity;
      if (got.length !== want.length || worst > 0.01)
        throw new Error(`the STEP file read back as ${got.length} solids where ${want.length} were written${Number.isFinite(worst) ? `, a volume off by ${r3(worst)} mm³` : ""}`);
      return { bytes, check: { solids: got.length, written: want.length, worst_mm3: worst } };
    } finally {
      back?.delete();
      for (const p of placed) p.shape.delete();
      for (const p of parts) p.shape.delete();
    }
  }

  /**
   * Parts seen face on, for their DXFs: each asked-for part in its own frame, looked at square on (from -y of the frame
   * it is drawn in, x across, z up), its visible edges and outline (not the soft lines where a round runs into a flat):
   * lines, true circles, true arcs, and points along anything else. Each is told apart as the part's outline (the part
   * on one side of it only, seen face on: its edge, a hole or cut-out right through) or on its face (the part on both
   * sides: a housing's, a shoulder's or a hole's that stops inside), by looking just either side of it at the part's
   * own triangles flattened onto the paper.
   */
  function outlines(payload: ModelPayload, ask: CadOutlineAsk[]): CadOutline[] {
    const { parts } = assemble(payload);
    const oc = R.getOC();
    try {
      const byId = new Map(parts.map((p) => [p.id, p]));
      return ask.map((q) => {
        const part = byId.get(q.id);
        if (!part) throw new Error(`no part ${q.id}`);
        const own = toOwn(part, part.shape.clone());
        // the drawing frame's -y and x, in the part's own frame (the turn's rows)
        const camera = new R.ProjectionCamera([0, 0, 0], [-q.r[3], -q.r[4], -q.r[5]], [q.r[0], q.r[1], q.r[2]]);
        const algo = new oc.HLRBRep_Algo();
        const projector = new oc.HLRAlgo_Projector(camera.wrapped);
        let hlr: InstanceType<typeof oc.HLRBRep_HLRToShape> | null = null;
        let items: CadOutlineItem[] = [];
        try {
          algo.Add(own.wrapped, 0);
          algo.Projector(projector);
          algo.Update();
          algo.Hide();
          hlr = new oc.HLRBRep_HLRToShape(algo);
          const seen: CadOutlineItem[] = [], behind: CadOutlineItem[] = [];
          for (const [comp, into] of [[hlr.VCompound(), seen], [hlr.OutLineVCompound(), seen], [hlr.HCompound(), behind], [hlr.OutLineHCompound(), behind]] as const) {
            if (comp.IsNull()) continue;
            const edges = (R.cast(comp) as unknown as { edges: Replicad.Edge[] }).edges;
            for (const e of edges) {
              oc.BRepLib.BuildCurves3d(e.wrapped);
              into.push(edgeItem(e));
              e.delete();
            }
          }
          // a line is cut where another edge ends on it (a shoulder's line runs on into the part's own edge)
          const covered = coverage(own, q.r);
          const ends = [...seen, ...behind].flatMap(endsOf);
          items = splitAt(seen, ends);
          for (const it of items) if (onFace(it, covered)) it.face = true;
          // what is on the far face (a hole drilled from the back, a housing there): its edges, hidden; its outline is
          // the outline already seen, and an edge seen from the front is not given twice
          const kept = new Set(items.map(itemKey));
          for (const it of splitAt(behind, ends)) {
            if (!onFace(it, covered) || kept.has(itemKey(it))) continue;
            kept.add(itemKey(it));
            items.push({ ...it, face: true, hidden: true });
          }
        } finally {
          hlr?.delete();
          projector.delete();
          algo.delete();
          camera.delete();
          own.delete();
        }
        const min: [number, number] = [Infinity, Infinity],
          max: [number, number] = [-Infinity, -Infinity];
        const grow = (x: number, y: number) => ((min[0] = Math.min(min[0], x)), (min[1] = Math.min(min[1], y)), (max[0] = Math.max(max[0], x)), (max[1] = Math.max(max[1], y)));
        for (const it of items) {
          if (it.t === "line") grow(...it.a), grow(...it.b);
          else if (it.t === "poly") for (const p of it.pts) grow(...p);
          else if (it.t === "circle") grow(it.c[0] - it.r, it.c[1] - it.r), grow(it.c[0] + it.r, it.c[1] + it.r);
          else {
            // an arc: its ends, and the quarter points it passes
            const at = (deg: number) => grow(it.c[0] + it.r * Math.cos((deg * Math.PI) / 180), it.c[1] + it.r * Math.sin((deg * Math.PI) / 180));
            const sweep = (it.a1 - it.a0 + 360) % 360 || 360;
            at(it.a0), at(it.a1);
            for (const q of [0, 90, 180, 270]) if ((q - it.a0 + 360) % 360 <= sweep) at(q);
          }
        }
        return { id: q.id, items, min: items.length ? min : [0, 0], max: items.length ? max : [0, 0] };
      });
    } finally {
      for (const p of parts) p.shape.delete();
    }
  }

  /**
   * Views for the shop drawings (src/drawings/exact.ts): for each ask, the parts it names (each moved by its shift: a
   * pulled-apart view; or one part in the frame it is drawn in), looked at along f with right and up on the paper, by
   * OpenCascade's own hidden-line removal with every part in the view hiding what is behind it. Each part's visible
   * edges and outline, and when asked the edges behind (hidden), as lines, true circles, true arcs and points along
   * anything else; not the soft lines where a round runs into a flat. Coordinates are the paper's: right and up from
   * the frame's origin, so they sit where the app's own projection puts them.
   */
  function views(payload: ModelPayload, asks: CadViewAsk[]): CadView[] {
    const { parts } = assemble(payload);
    const oc = R.getOC();
    const dot3 = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    try {
      const byId = new Map(parts.map((p) => [p.id, p]));
      return asks.map((q) => {
        const t0 = performance.now();
        // the camera in the frame the shapes are in: the model's, or a part's own (the drawing frame's axes taken back
        // through its turn), and where the drawing frame's origin lands on the paper
        const F = q.frame;
        const back = (v: number[]): V3 => (F ? [F[0] * v[0] + F[3] * v[1] + F[6] * v[2], F[1] * v[0] + F[4] * v[1] + F[7] * v[2], F[2] * v[0] + F[5] * v[1] + F[8] * v[2]] : [v[0], v[1], v[2]]);
        const off: [number, number] = F ? [dot3(q.right, [F[9], F[10], F[11]]), dot3(q.up, [F[9], F[10], F[11]])] : [0, 0];
        const f = back(q.f),
          right = back(q.right);
        const shapes: { id: string; s: Shape }[] = [];
        const items: CadViewItem[] = [];
        let camera: InstanceType<typeof R.ProjectionCamera> | null = null;
        let algo: InstanceType<typeof oc.HLRBRep_Algo> | null = null;
        let projector: InstanceType<typeof oc.HLRAlgo_Projector> | null = null;
        let hlr: InstanceType<typeof oc.HLRBRep_HLRToShape> | null = null;
        try {
          for (const w of q.parts) {
            const part = byId.get(w.id);
            if (!part) throw new Error(`no part ${w.id}`);
            // (in the model's frame: where it stands, an arrangement's piece at its place)
            let s = F ? toOwn(part, part.shape.clone()) : placed(part, part.shape.clone());
            if (w.shift && w.shift.some((v) => Math.abs(v) > 1e-9)) s = swap(s, s.translate([w.shift[0], w.shift[1], w.shift[2]]));
            shapes.push({ id: w.id, s });
          }
          camera = new R.ProjectionCamera([0, 0, 0], [-f[0], -f[1], -f[2]], right);
          algo = new oc.HLRBRep_Algo();
          projector = new oc.HLRAlgo_Projector(camera.wrapped);
          for (const x of shapes) algo.Add(x.s.wrapped, 0);
          algo.Projector(projector);
          algo.Update();
          algo.Hide();
          hlr = new oc.HLRBRep_HLRToShape(algo);
          for (const x of shapes) {
            const sets: [ReturnType<typeof hlr.VCompound>, boolean][] = [
              [hlr.VCompound(x.s.wrapped), false],
              [hlr.OutLineVCompound(x.s.wrapped), false],
            ];
            if (q.hidden) sets.push([hlr.HCompound(x.s.wrapped), true], [hlr.OutLineHCompound(x.s.wrapped), true]);
            for (const [comp, hidden] of sets) {
              if (comp.IsNull()) continue;
              const edges = (R.cast(comp) as unknown as { edges: Replicad.Edge[] }).edges;
              for (const e of edges) {
                oc.BRepLib.BuildCurves3d(e.wrapped);
                const it = moved(edgeItem(e), off);
                items.push({ ...it, part: x.id, ...(hidden ? { hidden: true as const } : {}) });
                e.delete();
              }
            }
          }
        } finally {
          hlr?.delete();
          projector?.delete();
          algo?.delete();
          camera?.delete();
          for (const x of shapes) x.s.delete();
        }
        return { key: q.key, items, ms: r3(performance.now() - t0) };
      });
    } finally {
      for (const p of parts) p.shape.delete();
    }
  }
  /** An edge on the paper moved by (dx, dy). */
  function moved(it: CadOutlineItem, [dx, dy]: [number, number]): CadOutlineItem {
    if (!dx && !dy) return it;
    const m = (p: [number, number]): [number, number] => [r4(p[0] + dx), r4(p[1] + dy)];
    if (it.t === "line") return { ...it, a: m(it.a), b: m(it.b) };
    if (it.t === "poly") return { ...it, pts: it.pts.map(m) };
    return { ...it, c: m(it.c) };
  }

  /** Where an edge on the paper starts and ends. */
  function endsOf(it: CadOutlineItem): [number, number][] {
    if (it.t === "line") return [it.a, it.b];
    if (it.t === "poly") return [it.pts[0], it.pts[it.pts.length - 1]];
    if (it.t === "circle") return [];
    return [it.a0, it.a1].map((d) => [it.c[0] + it.r * Math.cos((d * Math.PI) / 180), it.c[1] + it.r * Math.sin((d * Math.PI) / 180)] as [number, number]);
  }
  /** Lines cut at the points given that lie on them (not at their ends); the rest as they are. */
  function splitAt(items: CadOutlineItem[], points: [number, number][]): CadOutlineItem[] {
    return items.flatMap((it): CadOutlineItem[] => {
      if (it.t !== "line") return [it];
      const dx = it.b[0] - it.a[0], dy = it.b[1] - it.a[1], L2 = dx * dx + dy * dy;
      if (L2 < 1e-12) return [it];
      const ts = [...new Set(points.map((p) => ({ p, t: ((p[0] - it.a[0]) * dx + (p[1] - it.a[1]) * dy) / L2 })).filter(({ p, t }) => t > 1e-6 && t < 1 - 1e-6 && Math.abs((p[0] - it.a[0]) * dy - (p[1] - it.a[1]) * dx) / Math.sqrt(L2) < 1e-3).map(({ t }) => Math.round(t * 1e9) / 1e9))].sort((a, b) => a - b);
      if (!ts.length) return [it];
      const at = (t: number): [number, number] => (t === 0 ? it.a : t === 1 ? it.b : [r4(it.a[0] + dx * t), r4(it.a[1] + dy * t)]);
      const cuts = [0, ...ts, 1];
      return cuts.slice(1).map((t, k) => ({ t: "line" as const, a: at(cuts[k]), b: at(t) }));
    });
  }
  /** The same edge, for telling one seen twice. */
  const itemKey = (it: CadOutlineItem) => {
    const k = (p: number[]) => p.map((x) => Math.round(x * 100)).join(",");
    if (it.t === "line") return `l${[k(it.a), k(it.b)].sort().join("|")}`;
    if (it.t === "circle") return `c${k([...it.c, it.r])}`;
    if (it.t === "arc") return `a${k([...it.c, it.r, it.a0, it.a1])}`;
    return `p${it.pts.map(k).join("|")}`;
  };

  /** Whether a point on the paper (the frame's x, z) is covered by the part seen face on: its triangles, flattened. */
  function coverage(own: Shape, r: number[]): (x: number, y: number) => boolean {
    const m = own.mesh(MESH);
    const v = m.vertices, t = m.triangles;
    const u = new Float64Array(v.length / 3), w = new Float64Array(v.length / 3);
    for (let i = 0; i < u.length; i++) {
      u[i] = r[0] * v[i * 3] + r[1] * v[i * 3 + 1] + r[2] * v[i * 3 + 2];
      w[i] = r[6] * v[i * 3] + r[7] * v[i * 3 + 1] + r[8] * v[i * 3 + 2];
    }
    // the triangles that cover anything, by the cells of a grid they reach (64 a side)
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < u.length; i++) (x0 = Math.min(x0, u[i])), (x1 = Math.max(x1, u[i])), (y0 = Math.min(y0, w[i])), (y1 = Math.max(y1, w[i]));
    const N = 64, cw = (x1 - x0) / N || 1, ch = (y1 - y0) / N || 1;
    const cell = (x: number, y: number) => [Math.min(N - 1, Math.max(0, Math.floor((x - x0) / cw))), Math.min(N - 1, Math.max(0, Math.floor((y - y0) / ch)))];
    const grid: number[][] = Array.from({ length: N * N }, () => []);
    for (let k = 0; k + 2 < t.length; k += 3) {
      const a = t[k], b = t[k + 1], c = t[k + 2];
      if (Math.abs((u[b] - u[a]) * (w[c] - w[a]) - (w[b] - w[a]) * (u[c] - u[a])) < 1e-9) continue; // edge on
      const [ia, ja] = cell(Math.min(u[a], u[b], u[c]), Math.min(w[a], w[b], w[c])), [ib, jb] = cell(Math.max(u[a], u[b], u[c]), Math.max(w[a], w[b], w[c]));
      for (let i = ia; i <= ib; i++) for (let j = ja; j <= jb; j++) grid[j * N + i].push(k);
    }
    const side = (ax: number, ay: number, bx: number, by: number, x: number, y: number) => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    return (x, y) => {
      if (x < x0 || x > x1 || y < y0 || y > y1) return false;
      const [i, j] = cell(x, y);
      return grid[j * N + i].some((k) => {
        const a = t[k], b = t[k + 1], c = t[k + 2];
        const s1 = side(u[a], w[a], u[b], w[b], x, y), s2 = side(u[b], w[b], u[c], w[c], x, y), s3 = side(u[c], w[c], u[a], w[a], x, y);
        return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
      });
    };
  }
  /** An edge with the part on both sides of it seen face on (looked at half a millimetre either side of its middle;
   *  the triangles are within 0.2 mm of the true shape). */
  function onFace(it: CadOutlineItem, covered: (x: number, y: number) => boolean): boolean {
    const E = 0.5;
    let p: [number, number], n: [number, number], e = E;
    if (it.t === "line" || it.t === "poly") {
      const [a, b] = it.t === "line" ? [it.a, it.b] : [it.pts[Math.floor((it.pts.length - 1) / 2)], it.pts[Math.floor((it.pts.length - 1) / 2) + 1]];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 1e-9) return false;
      p = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      n = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
    } else {
      const deg = it.t === "circle" ? 45 : it.a0 + (((it.a1 - it.a0 + 360) % 360) || 360) / 2;
      n = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
      p = [it.c[0] + it.r * n[0], it.c[1] + it.r * n[1]];
      e = Math.min(E, it.r / 3);
    }
    return covered(p[0] + e * n[0], p[1] + e * n[1]) && covered(p[0] - e * n[0], p[1] - e * n[1]);
  }

  /** One projected edge (on the paper, x and y): a line, a circle or arc (from three points on it), or points along it. */
  function edgeItem(e: Replicad.Edge): CadOutlineItem {
    // (exact here; rounded to 0.0001 mm only in what is given out)
    const exact = (t: number): [number, number] => {
      const v = e.pointAt(t);
      const p: [number, number] = [v.x, v.y];
      v.delete();
      return p;
    };
    const at = (t: number): [number, number] => exact(t).map(r4) as [number, number];
    const type = e.geomType;
    if (type === "LINE") return { t: "line", a: at(0), b: at(1) };
    if (type === "CIRCLE") {
      const a = exact(0),
        b = exact(1 / 3),
        c = exact(2 / 3);
      const fit = circleOf(a, b, c);
      if (fit && e.isClosed) return { t: "circle", c: [r4(fit.x), r4(fit.y)], r: r4(fit.r) };
      if (fit) {
        // counter-clockwise from a0 to a1, through the middle of the edge
        const ang = (p: [number, number]) => (((Math.atan2(p[1] - fit.y, p[0] - fit.x) * 180) / Math.PI) % 360 + 360) % 360;
        const s = ang(a),
          end = ang(exact(1)),
          mid = ang(exact(0.5));
        const ccw = (x: number) => (x - s + 360) % 360;
        const [a0, a1] = ccw(mid) <= ccw(end) ? [s, end] : [end, s];
        return { t: "arc", c: [r4(fit.x), r4(fit.y)], r: r4(fit.r), a0: r4(a0), a1: r4(a1) };
      }
    }
    const n = Math.max(8, Math.ceil(e.length / 2));
    return { t: "poly", pts: Array.from({ length: n + 1 }, (_, i) => at(i / n)) };
  }

  /** Triangles for three.js (each face with its own corners, so sharp edges stay sharp) and the sharp edges' lines. */
  function meshOf(own: Shape): CadPartArrays {
    const m = own.mesh(MESH);
    const e = own.meshEdges(MESH);
    const positions = Float32Array.from(m.vertices);
    const normals = Float32Array.from(m.normals);
    const corners = positions.length / 3;
    const index = corners < 65536 ? Uint16Array.from(m.triangles) : Uint32Array.from(m.triangles);
    const faces = new Uint32Array(m.faceGroups.length * 2);
    m.faceGroups.forEach((g, i) => {
      faces[i * 2] = g.start;
      faces[i * 2 + 1] = g.count;
    });
    return { positions, normals, index, faces, edges: sharpEdges(positions, normals, index, faces, e.lines) };
  }

  /**
   * Of the B-rep edges' line segments, those where the two faces meet at more than 30°: an edge between two flat faces,
   * a chamfer's, a hole's rim. Not where a round runs smoothly into its neighbours, nor a cylinder's seam. Each mesh
   * edge on a B-rep edge lies in one triangle of each face beside it; each face has its own corner there with its own
   * normal, so the angle between those normals is the angle the faces meet at.
   */
  function sharpEdges(positions: Float32Array, normals: Float32Array, index: Uint16Array | Uint32Array, faces: Uint32Array, lines: ArrayLike<number>): Float32Array {
    const key = (i: number) => `${Math.round(positions[i * 3] * 1e3)},${Math.round(positions[i * 3 + 1] * 1e3)},${Math.round(positions[i * 3 + 2] * 1e3)}`;
    const pkey = (x: number, y: number, z: number) => `${Math.round(x * 1e3)},${Math.round(y * 1e3)},${Math.round(z * 1e3)}`;
    // each triangle edge, by its two ends' places: the corners (with their normals) of every triangle that has it
    const sides = new Map<string, { face: number; a: number; b: number }[]>();
    for (let f = 0; f < faces.length / 2; f++)
      for (let t = faces[f * 2]; t < faces[f * 2] + faces[f * 2 + 1]; t += 3)
        for (let s = 0; s < 3; s++) {
          const i = index[t + s],
            j = index[t + ((s + 1) % 3)];
          const ki = key(i),
            kj = key(j);
          const k = ki < kj ? `${ki}|${kj}` : `${kj}|${ki}`;
          const v = { face: f, a: ki < kj ? i : j, b: ki < kj ? j : i };
          const list = sides.get(k);
          if (list) list.push(v);
          else sides.set(k, [v]);
        }
    const cos = Math.cos((SHARP_DEG * Math.PI) / 180);
    const dotN = (i: number, j: number) => normals[i * 3] * normals[j * 3] + normals[i * 3 + 1] * normals[j * 3 + 1] + normals[i * 3 + 2] * normals[j * 3 + 2];
    const out: number[] = [];
    for (let p = 0; p + 5 < lines.length; p += 6) {
      const ka = pkey(lines[p], lines[p + 1], lines[p + 2]),
        kb = pkey(lines[p + 3], lines[p + 4], lines[p + 5]);
      if (ka === kb) continue;
      const list = sides.get(ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`);
      let sharp = !list || list.length < 2; // not found in the mesh: draw it rather than lose it
      if (list)
        for (let x = 0; x < list.length && !sharp; x++)
          for (let y = x + 1; y < list.length && !sharp; y++) if (dotN(list[x].a, list[y].a) < cos || dotN(list[x].b, list[y].b) < cos) sharp = true;
      if (sharp) for (let q = 0; q < 6; q++) out.push(lines[p + q]);
    }
    return new Float32Array(out);
  }

  return { build, step, outlines, views };
}

/** The circle through three points (its centre and radius), or null for points in a line. */
function circleOf(a: [number, number], b: [number, number], c: [number, number]): { x: number; y: number; r: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-9) return null;
  const s = (p: [number, number]) => p[0] ** 2 + p[1] ** 2;
  const ux = (s(a) * (b[1] - c[1]) + s(b) * (c[1] - a[1]) + s(c) * (a[1] - b[1])) / d;
  const uy = (s(a) * (c[0] - b[0]) + s(b) * (a[0] - c[0]) + s(c) * (b[0] - a[0])) / d;
  return { x: ux, y: uy, r: Math.hypot(a[0] - ux, a[1] - uy) };
}

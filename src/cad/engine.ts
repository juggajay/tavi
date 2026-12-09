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
import { FACE_AXIS } from "../shared/model3d/cadFields.js";
import { type V3, type Xf, IDENTITY, compose, rotation, xf } from "../shared/model3d/math.js";
import type { CadAxis, CadCheck, CadJointFacts, CadModelData, CadPartArrays, CadPartData } from "../shared/model3d/cadWire.js";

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
const ext = (b: Box, k: number) => b.max[k] - b.min[k];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const mm = (v: number) => String(r3(v));

type Part = {
  id: string;
  name: string;
  material: ModelMaterial;
  src?: ModelPart;
  made?: "dowel";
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
  /** Mortises cut in it so far, and whose tenon made each. */
  mortises: (Box & { by: string })[];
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
  function withProfile(shape: Shape, b: Box, profile: CadProfile, name: string, notes: string[]): Shape {
    const size = [0, 1, 2].map((k) => ext(b, k)) as V3;
    if (profile.shape === "round") {
      // the box's plan (x by y) becomes the circle or oval that fits it; its thickness along z is kept
      const round = Math.abs(size[0] - size[1]) < 1e-6;
      const d = round ? R.drawCircle(size[0] / 2) : size[0] >= size[1] ? R.drawEllipse(size[0] / 2, size[1] / 2) : R.drawEllipse(size[1] / 2, size[0] / 2).rotate(90, [0, 0]);
      notes.push(round ? `round, ${mm(size[0])} across` : `oval ${mm(size[0])} x ${mm(size[1])}`);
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
  function withEdge(shape: Shape, e: CadEdge, name: string, notes: string[], checks: CadCheck[]): Shape {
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
    checks.push({ part: name, check: `the rebate took out ${mm(e.width)} x ${mm(e.depth)} the whole length`, got: r3(removed), want: r3(want), ok: Math.abs(removed - want) < 1 });
    return swap(shape, next);
  }

  /* ---------- holes: rows on a face, running its long way ---------- */
  function withHoles(shape: Shape, h: CadHoles, name: string, notes: string[], checks: CadCheck[], count: { n: number }): Shape {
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

    if (j.kind === "tenon" || j.kind === "housing" || j.kind === "dowels") {
      const c = contact(A, B);
      if (!c) throw new CadError(`${a.name} doesn't touch ${m.name} end-on; place it so its end butts against ${m.name}'s face.`);
      const { k, s, plane } = c;
      const depthB = ext(B, k); // how far the mate goes the way the joint goes in
      const [i1, i2] = c.others;
      // the member's thickness is its thinner side across the joint
      const t = ext(A, i1) <= ext(A, i2) ? i1 : i2;
      const w = t === i1 ? i2 : i1;
      if (j.kind === "tenon") {
        const type = j.type ?? "blind";
        const thick = j.thick ?? Math.max(6, Math.round(ext(A, t) / 3));
        if (thick >= ext(A, t)) throw new CadError(`A ${mm(thick)} tenon is as thick as ${a.name} or thicker (${mm(ext(A, t))}); give a thinner one (thick), a third of the rail is usual.`);
        let len = type === "through" ? depthB : (j.length ?? Math.round((2 * depthB) / 3));
        const tc = (A.min[t] + A.max[t]) / 2;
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
        // mortise can't run out of the end; elsewhere a ninth, at least 5
        const wlo = c.lo[w],
          whi = c.hi[w];
        const width = whi - wlo;
        const atEnd = (edge: number, end: number) => Math.abs(edge - end) < TOL;
        const shLo = j.shoulders?.[0] ?? (atEnd(wlo, B.min[w]) ? Math.max(12, Math.round(width / 4)) : Math.max(5, Math.round(width / 9)));
        const shHi = j.shoulders?.[1] ?? (atEnd(whi, B.max[w]) ? Math.max(12, Math.round(width / 4)) : Math.max(5, Math.round(width / 9)));
        if (width - shLo - shHi < 10) throw new CadError(`The shoulders leave less than 10 mm of tenon on ${a.name}; give smaller shoulders.`);
        const tb = tenonBox(len);
        tb.min[w] = wlo + shLo;
        tb.max[w] = whi - shHi;
        const tenon = boxOf(tb.min, tb.max);
        const tenonVol = vol(tenon);
        m.mortises.push({ ...tb, by: a.name });
        a.shape = swap(a.shape, a.shape.fuse(tenon));
        m.shape = swap(m.shape, m.shape.cut(tenon));
        tenon.delete();
        a.extent = union(a.extent, tb);
        const tw = r3(tb.max[w] - tb.min[w]);
        a.added.push({ axis: k, mm: len, what: `${type} tenon ${mm(thick)} x ${mm(tw)} x ${mm(len)}` });
        const took = volB0 - vol(m.shape),
          gained = vol(a.shape) - volA0;
        checks.push({ joint: label, check: "the mortise took out exactly the tenon", got: r3(took), want: r3(tenonVol), ok: Math.abs(took - tenonVol) < 1 });
        checks.push({ joint: label, check: "the rail gained exactly the tenon", got: r3(gained), want: r3(tenonVol), ok: Math.abs(gained - tenonVol) < 1 });
        if (type === "through") {
          const far = s > 0 ? B.max[k] : B.min[k];
          const end = s > 0 ? a.extent.max[k] : a.extent.min[k];
          checks.push({ joint: label, check: "the through tenon finishes flush with the far face", got: r3(end - far), want: 0, ok: Math.abs(end - far) < 1e-6 });
        }
        return { facts: facts({ type, thick, width: tw, length: len, shoulders: [shLo, shHi] }), checks };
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
        const fillVol = vol(fill);
        a.shape = swap(a.shape, a.shape.fuse(fill));
        m.shape = swap(m.shape, m.shape.cut(fill));
        fill.delete();
        a.extent = union(a.extent, { min, max });
        a.added.push({ axis: k, mm: depth, what: `housed ${mm(depth)} deep${j.stopped ? `, stopped ${mm(j.stopped)} from the front` : ""}` });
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
      pins.forEach((pin, q) => {
        const b = bb(pin);
        extra.push({ id: `${a.id}~${m.id}~dowel${q + 1}`, name: `Dowel ${mm(d)} x ${mm(L)}`, material: "hardwood", made: "dowel", shape: pin, box0: b, extent: b, stockSize: [ext(b, 0), ext(b, 1), ext(b, 2)], stockVolume: vol(pin), added: [], notes: ["fluted dowel"], mortises: [], grain: AX[k], apart: a.apart, frame: placed, place: a.place });
      });
      return { facts: facts({ d, length: L, count: n, step }), checks };
    }

    // half lap and through dovetail: both parts run to the outside and cross
    const I = overlapBox(A, B);
    if (!I) throw new CadError(`${a.name} and ${m.name} don't overlap; for a ${j.kind.replace("_", " ")} place both running to the outside so they cross at the joint.`);
    const Ivol = ext(I, 0) * ext(I, 1) * ext(I, 2);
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
    const p = j.pin ?? Math.max(6, Math.round(pitch / 4)); // the pins' narrow width, at the outside face
    const tw0 = pitch - p,
      tw1 = tw0 - (2 * Tb) / slope;
    if (tw1 < 4) throw new CadError(`The tails would be too narrow at the baseline; use fewer tails or a shallower slope (a bigger number than ${mm(slope)}).`);
    const tails: Shape[] = [];
    for (let q = 0; q < n; q++) {
      const cv = I.min[w] + (q + 0.5) * pitch;
      // the outline in (depth from the tail board's end, across the width), pushed through the tail board's thickness
      const uv: [number, number][] = [
        [0, cv - tw0 / 2],
        [Tb, cv - tw1 / 2],
        [Tb, cv + tw1 / 2],
        [0, cv + tw0 / 2],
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
    a.shape = swap(a.shape, a.shape.cut(pinsShape));
    m.shape = swap(m.shape, m.shape.cut(tailSet));
    const tailVol = vol(tailSet);
    for (const x of [tailSet, corner, pinsShape, ...tails]) x.delete();
    const tookA = volA0 - vol(a.shape),
      tookB = volB0 - vol(m.shape);
    checks.push({ joint: label, check: "the tails and pins fill the corner exactly", got: r3(tookA + tookB), want: r3(Ivol), ok: Math.abs(tookA + tookB - Ivol) < 1 });
    checks.push({ joint: label, check: "the pin board lost exactly the tails", got: r3(tookB), want: r3(tailVol), ok: Math.abs(tookB - tailVol) < 1 });
    return { facts: facts({ tails: n, slope: `1:${mm(slope)}`, pin_narrow: p, tail_wide: r3(tw0), tail_narrow: r3(tw1), depth: r3(Tb) }), checks };
  }

  /* ---------- a whole model ---------- */
  function makePart(p: ModelPart, checks: CadCheck[]): Part {
    const notes: string[] = [];
    let own = solidOf(p.stock);
    const stockBox = bb(own);
    const stockSize = [0, 1, 2].map((k) => ext(stockBox, k)) as V3;
    const stockVolume = vol(own);
    if (p.profile) own = withProfile(own, stockBox, p.profile, p.name, notes);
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
    for (const e of p.edges ?? []) own = withEdge(own, e, p.name, notes, checks);
    const holes = { n: 0 };
    for (const h of p.holes ?? []) own = withHoles(own, h, p.name, notes, checks, holes);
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
      mortises: [],
      grain: p.grain ?? longest,
      apart: p.apart ?? [0, 0, 0],
      frame: compose(placeXf, xf(p.rot, p.at)),
      rot: p.rot,
      at: p.at,
      place: JSON.stringify(p.place ?? null),
    };
  }

  /** Builds the model; throws CadError with a plain sentence when it can't. */
  function build(payload: ModelPayload): CadBuilt {
    const t0 = performance.now();
    const checks: CadCheck[] = [];
    const joints: CadJointFacts[] = [];
    const parts: Part[] = [];
    try {
      for (const p of payload.parts) parts.push(makePart(p, checks));
      const byId = new Map(parts.map((x) => [x.id, x]));
      const extra: Part[] = [];
      for (const part of parts)
        for (const j of part.src?.joints ?? []) {
          const mate = byId.get(j.mate);
          if (!mate || mate === part) throw new CadError(`${part.name}'s ${j.kind.replace("_", " ")} names "${j.mate}", which isn't another part.`);
          const r = makeJoint(part, mate, j, extra);
          joints.push(r.facts);
          checks.push(...r.checks);
        }
      parts.push(...extra);
      // no two finished parts pass into each other (parts of one piece; an arrangement's pieces were each checked)
      const clashes: string[] = [];
      for (let i = 0; i < parts.length; i++)
        for (let k = i + 1; k < parts.length; k++) {
          const A = parts[i],
            B = parts[k];
          if (A.place !== B.place || !overlapBox(A.extent, B.extent)) continue;
          const v = overlapVol(A.shape, B.shape);
          if (v > 1) clashes.push(`${A.name} and ${B.name} pass into each other by about ${Math.round(v)} mm³ once the joints are made`);
        }
      checks.push({ check: "no two finished parts pass into each other", got: clashes.length, want: 0, ok: !clashes.length });
      if (clashes.length) throw new CadError(`${cap(clashes.slice(0, 3).join("; "))}. Place parts so they only meet (a half lap where they cross), or shorten a tenon that meets another.`);
      const built = performance.now() - t0;
      // each part back in its own frame: its finished size, volume and mesh
      const t1 = performance.now();
      const out: CadPartData[] = [];
      const arrays: (CadPartArrays | null)[] = [];
      for (const part of parts) {
        let own = part.shape;
        if (!part.made) {
          if (part.at) own = own.translate([-part.at[0], -part.at[1], -part.at[2]]);
          own = unturn(own, part.rot);
        }
        part.shape = own;
        const b = bb(own);
        const volume = vol(own);
        // what the joints added, along the part's own axes
        const r = rotation(part.made ? undefined : part.rot);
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
        });
        arrays.push(volume > 1e-6 ? meshOf(own) : null);
      }
      const warnings = checks.filter((c) => !c.ok).map((c) => `${c.joint ?? c.part ?? "The model"}: ${c.check} came out ${JSON.stringify(c.got)} where ${c.want} was expected (another feature may be in the way).`);
      return { model: { v: 1, engine: ENGINE_NAME, parts: out, joints, checks, warnings, ms: { build: r3(built), mesh: r3(performance.now() - t1) } }, arrays };
    } finally {
      for (const p of parts) p.shape.delete();
    }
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

  return { build };
}

// The CAD engine's exact shapes (its file: cadWire.ts) as the 3D viewer draws them. Pure, so the app may use it (the
// viewer loads it in a chunk of its own, only for a model that uses the CAD fields) and the tests can read it as it is.
// Each part's triangles are placed in the model by its frame, three corners each (as build.ts makes a plain board's,
// so the real look's eased edges are worked out the same way), with texture coordinates that run with its grain, chosen
// face by face from the engine's faces: a flat face takes one look as the plain board's faces do; a curved face blends
// the looks corner by corner by the way each corner faces (long grain where it faces across the grain, end grain where
// it faces along it), so a rounded corner runs on from the flat faces either side with no seam and any change of look
// falls on a sharp edge. The triangles are sorted by material so each material is one run. The grain comes from build.ts's grainOf with the part's own seed and stock, so the real
// shape's grain lands exactly where the plain board's was and nothing jumps when it swaps in. A dowel a joint added is
// drawn with the part whose joint added it (it moves with that part when the model is pulled apart), in hardwood.
import type { ModelMaterial, ModelPayload } from "../protocol.js";
import { type BuiltModel, grainOf, grainWays, longestAxis } from "./build.js";
import { type CadModelInfo, type CadPartArrays, type CadPartInfo, MADE_ID } from "./cadWire.js";
import { type Box3, type V3, type Xf, AXES, apply, applyDir, boxSize, emptyBox, grow } from "./math.js";
import { solidPolys } from "./solids.js";

/** A run of triangle corners in one material: 0 and 1 the part's own two (long grain or face, end grain or edge), 2 and
 *  3 the next material's two (the dowels' hardwood), and so on. */
export type CadGroup = { start: number; count: number; mat: number };
export type CadDrawn = {
  /** The part's place in the model's list. */
  index: number;
  id: string;
  /** Placed in the model, three corners a triangle. */
  positions: Float32Array;
  normals: Float32Array;
  /** Metres, along and across the grain (as build.ts's). */
  uvs: Float32Array;
  /** A curved face's look, blended corner by corner (blendOf): its material's second way's coordinates (uvB), the other
   *  material's (uvO), and the shares those two take (grainW: B, O; the first way, uvs, takes the rest). All nought on a
   *  flat face, which has its one look as before. */
  uvB: Float32Array;
  uvO: Float32Array;
  grainW: Float32Array;
  groups: CadGroup[];
  /** Sharp edges as line segments, placed in the model. */
  edges: Float32Array;
  /** Where it sits in the model, put together, with what its joints added. */
  bbox: Box3;
  /** The materials its groups use, two each: the part's own first, then any its dowels add. */
  materials: ModelMaterial[];
  triangles: number;
};

const frameOf = (f: number[]): Xf => ({ r: f.slice(0, 9), t: [f[9], f[10], f[11]] });
const own = (a: Float32Array, i: number): V3 => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];

/**
 * The way one of the engine's faces faces, for choosing its look: the area-weighted mean of its corners' normals. A face
 * that curves right round (a hole's wall, a round top's edge) has a mean near nothing; it takes the mean of each
 * component's size instead, less the grain's, so it reads as long grain (as a board's edge does), never end grain.
 */
export function faceWay(a: CadPartArrays, start: number, count: number, grain: number): V3 {
  const sum: V3 = [0, 0, 0],
    abs: V3 = [0, 0, 0];
  let area = 0;
  for (let t = start; t + 2 < start + count; t += 3) {
    const i = a.index[t],
      j = a.index[t + 1],
      k = a.index[t + 2];
    const p = own(a.positions, i),
      q = own(a.positions, j),
      r = own(a.positions, k);
    const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]],
      v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
    const w = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    area += w;
    for (const c of [i, j, k])
      for (let x = 0; x < 3; x++) {
        sum[x] += (a.normals[c * 3 + x] * w) / 3;
        abs[x] += (Math.abs(a.normals[c * 3 + x]) * w) / 3;
      }
  }
  if (Math.hypot(sum[0], sum[1], sum[2]) >= 0.5 * Math.max(1e-12, area)) return sum;
  abs[grain] = 0;
  return abs;
}

/** A normal component that stays within this over a whole face: the axis the face curves round (a cylinder's or a
 *  cone's). Two such, and the face is flat or as good as flat. */
const STEADY = 2e-3;
/** How sharply a curved face's look turns from one way to the next: each way's share goes as this power of how much the
 *  corner faces that way. */
const SHARP = 4;

/** Which axes a face's normals hold steady along, over all its corners. */
export function steadyAxes(a: CadPartArrays, start: number, count: number): [boolean, boolean, boolean] {
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (let t = start; t < start + count; t++)
    for (let x = 0; x < 3; x++) {
      const v = a.normals[a.index[t] * 3 + x];
      if (v < lo[x]) lo[x] = v;
      if (v > hi[x]) hi[x] = v;
    }
  return [0, 1, 2].map((x) => hi[x] - lo[x] < STEADY) as [boolean, boolean, boolean];
}

/**
 * The share of each way's look (facing along x, y, z: build.ts's grainWays) at one corner of a curved face: by how much
 * it faces that way, sharply, so a corner facing straight along an axis is that way's look alone, exactly as the flat
 * face it runs into. The axis the face curves round is left out (a cone's steady slant isn't a way it faces), so a cone
 * runs into the flat chamfers beside it as they look.
 */
export function sharesOf(n: V3, steady: readonly boolean[]): V3 {
  let w = [0, 1, 2].map((k) => (steady[k] ? 0 : Math.abs(n[k]) ** SHARP));
  if (w[0] + w[1] + w[2] < 1e-12) w = [0, 1, 2].map((k) => Math.abs(n[k]) ** SHARP);
  const s = w[0] + w[1] + w[2] || 1;
  return [w[0] / s, w[1] / s, w[2] / s];
}

/** The payload part a dowel or spline belongs to: its id is "<part>~<mate>~dowelN" or "~splineN" (the longest id that fits,
 *  should one hold "~"). */
function ownerOf(id: string, ids: Map<string, number>): number | undefined {
  let best: [string, number] | undefined;
  for (const [pid, n] of ids) if (id.startsWith(`${pid}~`) && MADE_ID.test(id) && (!best || pid.length > best[0].length)) best = [pid, n];
  return best?.[1];
}

/**
 * Every part the engine made a mesh for, ready to draw, by its place in the model's list. A file that doesn't belong to
 * this model (a part it doesn't have) gives a plain sentence instead, and the viewer keeps the plain boards.
 */
export function cadDrawn(payload: ModelPayload, info: CadModelInfo, arrays: (CadPartArrays | null)[]): CadDrawn[] | string {
  const ids = new Map(payload.parts.map((p, n) => [p.id, n]));
  const pieces = new Map<number, { p: CadPartInfo; a: CadPartArrays }[]>();
  for (let i = 0; i < info.parts.length; i++) {
    const p = info.parts[i],
      a = arrays[i];
    const n = p.made ? ownerOf(p.id, ids) : ids.get(p.id);
    if (n === undefined) return `The exact shapes are for a different model (it has a part "${p.id}" this one hasn't).`;
    if (!a || !a.index.length) continue;
    (pieces.get(n) ?? pieces.set(n, []).get(n)!).push({ p, a });
  }
  const out: CadDrawn[] = [];
  for (const [index, list] of [...pieces].sort((x, y) => x[0] - y[0])) {
    const part = payload.parts[index];
    // the part itself first, then what its joints added
    list.sort((x, y) => Number(!!x.p.made) - Number(!!y.p.made));
    const materials: ModelMaterial[] = [];
    // per group (material slot x 2 + set), per corner: position (3), normal (3), uv (2), uvB (2), uvO (2), shares B and O (2)
    const buckets: number[][] = [];
    const edges: number[] = [];
    const bbox = emptyBox();
    for (const { p, a } of list) {
      let slot = materials.indexOf(p.material);
      if (slot < 0) slot = materials.push(p.material) - 1;
      const frame = frameOf(p.frame);
      // the stock and grain as build.ts sees them (a made part's own: its mesh's box and the engine's grain), for the
      // rings' centre and a ply's thickness
      const stock = emptyBox();
      if (p.made) for (let i = 0; i < a.positions.length / 3; i++) grow(stock, own(a.positions, i));
      else for (const poly of solidPolys(part.stock)) for (const v of poly.v) grow(stock, v);
      const grain = p.made ? p.grain : (part.grain ?? longestAxis(boxSize(stock)));
      const g = AXES.indexOf(grain);
      const who = p.made ? p : part;
      const look = grainOf(who, grain, boxSize(stock), stock);
      // a curved face's three ways: two take its own material's look (long grain; a ply part's layers), drawn as its
      // first and second way; the odd one out (end grain; a ply face) is the other material's look, blended in
      const ways = grainWays(who, grain, boxSize(stock), stock);
      const sets = ways.map((w) => w.set);
      const mine = sets[0] === sets[1] || sets[0] === sets[2] ? sets[0] : sets[1];
      const odd = sets.every((s) => s === mine) ? 2 : sets.findIndex((s) => s !== mine);
      const [wA, wB] = [0, 1, 2].filter((k) => k !== odd);
      for (let f = 0; f + 1 < a.faces.length; f += 2) {
        const start = a.faces[f],
          count = a.faces[f + 1];
        const steady = steadyAxes(a, start, count);
        const flat = steady.filter(Boolean).length >= 2;
        // a flat face: its one look, as the plain board's; a curved one: blended corner by corner, in its own material
        const one = flat ? look(faceWay(a, start, count, g)) : null;
        const bucket = (buckets[slot * 2 + (one ? one.set : mine)] ??= []);
        for (let t = start; t + 2 < start + count; t += 3) {
          const c = [a.index[t], a.index[t + 1], a.index[t + 2]];
          const P = c.map((i) => own(a.positions, i));
          const u = [P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]],
            v = [P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2]];
          if (Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) < 1e-9) continue; // a sliver with no area
          for (let k = 0; k < 3; k++) {
            const n = own(a.normals, c[k]);
            const q = apply(frame, P[k]),
              m = applyDir(frame, n);
            grow(bbox, q);
            if (one) {
              const uv = one.uvOf(P[k]);
              bucket.push(q[0], q[1], q[2], m[0], m[1], m[2], uv[0], uv[1], 0, 0, 0, 0, 0, 0);
            } else {
              const w = sharesOf(n, steady),
                uv = ways[wA].uvOf(P[k]),
                uvB = ways[wB].uvOf(P[k]),
                uvO = ways[odd].uvOf(P[k]);
              bucket.push(q[0], q[1], q[2], m[0], m[1], m[2], uv[0], uv[1], uvB[0], uvB[1], uvO[0], uvO[1], w[wB], w[odd]);
            }
          }
        }
      }
      for (let i = 0; i + 5 < a.edges.length; i += 6) {
        const e0 = apply(frame, [a.edges[i], a.edges[i + 1], a.edges[i + 2]]),
          e1 = apply(frame, [a.edges[i + 3], a.edges[i + 4], a.edges[i + 5]]);
        edges.push(e0[0], e0[1], e0[2], e1[0], e1[1], e1[2]);
      }
    }
    const corners = buckets.reduce((n, b) => n + (b ? b.length / 14 : 0), 0);
    const positions = new Float32Array(corners * 3),
      normals = new Float32Array(corners * 3),
      uvs = new Float32Array(corners * 2),
      uvB = new Float32Array(corners * 2),
      uvO = new Float32Array(corners * 2),
      grainW = new Float32Array(corners * 2);
    const groups: CadGroup[] = [];
    let k = 0;
    buckets.forEach((b, mat) => {
      if (!b?.length) return;
      const start = k;
      for (let i = 0; i < b.length; i += 14, k++) {
        positions.set(b.slice(i, i + 3), k * 3);
        normals.set(b.slice(i + 3, i + 6), k * 3);
        uvs.set(b.slice(i + 6, i + 8), k * 2);
        uvB.set(b.slice(i + 8, i + 10), k * 2);
        uvO.set(b.slice(i + 10, i + 12), k * 2);
        grainW.set(b.slice(i + 12, i + 14), k * 2);
      }
      groups.push({ start, count: k - start, mat });
    });
    out.push({ index, id: part.id, positions, normals, uvs, uvB, uvO, grainW, groups, edges: new Float32Array(edges), bbox, materials, triangles: corners / 3 });
  }
  return out;
}

/**
 * The plain build of a model with each part's exact shape in place of its plain block, for the files made from what is
 * drawn (the GLB, STL and room file, src/shared/model3d/glb.ts, the line pictures): its triangles, normals, texture
 * coordinates and runs of material (CadDrawn.materials: the part's own two, then its dowels'), its sharp edges, and its
 * box with what the joints added. A part with no exact shape keeps its plain block. The rest is the plain build's.
 */
export function withCadMeshes(built: BuiltModel, drawn: CadDrawn[]): BuiltModel {
  const by = new Map(drawn.map((d) => [d.index, d]));
  const parts = built.parts.map((p, i) => {
    const d = by.get(i);
    if (!d || !p.mesh) return p;
    return { ...p, mesh: { positions: d.positions, normals: d.normals, uvs: d.uvs, groups: d.groups.map((g) => ({ ...g })) }, edges: d.edges, bbox: d.bbox };
  });
  const bbox = emptyBox(),
    bboxApart = emptyBox();
  for (const p of parts) {
    if (!Number.isFinite(p.bbox.min[0])) continue;
    grow(grow(bbox, p.bbox.min), p.bbox.max);
    for (const c of [p.bbox.min, p.bbox.max]) grow(bboxApart, [c[0] + p.apart[0], c[1] + p.apart[1], c[2] + p.apart[2]]);
  }
  return { ...built, parts, bbox, bboxApart };
}

// The CAD engine's exact shapes (its file: cadWire.ts) as the 3D viewer draws them. Pure, so the app may use it (the
// viewer loads it in a chunk of its own, only for a model that uses the CAD fields) and the tests can read it as it is.
// Each part's triangles are placed in the model by its frame, three corners each (as build.ts makes a plain board's,
// so the real look's eased edges are worked out the same way), with texture coordinates that run with its grain, chosen
// face by face from the engine's faces (a curved face is one material, all of it), and the triangles sorted by material
// so each material is one run. The grain comes from build.ts's grainOf with the part's own seed and stock, so the real
// shape's grain lands exactly where the plain board's was and nothing jumps when it swaps in. A dowel a joint added is
// drawn with the part whose joint added it (it moves with that part when the model is pulled apart), in hardwood.
import type { ModelMaterial, ModelPayload } from "../protocol.js";
import { grainOf, longestAxis } from "./build.js";
import type { CadModelInfo, CadPartArrays, CadPartInfo } from "./cadWire.js";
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

/** The payload part a dowel belongs to: its id is "<part>~<mate>~dowelN" (the longest id that fits, should one hold "~"). */
function ownerOf(id: string, ids: Map<string, number>): number | undefined {
  let best: [string, number] | undefined;
  for (const [pid, n] of ids) if (id.startsWith(`${pid}~`) && /~dowel\d+$/.test(id) && (!best || pid.length > best[0].length)) best = [pid, n];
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
    const buckets: number[][] = []; // per group (material slot x 2 + set): position (3), normal (3), uv (2) per corner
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
      const look = grainOf(p.made ? p : part, grain, boxSize(stock), stock);
      for (let f = 0; f + 1 < a.faces.length; f += 2) {
        const start = a.faces[f],
          count = a.faces[f + 1];
        const { set, uvOf } = look(faceWay(a, start, count, g));
        const bucket = (buckets[slot * 2 + set] ??= []);
        for (let t = start; t + 2 < start + count; t += 3) {
          const c = [a.index[t], a.index[t + 1], a.index[t + 2]];
          const P = c.map((i) => own(a.positions, i));
          const u = [P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]],
            v = [P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2]];
          if (Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) < 1e-9) continue; // a sliver with no area
          for (let k = 0; k < 3; k++) {
            const q = apply(frame, P[k]),
              m = applyDir(frame, own(a.normals, c[k])),
              uv = uvOf(P[k]);
            grow(bbox, q);
            bucket.push(q[0], q[1], q[2], m[0], m[1], m[2], uv[0], uv[1]);
          }
        }
      }
      for (let i = 0; i + 5 < a.edges.length; i += 6) {
        const e0 = apply(frame, [a.edges[i], a.edges[i + 1], a.edges[i + 2]]),
          e1 = apply(frame, [a.edges[i + 3], a.edges[i + 4], a.edges[i + 5]]);
        edges.push(e0[0], e0[1], e0[2], e1[0], e1[1], e1[2]);
      }
    }
    const corners = buckets.reduce((n, b) => n + (b ? b.length / 8 : 0), 0);
    const positions = new Float32Array(corners * 3),
      normals = new Float32Array(corners * 3),
      uvs = new Float32Array(corners * 2);
    const groups: CadGroup[] = [];
    let k = 0;
    buckets.forEach((b, mat) => {
      if (!b?.length) return;
      const start = k;
      for (let i = 0; i < b.length; i += 8, k++) {
        positions[k * 3] = b[i];
        positions[k * 3 + 1] = b[i + 1];
        positions[k * 3 + 2] = b[i + 2];
        normals[k * 3] = b[i + 3];
        normals[k * 3 + 1] = b[i + 4];
        normals[k * 3 + 2] = b[i + 5];
        uvs[k * 2] = b[i + 6];
        uvs[k * 2 + 1] = b[i + 7];
      }
      groups.push({ start, count: k - start, mat });
    });
    out.push({ index, id: part.id, positions, normals, uvs, groups, edges: new Float32Array(edges), bbox, materials, triangles: corners / 3 });
  }
  return out;
}

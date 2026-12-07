// Stage 0 of the body scan: understand the scene. From the frames alone (and the phone's gravity when it gave one):
// which way is up, where the floor is, which pixels are the person (the blob standing on the floor nearest the middle
// of the view, found by depth, no picture model), how tall he is (floor to the top of the head), where the turning
// axis is, and whether the scan can be measured at all (no floor, no person, cut off, too near or far, the camera moved,
// too few usable frames: each a plain reason). Pure functions over the internal shape (shape.ts).
import { angleDeg, cross, dot, unit, type Intrinsics, type Scan, type Vec3 } from "./shape.js";

export type Ground = {
  /** Unit vectors in the camera frame: up (against gravity), lateral (to the right in the picture, level), forward (level, away from the camera). */
  up: Vec3; lat: Vec3; fwd: Vec3;
  /** The camera's height above the floor (m). */
  camHeight: number;
  /** How up was found: the phone's gravity refined by the floor, or the floor alone. */
  via: "gravity" | "floor";
  floorPoints: number;
  /** Angle between the phone's gravity and the floor's own level (degrees), when both are known. */
  disagree: number | null;
};
/** One frame as stage 0 read it. mask: the person's pixels (1). */
export type FrameScene = {
  i: number; t: number; phase: "still" | "turn" | null;
  usable: boolean; why?: string;
  mask: Uint8Array | null;
  /** The person's top (cm above the floor, the crown worked out from the head's outline), and his middle (lateral, forward; m). */
  crown: number | null; lateral: number; forward: number;
  /** How many of his pixels. */
  pixels: number;
};
export type Stage0 =
  | { ok: false; why: string; detail?: string; ground?: Ground }
  | { ok: true; ground: Ground; background: Float32Array; frames: FrameScene[]; height: { cm: number; spread: number; frames: number }; axis: { lateral: number; forward: number }; distance: number; usable: number; notes: string[] };

export const REASONS = {
  noFloor: "The floor could not be found. Make sure some floor shows in front of your feet and around you.",
  noPerson: "No one could be found standing in the middle of the view.",
  cutTop: "The top of your head is cut off. Tilt the phone up a little or stand further back.",
  cutBottom: "Your feet are cut off. Tilt the phone down a little or stand further back.",
  tooNear: "You were too close. Stand 2 to 2.5 m from the phone.",
  tooFar: "You were too far away. Stand 2 to 2.5 m from the phone.",
  moved: "The phone moved during the scan. Keep it still on a tripod.",
  fewFrames: "Too few usable frames. Turn slowly, in small steps, for 20 to 40 seconds.",
  noDepth: "The recording has no depth readings that could be used.",
} as const;

/* ---------- geometry helpers ---------- */
/** The camera-frame ray through a pixel (u, v may be fractional), with depth 1. */
export const ray = (k: Intrinsics, u: number, v: number): Vec3 => [(u - k.cx) / k.fx, (v - k.cy) / k.fy, 1];
/** Per pixel, the world parts of its depth-1 ray: lateral, up, forward. A point is depth x these (+ the camera height up). */
export function rays(scan: Pick<Scan, "width" | "height" | "intrinsics">, g: Pick<Ground, "up" | "lat" | "fwd">) {
  const W = scan.width, H = scan.height, k = scan.intrinsics, rx = new Float32Array(W * H), ry = new Float32Array(W * H), rz = new Float32Array(W * H);
  for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) {
    const r = ray(k, u, v), i = v * W + u;
    rx[i] = dot(r, g.lat); ry[i] = dot(r, g.up); rz[i] = dot(r, g.fwd);
  }
  return { rx, ry, rz };
}
const valid = (d: number) => d > 0.2 && d < 9 && Number.isFinite(d);

/** The smallest-eigenvalue eigenvector of a symmetric 3 x 3 (Jacobi): a plane's normal from its points' spread. */
export function smallestEigen(m: number[][]): Vec3 {
  const a = m.map(r => [...r]), v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] ** 2;
    if (off < 1e-20) break;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) {
      if (Math.abs(a[p][q]) < 1e-30) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
      for (let k = 0; k < 3; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
      for (let k = 0; k < 3; k++) { const vkp = v[k][p], vkq = v[k][q]; v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq; }
    }
  }
  const i = [0, 1, 2].reduce((b, j) => a[j][j] < a[b][b] ? j : b, 0);
  return unit([v[0][i], v[1][i], v[2][i]]);
}
/** The plane through points (camera frame): its unit normal and the mean point. */
function fitPlane(pts: Float64Array, n: number) {
  let mx = 0, my = 0, mz = 0;
  for (let i = 0; i < n; i++) { mx += pts[3 * i]; my += pts[3 * i + 1]; mz += pts[3 * i + 2]; }
  mx /= n; my /= n; mz /= n;
  const c = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < n; i++) {
    const x = pts[3 * i] - mx, y = pts[3 * i + 1] - my, z = pts[3 * i + 2] - mz;
    c[0][0] += x * x; c[0][1] += x * y; c[0][2] += x * z; c[1][1] += y * y; c[1][2] += y * z; c[2][2] += z * z;
  }
  c[1][0] = c[0][1]; c[2][0] = c[0][2]; c[2][1] = c[1][2];
  return { normal: smallestEigen(c), mean: [mx, my, mz] as Vec3 };
}
/** A small fixed random sequence (so a scan always measures the same). */
function rng(seed: number) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

/** The floor in one frame: the largest level plane low in the picture. up: the vertical to look along (null: find it). */
export function findFloor(depth: Float32Array, scan: Pick<Scan, "width" | "height" | "intrinsics">, up: Vec3 | null): { normal: Vec3; camHeight: number; points: number } | null {
  const W = scan.width, H = scan.height, k = scan.intrinsics, step = W > 300 ? 3 : 1;
  const pts: number[] = [];
  for (let v = Math.floor(H * 0.5); v < H; v += step) for (let u = 0; u < W; u += step) {
    const d = depth[v * W + u]; if (!valid(d)) continue;
    pts.push((u - k.cx) / k.fx * d, (v - k.cy) / k.fy * d, d);
  }
  const n = pts.length / 3;
  if (n < 50) return null;
  let normal: Vec3 | null = null, offset = 0;
  if (up) {
    // heights along up: the floor is the busiest 1 cm band among the low points
    const hs = new Float64Array(n), bins = new Map<number, number>();
    for (let i = 0; i < n; i++) { hs[i] = pts[3 * i] * up[0] + pts[3 * i + 1] * up[1] + pts[3 * i + 2] * up[2]; const b = Math.round(hs[i] * 100); bins.set(b, (bins.get(b) ?? 0) + 1); }
    let best = 0, bestCount = 0;
    for (const [b, c] of bins) { const sum = c + (bins.get(b - 1) ?? 0) + (bins.get(b + 1) ?? 0); if (b < 0 && sum > bestCount) { best = b; bestCount = sum; } }
    if (bestCount < Math.max(40, n * 0.05)) return null;
    normal = up; offset = best / 100;
  } else {
    // no gravity: the plane most low points lie on, facing roughly up the picture
    const r = rng(7);
    let bestCount = 0;
    for (let it = 0; it < 300; it++) {
      const a = Math.floor(r() * n), b = Math.floor(r() * n), c = Math.floor(r() * n);
      const p = (i: number): Vec3 => [pts[3 * i], pts[3 * i + 1], pts[3 * i + 2]];
      const nn = unit(cross([p(b)[0] - p(a)[0], p(b)[1] - p(a)[1], p(b)[2] - p(a)[2]], [p(c)[0] - p(a)[0], p(c)[1] - p(a)[1], p(c)[2] - p(a)[2]]));
      if (Math.hypot(...nn) === 0) continue;
      const cand: Vec3 = nn[1] > 0 ? [-nn[0], -nn[1], -nn[2]] : nn; // up the picture is -y
      if (angleDeg(cand, [0, -1, 0]) > 50) continue;
      const off = dot(cand, p(a));
      let count = 0;
      for (let i = 0; i < n; i += 2) if (Math.abs(pts[3 * i] * cand[0] + pts[3 * i + 1] * cand[1] + pts[3 * i + 2] * cand[2] - off) < 0.02) count++;
      if (count > bestCount) { bestCount = count; normal = cand; offset = off; }
    }
    if (!normal || bestCount * 2 < Math.max(40, n * 0.05)) return null;
  }
  // refine: the points within 2.5 cm of it, fitted as a plane
  const inl = new Float64Array(n * 3);
  let m = 0;
  for (let i = 0; i < n; i++) {
    const h = pts[3 * i] * normal![0] + pts[3 * i + 1] * normal![1] + pts[3 * i + 2] * normal![2];
    if (Math.abs(h - offset) < 0.025) { inl[3 * m] = pts[3 * i]; inl[3 * m + 1] = pts[3 * i + 1]; inl[3 * m + 2] = pts[3 * i + 2]; m++; }
  }
  if (m < 40) return null;
  const fit = fitPlane(inl, m);
  let nn = fit.normal; if (dot(nn, normal!) < 0) nn = [-nn[0], -nn[1], -nn[2]];
  // the floor is below the camera: up . point is negative on the floor, so the camera stands -(up . mean) above it
  return { normal: nn, camHeight: -dot(nn, fit.mean), points: m };
}

/** The vertical and the level directions, from gravity checked against the floor (or the floor alone). */
export function findGround(scan: Scan, depth0: Float32Array): Ground | null {
  const g = scan.gravity ?? scan.frames.find(f => f.gravity)?.gravity ?? null;
  const upG = g && Math.hypot(...g) > 0.5 ? unit([-g[0], -g[1], -g[2]]) : null;
  let floor = findFloor(depth0, scan, upG);
  let via: Ground["via"] = "gravity", disagree: number | null = null, up: Vec3;
  if (upG && floor) {
    disagree = angleDeg(floor.normal, upG);
    // the floor's own level is the finer measure when it agrees with the phone; otherwise trust the phone
    up = disagree < 6 ? floor.normal : upG;
    if (disagree >= 6) floor = findFloor(depth0, scan, upG);
  } else {
    floor = findFloor(depth0, scan, null);
    if (!floor) return null;
    up = floor.normal; via = "floor";
  }
  if (!floor) return null;
  const camHeight = floor.camHeight;
  const fwd0 = unit([-(up[0] * up[2]), -(up[1] * up[2]), 1 - up[2] * up[2]]); // camera z, made level
  const lat0: Vec3 = [1 - up[0] * up[0], -(up[1] * up[0]), -(up[2] * up[0])]; // camera x, made level
  const lat = unit([lat0[0] - dot(lat0, fwd0) * fwd0[0], lat0[1] - dot(lat0, fwd0) * fwd0[1], lat0[2] - dot(lat0, fwd0) * fwd0[2]]);
  return { up, lat, fwd: fwd0, camHeight, via, floorPoints: floor.points, disagree };
}

/** The room without the person: for each pixel, the second farthest reading over the frames (one stray reading can't
 * move it). Where the person always stood, it is the farthest the person ever was. */
export function backgroundOf(scan: Scan, pick: (i: number) => Float32Array) {
  const n = scan.width * scan.height, far = new Float32Array(n), next = new Float32Array(n);
  for (let f = 0; f < scan.frames.length; f++) {
    const d = pick(f);
    for (let i = 0; i < n; i++) {
      const x = d[i]; if (!(x > 0.2 && x < 9)) continue;
      if (x > far[i]) { next[i] = far[i]; far[i] = x; } else if (x > next[i]) next[i] = x;
    }
  }
  for (let i = 0; i < n; i++) if (next[i] === 0) next[i] = far[i];
  return next;
}

/* ---------- the person in one frame ---------- */
const CELL = 0.04, X0 = -2.4, X1 = 2.4, Z0 = 0.6, Z1 = 5.0;
const NX = Math.round((X1 - X0) / CELL), NZ = Math.round((Z1 - Z0) / CELL);
/** A depth step between neighbours bigger than this is an edge (a mixed reading lies across it). */
const stepAt = (d: number) => 0.03 + 0.015 * d;
/** The person's pixels in one frame: solid readings (not across a depth step), above the floor, in the blob on the
 * floor-plan grid nearest the middle of the view. */
export function personMask(depth: Float32Array, conf: Uint8Array | null, scan: Pick<Scan, "width" | "height">, g: Ground, R: ReturnType<typeof rays>, axisHint: { lateral: number; forward: number } | null) {
  const W = scan.width, H = scan.height, n = W * H;
  const solid = new Uint8Array(n);
  for (let v = 1; v < H - 1; v++) for (let u = 1; u < W - 1; u++) {
    const i = v * W + u, d = depth[i];
    if (!valid(d) || (conf && conf[i] === 0)) continue;
    const s = stepAt(d);
    let bad = 0;
    for (const j of [i - 1, i + 1, i - W, i + W]) { const e = depth[j]; if (valid(e) && Math.abs(e - d) > s) bad++; }
    if (bad === 0) solid[i] = 1;
  }
  const cells = new Int32Array(NX * NZ), cellOf = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (!solid[i]) continue;
    const d = depth[i], h = g.camHeight + d * R.ry[i];
    if (h < 0.05 || h > 2.4) continue;
    const x = d * R.rx[i], z = d * R.rz[i];
    const cx = Math.floor((x - X0) / CELL), cz = Math.floor((z - Z0) / CELL);
    if (cx < 0 || cz < 0 || cx >= NX || cz >= NZ) continue;
    cells[cz * NX + cx]++; cellOf[i] = cz * NX + cx;
  }
  const need = Math.max(2, Math.round(2 * n / 49152));
  // connected blobs of busy cells (8 neighbours)
  const label = new Int32Array(NX * NZ).fill(-1), blobs: { count: number; sx: number; sz: number; cells: number; minX: number; maxX: number }[] = [];
  const stack: number[] = [];
  for (let c = 0; c < NX * NZ; c++) {
    if (cells[c] < need || label[c] >= 0) continue;
    const id = blobs.length, b = { count: 0, sx: 0, sz: 0, cells: 0, minX: Infinity, maxX: -Infinity };
    label[c] = id; stack.push(c);
    while (stack.length) {
      const q = stack.pop()!, qx = q % NX, qz = (q - qx) / NX;
      b.count += cells[q]; b.cells++; b.sx += (X0 + (qx + 0.5) * CELL) * cells[q]; b.sz += (Z0 + (qz + 0.5) * CELL) * cells[q];
      b.minX = Math.min(b.minX, X0 + qx * CELL); b.maxX = Math.max(b.maxX, X0 + (qx + 1) * CELL);
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const x = qx + dx, z = qz + dz; if (x < 0 || z < 0 || x >= NX || z >= NZ) continue;
        const r = z * NX + x; if (cells[r] >= need && label[r] < 0) { label[r] = id; stack.push(r); }
      }
    }
    blobs.push(b);
  }
  let pick = -1, score = -Infinity;
  blobs.forEach((b, id) => {
    if (b.count < 40) return;
    const x = b.sx / b.count, z = b.sz / b.count, wide = b.maxX - b.minX;
    if (wide > 2.2 || z < 1.0 || z > 4.2) return;
    const off = axisHint ? Math.hypot(x - axisHint.lateral, z - axisHint.forward) : Math.abs(x) * 1.5;
    const s = Math.log(b.count) - 2.5 * off;
    if (s > score) { score = s; pick = id; }
  });
  if (pick < 0) return null;
  const mask = new Uint8Array(n);
  let count = 0, sx = 0, sz = 0;
  for (let i = 0; i < n; i++) if (cellOf[i] >= 0 && label[cellOf[i]] === pick) { mask[i] = 1; count++; sx += depth[i] * R.rx[i]; sz += depth[i] * R.rz[i]; }
  return { mask, solid, pixels: count, lateral: sx / count, forward: sz / count };
}

/** How much of a pixel's footprint is the person: from its reading between the person's depth (fg) and the room's (bg). */
export function cover(d: number, fg: number, bg: number) {
  if (!valid(d)) return 0;
  if (!(bg > fg + 0.25)) return Math.abs(d - fg) < 0.06 ? 1 : 0; // no room behind to compare with: a plain yes or no
  return Math.min(1, Math.max(0, (bg - d) / (bg - fg)));
}

/** The readings outward from the end of a run of his pixels, and the room's depth beyond them. */
export type Side = { end: number; fg: number; out: Float32Array; room: number };
const ROOM_GAP = 0.3;
/** The readings outward from pixel `from` (by `step` in the image's flat index, up to 14 or the next of his pixels), and
 * the room beyond: the first steady reading well behind him, else the room seen there in other frames. */
export function sideOf(depth: Float32Array, mask: Uint8Array, bg: Float32Array, from: number, step: number, steps: number): Side {
  const fg = depth[from], out: number[] = [];
  for (let s = 1; s <= Math.min(14, steps); s++) { const p = from + step * s; if (mask[p]) break; out.push(depth[p]); }
  let room = NaN;
  for (let s = 0; s + 1 < out.length; s++) {
    const a = out[s], b = out[s + 1];
    if (valid(a) && valid(b) && a > fg + 0.45 && Math.abs(a - b) < 0.05) { room = (a + b) / 2; break; }
  }
  if (!Number.isFinite(room)) { let m = 0; for (let s = 1; s <= out.length; s++) m = Math.max(m, bg[from + step * s]); room = m; }
  return { end: from, fg, out: Float32Array.from(out), room };
}
/** How many pixels outward from a run's end are him: every reading in front of the room counts whole up to the first
 * that lies between him (at depth fg) and the room, then each mixed reading by how far it lies between the two. A hole
 * takes the mean of its neighbours. Without a room behind to compare with, a reading within 6 cm of him counts whole. */
export function edgeShare(s: Side, fg: number) {
  const n = s.out.length;
  if (!n) return 0;
  const room = s.room;
  const share = (d: number) => !valid(d) ? NaN : room > fg + ROOM_GAP ? Math.min(1, Math.max(0, (room - d) / (room - fg))) : (d < fg + 0.06 ? 1 : 0);
  const c = Array.from(s.out, share);
  for (let k = 0; k < n; k++) if (Number.isNaN(c[k])) { const a = c[k - 1], b = c[k + 1]; c[k] = Number.isFinite(a) && Number.isFinite(b) ? (a + b) / 2 : Number.isFinite(a) ? a : 0; }
  let sum = 0, mixed = false;
  for (let k = 0; k < n; k++) {
    if (c[k] < 0.02) break;
    if (mixed && c[k] > c[k - 1] + 0.05) break; // rising again: another part of him, or something else beyond a gap
    if (c[k] < 0.97) mixed = true;
    sum += c[k];
  }
  return sum;
}

/** The crown (cm above the floor) from the head's outline in one frame: the top edge found to a fraction of a pixel,
 * taken at the head's middle depth, then the small lift of the outline above the crown on a round head allowed for. */
export function crownOf(depth: Float32Array, mask: Uint8Array, bg: Float32Array, scan: Pick<Scan, "width" | "height" | "intrinsics">, g: Ground) {
  const W = scan.width, H = scan.height, k = scan.intrinsics;
  const top = new Int32Array(W).fill(-1);
  for (let u = 0; u < W; u++) for (let v = 0; v < H; v++) if (mask[v * W + u]) { top[u] = v; break; }
  let best = H;
  for (let u = 0; u < W; u++) if (top[u] >= 0 && top[u] < best) best = top[u];
  if (best >= H) return null;
  // the head: mask pixels within 15 cm below the top, its middle depth
  const vTop = best, pxPerM = k.fy / 2.2, headRows = Math.max(4, Math.round(0.15 * pxPerM));
  const ds: number[] = [];
  for (let v = vTop; v < Math.min(H, vTop + headRows); v++) for (let u = 0; u < W; u++) if (mask[v * W + u]) ds.push(depth[v * W + u]);
  if (ds.length < 6) return null;
  ds.sort((a, b) => a - b);
  const headZ = ds[Math.floor(ds.length / 2)] + 0.064; // the visible half of a head: its median depth lies about 0.7 of its radius in front of the middle
  // per column near the top: the top edge, to a fraction of a pixel
  const cols: number[] = [];
  for (let u = 0; u < W; u++) if (top[u] >= 0 && top[u] <= vTop + 1) cols.push(u);
  const heights: number[] = [];
  for (const u of cols) {
    const v0 = top[u], side = sideOf(depth, mask, bg, v0 * W + u, -W, v0);
    const edge = v0 - 0.5 - edgeShare(side, Math.max(side.fg, headZ));
    heights.push(g.camHeight + headZ * dot(ray(k, u, edge), g.up));
  }
  if (!heights.length) return null;
  heights.sort((a, b) => b - a);
  const h = heights.length >= 3 ? heights[1] : heights[0];
  // a round head's outline seen from below stands a little above its crown at the middle's depth: take it off
  const elev = Math.atan2(h - g.camHeight, headZ), b = 0.085, a = 0.115;
  return 100 * (h - (Math.sqrt(b * b * Math.tan(elev) ** 2 + a * a) - a));
}

/** Stage 0 over the whole scan. depthOf: a frame's depth (read once per pass). */
export function stage0(scan: Scan, progress: (share: number) => void = () => undefined): Stage0 {
  if (!scan.frames.length) return { ok: false, why: REASONS.fewFrames };
  const W = scan.width, H = scan.height;
  const first = scan.frames[0].depth();
  let some = 0; for (let i = 0; i < first.length; i += 7) if (valid(first[i])) some++;
  if (some < first.length / 70) return { ok: false, why: REASONS.noDepth };
  const g = findGround(scan, first);
  if (!g) return { ok: false, why: REASONS.noFloor };
  const notes: string[] = [];
  if (g.via === "floor") notes.push("No gravity came with the scan: the vertical was taken from the floor.");
  if (g.disagree !== null && g.disagree >= 6) notes.push(`The floor and the phone's gravity disagree by ${g.disagree.toFixed(1)} degrees: the phone's was used.`);
  // the camera must not move: the floor (height and level) checked on frames through the scan
  const R = rays(scan, g);
  const checks = [...new Set([0, 0.25, 0.5, 0.75, 1].map(p => Math.round(p * (scan.frames.length - 1))))];
  const firstFloor = findFloor(first, scan, g.up);
  for (const c of checks) {
    const f = findFloor(scan.frames[c].depth(), scan, g.up);
    if (!f || !firstFloor) continue;
    if (Math.abs(f.camHeight - firstFloor.camHeight) > 0.03 || angleDeg(f.normal, firstFloor.normal) > 1.5) return { ok: false, why: REASONS.moved, ground: g };
  }
  progress(0.05);
  const background = backgroundOf(scan, i => scan.frames[i].depth());
  progress(0.15);
  // the room behind must stay put too: frames compared with the first where both see the room
  const bgFirst = first, frames: FrameScene[] = [];
  let hint: { lateral: number; forward: number } | null = null;
  for (let f = 0; f < scan.frames.length; f++) {
    const fr = scan.frames[f], depth = fr.depth(), conf = fr.conf ? fr.conf() : null;
    const scene: FrameScene = { i: fr.i, t: fr.t, phase: fr.phase ?? null, usable: false, mask: null, crown: null, lateral: 0, forward: 0, pixels: 0 };
    frames.push(scene);
    if (f % 10 === 5) {
      let diff = 0, n = 0;
      for (let i = 0; i < W * H; i += 5) { const a = depth[i], b = bgFirst[i]; if (valid(a) && valid(b) && a > background[i] - 0.05 && b > background[i] - 0.05 && background[i] > 1) { diff += Math.abs(a - b) > 0.06 ? 1 : 0; n++; } }
      if (n > 200 && diff / n > 0.35) return { ok: false, why: REASONS.moved, ground: g };
    }
    const person = personMask(depth, conf, scan, g, R, hint);
    if (!person || person.pixels < 0.01 * W * H) { scene.why = "no person"; continue; }
    scene.mask = person.mask; scene.pixels = person.pixels; scene.lateral = person.lateral; scene.forward = person.forward;
    progress(0.15 + 0.35 * (f + 1) / scan.frames.length);
    hint = { lateral: person.lateral, forward: person.forward };
    // cut off: his pixels on the top rows, or on the bottom rows above the feet
    let topCut = 0, bottomCut = 0;
    for (let u = 0; u < W; u++) { if (person.mask[W + u] || person.mask[2 * W + u]) topCut++; const i = (H - 3) * W + u; if (person.mask[i] && g.camHeight + depth[i] * R.ry[i] > 0.15) bottomCut++; }
    if (topCut > 1) { scene.why = "cut top"; continue; }
    if (bottomCut > 1) { scene.why = "cut bottom"; continue; }
    scene.crown = crownOf(depth, person.mask, background, scan, g);
    if (scene.crown === null) { scene.why = "no head"; continue; }
    scene.usable = true;
    progress(0.15 + 0.35 * (f + 1) / scan.frames.length);
  }
  const usable = frames.filter(f => f.usable);
  // too near or too far first: it explains a cut-off head or feet better than the cut-off does
  const seen = frames.filter(f => f.mask);
  if (seen.length >= frames.length / 2) {
    const where = [...seen.map(f => f.forward)].sort((a, b) => a - b)[Math.floor(seen.length / 2)];
    if (where < 1.5) return { ok: false, why: REASONS.tooNear, ground: g };
    if (where > 3.2) return { ok: false, why: REASONS.tooFar, ground: g };
  }
  if (usable.length < 20) {
    const why = frames.filter(f => !f.usable).map(f => f.why);
    const most = (w: string) => why.filter(x => x === w).length;
    if (most("cut top") > frames.length / 3) return { ok: false, why: REASONS.cutTop, ground: g };
    if (most("cut bottom") > frames.length / 3) return { ok: false, why: REASONS.cutBottom, ground: g };
    if (most("no person") > frames.length / 2) return { ok: false, why: REASONS.noPerson, ground: g };
    return { ok: false, why: REASONS.fewFrames, ground: g };
  }
  const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
  const crowns = usable.map(f => f.crown!), cm = med(crowns);
  const spread = Math.sqrt(crowns.reduce((a, c) => a + (c - cm) ** 2, 0) / crowns.length);
  const axis = { lateral: med(usable.map(f => f.lateral)), forward: med(usable.map(f => f.forward)) };
  const distance = axis.forward;
  if (distance < 1.5) return { ok: false, why: REASONS.tooNear, ground: g };
  if (distance > 3.2) return { ok: false, why: REASONS.tooFar, ground: g };
  progress(0.5);
  return { ok: true, ground: g, background, frames, height: { cm, spread, frames: usable.length }, axis, distance, usable: usable.length, notes };
}

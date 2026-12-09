import * as THREE from "three";
import { buildModel, buildPart, type BuiltModel } from "../../../../src/shared/model3d/build.js";
import type { ModelPart, ModelPayload } from "../../../../src/shared/protocol.js";

export const supportsRoom = (nav: Pick<Navigator, "userAgent" | "maxTouchPoints"> = navigator) => /iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
const colours: Record<string, number> = { pine: 0xe3c48f, hardwood: 0xb07250, oak: 0xcba779, walnut: 0x6f4b33, ply: 0xddc79f, mdf: 0xb08a60, steel: 0xa9afb5, concrete: 0xa3a19b, plain: 0xd9d5cd };
const OUTLINE = 0xfff0a0, HANDLE = 0xff7a1a, MARK = 0x2f7fe0;
export const SIGHT = 1000;
/** The sizes offered, as 1:n (1 is true size), and how far back it can stand, in real metres (0: where he taps). */
export const ROOM_SIZES = [1, 2, 5, 10, 20, 50] as const, ROOM_BACKS = [0, 5, 10, 20] as const;
/**
 * How the room file is made. scale: 1:n, 1 (the default) true size. turn: degrees, anticlockwise seen from above; 0 has
 * the model's front (its low y) towards him. back: metres of clear floor from the spot he taps to the model's near side,
 * along the file's forward direction (-z); 0 (the default) puts it down at that spot as before. buttons: the trial's
 * discs that turn, move and size it in Apple's viewer. Pinching is the link's, not the file's.
 */
export type RoomOpts = { scale?: number; turn?: number; back?: number; buttons?: boolean };
/** The link for Apple's viewer: true size never resizes with fingers (it is kept true to line up with a real floor);
 *  below it, pinching is allowed unless he switched it off. */
export const roomLink = (url: string, scale: number, pinch: boolean) => (scale > 1 && pinch ? url : `${url}#allowsContentScaling=0`);
/** A turn (degrees, anticlockwise from above) in [-180, 180). */
export const normTurn = (t: number) => ((((Math.round(t) % 360) + 540) % 360) - 180);
/** The turn that puts the side the 3D view looks at towards him when placed, to the nearest 15°: from the camera's
 *  place relative to what it looks at, in the model's frame (x, y; z up; its front is -y). */
export function lookingTurn([x, y]: [number, number]): number {
  if (Math.hypot(x, y) < 1e-9) return 0; // straight down from above: as drawn
  return normTurn(Math.round((-90 - (Math.atan2(y, x) * 180) / Math.PI) / 15) * 15);
}
/** Which side faces him, in words. */
export function facing(t: number): string {
  t = normTurn(t);
  if (t === 0) return "Its front faces you";
  if (t === -180) return "Its back faces you";
  if (t === 90) return "Its left side faces you";
  if (t === -90) return "Its right side faces you";
  return `Front turned ${Math.abs(t)}° ${t > 0 ? "anticlockwise" : "clockwise"}`;
}
/** A length as placed, in plain numbers: metres from a metre up, millimetres below. */
export function placed(m: number): string {
  if (m >= 0.995) return `${Number((Math.round(m * 10) / 10).toFixed(1))} m`;
  const mm = m * 1000;
  return `${mm >= 100 ? Math.round(mm / 10) * 10 : Math.max(1, Math.round(mm))} mm`;
}
export const sizeWords = (s: { long: number; wide: number; high: number }) => `About ${placed(s.long)} long, ${placed(s.wide)} wide and ${placed(s.high)} high.`;

/** A base's outline on the floor: a strip 30 mm wide and 2 mm high just inside each edge, so it lines up with the real one. */
function outline([length, width]: number[]): ModelPart[] {
  const w = Math.min(30, length / 4, width / 4);
  const strip = (n: number, size: [number, number, number], at: [number, number, number]): ModelPart => ({ id: `outline-${n}`, name: "Outline", material: "plain", stock: { type: "box", size, at } });
  return [strip(1, [length, w, 2], [0, 0, 0]), strip(2, [length, w, 2], [0, width - w, 0]), strip(3, [w, width - 2 * w, 2], [0, w, 0]), strip(4, [w, width - 2 * w, 2], [length - w, w, 0])];
}
/** Each edge of the base carried on past its corners, a thin strip a metre long, so an edge can be sighted along the
 *  real one from a distance and each corner is a cross on the floor. The two at the first corner are the handle's. */
function sights([length, width]: number[]): ModelPart[] {
  const w = 20, s = SIGHT;
  const strip = (id: string, size: [number, number, number], at: [number, number, number]): ModelPart => ({ id, name: "Sight", material: "plain", stock: { type: "box", size, at } });
  return [
    strip("handle-1", [s, w, 2], [-s, 0, 0]), strip("handle-2", [w, s, 2], [0, -s, 0]),
    strip("sight-1", [s, w, 2], [length, 0, 0]), strip("sight-2", [w, s, 2], [length - w, -s, 0]),
    strip("sight-3", [s, w, 2], [-s, width - w, 0]), strip("sight-4", [w, s, 2], [0, width, 0]),
    strip("sight-5", [s, w, 2], [length, width - w, 0]), strip("sight-6", [w, s, 2], [length - w, width, 0]),
  ];
}
/** Below true size: a thin strip round the whole thing on the floor, just outside it, so he can see where it sits. About
 *  0.6% of its placed length wide (1.5 to 10 mm as placed) and 1 mm high as placed; in the model's millimetres here. */
function footprint(b: { min: number[]; max: number[] }, k: number): ModelPart[] {
  const long = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]) * k;
  const w = Math.min(10, Math.max(1.5, long * 0.006)) / k, h = 1 / k;
  const [x0, y0, x1, y1, z] = [b.min[0] - w, b.min[1] - w, b.max[0] + w, b.max[1] + w, b.min[2]];
  const strip = (n: number, size: [number, number, number], at: [number, number, number]): ModelPart => ({ id: `footprint-${n}`, name: "Footprint", material: "plain", stock: { type: "box", size, at } });
  return [strip(1, [x1 - x0, w, h], [x0, y0, z]), strip(2, [x1 - x0, w, h], [x0, y1 - w, z]), strip(3, [w, y1 - y0 - 2 * w, h], [x0, y0 + w, z]), strip(4, [w, y1 - y0 - 2 * w, h], [x1 - w, y0 + w, z])];
}

/** Where everything goes, worked out once for a model and a set of choices. */
type Place = { n: number; k: number; base?: { size: number[]; part: string }; px: number; py: number; floor: number; c: number; s: number; turned: boolean; back: number; ox: number; oz: number };
/** Any turn the file is asked for, in [-180, 180) degrees (the sheet's are whole degrees; normTurn). */
const turnOf = (deg = 0) => ((((Math.round(deg * 1000) / 1000) % 360) + 540) % 360) - 180;
function placeFor(payload: ModelPayload, built: BuiltModel, opts: RoomOpts): Place {
  // An arrangement on a base goes down on the real floor at true size: the slab is left out, its outline is drawn on
  // the floor to line up with the real edges, and the floor is the base's top; its handle (the base's first corner,
  // where its two orange strips cross) is the file's own zero point. Anything else, and everything below true size,
  // stands on its lowest point and is held by its middle.
  const want = opts.scale ?? 1, n = (ROOM_SIZES as readonly number[]).includes(want) ? want : 1, k = n === 1 ? 1 : 1 / n;
  const base = n === 1 ? payload.arrangement?.base : undefined;
  const px = base ? 0 : (built.bbox.min[0] + built.bbox.max[0]) / 2, py = base ? 0 : (built.bbox.min[1] + built.bbox.max[1]) / 2, floor = base ? 0 : built.bbox.min[2];
  const deg = turnOf(opts.turn), r = (deg * Math.PI) / 180, back = Math.max(0, opts.back ?? 0);
  const p: Place = { n, k, base, px, py, floor, c: Math.cos(r), s: Math.sin(r), turned: deg !== 0, back, ox: 0, oz: 0 };
  if (back > 0) {
    // Stood back: its middle straight ahead of the spot he taps, its near side that far away.
    let x0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const part of solid(built, base)) {
      const v = part.mesh!.positions;
      for (let i = 0; i < v.length; i += 3) { const [x, , z] = at(p, v[i], v[i + 1], v[i + 2]); x0 = Math.min(x0, x); x1 = Math.max(x1, x); z1 = Math.max(z1, z); }
    }
    if (Number.isFinite(x0)) (p.ox = -(x0 + x1) / 2), (p.oz = -back - z1);
  }
  return p;
}
const solid = (built: BuiltModel, base?: { part: string }) => built.parts.filter((p) => p.mesh && p.id !== base?.part);
/** A model point (mm, z up) in the file (metres, y up, its front towards +z), before standing back. The order of the
 *  sums is today's, so at true size with no turn every number is exactly what it was. */
function at(p: Place, x: number, y: number, z: number): [number, number, number] {
  let dx = x - p.px, dy = y - p.py;
  if (p.turned) [dx, dy] = [dx * p.c - dy * p.s, dx * p.s + dy * p.c];
  return [(dx / 1000) * p.k, ((z - p.floor) / 1000) * p.k, (-dy / 1000) * p.k];
}

/** What the sheet shows: each part's outline from above in the file's metres (x across, z towards him), the near side,
 *  and the placed size (long, wide, high) in metres. Everything as the file has it. */
export function roomPlan(payload: ModelPayload, opts: RoomOpts = {}, built = buildModel(payload, { mesh: true })) {
  const p = placeFor(payload, built, opts), hulls: [number, number][][] = [];
  // the size as placed is the model's own (along its x and y, and its height), whichever way it faces
  const own = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, h0: Infinity, h1: -Infinity };
  let near = -Infinity;
  for (const part of solid(built, p.base)) {
    const v = part.mesh!.positions, pts: [number, number][] = [];
    for (let i = 0; i < v.length; i += 3) {
      const [x, h, z] = at(p, v[i], v[i + 1], v[i + 2]);
      pts.push([x + p.ox, z + p.oz]); near = Math.max(near, z + p.oz);
      own.x0 = Math.min(own.x0, v[i]); own.x1 = Math.max(own.x1, v[i]); own.y0 = Math.min(own.y0, v[i + 1]); own.y1 = Math.max(own.y1, v[i + 1]);
      own.h0 = Math.min(own.h0, h); own.h1 = Math.max(own.h1, h);
    }
    if (pts.length) hulls.push(hull(pts));
  }
  const a = Math.max(0, ((own.x1 - own.x0) / 1000) * p.k), b = Math.max(0, ((own.y1 - own.y0) / 1000) * p.k);
  // at true size on a base, the base's outline on the floor (its slab is not in the file)
  const ground = p.base ? ([[0, 0], [p.base.size[0], 0], [p.base.size[0], p.base.size[1]], [0, p.base.size[1]]] as const).map(([x, y]) => { const q = at(p, x, y, 0); return [q[0] + p.ox, q[2] + p.oz] as [number, number]; }) : null;
  return { hulls, ground, near: Number.isFinite(near) ? near : 0, back: p.back, size: { long: Math.max(a, b), wide: Math.min(a, b), high: Math.max(0, own.h1 - own.h0) } };
}
/** The convex outline of points (monotone chain), anticlockwise. */
function hull(points: [number, number][]): [number, number][] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [], upper: [number, number][] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of p.reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/* ---------- small flat shapes for the marker and the trial's discs: convex polygons, anticlockwise, in metres ---------- */
type Poly = [number, number][];
const ccw = (q: Poly): Poly => (q.reduce((s, a, i) => s + a[0] * q[(i + 1) % q.length][1] - q[(i + 1) % q.length][0] * a[1], 0) < 0 ? [...q].reverse() : q);
const circle = (r: number, n = 40, x = 0, y = 0): Poly => Array.from({ length: n }, (_, i) => [x + r * Math.cos((2 * Math.PI * i) / n), y + r * Math.sin((2 * Math.PI * i) / n)] as [number, number]);
/** A band between two radii from angle a0 to a1 (radians), as quads. */
const arc = (r0: number, r1: number, a0: number, a1: number, steps = 12): Poly[] => Array.from({ length: steps }, (_, i) => {
  const s = a0 + ((a1 - a0) * i) / steps, e = a0 + ((a1 - a0) * (i + 1)) / steps;
  return ccw([[r0 * Math.cos(s), r0 * Math.sin(s)], [r1 * Math.cos(s), r1 * Math.sin(s)], [r1 * Math.cos(e), r1 * Math.sin(e)], [r0 * Math.cos(e), r0 * Math.sin(e)]]);
});
const rect = (x0: number, y0: number, x1: number, y1: number): Poly => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
/** Flat polygons facing +z at height z (in the shape's own frame), as a geometry; flip faces them -z. */
function flat(polys: Poly[], z: number, flip = false): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [];
  for (const q of polys.map(ccw)) for (let i = 1; i + 1 < q.length; i++) {
    const tri = flip ? [q[0], q[i + 1], q[i]] : [q[0], q[i], q[i + 1]];
    for (const [x, y] of tri) pos.push(x, y, z), nor.push(0, 0, flip ? -1 : 1);
  }
  return new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3)).setAttribute("normal", new THREE.BufferAttribute(new Float32Array(nor), 3));
}
/** A disc (radius r, thickness t) facing +z: both faces and its rim. */
function disc(r: number, t: number, n = 32): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], c = circle(r, n);
  const push = (p: number[], q: number[]) => (pos.push(...p), nor.push(...q));
  for (let i = 1; i + 1 < n; i++) {
    for (const [x, y] of [c[0], c[i], c[i + 1]]) push([x, y, t / 2], [0, 0, 1]);
    for (const [x, y] of [c[0], c[i + 1], c[i]]) push([x, y, -t / 2], [0, 0, -1]);
  }
  for (let i = 0; i < n; i++) {
    const a = c[i], b = c[(i + 1) % n], na = [a[0] / r, a[1] / r, 0], nb = [b[0] / r, b[1] / r, 0];
    push([a[0], a[1], -t / 2], na); push([b[0], b[1], -t / 2], nb); push([b[0], b[1], t / 2], nb);
    push([a[0], a[1], -t / 2], na); push([b[0], b[1], t / 2], nb); push([a[0], a[1], t / 2], na);
  }
  return new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3)).setAttribute("normal", new THREE.BufferAttribute(new Float32Array(nor), 3));
}
/** A small box (a speck), centred at x, y, z. */
function speck(x: number, y: number, z: number, h = 0.002): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [];
  const faces: [number[], number[][]][] = [
    [[1, 0, 0], [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]]], [[-1, 0, 0], [[-1, -1, 1], [-1, 1, 1], [-1, 1, -1], [-1, -1, -1]]],
    [[0, 1, 0], [[-1, 1, -1], [-1, 1, 1], [1, 1, 1], [1, 1, -1]]], [[0, -1, 0], [[-1, -1, 1], [-1, -1, -1], [1, -1, -1], [1, -1, 1]]],
    [[0, 0, 1], [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]], [[0, 0, -1], [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]]],
  ];
  for (const [n, q] of faces) for (const i of [0, 1, 2, 0, 2, 3]) pos.push(x + q[i][0] * h, y + q[i][1] * h, z + q[i][2] * h), nor.push(...n);
  return new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3)).setAttribute("normal", new THREE.BufferAttribute(new Float32Array(nor), 3));
}
/** The spot he taps when it stands back: a blue ring on the floor with a dot in it and an arrow towards the model.
 *  Drawn flat with +y away from him; laid on the floor that is -z, the file's forward. */
function markerShape(): Poly[] {
  return [...arc(0.15, 0.2, 0, 2 * Math.PI, 48), circle(0.04, 24), [[-0.09, 0.26], [0.09, 0.26], [0, 0.44]]];
}

/** The trial's six discs, left to right: what each does, its colour, and its sign (drawn on its face, up is away). */
export const TRIAL = [
  { id: "Anticlockwise", acts: "spin", colour: 0x2876c8 }, { id: "Clockwise", acts: "spin", colour: 0x2876c8 },
  { id: "Back", acts: "push", colour: 0x209864 }, { id: "Closer", acts: "push", colour: 0x209864 },
  { id: "Smaller", acts: "size", colour: 0xe96324 }, { id: "Bigger", acts: "size", colour: 0xe96324 },
] as const;
/** Each tap: 15 degrees, 2 metres, or a quarter bigger (and back). */
export const TRIAL_STEP = { turn: 15, move: 2, grow: 1.25 };
/** Where the discs sit: their middles this high off the floor (metres; a tilted disc just clears it), and this far in
 *  front of the model's near side when it goes down where he taps. */
export const TRIAL_HEIGHT = 0.09, TRIAL_CLEAR = 1;
function sign(id: (typeof TRIAL)[number]["id"]): Poly[] {
  const turn = (dir: 1 | -1) => {
    // a band most of the way round, and its arrowhead pointing the way it turns
    const a0 = dir > 0 ? 0.55 : Math.PI - 0.55, a1 = dir > 0 ? 2 * Math.PI - 0.95 : -Math.PI + 0.95, rm = 0.031, e = a1;
    const t = [-Math.sin(e) * dir, Math.cos(e) * dir];
    const head: Poly = [[(rm - 0.018) * Math.cos(e), (rm - 0.018) * Math.sin(e)], [(rm + 0.018) * Math.cos(e), (rm + 0.018) * Math.sin(e)], [rm * Math.cos(e) + 0.026 * t[0], rm * Math.sin(e) + 0.026 * t[1]]];
    return [...arc(0.025, 0.037, a0, a1, 14), head];
  };
  if (id === "Anticlockwise") return turn(1);
  if (id === "Clockwise") return turn(-1);
  if (id === "Back") return [rect(-0.006, -0.032, 0.006, 0.01), [[-0.02, 0.008], [0.02, 0.008], [0, 0.036]]];
  if (id === "Closer") return [rect(-0.006, -0.01, 0.006, 0.032), [[-0.02, -0.008], [0, -0.036], [0.02, -0.008]]];
  if (id === "Smaller") return [rect(-0.028, -0.006, 0.028, 0.006)];
  return [rect(-0.028, -0.006, 0.028, 0.006), rect(-0.006, 0.006, 0.006, 0.028), rect(-0.006, -0.028, 0.006, -0.006)];
}

/** The room file: a USDZ for Apple's viewer. With no choices it is exactly the file it always was. */
export async function roomFile(payload: ModelPayload, opts: RoomOpts = {}, built = buildModel(payload, { mesh: true })): Promise<Blob> {
  const p = placeFor(payload, built, opts), base = p.base, k = p.k;
  // true size on a base: its outline and sight lines; below true size: a thin strip round it
  const lines = (base ? [...outline(base.size), ...sights(base.size)] : p.n > 1 ? footprint(built.bbox, k) : []).map((q) => buildPart(q, { mesh: true }));
  const root = new THREE.Group(), trial = opts.buttons ? trialFrame(root) : null;
  const dispose: { dispose(): void }[] = [];
  const material = (colour: number, rough = 0.5, metal = 0) => { const m = new THREE.MeshStandardMaterial({ color: colour, roughness: rough, metalness: metal }); dispose.push(m); return m; };
  const add = (into: THREE.Object3D, geometry: THREE.BufferGeometry, m: THREE.Material, name: string) => { const mesh = new THREE.Mesh(geometry, m); mesh.name = name; into.add(mesh); dispose.push(geometry); return mesh; };
  try {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const part of [...solid(built, base), ...lines]) {
      if (!part.mesh) continue;
      const positions = new Float32Array(part.mesh.positions.length), normals = new Float32Array(part.mesh.normals.length);
      const line = lines.includes(part);
      for (let n = 0; n < positions.length; n += 3) {
        [positions[n], positions[n + 1], positions[n + 2]] = at(p, part.mesh.positions[n], part.mesh.positions[n + 1], part.mesh.positions[n + 2]);
        if (p.back > 0) (positions[n] += p.ox), (positions[n + 2] += p.oz);
        let nx = part.mesh.normals[n], ny = part.mesh.normals[n + 1];
        if (p.turned) [nx, ny] = [nx * p.c - ny * p.s, nx * p.s + ny * p.c];
        normals[n] = nx; normals[n + 1] = part.mesh.normals[n + 2]; normals[n + 2] = -ny;
        if (!line) (x0 = Math.min(x0, positions[n])), (x1 = Math.max(x1, positions[n])), (z0 = Math.min(z0, positions[n + 2])), (z1 = Math.max(z1, positions[n + 2]));
      }
      const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(positions, 3)).setAttribute("normal", new THREE.BufferAttribute(normals, 3));
      const handle = line && part.id.startsWith("handle");
      const m = material(handle ? HANDLE : line ? OUTLINE : colours[part.material], line ? 0.5 : 0.7, part.material === "steel" ? 0.3 : 0);
      add(trial?.model ?? root, geometry, m, handle ? "Handle" : line ? (part.id.startsWith("sight") ? "Sight" : part.id.startsWith("footprint") ? "Footprint" : "Outline") : part.id);
    }
    if (p.back > 0) {
      // The spot he taps, and a speck as far behind it as the model's far side is in front: whether Apple's viewer
      // puts the file's zero point or the middle of everything where he taps, it is this spot either way.
      const blue = material(MARK);
      add(root, flat(markerShape(), 0).rotateX(-Math.PI / 2).translate(0, 0.003, 0), blue, "Marker");
      if (Number.isFinite(z0)) add(root, speck(0, 0.002, -z0), blue, "Balance");
    }
    if (trial && Number.isFinite(x0)) trialDiscs(trial, { x: (x0 + x1) / 2, z: (z0 + z1) / 2, near: z1, back: p.back }, material, add);
    root.updateMatrixWorld(true);
    const { USDZExporter } = await import("three/addons/exporters/USDZExporter.js");
    const out = await new USDZExporter().parseAsync(root, { quickLookCompatible: true });
    return new Blob([trial ? await withBehaviours(out) : out], { type: "model/vnd.usdz+zip" });
  } finally { for (const d of dispose) d.dispose(); }
}

/* ---------- the trial: discs in the room that turn, move and size the model when tapped ---------- */
// The model sits in nested transforms so each disc changes one thing about one of them, from no change at all:
// Push (moves along the file's forward line) > Centre (fixed, the model's middle on the floor) > Spin (turns about that
// middle) > Size (grows or shrinks about it) > Held (fixed, the middle again, undone) > the model as the file has it.
// So whatever order Apple's viewer adds a relative change in, a turn is only ever a turn, a move only a move.
const T = "Trial";
type Trial = { root: THREE.Group; push: THREE.Group; centre: THREE.Group; spin: THREE.Group; size: THREE.Group; model: THREE.Group };
function trialFrame(root: THREE.Group): Trial {
  const g = (name: string, parent: THREE.Object3D) => { const o = new THREE.Group(); o.name = `${T}${name}`; parent.add(o); return o; };
  root.name = `${T}Room`;
  const push = g("Push", root), centre = g("Centre", push), spin = g("Spin", centre), size = g("Size", spin), model = g("Held", size);
  return { root, push, centre, spin, size, model };
}
function trialDiscs(t: Trial, m: { x: number; z: number; near: number; back: number }, material: (c: number) => THREE.Material, add: (into: THREE.Object3D, g: THREE.BufferGeometry, m: THREE.Material, name: string) => unknown) {
  t.centre.position.set(m.x, 0, m.z);
  t.model.position.set(-m.x, 0, -m.z);
  // A row of six down on the floor, tilted to face someone standing, well clear of the model: past the spot he taps
  // when it stands back, or a metre in front of its near side when it goes down where he taps. On the floor and nearer
  // him, they show below the model on his screen and never across it (they were at bench height, 0.6 m in front, and
  // sat over a small table). Real size whatever the model's size. They ride with the model when it is moved back or
  // closer (they are inside Push), so it never comes over them; turning and sizing leave them where they are.
  const buttons = new THREE.Group(); buttons.name = `${T}Buttons`; t.push.add(buttons);
  const z = m.back > 0 ? -Math.min(0.9, m.back / 2) : m.near + TRIAL_CLEAR, white = material(0xfff7ef);
  TRIAL.forEach((d, i) => {
    const b = new THREE.Group(); b.name = `${T}${d.id}`; b.position.set((i - 2.5) * 0.19, TRIAL_HEIGHT, z); b.rotation.x = -Math.PI / 4; buttons.add(b);
    add(b, disc(0.075, 0.02), material(d.colour), `${T}${d.id}Disc`);
    add(b, flat(sign(d.id), 0.0115), white, `${T}${d.id}Sign`);
  });
  // what each tap adds, kept as plain transforms that nothing draws
  const targets = new THREE.Group(); targets.name = `${T}Targets`; t.root.add(targets);
  for (const d of TRIAL) {
    const o = new THREE.Group(); o.name = `${T}${d.id}By`; targets.add(o);
    if (d.id === "Anticlockwise" || d.id === "Clockwise") o.rotation.y = ((d.id === "Anticlockwise" ? 1 : -1) * TRIAL_STEP.turn * Math.PI) / 180;
    else if (d.id === "Back" || d.id === "Closer") o.position.set(0, 0, d.id === "Back" ? -TRIAL_STEP.move : TRIAL_STEP.move);
    else o.scale.setScalar(d.id === "Bigger" ? TRIAL_STEP.grow : 1 / TRIAL_STEP.grow);
  }
}
/** The paths the behaviours point at, under the scene three.js writes (/Root/Scenes/Scene). */
const SCENE = "/Root/Scenes/Scene", ROOM = `${SCENE}/${T}Room`;
const AFFECTS = { push: `${ROOM}/${T}Push`, spin: `${ROOM}/${T}Push/${T}Centre/${T}Spin`, size: `${ROOM}/${T}Push/${T}Centre/${T}Spin/${T}Size` };
/** One tap behaviour per disc, as Apple's preliminary schemas write them (Preliminary_Behavior with a TapGesture
 *  trigger and a Transform action inside a Group), added inside the scene of the file three.js made. */
export function trialBehaviours(): string {
  const list = (paths: string[]) => `[ ${paths.map((q) => `<${q}>`).join(", ")} ]`;
  return TRIAL.map((d) => {
    const at = `${SCENE}/${T}${d.id}Tap`;
    return [
      `def Preliminary_Behavior "${T}${d.id}Tap"`, "{",
      `\trel triggers = ${list([`${at}/Tap`])}`, `\trel actions = ${list([`${at}/Entry`])}`, "\tuniform bool exclusive = false", "",
      '\tdef Preliminary_Trigger "Tap"', "\t{", '\t\tuniform token info:id = "TapGesture"', `\t\trel affectedObjects = ${list([`${AFFECTS.push}/${T}Buttons/${T}${d.id}`])}`, "\t}", "",
      '\tdef Preliminary_Action "Entry"', "\t{", '\t\tuniform token info:id = "Group"', '\t\tuniform token type = "serial"', "\t\tuniform bool loops = false", "\t\tuniform uint performCount = 1", `\t\trel actions = ${list([`${at}/Move`])}`, "\t}", "",
      '\tdef Preliminary_Action "Move"', "\t{", '\t\tuniform token info:id = "Transform"', `\t\trel affectedObjects = ${list([AFFECTS[d.acts]])}`,
      `\t\trel xformTarget = <${ROOM}/${T}Targets/${T}${d.id}By>`, '\t\tuniform token type = "relative"', "\t\tuniform double duration = 0.3", '\t\tuniform token easeType = "inout"', "\t}",
      "}",
    ].join("\n");
  }).join("\n\n");
}
/** Open the file three.js made, put the behaviours inside its scene, and pack it again: stored, each file's data on a
 *  64-byte boundary, the scene first, as Apple's viewer wants. */
async function withBehaviours(zip: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const { unzipSync, zipSync, strFromU8, strToU8 } = await import("three/addons/libs/fflate.module.js");
  const files = unzipSync(zip), names = Object.keys(files), scene = strFromU8(files["model.usda"]);
  const end = scene.indexOf('\n\t\t}\n\t}\n}\n\ndef "Materials"');
  // every prim a behaviour points at must have come out under its own name (a part named the same would take it)
  const prims = ["Room", "Push", "Centre", "Spin", "Size", "Held", "Buttons", "Targets", ...TRIAL.flatMap((d) => [d.id, `${d.id}By`])];
  const missing = prims.map((n) => `${T}${n}`).filter((name) => !scene.includes(`def Xform "${name}"\n`));
  if (missing.length || end < 0) throw new Error(`The trial buttons could not be added (${missing.join(", ") || "no scene"}).`);
  const indent = trialBehaviours().split("\n").map((l) => (l ? `\t\t\t${l}` : l)).join("\n");
  files["model.usda"] = strToU8(`${scene.slice(0, end)}\n\n${indent}${scene.slice(end)}`);
  const packed: Record<string, [Uint8Array, { extra: Record<number, Uint8Array> }]> = {};
  let offset = 0;
  for (const name of ["model.usda", ...names.filter((n) => n !== "model.usda")]) {
    const data = files[name], head = 30 + strToU8(name).length + 4, pad = (64 - ((offset + head) % 64)) % 64;
    packed[name] = [data, { extra: { 12345: new Uint8Array(pad) } }];
    offset += head + pad + data.length;
  }
  return zipSync(packed, { level: 0, mtime: new Date() });
}

// The body scan's one internal shape (docs: scan-contract.md, "The PC's internal shape"). Whatever brought the scan in
// (Tavi's own iPhone app's upload, or a Record3D .r3d file), the reader turns it into this, and all measuring code works
// on this only. The camera stands still; the person turns on the spot in front of it.
//
// Camera frame: x right, y DOWN the image, z forward into the scene (metres). A frame's depth is the distance along the
// optical axis (camera z) per pixel, row by row from the top-left, with the image already turned so the person stands
// upright in it; 0 or NaN is no reading. Intrinsics are for the depth image as stored. gravity: a unit vector in the
// camera frame (about [0, 1, 0] for an upright, level phone), or null when the source gave none.
// No imports: the readers, the engine, the tests and the inspect script all share it.

export type Vec3 = [number, number, number];
export type Intrinsics = { fx: number; fy: number; cx: number; cy: number };
export type Phase = "still" | "turn";
export type ScanFrame = {
  i: number;
  /** Seconds from the first frame. */
  t: number;
  /** The metric depth image (metres), width x height; read when needed (a reader may decode it each time). */
  depth: () => Float32Array;
  /** Confidence per depth pixel (0 low, 1 medium, 2 high), when the source has it. */
  conf?: (() => Uint8Array | null) | null;
  /** The colour picture taken at the same moment, as JPEG bytes, when there is one. */
  colour?: (() => Buffer | null) | null;
  phase?: Phase | null;
  /** This frame's own gravity, when the source gives one per frame. */
  gravity?: Vec3 | null;
};
export type Scan = {
  source: "lidar-avfoundation" | "lidar-arkit" | "record3d" | "synthetic";
  device: string;
  captured_at: string | null;
  width: number;
  height: number;
  intrinsics: Intrinsics;
  gravity: Vec3 | null;
  frames: ScanFrame[];
  /** What the reader noticed (an orientation turned, a field missing), in plain words. */
  notes: string[];
  /** The contract's protocol timing, when the app sent it (the turn's start and end). */
  protocol?: { turn_started_t?: number; turn_ended_t?: number; steps?: number; step_s?: number } | null;
  /** Let go of an open file when done (a Record3D recording is read from disk frame by frame). */
  dispose?: () => void;
};

/** How to read a scan's frames, for when a phone's conventions turn out other than the contract says (the first real
 * recordings must confirm them). Kept on the scan, so measuring it again uses the same; the inspect script takes the
 * same choices. principal: the stated principal point as given, or mirrored across the image (x, y or both); rotate:
 * a quarter turn clockwise, a half or three quarters, applied next; mirror: then flipped left to right; gravity_sign:
 * then -1 turns the stated gravity round. */
export type ReadOptions = { rotate?: 0 | 90 | 180 | 270; mirror?: boolean; gravity_sign?: 1 | -1; principal?: "given" | "mirror-x" | "mirror-y" | "mirrored" };
export const DEFAULT_OPTIONS: Required<ReadOptions> = { rotate: 0, mirror: false, gravity_sign: 1, principal: "given" };
export function checkOptions(o: unknown): ReadOptions {
  const x = (o ?? {}) as Record<string, unknown>;
  if (typeof x !== "object" || Array.isArray(x) || Object.keys(x).some(k => !["rotate", "mirror", "gravity_sign", "principal"].includes(k))) throw new Error("Those reading options can't be read.");
  if (x.rotate !== undefined && ![0, 90, 180, 270].includes(x.rotate as number)) throw new Error("Turn by 0, 90, 180 or 270 degrees.");
  if (x.mirror !== undefined && typeof x.mirror !== "boolean") throw new Error("Mirror is yes or no.");
  if (x.gravity_sign !== undefined && x.gravity_sign !== 1 && x.gravity_sign !== -1) throw new Error("Gravity's sign is 1 or -1.");
  if (x.principal !== undefined && !["given", "mirror-x", "mirror-y", "mirrored"].includes(x.principal as string)) throw new Error("The principal point is given, mirror-x, mirror-y or mirrored.");
  return x as ReadOptions;
}
const isDefault = (o: ReadOptions) => (o.rotate ?? 0) === 0 && !o.mirror && (o.gravity_sign ?? 1) === 1 && (o.principal ?? "given") === "given";
function flipX<T extends Float32Array | Uint8Array>(a: T, w: number, h: number): T {
  const out = (a instanceof Float32Array ? new Float32Array(a.length) : new Uint8Array(a.length)) as T;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = a[y * w + (w - 1 - x)];
  return out;
}
/** The scan as the reading options say (the frames are turned and flipped as they are read). */
export function applyOptions(scan: Scan, options?: ReadOptions | null): Scan {
  if (!options || isDefault(options)) return scan;
  const o = { ...DEFAULT_OPTIONS, ...options }, W = scan.width, H = scan.height, turn = (o.rotate / 90) as 0 | 1 | 2 | 3;
  let k = { ...scan.intrinsics };
  if (o.principal === "mirror-x" || o.principal === "mirrored") k.cx = W - 1 - k.cx;
  if (o.principal === "mirror-y" || o.principal === "mirrored") k.cy = H - 1 - k.cy;
  k = rotateIntrinsics(k, W, H, turn);
  const w2 = turn % 2 ? H : W, h2 = turn % 2 ? W : H;
  if (o.mirror) k.cx = w2 - 1 - k.cx;
  const g = (v: Vec3 | null | undefined): Vec3 | null => {
    if (!v) return null;
    let r = rotateVector(v, turn);
    if (o.mirror) r = [-r[0], r[1], r[2]];
    return o.gravity_sign === -1 ? [-r[0], -r[1], -r[2]] : r;
  };
  const img = <T extends Float32Array | Uint8Array>(a: T): T => { const r = rotateImage(a, W, H, turn).data; return o.mirror ? flipX(r, w2, h2) : r; };
  return {
    ...scan, width: w2, height: h2, intrinsics: k, gravity: g(scan.gravity),
    frames: scan.frames.map(f => ({ ...f, depth: () => img(f.depth()), conf: f.conf ? () => { const c = f.conf!(); return c ? img(c) : null; } : f.conf, gravity: g(f.gravity) })),
    notes: [...scan.notes, `Read with options: ${JSON.stringify(options)}.`],
  };
}

/* ---------- small vector helpers ---------- */
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec3): Vec3 => { const n = norm(a); return n > 0 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 0, 0]; };
export const angleDeg = (a: Vec3, b: Vec3) => Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b))))) * 180 / Math.PI;

/** Turn a depth image (and optional confidence) a quarter turn: k = 1 clockwise, 2 half, 3 anticlockwise. The
 * intrinsics and the gravity turn with it. Used by a reader when the stored image lies on its side. */
export function rotateImage<T extends Float32Array | Uint8Array>(src: T, w: number, h: number, k: 0 | 1 | 2 | 3): { data: T; w: number; h: number } {
  if (k === 0) return { data: src, w, h };
  const make = (n: number) => (src instanceof Float32Array ? new Float32Array(n) : new Uint8Array(n)) as T;
  if (k === 2) { const out = make(w * h); for (let i = 0; i < w * h; i++) out[i] = src[w * h - 1 - i]; return { data: out, w, h }; }
  const out = make(w * h), W = h, H = w; // the new image is h wide and w tall
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    // clockwise: (x, y) -> (h - 1 - y, x); anticlockwise: (x, y) -> (y, w - 1 - x)
    const nx = k === 1 ? h - 1 - y : y, ny = k === 1 ? x : w - 1 - x;
    out[ny * W + nx] = src[y * w + x];
  }
  return { data: out, w: W, h: H };
}
/** The intrinsics after the same quarter turn of a w x h image. */
export function rotateIntrinsics(k: Intrinsics, w: number, h: number, turn: 0 | 1 | 2 | 3): Intrinsics {
  if (turn === 0) return { ...k };
  if (turn === 2) return { fx: k.fx, fy: k.fy, cx: w - 1 - k.cx, cy: h - 1 - k.cy };
  return turn === 1 ? { fx: k.fy, fy: k.fx, cx: h - 1 - k.cy, cy: k.cx } : { fx: k.fy, fy: k.fx, cx: k.cy, cy: w - 1 - k.cx };
}
/** A camera-frame vector after the same quarter turn (x right, y down). */
export function rotateVector(v: Vec3, turn: 0 | 1 | 2 | 3): Vec3 {
  if (turn === 0) return [...v] as Vec3;
  if (turn === 2) return [-v[0], -v[1], v[2]];
  return turn === 1 ? [-v[1], v[0], v[2]] : [v[1], -v[0], v[2]];
}

// Reading a Record3D recording (.r3d) into the internal shape. An .r3d is a zip holding `metadata` (JSON: the camera's
// intrinsic matrix K as 9 numbers for the colour image, the colour (w, h) and depth (dw, dh) sizes, the frame rate,
// per-frame poses from the phone's tracking) and rgbd/<n>.jpg, rgbd/<n>.depth (LZFSE-compressed 32-bit float metres,
// dw x dh) and, in newer versions, rgbd/<n>.conf (LZFSE-compressed bytes). Learnt from the format's public description
// and the app author's own reader (read only, none of its code used). Written to be tolerant: other field names, K by
// rows or by columns, no confidence, depth stored on its side; whatever it finds or assumes, it says (notes).
//
// Which way is up is found from the data: the image is turned the quarter turn that puts a floor at the bottom, and the
// phone's gravity is taken from its tracking pose only where it agrees with that floor. No database.
import { openZip, type ZipFile } from "./zip-read.js";
import { lzfseDecode } from "./lzfse.js";
import { findFloor } from "./scene.js";
import { angleDeg, applyOptions, rotateImage, rotateIntrinsics, rotateVector, type Intrinsics, type ReadOptions, type Scan, type ScanFrame, type Vec3 } from "./shape.js";

type Meta = Record<string, unknown>;
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : undefined;
const pick = (m: Meta, ...keys: string[]) => { for (const k of keys) if (num(m[k]) !== undefined) return num(m[k]); return undefined; };

/** A decoded depth frame must be width x height floats, mostly 0.2 to 6 m (or 0 / not a number for no reading). */
export function depthCheck(bytes: Uint8Array, w: number, h: number, where: string): Float32Array {
  if (bytes.length !== w * h * 4) throw new Error(`The depth frames in this recording could not be read: ${where} has ${bytes.length} bytes, not ${w * h * 4}.`);
  const f = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  let ok = 0, none = 0;
  for (let i = 0; i < f.length; i++) { const d = f[i]; if (d === 0 || Number.isNaN(d)) none++; else if (d >= 0.2 && d <= 6) ok++; }
  if (ok + none < 0.9 * f.length || ok < 0.05 * f.length) throw new Error(`The depth frames in this recording could not be read: ${where} doesn't look like distances in metres (${Math.round(100 * ok / f.length)}% between 0.2 and 6 m).`);
  for (let i = 0; i < f.length; i++) if (Number.isNaN(f[i]) || !(f[i] > 0)) f[i] = 0;
  return f;
}
/** K as given (9 numbers, by columns as Record3D writes them, or by rows), as fx, fy, cx, cy. */
export function intrinsicsOf(K: unknown, notes: string[]): Intrinsics {
  const k = Array.isArray(K) ? K.flat(2).map(Number) : [];
  if (k.length !== 9 || k.some(x => !Number.isFinite(x))) throw new Error("The recording's camera details (K) could not be read.");
  if (k[2] === 0 && k[5] === 0 && k[6] > 1 && k[7] > 1) return { fx: k[0], fy: k[4], cx: k[6], cy: k[7] };
  if (k[6] === 0 && k[7] === 0 && k[2] > 1 && k[5] > 1) { notes.push("The camera matrix was given row by row."); return { fx: k[0], fy: k[4], cx: k[2], cy: k[5] }; }
  throw new Error("The recording's camera matrix (K) is not laid out as expected.");
}
/** Gravity in the camera frame (x right, y down, z forward) from a tracking pose's quaternion (camera to world, world
 * y up, the camera's y up and z backwards as the phone's tracking has them). order: where w is in the four. */
export function gravityFromPose(q: number[], order: "xyzw" | "wxyz"): Vec3 | null {
  if (q.length < 4 || q.slice(0, 4).some(x => !Number.isFinite(x))) return null;
  const [x, y, z, w] = order === "xyzw" ? q : [q[1], q[2], q[3], q[0]];
  const n = Math.hypot(x, y, z, w); if (n < 0.5) return null;
  const a = x / n, b = y / n, c = z / n, d = w / n;
  // the world's down (0, -1, 0) in the camera's own axes is minus the rotation's second row
  const r10 = 2 * (a * b + c * d), r11 = 1 - 2 * (a * a + c * c), r12 = 2 * (b * c - a * d);
  return [-r10, r11, r12]; // (x, -y, -z) of (-r10, -r11, -r12)
}

export type R3dReport = { meta: Meta; entries: number; frames: number; colour: { w?: number; h?: number }; depth: { w: number; h: number }; conf: boolean; fps: number; turn: 0 | 1 | 2 | 3; gravity: string; notes: string[] };
type Opened = { scan: Scan; report: R3dReport; zip: ZipFile };

export function openR3d(file: string, options?: ReadOptions | null): Opened {
  const zip = openZip(file);
  try {
    const notes: string[] = [];
    if (!zip.entries.has("metadata")) throw new Error("This doesn't look like a Record3D recording: it has no metadata.");
    let meta: Meta;
    try { meta = JSON.parse(zip.read("metadata", 64 * 1024 * 1024).toString("utf8")); } catch (e) { throw new Error(`The recording's metadata could not be read${e instanceof Error && /larger|damaged|cut/.test(e.message) ? `: ${e.message}` : "."}`); }
    if (!meta || typeof meta !== "object") throw new Error("The recording's metadata could not be read.");
    // frames: rgbd/<n>.depth, by number
    const depthNames = [...zip.entries.keys()].map(n => /^(?:.*\/)?rgbd\/(\d+)\.depth$/.exec(n)).filter((m): m is RegExpExecArray => !!m).sort((a, b) => Number(a[1]) - Number(b[1]));
    if (!depthNames.length) throw new Error("The recording has no depth frames (rgbd/0.depth ...). Record with the LiDAR camera.");
    const prefix = depthNames[0][0].slice(0, depthNames[0][0].length - `rgbd/${depthNames[0][1]}.depth`.length);
    const W0 = pick(meta, "dw", "depthWidth", "depth_width"), H0 = pick(meta, "dh", "depthHeight", "depth_height");
    const cw = pick(meta, "w", "width", "rgbWidth"), ch = pick(meta, "h", "height", "rgbHeight");
    let dw = W0, dh = H0;
    let firstDepth: Uint8Array;
    try { firstDepth = lzfseDecode(new Uint8Array(zip.read(depthNames[0][0])), dw && dh ? dw * dh * 4 : 4096 * 4096 * 4, !!(dw && dh)); }
    catch (e) { throw new Error(`The depth frames in this recording could not be read: ${depthNames[0][0]} ${(e as Error).message}.`); }
    if (!dw || !dh) { [dw, dh] = sizeFromBytes(firstDepth.length, cw, ch); notes.push(`The depth size was not in the metadata; ${dw} x ${dh} fits the frames.`); }
    if (cw && ch && (cw > ch) !== (dw > dh)) notes.push(`The colour (${cw} x ${ch}) and depth (${dw} x ${dh}) images lie in different ways: check the camera matrix (reading options).`);
    if (dw * dh * 4 !== firstDepth.length) throw new Error(`The depth frames in this recording could not be read: rgbd/${depthNames[0][1]}.depth is ${firstDepth.length} bytes, not ${dw} x ${dh} x 4.`);
    depthCheck(firstDepth, dw, dh, `rgbd/${depthNames[0][1]}.depth`);
    const camType = pick(meta, "cameraType");
    if (camType === 1) throw new Error("This recording was made with the front (selfie) camera. Use the back camera's LiDAR.");
    let k = intrinsicsOf(meta.K ?? meta.intrinsics ?? meta.k, notes);
    if (cw && ch) k = { fx: k.fx * dw / cw, fy: k.fy * dh / ch, cx: (k.cx + 0.5) * dw / cw - 0.5, cy: (k.cy + 0.5) * dh / ch - 0.5 };
    else notes.push("The colour size was not in the metadata: the camera matrix was taken as the depth image's own.");
    const fps = pick(meta, "fps", "frameRate") ?? 30;
    const times = Array.isArray(meta.frameTimestamps) ? (meta.frameTimestamps as unknown[]).map(Number) : null;
    const poses = Array.isArray(meta.poses) ? (meta.poses as unknown[]) : [];
    // which quarter turn stands him upright: the one that finds a floor at the bottom of the first frame
    const plain = depthCheck(firstDepth, dw, dh, "the first frame");
    let turn: 0 | 1 | 2 | 3 = 0, best = -1;
    for (const t of [0, 1, 2, 3] as const) {
      const r = rotateImage(plain, dw, dh, t), kk = rotateIntrinsics(k, dw, dh, t);
      const f = findFloor(r.data, { width: r.w, height: r.h, intrinsics: kk }, null);
      if (f && f.points > best) { best = f.points; turn = t; }
    }
    if (options?.rotate !== undefined) { turn = (options.rotate / 90) as 0 | 1 | 2 | 3; notes.push(`Turned by the reading options: ${options.rotate} degrees.`); }
    else if (best < 0) notes.push("No floor was found in the first frame in any turn: the frames are read as stored.");
    else if (turn) notes.push(`The frames were turned ${turn * 90} degrees clockwise so you stand upright (the floor at the bottom).`);
    const W = turn % 2 ? dh : dw, H = turn % 2 ? dw : dh, kTurned = rotateIntrinsics(k, dw, dh, turn);
    // gravity from the tracking pose, in whichever reading agrees with the floor (else none: the floor gives it)
    let gravity: Vec3 | null = null, gravityWords = "none (the floor gives the vertical)";
    const turnedFirst = rotateImage(plain, dw, dh, turn).data, floor = findFloor(turnedFirst, { width: W, height: H, intrinsics: kTurned }, null);
    const q0 = Array.isArray(poses[0]) ? (poses[0] as unknown[]).map(Number) : null;
    if (q0 && floor) {
      const down: Vec3 = [-floor.normal[0], -floor.normal[1], -floor.normal[2]];
      let bestAngle = 12;
      for (const order of ["xyzw", "wxyz"] as const) for (const t of [0, 1, 2, 3] as const) {
        const g = gravityFromPose(q0, order); if (!g) continue;
        const gt = rotateVector(g, t), a = angleDeg(gt, down);
        if (a < bestAngle) { bestAngle = a; gravity = gt; gravityWords = `from the pose (${order}, turned ${t * 90} degrees), ${a.toFixed(1)} degrees from the floor's level`; }
      }
    }
    if (!gravity) notes.push(q0 ? "The phone's pose didn't agree with the floor, so the floor gave the vertical." : "No poses in the recording: the floor gave the vertical.");
    const hasConf = zip.entries.has(`${prefix}rgbd/${depthNames[0][1]}.conf`);
    if (!hasConf) notes.push("No confidence frames (an older Record3D version): every depth reading is used.");
    const decode = (name: string, size: number) => { try { return lzfseDecode(new Uint8Array(zip.read(name)), size); } catch (e) { throw new Error(`The depth frames in this recording could not be read: ${name} ${(e as Error).message}.`); } };
    const frames: ScanFrame[] = depthNames.map(m => {
      const n = Number(m[1]), name = m[0], confName = `${prefix}rgbd/${n}.conf`, jpg = `${prefix}rgbd/${n}.jpg`;
      const t = times && Number.isFinite(times[n]) ? times[n] - (times[0] ?? 0) : n / fps;
      return {
        i: n, t, phase: null, gravity: null,
        depth: () => rotateImage(depthCheck(decode(name, dw! * dh! * 4), dw!, dh!, name), dw!, dh!, turn).data,
        conf: hasConf && zip.entries.has(confName) ? () => rotateImage(new Uint8Array(decode(confName, dw! * dh!)), dw!, dh!, turn).data : null,
        colour: zip.entries.has(jpg) ? () => zip.read(jpg, 16 * 1024 * 1024) : null,
      };
    });
    const scan: Scan = {
      source: "record3d", device: typeof meta.deviceType === "string" ? meta.deviceType.slice(0, 60) : "Record3D", captured_at: null,
      width: W, height: H, intrinsics: kTurned, gravity, frames, notes, protocol: null, dispose: () => zip.close(),
    };
    // the reading options other than the turn (a mirror, gravity's sign, the principal point) on top
    const rest = options ? { ...options, rotate: undefined } : null;
    const out = applyOptions(scan, rest && Object.values(rest).some(v => v !== undefined) ? { ...rest, rotate: 0 } : null);
    return { scan: out, zip, report: { meta, entries: zip.entries.size, frames: frames.length, colour: { w: cw, h: ch }, depth: { w: dw, h: dh }, conf: hasConf, fps, turn, gravity: gravityWords, notes } };
  } catch (error) { zip.close(); throw error; }
}
function sizeFromBytes(n: number, cw?: number, ch?: number): [number, number] {
  const px = n / 4;
  if (px === 256 * 192) return cw && ch && ch > cw ? [192, 256] : [256, 192];
  const ratio = cw && ch ? cw / ch : 4 / 3, h = Math.round(Math.sqrt(px / ratio)), w = Math.round(px / h);
  return [w, h];
}
export async function readR3d(file: string, options?: ReadOptions | null): Promise<Scan> {
  return openR3d(file, options).scan;
}

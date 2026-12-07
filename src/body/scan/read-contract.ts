// Reading a scan sent by Tavi's own iPhone app (scan-contract.md, version 1) into the one internal shape (shape.ts).
// Only the contract's formats are read: scan.json (JSON), depth/NNNNNN.z (zlib of unsigned 16-bit little-endian
// millimetres, width x height, the person upright), conf/NNNNNN.z (zlib of one byte a pixel) and colour/NNNNNN.jpg (kept
// as bytes, never decoded here). Every inflate is capped at the size the header promises, so a crafted file can't grow
// past it. No database: the worker and the inspect script use it too.
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { z } from "zod";
import { applyOptions, type ReadOptions, type Scan, type ScanFrame, type Vec3 } from "./shape.js";

/** A file name the app may send (the contract's rule, as the app's own test double checks it): a relative path of
 * a-z 0-9 . _ - / only, no empty, "." or ".." part, not "done", at most 200 characters; and here at most 4 parts. The
 * frames' files are named by the frames list, never worked out from a frame's number (numbers may have gaps). */
export function validName(name: unknown): name is string {
  if (typeof name !== "string" || !name || name.length > 200 || name === "done") return false;
  if (!/^[a-z0-9._/-]+$/.test(name)) return false;
  const parts = name.split("/");
  return parts.length <= 4 && parts.every(p => p !== "" && p !== "." && p !== "..");
}
export const MAX_FRAMES = 400;
const vec = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const fileName = () => z.string().refine(validName, "a file name of a-z 0-9 . _ - / only");
export const SCAN_JSON = z.object({
  version: z.literal(1),
  kind: z.literal("body-scan"),
  app: z.object({ name: z.string().max(60).optional(), version: z.string().max(30).optional(), build: z.string().max(30).optional() }).partial().optional(),
  device: z.object({ model: z.string().max(60).optional(), system: z.string().max(60).optional() }).partial().optional(),
  captured_at: z.string().max(40).optional(),
  source: z.enum(["lidar-avfoundation", "lidar-arkit"]),
  orientation: z.string().max(20).optional(),
  depth: z.object({ width: z.number().int().min(32).max(2048), height: z.number().int().min(32).max(2048), unit: z.literal("mm"), encoding: z.literal("u16le-zlib"), filtered: z.boolean().optional() }),
  colour: z.object({ width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192), encoding: z.literal("jpeg") }).optional(),
  intrinsics: z.object({ fx: z.number().positive(), fy: z.number().positive(), cx: z.number().finite(), cy: z.number().finite(), reference_width: z.number().positive().optional(), reference_height: z.number().positive().optional() }),
  gravity: vec.optional(),
  frames: z.array(z.object({
    i: z.number().int().min(0), t: z.number().finite().min(0).max(3600),
    depth: fileName(), colour: fileName().optional(), confidence: fileName().optional(),
    gravity: vec.optional(), phase: z.enum(["still", "turn"]).optional(),
  })).min(1).max(MAX_FRAMES),
  protocol: z.object({ countdown_s: z.number().optional(), steps: z.number().optional(), step_s: z.number().optional(), turn_started_t: z.number().optional(), turn_ended_t: z.number().optional() }).partial().optional(),
  checks: z.record(z.string(), z.unknown()).optional(),
  notes: z.array(z.string().max(500)).max(50).optional(),
});
export type ScanJson = z.infer<typeof SCAN_JSON>;

/** scan.json read and checked; a plain error naming what was wrong. */
export function readScanJson(bytes: Buffer): ScanJson {
  let raw: unknown;
  try { raw = JSON.parse(bytes.toString("utf8")); } catch { throw new Error("The scan's description (scan.json) is not readable JSON."); }
  const parsed = SCAN_JSON.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(`The scan's description (scan.json) could not be read: ${first.path.join(".") || "the whole file"}: ${first.message}.`);
  }
  const s = parsed.data;
  if (s.frames.some((f, k) => k > 0 && f.t < s.frames[k - 1].t)) throw new Error("The scan's frame times go backwards.");
  if (new Set(s.frames.map(f => f.depth)).size !== s.frames.length) throw new Error("The scan names the same depth frame twice.");
  if (s.frames.some(f => f.depth === "scan.json" || f.colour === "scan.json" || f.confidence === "scan.json")) throw new Error("The scan's frames can't name scan.json.");
  return s;
}
/** One depth frame: inflated (never past width x height x 2 bytes), checked, as metres (0 for no reading). */
export function decodeDepthU16(bytes: Buffer, w: number, h: number, where: string): Float32Array {
  let raw: Buffer;
  try { raw = inflateSync(bytes, { maxOutputLength: w * h * 2 }); } catch { throw new Error(`The depth frames in this scan could not be read: ${where} is not a zlib stream of ${w} x ${h} readings.`); }
  if (raw.length !== w * h * 2) throw new Error(`The depth frames in this scan could not be read: ${where} has ${raw.length} bytes, not ${w * h * 2}.`);
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = raw.readUInt16LE(2 * i) / 1000;
  return out;
}
export function decodeConf(bytes: Buffer, w: number, h: number, where: string): Uint8Array {
  let raw: Buffer;
  try { raw = inflateSync(bytes, { maxOutputLength: w * h }); } catch { throw new Error(`The confidence in this scan could not be read: ${where}.`); }
  if (raw.length !== w * h) throw new Error(`The confidence in this scan could not be read: ${where} has ${raw.length} bytes, not ${w * h}.`);
  return new Uint8Array(raw);
}
/** A scan folder from the app (as received: scan.json beside depth/, conf/, colour/) as the internal shape. */
export function readContractScan(folder: string, options?: ReadOptions | null): Scan {
  return applyOptions(readAsSent(folder), options);
}
function readAsSent(folder: string): Scan {
  const at = (name: string) => { if (!validName(name) && name !== "scan.json") throw new Error(`Not a file name the scan may use: ${name}`); return path.join(folder, ...name.split("/")); };
  if (!existsSync(at("scan.json"))) throw new Error("The scan has no description (scan.json).");
  const s = readScanJson(readFileSync(at("scan.json")));
  const W = s.depth.width, H = s.depth.height;
  // intrinsics given for another size of the same image are scaled to the depth image as stored
  const kx = s.intrinsics.reference_width ? W / s.intrinsics.reference_width : 1, ky = s.intrinsics.reference_height ? H / s.intrinsics.reference_height : 1;
  for (const f of s.frames) if (!existsSync(at(f.depth))) throw new Error(`The depth frames in this scan could not be read: ${f.depth} is missing.`);
  const frames: ScanFrame[] = s.frames.map(f => ({
    i: f.i, t: f.t, phase: f.phase ?? null, gravity: (f.gravity as Vec3 | undefined) ?? null,
    depth: () => decodeDepthU16(readFileSync(at(f.depth)), W, H, f.depth),
    conf: f.confidence && existsSync(at(f.confidence)) ? () => decodeConf(readFileSync(at(f.confidence!)), W, H, f.confidence!) : null,
    colour: f.colour && existsSync(at(f.colour)) ? () => readFileSync(at(f.colour!)) : null,
  }));
  const notes = [...(s.notes ?? []).map(n => `The app noted: ${n}`)];
  if (s.orientation && s.orientation !== "portrait") notes.push(`The app says the frames are ${s.orientation}; they are read as stored, the person upright.`);
  return {
    source: s.source, device: [s.device?.model, s.device?.system].filter(Boolean).join(", ").slice(0, 120), captured_at: s.captured_at ?? null,
    width: W, height: H, intrinsics: { fx: s.intrinsics.fx * kx, fy: s.intrinsics.fy * ky, cx: s.intrinsics.cx * kx, cy: s.intrinsics.cy * ky },
    gravity: (s.gravity as Vec3 | undefined) ?? null, frames, notes,
    protocol: s.protocol ? { turn_started_t: s.protocol.turn_started_t, turn_ended_t: s.protocol.turn_ended_t, steps: s.protocol.steps, step_s: s.protocol.step_s } : null,
  };
}
/** The total size of a folder's files (bytes). */
export const sizeOf = (file: string) => existsSync(file) ? statSync(file).size : 0;

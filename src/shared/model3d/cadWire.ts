// What the CAD engine (src/cad) sends for one model: a single binary file, so the meshes go to the viewer as they are,
// with no number parsing. Pure, no imports beyond types: the gateway writes it, the app reads it.
//
// Layout (little-endian):
//   0   4 bytes  "TCAD"
//   4   u32      format version (CAD_WIRE_VERSION)
//   8   u32      H: the header's length in bytes (UTF-8 JSON, padded with spaces to a multiple of 4)
//   12  H bytes  the header: CadModelInfo
//   12+H         the data: each part's arrays one after another, each on a 4-byte boundary; a part's spans give the
//                byte offset from the start of the data and the number of elements.
// Per part: positions and normals (Float32, x y z per corner, in the part's own frame: every B-rep face keeps its own
// corners, so a sharp edge stays sharp), index (Uint16 below 65,536 corners, else Uint32; three per triangle), faces
// (Uint32 pairs: first index and index count of each B-rep face, for choosing long or end grain per face) and edges
// (Float32 line segments, two points each, own frame: the sharp edges to outline). frame places the part in the model.
import type { ModelMaterial, Vec3 } from "../protocol.js";

export const CAD_WIRE_VERSION = 1;
const MAGIC = "TCAD";

export type CadAxis = "x" | "y" | "z";
/** Where an array sits: byte offset from the start of the data, and its number of elements. */
export type CadSpan = { at: number; n: number };
export type CadPartInfo = {
  id: string;
  name: string;
  material: ModelMaterial;
  /** Made by a joint rather than given (a dowel). */
  made?: "dowel";
  /** The way the grain runs in the part's own frame. */
  grain: CadAxis;
  /** Own frame to model, as src/shared/model3d/math.ts's Xf: rotation (row-major 3 x 3) then the move. */
  frame: number[];
  apart: Vec3;
  /** Finished size in the part's own frame (x, y, z), with what the joints added (tenons, housed ends). */
  size: Vec3;
  stock_size: Vec3;
  volume: number;
  stock_volume: number;
  /** What the joints added, along which of its own axes: the cut list's "incl." line. */
  added: { axis: CadAxis; mm: number; what: string }[];
  notes: string[];
  mesh: { positions: CadSpan; normals: CadSpan; index: CadSpan & { bits: 16 | 32 }; faces: CadSpan } | null;
  edges: CadSpan | null;
};
export type CadCheck = { part?: string; joint?: string; check: string; got: number | number[]; want: number; ok: boolean };
export type CadJointFacts = { part: string; mate: string; kind: string; sizes: Record<string, number | string | number[]> };
export type CadModelInfo = {
  v: 1;
  engine: string;
  parts: CadPartInfo[];
  joints: CadJointFacts[];
  checks: CadCheck[];
  /** Plain sentences: checks that came out other than expected. */
  warnings: string[];
  ms: { build: number; mesh: number };
  /** The whole file's size. */
  bytes?: number;
};
export type CadPartData = Omit<CadPartInfo, "mesh" | "edges">;
export type CadModelData = Omit<CadModelInfo, "parts" | "bytes"> & { parts: CadPartData[] };
export type CadPartArrays = { positions: Float32Array; normals: Float32Array; index: Uint16Array | Uint32Array; faces: Uint32Array; edges: Float32Array };

const pad4 = (n: number) => (n + 3) & ~3;

/** Object keys in a fixed order, so the same parts always read the same. */
const stable = (v: unknown): unknown => (Array.isArray(v) ? v.map(stable) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable((v as Record<string, unknown>)[k])])) : v);
/** A model's parts as JSON with every object's keys in order: the same parts always give the same text. The engine's
 *  cache key hashes it (src/cad/service.ts), and so does the viewer, to be sure a file it fetched is for the parts it
 *  is drawing (the route sends that hash with the file). */
export const partsText = (parts: unknown) => JSON.stringify(stable(parts));

/** One model's file: its header and every part's arrays (null: a part with nothing to draw). */
export function encodeCad(model: CadModelData, arrays: (CadPartArrays | null)[]): Uint8Array {
  let at = 0;
  const place = (a: ArrayBufferView & { length: number }): CadSpan => {
    const span = { at, n: a.length };
    at = pad4(at + a.byteLength);
    return span;
  };
  const parts: CadPartInfo[] = model.parts.map((p, i) => {
    const a = arrays[i];
    if (!a) return { ...p, mesh: null, edges: null };
    return { ...p, mesh: { positions: place(a.positions), normals: place(a.normals), index: { ...place(a.index), bits: a.index instanceof Uint16Array ? 16 : 32 }, faces: place(a.faces) }, edges: place(a.edges) };
  });
  const dataBytes = at;
  // the header holds the file's size, which depends on the header's own length: settle it in two passes
  let info: CadModelInfo = { ...model, parts, bytes: 0 };
  let json = new TextEncoder().encode(JSON.stringify(info));
  for (let k = 0; k < 3; k++) {
    info = { ...info, bytes: 12 + pad4(json.length) + dataBytes };
    json = new TextEncoder().encode(JSON.stringify(info));
  }
  const H = pad4(json.length);
  const out = new Uint8Array(12 + H + dataBytes);
  out.set(new TextEncoder().encode(MAGIC), 0);
  const dv = new DataView(out.buffer);
  dv.setUint32(4, CAD_WIRE_VERSION, true);
  dv.setUint32(8, H, true);
  out.set(json, 12);
  out.fill(0x20, 12 + json.length, 12 + H);
  const base = 12 + H;
  parts.forEach((p, i) => {
    const a = arrays[i];
    if (!a || !p.mesh || !p.edges) return;
    for (const [arr, span] of [[a.positions, p.mesh.positions], [a.normals, p.mesh.normals], [a.index, p.mesh.index], [a.faces, p.mesh.faces], [a.edges, p.edges]] as const)
      out.set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), base + span.at);
  });
  return out;
}

function header(bytes: Uint8Array): { info: CadModelInfo; base: number } {
  if (bytes.byteLength < 12 || new TextDecoder().decode(bytes.subarray(0, 4)) !== MAGIC) throw new Error("That isn't a CAD model file.");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const v = dv.getUint32(4, true);
  if (v !== CAD_WIRE_VERSION) throw new Error(v > CAD_WIRE_VERSION ? `That CAD model was made by a newer Tavi (format ${v}); this one reads format ${CAD_WIRE_VERSION}.` : `That CAD model is in an old format (${v}); show the model again to make it afresh.`);
  const H = dv.getUint32(8, true);
  if (12 + H > bytes.byteLength) throw new Error("That CAD model file is cut short.");
  return { info: JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + H))) as CadModelInfo, base: 12 + H };
}

/** The header alone (names, sizes, checks), without reading the arrays. */
export const readCadInfo = (bytes: ArrayBuffer | Uint8Array): CadModelInfo => header(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).info;

/** The header and every part's arrays. The arrays are views into the bytes (a copy only when they sit at an odd offset). */
export function decodeCad(input: ArrayBuffer | Uint8Array): { info: CadModelInfo; arrays: (CadPartArrays | null)[] } {
  let bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const { info, base } = header(bytes);
  if (bytes.byteOffset % 4) bytes = bytes.slice(); // typed views need 4-byte alignment
  const start = bytes.byteOffset + base;
  const end = bytes.byteOffset + bytes.byteLength;
  const view = <T>(Kind: { new (b: ArrayBufferLike, o: number, n: number): T; BYTES_PER_ELEMENT: number }, s: CadSpan): T => {
    if (start + s.at + s.n * Kind.BYTES_PER_ELEMENT > end) throw new Error("That CAD model file is cut short.");
    return new Kind(bytes.buffer, start + s.at, s.n);
  };
  const arrays = info.parts.map((p): CadPartArrays | null =>
    p.mesh && p.edges
      ? { positions: view(Float32Array, p.mesh.positions), normals: view(Float32Array, p.mesh.normals), index: p.mesh.index.bits === 16 ? view(Uint16Array, p.mesh.index) : view(Uint32Array, p.mesh.index), faces: view(Uint32Array, p.mesh.faces), edges: view(Float32Array, p.edges) }
      : null,
  );
  return { info, arrays };
}

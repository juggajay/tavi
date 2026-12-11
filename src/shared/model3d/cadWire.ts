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
/** The kinds of part a joint adds: its id is "<part>~<mate>~<kind><n>". */
export type CadMade = "dowel" | "spline";
/** The payload part's id and its mate's in a made part's id, and what it is ("rail~stile~dowel2"). */
export const MADE_ID = /^(.*)~(dowel|spline)\d+$/;
/** Where an array sits: byte offset from the start of the data, and its number of elements. */
export type CadSpan = { at: number; n: number };
export type CadPartInfo = {
  id: string;
  name: string;
  material: ModelMaterial;
  /** Made by a joint rather than given (a dowel; a mitre's loose spline). */
  made?: CadMade;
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
  /** Where the finished part starts in its own frame (its box's low corner; size is the rest). Engine rev 3 on. */
  min?: Vec3;
  /** What the engine made on it, in its own frame, for the shop drawings' sizes (engine rev 3 on). */
  feats?: CadFeat[];
  mesh: { positions: CadSpan; normals: CadSpan; index: CadSpan & { bits: 16 | 32 }; faces: CadSpan } | null;
  edges: CadSpan | null;
};
export type CadCheck = { part?: string; joint?: string; check: string; got: number | number[]; want: number; ok: boolean };
export type CadJointFacts = { part: string; mate: string; kind: string; sizes: Record<string, number | string | number[]> };
/** Two parts of different pieces of an arrangement passing into each other, measured on their finished shapes where
 *  they stand (src/cad/members.ts): their ids, by how much (mm³), and the size of the overlap's box. */
export type CadBetween = { a: string; b: string; mm3: number; size: Vec3 };
export type CadModelInfo = {
  v: 1;
  engine: string;
  parts: CadPartInfo[];
  joints: CadJointFacts[];
  checks: CadCheck[];
  /** Plain sentences: checks that came out other than expected. */
  warnings: string[];
  ms: { build: number; mesh: number };
  /** An arrangement worked out a piece at a time: its pieces measured against each other (none: they only meet). */
  between?: CadBetween[];
  /** The whole file's size. */
  bytes?: number;
};
/**
 * A part seen face on, for its DXF (src/shared/drawing/dxf.ts): what the CAD engine (src/cad/service.ts cadOutlines)
 * found of its edges seen square on, in millimetres on the paper (x across, y up): straight lines, true circles (a hole,
 * a round top), true arcs (counter-clockwise from a0 to a1, degrees) and, for any other curve, points along it.
 */
/** One edge of a part seen face on (mm): a line, a true circle, a true arc (counter-clockwise from a0 to a1, degrees) or
 *  points along anything else. face: the part is on both sides of it (a housing's edge, a hole that stops inside);
 *  without it, it is the part's outline (its edge, or a hole or cut-out right through). hidden: on the far face. */
export type CadOutlineItem = ({ t: "line"; a: [number, number]; b: [number, number] } | { t: "circle"; c: [number, number]; r: number } | { t: "arc"; c: [number, number]; r: number; a0: number; a1: number } | { t: "poly"; pts: [number, number][] }) & { face?: true; hidden?: true };
/** id: the part's; r: the turn from its own frame to the frame it is drawn in (3 x 3, by rows), looked at from -y there. */
export type CadOutlineAsk = { id: string; r: number[] };
export type CadOutline = { id: string; items: CadOutlineItem[]; min: [number, number]; max: [number, number] };
/** A box in a part's own frame (mm). */
export type CadBox = { min: Vec3; max: Vec3 };
/**
 * One thing the engine made on a part, in the part's own frame, so its shop drawing can size it (src/shared/drawing):
 * a tenon (the tenon itself, standing out from the plain board's end), the end let into a housing, a mortise, a housing
 * (stopped: how far short of the mate's front it stops), a rebate or a half lap's cut (box: what was taken out), a hole
 * (a dowel's or one of a row's: its axis, diameter and depth), a row of holes (the rows of one hole entry: along and
 * across which axes, the first centre along, the step, how many, the centres across), a dovetail's corner, a round or a
 * chamfer on edges, an arched edge, a round or oval outline. mate/by: the other part's name. Since engine rev 4: a
 * tenon's haunch (its width and length beside the tenon, the tenon's box without it) and the haunch's slot in the
 * mate; a half-blind dovetail's lap and how deep its tails go; a mitre (the corner square it was cut from, its angle
 * off square, which own axis its length runs along, what it took off that way, and the dowels or spline across it); a
 * panel groove (its box, depth and width) and the panel let into its grooves (how far into each, and the clearance
 * left in each). Since engine rev 6: a stopped groove's stops (how far short of the part's low and high end along it,
 * in its own frame).
 */
export type CadFeat =
  | { k: "tenon"; box: CadBox; mate: string; type: string; thick: number; width: number; length: number; shoulders: [number, number]; haunch?: { box: CadBox; width: number; length: number } }
  | { k: "housed"; box: CadBox; mate: string; depth: number; stopped: number }
  | { k: "mortise" | "housing" | "rebate" | "lap" | "haunch"; box: CadBox; by?: string; depth?: number; stopped?: number }
  | { k: "groove"; box: CadBox; by: string; depth: number; width: number; stopped?: [number, number] }
  | { k: "hole"; box: CadBox; axis: 0 | 1 | 2; d: number; depth: number; dowel?: boolean }
  | { k: "row"; along: 0 | 1 | 2; across: 0 | 1 | 2; axis: 0 | 1 | 2; first: number; step: number; n: number; at: number[]; d: number; depth: number }
  | { k: "dovetail"; box: CadBox; mate: string; role: "tails" | "pins"; tails: number; slope: string; lap?: number; depth?: number }
  | { k: "mitre"; box: CadBox; mate: string; angle: number; along: 0 | 1 | 2; cut: number; how: "frame" | "box"; dowels?: { n: number; d: number; depth: number }; spline?: { thick: number; depth: number; length: number } }
  | { k: "panel"; into: number[]; clearance: number[]; by?: string[] }
  | { k: "edge"; what: "round" | "chamfer"; size: number; edges: string }
  | { k: "arch"; edge: "bottom" | "top"; span: number; rise: number; radius: number }
  | { k: "round"; size: [number, number] };
/**
 * A view the shop drawings ask the engine for (src/cad/service.ts cadViews): looking along f, right and up on the paper.
 * parts: whose edges, each moved by shift first (a pulled-apart view); frame: a part's own frame to the frame it is
 * drawn in (12 numbers, as Xf: rotation by rows, then the move), when f, right and up are in that frame rather than the
 * model's; hidden: the edges behind as well. key: the drawing's name for it.
 */
export type CadViewAsk = { key: string; f: Vec3; right: Vec3; up: Vec3; parts: { id: string; shift?: Vec3 }[]; frame?: number[]; hidden: boolean };
/** A view's edges on the paper (mm, x right, y up), each with its part's id and whether it is behind something. */
export type CadViewItem = CadOutlineItem & { part: string };
export type CadView = { key: string; items: CadViewItem[]; ms: number };
/** What reading a STEP file back found: its solids, how many were written, and the most any volume differs (mm³). */
export type CadStepCheck = { solids: number; written: number; worst_mm3: number };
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

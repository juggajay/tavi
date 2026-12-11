// What a shop drawing needs to know about a model's parts (Stage 12): which parts are the same (one part number, a
// quantity), what each is called, its finished size (thickness, width, length), how to lay it on the paper (length
// across, the face with its joinery towards you, set out from the end its joinery is nearest), its features (each cut is
// a mortise, a housing, a hole...), and where parts meet in a joint. Everything comes from the model's own sizes and
// cuts; nothing is guessed from pictures.
import type { ModelMaterial, ModelPayload, Solid } from "../protocol.js";
import type { BuiltModel, BuiltPart } from "../model3d/build.js";
import { type Box3, type V3, type Xf, apply, applyDir, compose, emptyBox, grow, invert, xf } from "../model3d/math.js";
import type { Poly } from "../model3d/csg.js";
import { solidPolys } from "../model3d/solids.js";
import type { CadFinishedPart } from "../model3d/cadSizes.js";
import type { CadFeat } from "../model3d/cadWire.js";

export type FeatureKind = "mortise" | "slot" | "tenon" | "housing" | "rebate" | "groove" | "notch" | "hole" | "pocket" | "end";
export type Feature = {
  kind: FeatureKind;
  /** Where it is, in the part's drawing frame (x along the length from the datum end, y through the thickness, z across the width). */
  box: Box3;
  /** Per axis: does it reach the low face, the high face. */
  lo: [boolean, boolean, boolean];
  hi: [boolean, boolean, boolean];
  /** A hole: its axis in the drawing frame, centre (on the other two axes) and diameter. */
  hole?: { axis: 0 | 1 | 2; c: V3; d: number; through: boolean };
  /** Made by the CAD engine (step 6): one of the holes of its row entry (the place in the part's cad feats), a dowel's
   *  hole, how deep a hole goes. */
  row?: number;
  dowel?: boolean;
  depth?: number;
  /** Its sizes as a note on the part's view (a CAD engine's joint, step 6): what one is called, what several are, the rest
   *  ("MORTISE", "MORTISES", "7 x 44, 40 DEEP"). */
  note?: FeatureNote;
  /** On a part the CAD engine made: one of the model's own plain cuts (a notch cut from the board), not the engine's. */
  cut?: true;
};
/** edge: pointed at in the part's edge view rather than its face (a box corner's mitre, cut through the thickness). */
export type FeatureNote = { one: string; many: string; rest: string; edge?: boolean };

export type PartInfo = {
  index: number;
  mark: number;
  /** The part's name on the drawing, upper case ("LEG"). */
  label: string;
  name: string;
  material: ModelMaterial;
  /** Finished sizes: thickness, width, length (a round part: its diameter twice, and its length). */
  T: number;
  W: number;
  L: number;
  round: boolean;
  /** The part's own frame to its drawing frame (length along x from 0, thickness along y from 0, width along z from 0). */
  toDraw: Xf;
  /** The model to the drawing frame. */
  modelToDraw: Xf;
  /** The finished part in its drawing frame. */
  polys: Poly[];
  features: Feature[];
  /** Grain runs along x in the drawing frame for timber laid out this way (false for ply, mdf, steel...). */
  grainAlongLength: boolean;
  /** The way the grain runs in the drawing frame (0 length, 1 thickness, 2 width): timber and plywood only. */
  grain: 0 | 1 | 2 | null;
  /** A part the CAD engine made (step 6): what it made on it (its own frame), and its own frame to the drawing frame. */
  cad?: { feats: CadFeat[]; own: Xf };
};

/** A part number: its parts, and its shape (the same for parts that differ only in name: drawn once, 12.10). */
export type Mark = { mark: number; label: string; qty: number; parts: number[]; first: PartInfo; shape: string };

export type Joint = {
  /** The parts that meet (model indices), and the region where they overlap or touch, in the model. */
  parts: number[];
  box: Box3;
  /** Same arrangement of the same part numbers: one detail covers them all. */
  key: string;
};

export const TIMBER_MATERIALS: ModelMaterial[] = ["pine", "hardwood", "oak", "walnut"];

const POSITION_WORDS = /\b(front|back|rear|left|right|inner|outer|upper|lower|middle|centre|center|north|south|east|west|first|second|third|fourth|fifth|sixth|lh|rh|no\.?\s*\d+|#\d+|\d+|[a-d]\b)\b/gi;

/** "Front left leg" → "LEG", "Left end rail" → "END RAIL", "Top" stays "TOP"; "Drawer front" stays "DRAWER FRONT". */
export function labelOf(name: string) {
  // the numbers that say what it is stay: a section ("30 x 10"), a spacing ("at 60 crs"), an angle ("45 deg"); the
  // numbers that say which one it is go ("Mullion 1", "Bolt 2"). Kept as letter-only tokens through the clean-up.
  const kept: string[] = [];
  const keep = (m: string) => ` QQK${String.fromCharCode(65 + kept.push(m.replace(/\s+/g, " ").trim()) - 1)}QQ `;
  const s = name
    .replace(/\b\d+(?:\.\d+)?\s*[x×]\s*\d+(?:\.\d+)?(?:\s*[x×]\s*\d+(?:\.\d+)?)?(?:\s+at\s+\d+(?:\.\d+)?\s*(?:mm\s*)?(?:crs|centres|centers))?/gi, keep)
    .replace(/\b(?:at\s+)?\d+(?:\.\d+)?\s*(?:mm\s*)?(?:crs|centres|centers)\b/gi, keep)
    .replace(/\b\d+(?:\.\d+)?\s*(?:deg|degrees)\b|\b\d+(?:\.\d+)?°/gi, keep)
    .replace(/\(.*?\)/g, " ")
    // a size in the name ("Bolt 1, M12", "Ø10 dowel") is in the schedule's own columns
    .replace(/\bM\d+(?:\.\d+)?\b|Ø\s*\d+(?:\.\d+)?/gi, " ")
    // a front or back last, after a thing's name, is that part of it (a drawer front, a chair back), not where it is
    .replace(/\b([A-Za-z]{3,})\s+(front|back)\s*$/gi, (m, a: string, b: string) => (POSITION_WORDS.test(a) ? ((POSITION_WORDS.lastIndex = 0), m) : `${a} ${b.toUpperCase()}_KEEP`))
    .replace(POSITION_WORDS, " ")
    .replace(/_KEEP/g, "")
    .replace(/[^A-Za-z\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/QQK([A-Z])QQ/g, (_, c: string) => kept[c.charCodeAt(0) - 65] ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const up = (s || name).toUpperCase().replace(/×/g, "X");
  // shortened at a word, never in the middle of one
  if (up.length <= LABEL_MAX) return up;
  const cut = up.slice(0, LABEL_MAX + 1);
  const sp = cut.lastIndexOf(" ");
  return (sp >= 12 ? cut.slice(0, sp) : up.slice(0, LABEL_MAX)).replace(/[\s,-]+$/, "");
}
/** How long a part's name on the drawing may be. */
export const LABEL_MAX = 36;

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const boxOf = (polys: Poly[]) => {
  const b = emptyBox();
  for (const p of polys) for (const v of p.v) grow(b, v);
  return b;
};
const sizeOf = (b: Box3): V3 => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
const xfBox = (x: Xf, b: Box3): Box3 => {
  const out = emptyBox();
  for (const i of [0, 1]) for (const j of [0, 1]) for (const k of [0, 1]) grow(out, apply(x, [i ? b.max[0] : b.min[0], j ? b.max[1] : b.min[1], k ? b.max[2] : b.min[2]]));
  return out;
};
const inter = (a: Box3, b: Box3): Box3 | null => {
  const min: V3 = [0, 0, 0],
    max: V3 = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    min[i] = Math.max(a.min[i], b.min[i]);
    max[i] = Math.min(a.max[i], b.max[i]);
    if (max[i] - min[i] < -1e-6) return null;
  }
  return { min, max };
};

/** Rotations that send own axes (a permutation, with signs) to the drawing axes, keeping it right-handed. */
function axisXf(len: number, thick: number, wide: number, sx: number, sy: number, sz: number): Xf {
  // row i of r: which own axis becomes drawing axis i, and its sign
  const r = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  r[0 * 3 + len] = sx;
  r[1 * 3 + thick] = sy;
  r[2 * 3 + wide] = sz;
  return { r, t: [0, 0, 0] };
}
const det3 = (r: number[]) => r[0] * (r[4] * r[8] - r[5] * r[7]) - r[1] * (r[3] * r[8] - r[5] * r[6]) + r[2] * (r[3] * r[7] - r[4] * r[6]);

/** Where a cut or a made feature is, in the frame a part is drawn from; a hole's axis; what it is when that's known. */
type Region = { box: Box3; cyl?: { axis: number; c: V3; r: number }; kind?: FeatureKind; row?: number; dowel?: boolean; depth?: number; note?: FeatureNote; cut?: true };

const mmN = (v: number) => String(Math.round(v * 100) / 100);
/** A made feature's box sizes, smallest first. */
const sizesOf = (b: { min: V3; max: V3 }) => [0, 1, 2].map((i) => b.max[i] - b.min[i]).sort((x, y) => x - y);
/** A box's other two sizes, smallest first, besides the one given (a cut's depth). */
function besides(b: { min: V3; max: V3 }, size: number): number[] {
  const s = sizesOf(b);
  const i = s.findIndex((x) => Math.abs(x - size) < 1e-6);
  if (i >= 0) s.splice(i, 1);
  return s.slice(0, 2);
}
/** A mitre's angle off square on a drawing: "45°", or "36.9° OFF SQUARE". */
export const mitreAngle = (a: number) => (Math.abs(a - 45) < 0.05 ? "45°" : `${mmN(Math.round(a * 10) / 10)}° OFF SQUARE`);
/** What a CAD engine's joint or hole is called on a drawing, and its sizes (step 6). */
function noteOf(f: CadFeat, feats: CadFeat[], row: number): FeatureNote | undefined {
  if (f.k === "mortise") {
    const deep = f.depth ?? sizesOf(f.box)[2];
    const across = besides(f.box, deep);
    return { one: "MORTISE", many: "MORTISES", rest: `${mmN(across[0])} x ${mmN(across[1])}, ${mmN(deep)} DEEP` };
  }
  if (f.k === "housing") {
    const deep = f.depth ?? sizesOf(f.box)[0];
    const wide = besides(f.box, deep)[0];
    return { one: "HOUSING", many: "HOUSINGS", rest: `${mmN(wide)} WIDE, ${mmN(deep)} DEEP${f.stopped ? `, STOPPED ${mmN(f.stopped)} SHORT OF THE FRONT` : ""}` };
  }
  if (f.k === "rebate") {
    const [a, b] = sizesOf(f.box);
    return { one: "REBATE", many: "REBATES", rest: `${mmN(a)} x ${mmN(b)}` };
  }
  if (f.k === "lap") {
    const [a] = sizesOf(f.box);
    return { one: "HALF LAP", many: "HALF LAPS", rest: `${mmN(a)} DEEP` };
  }
  if (f.k === "dovetail") {
    // (half-blind: how long the tails are, how deep their sockets and the lap left on the pin board's face)
    if (f.lap) return f.role === "tails" ? { one: "DOVETAILS,", many: "DOVETAILS,", rest: `${f.tails} TAILS, SLOPE ${f.slope}, ${mmN(f.depth ?? 0)} LONG (HALF-BLIND)` } : { one: "PINS", many: "PINS", rest: `FOR ${f.tails} HALF-BLIND DOVETAILS, SLOPE ${f.slope}, SOCKETS ${mmN(f.depth ?? 0)} DEEP, LAP ${mmN(f.lap)}` };
    return f.role === "tails" ? { one: "DOVETAILS,", many: "DOVETAILS,", rest: `${f.tails} TAILS, SLOPE ${f.slope}` } : { one: "PINS", many: "PINS", rest: `FOR ${f.tails} DOVETAILS, SLOPE ${f.slope}` };
  }
  if (f.k === "mitre") return { one: "MITRE", many: "MITRES", rest: `${mitreAngle(f.angle)}, LONG POINT`, ...(f.how === "box" ? { edge: true } : {}) };
  if (f.k === "groove") {
    // (a stopped one: how far short of the part's end or ends it stops, which the view shows; its length is in the cut
    // list)
    const st = f.stopped;
    if (!st || (st[0] <= 0 && st[1] <= 0)) return { one: "GROOVE", many: "GROOVES", rest: `${mmN(f.width)} WIDE, ${mmN(f.depth)} DEEP, FULL LENGTH` };
    const stops = Math.abs(st[0] - st[1]) < 1e-6 ? `STOPPED ${mmN(st[0])} SHORT OF EACH END` : st[0] > 0 && st[1] > 0 ? `STOPPED ${mmN(st[0])} AND ${mmN(st[1])} SHORT OF ITS ENDS` : `STOPPED ${mmN(Math.max(st[0], st[1]))} SHORT OF ONE END`;
    return { one: "GROOVE", many: "GROOVES", rest: `${mmN(f.width)} WIDE, ${mmN(f.depth)} DEEP, ${stops}` };
  }
  if (f.k === "haunch") {
    const deep = f.depth ?? sizesOf(f.box)[0];
    const across = besides(f.box, deep);
    return { one: "HAUNCH SLOT", many: "HAUNCH SLOTS", rest: `${mmN(across[0])} x ${mmN(across[1])}, ${mmN(deep)} DEEP` };
  }
  if (f.k === "hole") {
    const r = feats[row];
    const apart = r && r.k === "row" && r.n > 1 ? `, ${mmN(r.step)} APART` : "";
    return { one: f.dowel ? "DOWEL HOLE" : "HOLE", many: f.dowel ? "DOWEL HOLES" : "HOLES", rest: `Ø${mmN(f.d)}, ${mmN(f.depth)} DEEP${apart}` };
  }
  return undefined;
}

/**
 * What the CAD engine made on a part (its own frame, cadWire.ts CadFeat) as the regions its drawing sets out (step 6):
 * a tenon as the wood taken off round it (its cheeks and shoulders, as a tenon cut from the board would be; beside a
 * haunch, only beyond it), a housed end's corner cut back for a stopped housing likewise, a mortise, housing, rebate,
 * lap, haunch slot, groove or dovetail's corner as the box cut, a mitre as the corner square it is cut from (its end),
 * each hole with its axis (and which row it is in, so its row can be sized as a pattern). Edges, arches, round outlines,
 * a panel's growth into its grooves and what crosses a mitre are said in words on the drawing, not set out here.
 */
function cadRegions(feats: CadFeat[], fin: Box3, rel: Xf): Region[] {
  const out: Region[] = [];
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;
  const axisIn = (a: number) => {
    const d = applyDir(rel, a === 0 ? [1, 0, 0] : a === 1 ? [0, 1, 0] : [0, 0, 1]);
    return Math.abs(d[0]) > 0.99 ? 0 : Math.abs(d[1]) > 0.99 ? 1 : Math.abs(d[2]) > 0.99 ? 2 : -1;
  };
  feats.forEach((f) => {
    if (f.k === "tenon" || f.k === "housed") {
      const t = f.box;
      const long = f.k === "tenon" ? f.length : f.depth;
      // the end it stands out from: the way it reaches the finished part's end and is as long as it's said to be
      const a = [0, 1, 2].find((i) => (near(t.min[i], fin.min[i]) || near(t.max[i], fin.max[i])) && near(t.max[i] - t.min[i], long));
      if (a === undefined) return;
      const slab = { min: [...fin.min] as V3, max: [...fin.max] as V3 };
      slab.min[a] = t.min[a];
      slab.max[a] = t.max[a];
      // (a haunch beside the tenon, from its shoulder: the wood that side is taken off only beyond it)
      const h = f.k === "tenon" ? f.haunch?.box : undefined;
      const beyond = (b: { min: V3; max: V3 }, i: number) => {
        if (!h || !(h.min[i] >= b.min[i] - 1e-6 && h.max[i] <= b.max[i] + 1e-6)) return;
        if (near(h.min[a], t.min[a])) b.min[a] = h.max[a];
        else b.max[a] = h.min[a];
      };
      for (const i of [0, 1, 2].filter((x) => x !== a)) {
        if (t.min[i] > slab.min[i] + 1e-6) {
          const b = { min: [...slab.min] as V3, max: [...slab.max] as V3 };
          b.max[i] = t.min[i];
          beyond(b, i);
          out.push({ box: xfBox(rel, b), ...(f.k === "tenon" ? { kind: "tenon" as const } : {}) });
        }
        if (t.max[i] < slab.max[i] - 1e-6) {
          const b = { min: [...slab.min] as V3, max: [...slab.max] as V3 };
          b.min[i] = t.max[i];
          beyond(b, i);
          out.push({ box: xfBox(rel, b), ...(f.k === "tenon" ? { kind: "tenon" as const } : {}) });
        }
      }
      return;
    }
    if (f.k === "hole") {
      const ax = axisIn(f.axis);
      const box = { min: [...f.box.min] as V3, max: [...f.box.max] as V3 };
      const c: V3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
      // the row entry it's one of
      const row = feats.findIndex((r) => {
        if (r.k !== "row" || r.axis !== f.axis || !near(r.d, f.d)) return false;
        const i = (c[r.along] - r.first) / r.step;
        return Math.abs(i - Math.round(i)) < 1e-3 && Math.round(i) >= 0 && Math.round(i) < r.n && r.at.some((x) => near(x, c[r.across]));
      });
      out.push({ box: xfBox(rel, box), ...(ax >= 0 ? { cyl: { axis: ax, c: apply(rel, c), r: f.d / 2 } } : {}), ...(row >= 0 ? { row } : {}), ...(f.dowel ? { dowel: true } : {}), depth: f.depth, note: noteOf(f, feats, row) });
      return;
    }
    if (f.k === "mortise" || f.k === "housing" || f.k === "rebate" || f.k === "lap" || f.k === "haunch") out.push({ box: xfBox(rel, { min: [...f.box.min] as V3, max: [...f.box.max] as V3 }), note: noteOf(f, feats, -1) });
    // (a dovetail's corner is the part's end, said as its dovetails or pins; by its shape alone it read as a tenon)
    if (f.k === "dovetail") out.push({ box: xfBox(rel, { min: [...f.box.min] as V3, max: [...f.box.max] as V3 }), kind: "end", note: noteOf(f, feats, -1) });
    // (a panel groove runs the part's whole length between its shoulders, so it is said to be one, whatever its ends meet)
    if (f.k === "groove") out.push({ box: xfBox(rel, { min: [...f.box.min] as V3, max: [...f.box.max] as V3 }), kind: "groove", note: noteOf(f, feats, -1) });
    // (a mitre: the corner square it was cut from, at the part's end; the slanted cut itself is in the engine's lines)
    if (f.k === "mitre") out.push({ box: xfBox(rel, { min: [...f.box.min] as V3, max: [...f.box.max] as V3 }), kind: "end", note: noteOf(f, feats, -1) });
  });
  return out;
}

/** A cut's region inside the stock (bounding box), and its hole if it's a cylinder; in the part's own frame. */
function cutRegion(c: Solid, stock: Box3, rel?: Xf): Region | null {
  const b = boxOf(rel ? solidPolys(c).map((p) => ({ ...p, v: p.v.map((q) => apply(rel, q)) })) : solidPolys(c));
  const box = inter(b, stock);
  if (!box) return null;
  if (sizeOf(box).some((v) => v < 1e-6)) return null;
  if (c.type === "cyl") {
    let axis = c.axis === "x" ? 0 : c.axis === "y" ? 1 : 2;
    if (rel) {
      const d = applyDir(rel, axis === 0 ? [1, 0, 0] : axis === 1 ? [0, 1, 0] : [0, 0, 1]);
      axis = Math.abs(d[0]) > 0.99 ? 0 : Math.abs(d[1]) > 0.99 ? 1 : Math.abs(d[2]) > 0.99 ? 2 : -1;
      // (a hole at an angle to the frame it's drawn from isn't set out as a hole: its box is a cut)
      if (axis < 0) return { box };
    }
    const at = rel ? apply(rel, c.at) : c.at;
    return { box, cyl: { axis, c: [at[0], at[1], at[2]], r: c.r } };
  }
  return { box };
}

function classify(lo: boolean[], hi: boolean[], len: number, hole: boolean, size?: V3): FeatureKind {
  if (hole) return "hole";
  const through = [0, 1, 2].map((i) => lo[i] && hi[i]);
  const open = [0, 1, 2].map((i) => lo[i] || hi[i]);
  const nThrough = through.filter(Boolean).length;
  const endOpen = lo[0] !== hi[0] && open[0] && !through[0] && (lo[0] || hi[0]);
  // a cut reaching one end of the length and through one or both cross axes: the cheeks or shoulders of a tenon
  if (endOpen && (through[1] || through[2])) {
    // through one cross way and clear of both faces the other: a slot (a bridle's open mortise); else a tenon's cheek or shoulder
    const other = through[1] ? 2 : 1;
    return !lo[other] && !hi[other] ? "slot" : "tenon";
  }
  if (nThrough >= 2) return "end";
  if (through[1] && !open[0] && !open[2]) return "mortise"; // right through the thickness
  // across the thickness, in from one edge: a notch (a rafter's cog over a beam); across the width from a face: a housing
  if (through[1] && !open[0] && (lo[2] || hi[2]) && !through[2]) return "notch";
  if (!open[0] && (through[2] || through[1]) && open.filter(Boolean).length === 2) return "housing";
  if (!open[0] && [1, 2].some((i) => open[i] && !through[i]) && [1, 2].filter((i) => open[i]).length === 1 && !through[1] && !through[2]) return "mortise";
  // along the length, in from one face clear of the edges: a groove (a drawer side's for its bottom); at an edge, a rebate
  if (through[0] && nThrough === 1 && [open[1], open[2]].filter(Boolean).length === 1) return "groove";
  if (open.filter(Boolean).length >= 2 && nThrough === 1 && open[0]) return "rebate";
  if (open.filter(Boolean).length >= 2 && nThrough === 1) return "housing";
  if (nThrough === 1) return "slot";
  // in from a face and an edge, long along the part but stopped short of its ends: a stopped rebate (a frame's rebate
  // for a panel or glass), not a notch, which is short
  if (open.filter(Boolean).length === 2 && !open[0] && size && size[0] > 3 * Math.max(size[1], size[2])) return "rebate";
  if (open.filter(Boolean).length === 2) return "notch";
  void len;
  return "pocket";
}

/** The boundary of each finished planar surface, without CSG subdivision edges. */
function surfaceBoundaries(polys: Poly[]): [V3, V3][][] {
  type Line = { a: V3; d: V3; origin: number[]; axis: number; events: Map<number, number> };
  const planes = new Map<string, Line[]>();
  // These tolerances only join numerically identical planes/lines. Identity itself is rounded to 0.05 mm below.
  const key = (xs: number[], scale: number) => xs.map((v) => Math.round(v * scale)).join(",");
  for (const p of polys) {
    const pk = `${key(p.p.n, 1e5)}|${Math.round(p.p.w * 1e4)}`;
    let lines = planes.get(pk);
    if (!lines) planes.set(pk, lines = []);
    for (let i = 0; i < p.v.length; i++) {
      const a = p.v[i], b = p.v[(i + 1) % p.v.length];
      const delta = b.map((v, j) => v - a[j]);
      const longest = Math.max(...delta.map(Math.abs));
      const axis = delta.findIndex((v) => Math.abs(v) >= longest * (1 - 1e-8));
      if (Math.abs(delta[axis]) < 1e-7) continue;
      const d = delta.map((v) => v / delta[axis]) as V3;
      const origin = a.map((v, j) => v - d[j] * a[axis]);
      // Use a tolerance here, not a rounded hash: a subdivision line can lie exactly on a rounding boundary.
      let line = lines.find((l) => l.axis === axis && d.every((v, j) => Math.abs(v - l.d[j]) < 1e-7)
        && origin.every((v, j) => Math.abs(v - l.origin[j]) < 1e-5));
      if (!line) lines.push(line = { a, d, origin, axis, events: new Map() });
      const lo = Math.round(Math.min(a[axis], b[axis]) * 1e6) / 1e6;
      const hi = Math.round(Math.max(a[axis], b[axis]) * 1e6) / 1e6;
      const sign = delta[axis] > 0 ? 1 : -1;
      line.events.set(lo, (line.events.get(lo) ?? 0) + sign);
      line.events.set(hi, (line.events.get(hi) ?? 0) - sign);
    }
  }
  return [...planes.values()].map((lines) => {
    const edges: [V3, V3][] = [];
    for (const { a, d, axis, events } of lines) {
      const point = (t: number) => a.map((v, j) => v + d[j] * (t - a[axis])) as V3;
      let winding = 0, start = 0;
      for (const [t, change] of [...events].sort((a, b) => a[0] - b[0])) {
        const next = winding + change;
        if (!winding && next) start = t;
        if (winding && !next && t - start > 1e-6) edges.push([point(start), point(t)]);
        winding = next;
      }
    }
    return edges;
  }).filter((edges) => edges.length);
}

/** Translation-free finished boundary, canonical over the 48 signed axis permutations of a box. */
function finishedShape(bp: BuiltPart): string {
  // Always use the part's own frame: the drawing frame can depend on which way it sits in the assembly.
  const own = transformPolys(bp.polys, invert(bp.frame));
  const bounds = boxOf(own);
  const local = transformPolys(own, { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: bounds.min.map((v) => -v) as V3 });
  const surfaces = surfaceBoundaries(local);
  const size = sizeOf(bounds);
  const rounded = (v: number) => Math.round((v + 1e-8) * 20); // integer units of 0.05 mm
  const dimensions = size.map(rounded);
  const sorted = [...dimensions].sort((a, b) => a - b);
  let best: string | undefined;
  for (const axes of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    // Unequal axes have a unique order; equal dimensions must try every swap as well as every reflection.
    if (axes.some((a, i) => dimensions[a] !== sorted[i])) continue;
    for (let flip = 0; flip < 8; flip++) {
      const point = (v: V3) => axes.map((a, i) => rounded(flip & (1 << i) ? size[a] - v[a] : v[a])).join(",");
      const faces = surfaces.map((edges) => [...new Set(edges.map(([a, b]) => {
        const ends = [point(a), point(b)].sort();
        return ends[0] === ends[1] ? "" : ends.join(":");
      }).filter(Boolean))].sort().join(";")).sort();
      const signature = JSON.stringify([sorted, faces]);
      if (best === undefined || signature < best) best = signature;
    }
  }
  return best!;
}

/**
 * A prism whose outline is a rectangle turned in its plane (every side square to one of two directions at right angles,
 * neither the plane's own): the turn about its depth that lays it square, else null.
 */
export function outlineTurn(stock: Extract<Solid, { type: "prism" }>, polys: Poly[]): Xf | null {
  const e = stock.plane === "xy" ? 2 : stock.plane === "xz" ? 1 : 0;
  const [u, v] = [0, 1, 2].filter((i) => i !== e);
  const angles = polys.filter((p) => Math.abs(p.p.n[e]) < 1e-6).map((p) => ((Math.atan2(p.p.n[v], p.p.n[u]) % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2));
  if (angles.length < 4) return null;
  const a = angles[0];
  const near = (x: number, y: number) => Math.min(Math.abs(x - y), Math.PI / 2 - Math.abs(x - y)) < 1e-4;
  if (!angles.every((x) => near(x, a)) || near(a, 0)) return null;
  // turned by the angle about the depth axis, so its sides lie along u and v (either way round: the one that does)
  for (const sgn of [1, -1]) {
    const deg = (sgn * a * 180) / Math.PI;
    const t = xf(e === 0 ? [deg, 0, 0] : e === 1 ? [0, deg, 0] : [0, 0, deg]);
    const back = invert(t);
    if (polys.filter((p) => Math.abs(p.p.n[e]) < 1e-6).every((p) => {
      const n = applyDir(back, p.p.n);
      return Math.abs(Math.abs(n[u]) - 1) < 1e-6 || Math.abs(Math.abs(n[v]) - 1) < 1e-6;
    })) return t;
  }
  return null;
}

/**
 * Everything about the parts a drawing needs. finished: the CAD engine's finished parts (src/shared/model3d/cadSizes.ts),
 * for a model that uses its fields: then each such part's thickness, width and length are its finished sizes (with what
 * its joints added), laid out the same way as its plain board's, and parts are one number only when those sizes and
 * their volumes agree too. Without it (the shop drawings until they draw the exact shapes) everything is as it was. The
 * polygons stay the plain board's either way.
 */
export function analyseParts(m: ModelPayload, built: BuiltModel, materialName?: (p: PartInfo) => string, finished?: readonly (CadFinishedPart | undefined)[]): { parts: PartInfo[]; marks: Mark[] } {
  const infos: PartInfo[] = [];
  built.parts.forEach((bp, index) => {
    const mp = m.parts[index];
    // a part turned at an angle that sits square in the model (a panel cut as a diamond and turned 45° so it's square
    // in its frame, as a lattice layer can be): sized and drawn as it sits, not by its turned stock's box, which is
    // neither its size nor its shape (a 1200 x 900 layer turned 45° came out as about 1490 x 1490)
    const turned = (mp.rot ?? [0, 0, 0]).some((a) => Math.abs(a / 90 - Math.round(a / 90)) > 1e-6);
    let frame = bp.frame;
    if (turned && bp.polys.length) {
      const inv0 = invert(bp.frame);
      const own = boxOf(bp.polys.map((p) => ({ ...p, v: p.v.map((q) => apply(inv0, q)) })));
      const inModel = boxOf(bp.polys);
      const vol = (b: Box3) => sizeOf(b).reduce((x, y) => x * y, 1);
      if (vol(inModel) < 0.9 * vol(own)) frame = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
    }
    // a board drawn as a prism whose outline is a rectangle turned in its plane (a slip tenon drawn as a diamond, square
    // to a mitre): sized and drawn by that rectangle, not by the box round it (a 60 square tenon scheduled 84.9 x 84.9)
    if (frame === bp.frame && mp.stock.type === "prism" && !(mp.cuts ?? []).length && bp.polys.length) {
      const turn = outlineTurn(mp.stock, solidPolys(mp.stock));
      if (turn) frame = compose(bp.frame, turn);
    }
    // own frame to the frame it's drawn from (the same, unless it sits square in the model as above)
    const rel = compose(invert(frame), bp.frame);
    const invFrame = invert(frame);
    const ownPolys = bp.polys.map((p) => ({ ...p, v: p.v.map((q) => apply(invFrame, q)) }));
    const relPolys = (s: Solid) => solidPolys(s).map((p) => ({ ...p, v: p.v.map((q) => apply(rel, q)) }));
    const stockBox = boxOf(relPolys(mp.stock));
    // (cuts square to its own stock but at an angle to the frame it's drawn from, a turned lattice layer's slots: their
    // boxes would be no shape it has, so they aren't set out as its features)
    const square = rel.r.every((v) => Math.abs(v) < 1e-9 || Math.abs(Math.abs(v) - 1) < 1e-9);
    // a part the CAD engine made (step 6): laid out by its finished box (a rail with its tenons starts at the end of a
    // tenon), and what the engine made on it set out as its features
    const cadPart = finished?.[index];
    const exact = cadPart?.min && cadPart.feats && square && bp.polys.length ? cadPart : null;
    const finOwn: Box3 | null = exact ? { min: [...exact.min!] as V3, max: [0, 1, 2].map((i) => exact.min![i] + exact.size[i]) as V3 } : null;
    const fin = finOwn ? xfBox(rel, finOwn) : boxOf(ownPolys.length ? ownPolys : relPolys(mp.stock));
    const s = sizeOf(fin);
    const round = mp.stock.type === "cyl";
    // (the grain's way in the frame it's drawn from)
    const g0 = applyDir(rel, bp.grain === "x" ? [1, 0, 0] : bp.grain === "y" ? [0, 1, 0] : [0, 0, 1]);
    const gi = Math.abs(g0[0]) >= Math.abs(g0[1]) && Math.abs(g0[0]) >= Math.abs(g0[2]) ? 0 : Math.abs(g0[1]) >= Math.abs(g0[2]) ? 1 : 2;
    const longest = s[0] >= s[1] && s[0] >= s[2] ? 0 : s[1] >= s[2] ? 1 : 2;
    const timber = TIMBER_MATERIALS.includes(mp.material);
    // length runs with the grain for timber (a wide board's length is still its grain way), else its longest side
    // (a part sized as it sits, its grain at an angle to that: its length is its longest side, as it's seen there)
    const asSits = frame !== bp.frame;
    const len = round ? (mp.stock.type === "cyl" ? (mp.stock.axis === "x" ? 0 : mp.stock.axis === "y" ? 1 : 2) : longest) : timber && !asSits && s[gi] >= 0.5 * s[longest] ? gi : longest;
    const others = [0, 1, 2].filter((i) => i !== len);
    const thick = s[others[0]] <= s[others[1]] ? others[0] : others[1];
    const wide = others[0] === thick ? others[1] : others[0];
    const regions: Region[] = (square ? mp.cuts ?? [] : []).map((c) => cutRegion(c, stockBox, rel)).filter((x): x is NonNullable<typeof x> => !!x);
    // (on a part the engine made, its own plain cuts are told from the engine's work, for the schedule's words)
    if (exact) for (const rg of regions) rg.cut = true;
    if (exact && finOwn) regions.push(...cadRegions(exact.feats!, finOwn, rel));
    // try the four right-handed ways of laying it down; keep the one with its joinery facing you and nearest the left end
    let best: { score: number; x: Xf } | null = null;
    for (const sx of [1, -1])
      for (const sy of [1, -1])
        for (const sz of [1, -1]) {
          const x0 = axisXf(len, thick, wide, sx, sy, sz);
          if (det3(x0.r) < 0) continue;
          const b = xfBox(x0, fin);
          const x: Xf = { r: x0.r, t: [-b.min[0], -b.min[1], -b.min[2]] };
          const Ls = s[len],
            Ts = s[thick];
          let score = 0;
          for (const rg of regions) {
            const rb = xfBox(x, rg.box);
            if (rb.min[1] <= 1e-6) score += 4; // opens on the face towards you
            if (rb.max[1] >= Ts - 1e-6 && rb.min[1] > 1e-6) score -= 2; // only on the far face
            const mid = (rb.min[0] + rb.max[0]) / 2;
            score += mid < Ls / 2 ? 1 : 0; // nearer the left (datum) end
            if (rb.max[2] >= s[wide] - 1e-6) score += 0.5; // on the top edge, seen in the view above
          }
          // a part lying across the model (a beam, a rafter, a shelf) is drawn the way up it sits
          const up = applyDir(invFrame, [0, 0, 1]);
          const zUp = x0.r[6] * up[0] + x0.r[7] * up[1] + x0.r[8] * up[2];
          if (Math.abs(zUp) > 0.99) score += zUp > 0 ? 3 : -3;
          // with nothing to choose, keep the part's own way up
          if (sx === 1) score += 0.01;
          if (sz === 1) score += 0.02;
          if (!best || score > best.score) best = { score, x };
        }
    const toDraw = best!.x;
    const modelToDraw = compose(toDraw, invFrame);
    const polys = transformPolys(bp.polys, modelToDraw);
    const D = sizeOf(xfBox(toDraw, fin));
    // the engine's finished size, in its own frame, laid out as the plain board is (own frame to drawing frame is a
    // matter of which axis goes where, for a part square to the frame it's drawn from)
    const cad = finished?.[index];
    const F = cad && square && bp.polys.length ? compose(toDraw, rel).r.map(Math.abs) : null;
    const finD = F ? ([0, 1, 2].map((i) => F[i * 3] * cad!.size[0] + F[i * 3 + 1] * cad!.size[1] + F[i * 3 + 2] * cad!.size[2]) as V3) : D;
    const features: Feature[] = regions.map((rg) => {
      const box = xfBox(toDraw, rg.box);
      const lo = [0, 1, 2].map((i) => box.min[i] <= 1e-3) as [boolean, boolean, boolean];
      const hi = [0, 1, 2].map((i) => box.max[i] >= D[i] - 1e-3) as [boolean, boolean, boolean];
      const f: Feature = { kind: rg.kind ?? classify(lo, hi, D[0], !!rg.cyl, sizeOf(box)), box: { min: box.min.map(r3) as V3, max: box.max.map(r3) as V3 }, lo, hi };
      if (rg.cyl) {
        const ax = applyDir(toDraw, rg.cyl.axis === 0 ? [1, 0, 0] : rg.cyl.axis === 1 ? [0, 1, 0] : [0, 0, 1]);
        const axis = (Math.abs(ax[0]) > 0.5 ? 0 : Math.abs(ax[1]) > 0.5 ? 1 : 2) as 0 | 1 | 2;
        const c: V3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
        f.hole = { axis, c: c.map(r3) as V3, d: r3(rg.cyl.r * 2), through: lo[axis] && hi[axis] };
      }
      if (rg.row !== undefined) f.row = rg.row;
      if (rg.dowel) f.dowel = true;
      if (rg.depth !== undefined) f.depth = rg.depth;
      if (rg.note) f.note = rg.note;
      if (rg.cut) f.cut = true;
      return f;
    });
    infos.push({
      index,
      mark: 0,
      label: labelOf(mp.name),
      name: mp.name,
      material: mp.material,
      T: r3(finD[1]),
      W: r3(finD[2]),
      L: r3(finD[0]),
      round,
      toDraw,
      modelToDraw,
      polys,
      features,
      ...(exact ? { cad: { feats: exact.feats!, own: compose(toDraw, rel) } } : {}),
      grainAlongLength: timber,
      grain: (() => {
        if (!timber && mp.material !== "ply") return null;
        const g = applyDir(toDraw, gi === 0 ? [1, 0, 0] : gi === 1 ? [0, 1, 0] : [0, 0, 1]);
        return Math.abs(g[0]) > 0.5 ? 0 : Math.abs(g[1]) > 0.5 ? 1 : 2;
      })(),
    });
  });
  // The complete finished surface keeps hole/cut positions together under one symmetry, while ignoring placement,
  // source stock that was cut away, cut order, and triangulation of prism caps or CSG faces.
  const shapes = new Map<number, string>();
  const shape = (p: PartInfo) => {
    const known = shapes.get(p.index);
    if (known !== undefined) return known;
    const bp = built.parts[p.index];
    const named = (materialName?.(p) ?? p.material).trim().replace(/\s+/g, " ").toUpperCase();
    const signature = `${p.material}|${named}|${finishedShape(bp)}`;
    shapes.set(p.index, signature);
    return signature;
  };
  const bought = (p: PartInfo) => !p.features.length && (p.round || p.material === "steel") && /\b(screws?|bolts?|nuts?|washers?|nails?|rods?)\b/i.test(m.parts[p.index].name);
  // (with the engine's finished parts: the same finished sizes and volume too, to 0.05 mm and 1 mm³, so a rail with
  // tenons and its twin without are two numbers, while a part and its mirror image stay one)
  const finishedKey = (p: PartInfo) => {
    const c = finished?.[p.index];
    return c ? `|${[p.T, p.L, p.W].map((v) => Math.round(v * 20)).join("x")}|${Math.round(c.volume)}` : "";
  };
  const sig = (p: PartInfo) => (bought(p) ? `fixing|${shape(p)}` : `${p.label}|${shape(p)}`) + finishedKey(p);
  const groups = new Map<string, PartInfo[]>();
  // an arrangement's base is the floor it stands on, not a part to number, cut or label
  const base = m.arrangement?.base?.part;
  for (const p of infos) {
    if (!built.parts[p.index].polys.length || m.parts[p.index].id === base) continue;
    const k = sig(p);
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  let ordered = [...groups.values()].sort((a, b) => built.parts[b[0].index].volume - built.parts[a[0].index].volume || a[0].index - b[0].index);
  // a family of alike parts (more than six of one name, material and section: a lattice's slats) numbered in one run, so
  // it's written "7-30", not every number around another part's (a slip tenon's volume put it among the slats, and the
  // run "7,8,...,17,19,20" ran its balloon over the drawing); the family keeps the place of its largest
  const common = (g: PartInfo[]) => {
    const n = new Map<string, number>();
    for (const p of g) n.set(p.label, (n.get(p.label) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1])[0][0];
  };
  const famKey = (g: PartInfo[]) => `${common(g)}|${g[0].material}|${Math.round(g[0].T * 10)}|${Math.round(g[0].W * 10)}`;
  const famCount = new Map<string, number>();
  for (const g of ordered) famCount.set(famKey(g), (famCount.get(famKey(g)) ?? 0) + 1);
  if ([...famCount.values()].some((n) => n > 6)) {
    const first = new Map<string, number>();
    ordered.forEach((g, i) => !first.has(famKey(g)) && first.set(famKey(g), i));
    ordered = ordered.map((g, i) => ({ g, at: famCount.get(famKey(g))! > 6 ? first.get(famKey(g))! : i, i })).sort((a, b) => a.at - b.at || a.i - b.i).map((x) => x.g);
  }
  // one name per part number: the most common label in the group; two different parts with one name get a letter
  const marks: Mark[] = ordered.map((g, i) => {
    const counts = new Map<string, number>();
    for (const p of g) counts.set(p.label, (counts.get(p.label) ?? 0) + 1);
    // (a bought fixing's name: the words its names share from the start, "SCREW", else the most common)
    const shared = (ls: string[]) => {
      const ws = ls.map((l) => l.split(" "));
      const out: string[] = [];
      for (let k = 0; ws.every((w) => w[k] !== undefined && w[k] === ws[0][k]); k++) out.push(ws[0][k]);
      return out.join(" ");
    };
    const label = (bought(g[0]) && counts.size > 1 ? shared([...counts.keys()]) : "") || [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    for (const p of g) p.mark = i + 1;
    return { mark: i + 1, label, qty: g.length, parts: g.map((p) => p.index), first: g[0], shape: shape(g[0]) + finishedKey(g[0]) };
  });
  const byLabel = new Map<string, Mark[]>();
  for (const mk of marks) byLabel.set(mk.label, [...(byLabel.get(mk.label) ?? []), mk]);
  // (alike pieces of one section and material, slats of different lengths, stay one name: their numbers and lengths
  // tell them apart, and past 26 there are no letters left)
  // (a lattice's short corner pieces among them: up to two)
  const alike = (list: Mark[]) => list.length > 6 && list.every((mk) => mk.first.material === list[0].first.material && Math.abs(mk.first.T - list[0].first.T) < 0.05 && Math.abs(mk.first.W - list[0].first.W) < 0.05) && list.filter((mk) => mk.first.L < 4 * mk.first.W).length <= 2;
  for (const [, list] of byLabel) {
    if (list.length < 2 || list.length > 26 || alike(list)) continue;
    // parts of different lengths under one name aren't "A" and "B" (two different lengths read as the two halves of one
    // part, "MID RAIL HALF A/B"): each is told by the word its own names share that the drawing's name left out ("CENTRE
    // MID RAIL"), else, where that doesn't tell them apart, by its length ("MID RAIL 650 LONG")
    if (list.some((mk) => Math.abs(mk.first.L - list[0].first.L) > 0.5)) {
      const told = tellApart(list, m);
      if (told) {
        list.forEach((mk, i) => (mk.label = told[i]));
        continue;
      }
    }
    list.forEach((mk, i) => (mk.label = `${mk.label} ${String.fromCharCode(65 + i)}`));
  }
  for (const mk of marks) for (const i of mk.parts) infos[i].label = mk.label;
  return { parts: infos, marks };
}

/**
 * Names for part numbers that share one (of different lengths): each the word its parts' own names all have and the
 * others' don't, of those the drawing's name leaves out (centre, left, upper...), put first ("CENTRE MID RAIL"); one
 * with no such word keeps the plain name when it's the only one; a "half" with none, its length ("MID RAIL HALF 650
 * LONG"). Null (letters, as before) when that still doesn't make every name different.
 */
function tellApart(list: Mark[], m: ModelPayload): string[] | null {
  const label = list[0].label;
  const words = (s: string) => new Set(s.toUpperCase().split(/[^A-Z]+/).filter((w) => w.length > 1));
  const inLabel = words(label);
  const own = list.map((mk) => {
    const sets = mk.parts.map((i) => words(m.parts[i].name));
    return [...sets[0]].filter((w) => !inLabel.has(w) && sets.every((s) => s.has(w)) && new RegExp(`^(${POSITION_WORDS.source})$`, "i").test(w));
  });
  const mine = own.map((ws, i) => ws.filter((w) => own.every((o, j) => j === i || !o.includes(w))));
  const plain = mine.filter((ws) => !ws.length).length;
  // (lengths only for a "half": a letter after it reads as the halves of one part; other names left without a word of
  // their own keep their letters, as a lattice's lengths of slat do)
  const half = /\bHALF\b|\bHALVES\b/.test(label);
  if (plain > 1 && !half) return null;
  const out = list.map((mk, i) => (mine[i].length ? `${mine[i].join(" ")} ${label}` : plain === 1 ? label : `${label} ${Math.round(mk.first.L * 10) / 10} LONG`));
  return new Set(out).size === out.length && out.every((x) => x.length <= LABEL_MAX + 12) ? out : null;
}

/** Where parts meet with one let into the other (their boxes overlap), grouped where they're close, keyed by arrangement. */
export function findJoints(built: BuiltModel, infos: PartInfo[]): Joint[] {
  const ps = built.parts;
  const raw: { a: number; b: number; box: Box3 }[] = [];
  for (let i = 0; i < ps.length; i++)
    for (let j = i + 1; j < ps.length; j++) {
      if (!ps[i].polys.length || !ps[j].polys.length) continue;
      const b = inter(ps[i].bbox, ps[j].bbox);
      if (!b) continue;
      const s = sizeOf(b);
      if (s.some((v) => v < 0.5)) continue; // only touching: a butt, not a joint to detail
      raw.push({ a: i, b: j, box: b });
    }
  // join overlaps that cross each other (a bolt through a post and a beam), and small ones close together on a shared
  // part (a leg's two tenons); long ones that only meet end on (a shelf's housing and the back's rebate) stay apart
  const clusters: { parts: Set<number>; box: Box3 }[] = [];
  for (const r of raw) {
    const near = (c: { parts: Set<number>; box: Box3 }) => {
      const crossing = [0, 1, 2].every((i) => r.box.min[i] < c.box.max[i] - 0.5 && c.box.min[i] < r.box.max[i] - 0.5);
      if (crossing) return true;
      const shared = c.parts.has(r.a) || c.parts.has(r.b);
      const small = Math.max(...sizeOf(r.box)) <= 150 && Math.max(...sizeOf(c.box)) <= 150;
      return shared && small && [0, 1, 2].every((i) => r.box.min[i] <= c.box.max[i] + 20 && c.box.min[i] <= r.box.max[i] + 20);
    };
    const hits = clusters.filter(near);
    const merged = { parts: new Set<number>([r.a, r.b]), box: { min: [...r.box.min] as V3, max: [...r.box.max] as V3 } };
    for (const h of hits) {
      h.parts.forEach((p) => merged.parts.add(p));
      for (let i = 0; i < 3; i++) {
        merged.box.min[i] = Math.min(merged.box.min[i], h.box.min[i]);
        merged.box.max[i] = Math.max(merged.box.max[i], h.box.max[i]);
      }
      clusters.splice(clusters.indexOf(h), 1);
    }
    clusters.push(merged);
  }
  return clusters.map((c) => {
    const marks = [...c.parts].map((p) => infos[p].mark).sort((a, b) => a - b);
    const s = sizeOf(c.box)
      .map((v) => Math.round(v))
      .sort((a, b) => a - b);
    return { parts: [...c.parts], box: c.box, key: `${marks.join("+")}|${s.join("x")}` };
  });
}

/** Polygons moved and turned by x (planes and round faces with them). */
export function transformPolys(polys: Poly[], x: Xf): Poly[] {
  return polys.map((p) => {
    const v = p.v.map((q) => apply(x, q));
    const n = applyDir(x, p.p.n);
    const w = v.reduce((t, q) => t + n[0] * q[0] + n[1] * q[1] + n[2] * q[2], 0) / v.length;
    return { v, p: { n, w }, ...(p.sm ? { sm: { c: apply(x, p.sm.c), d: applyDir(x, p.sm.d), s: p.sm.s } } : {}) };
  });
}

/** A part's mark and name for a schedule or a title: "LEG". */
export const partTitle = (mk: Mark) => mk.label;
export type { BuiltPart };

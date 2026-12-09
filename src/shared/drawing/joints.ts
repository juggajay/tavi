// Every joint in a model (Stage 19.1): where two or more parts meet, found from the solids (faces lying on each other,
// or one part let into another), named from what is cut (a mortise and a tenon, a housing, a rebate, a groove with a
// panel in it, a lap, a notch, a hole lining up with a bolt in it, or nothing cut: a butt), sized from the cuts, and
// grouped: identical joints are one joint type with a count ("8 PLACES"), and each type gets one detail. Where the
// model came from a recipe, the recipe names it. A joint the code can't name is listed all the same, with what is cut.
// Pure functions, millimetres, z up; everything comes from the model's own solids and cuts, nothing is guessed.
import type { ModelDesign, ModelPayload } from "../protocol.js";
import type { BuiltModel } from "../model3d/build.js";
import { type Box3, type V3, apply, cross, dot, emptyBox, grow, invert, norm } from "../model3d/math.js";
import type { Poly } from "../model3d/csg.js";
import { type Feature, type Mark, type PartInfo, labelOf } from "./parts.js";
import { JOINT_RULE_IDS } from "../model3d/jointRuleIds.js";

export type JointKind =
  | "mortise and tenon"
  | "bridle"
  | "housing"
  | "slot"
  | "rebate"
  | "groove"
  | "tongue and groove"
  | "halving"
  | "notch"
  | "birdsmouth"
  | "dovetail"
  | "box joint"
  | "mitre"
  | "scarf"
  | "dowelled"
  | "bolted"
  | "screwed"
  | "butt"
  | "unnamed";

/**
 * A fixing part (a bolt, a peg, a dowel, a screw; and what holds a splice together, Stage 19.8: a key, a folding wedge,
 * a fishplate; and a loose piece let into both members across where they meet: a slip or loose tenon, a spline, a
 * biscuit): its kind, diameter (or thickness) and length; w, its width; steel, a steel one; label, what it's called on
 * the drawing (a loose piece's own name, "SLIP TENON").
 */
export type Fixing = { part: number; mark: number; kind: "bolt" | "rod" | "screw" | "dowel" | "peg" | "nail" | "pin" | "key" | "wedge" | "plate" | "tenon" | "spline" | "biscuit"; d: number; len: number; w?: number; steel?: boolean; threaded?: boolean; label?: string };
/** The round ones (a section can go through them along their length). */
export const roundFixing = (f: Fixing) => f.kind !== "key" && f.kind !== "wedge" && f.kind !== "plate" && !looseInsert(f);
/** A loose piece let into both members (a slip tenon, a spline, a biscuit): the joint's own reinforcement, not a fixing
 *  bought or driven in. */
export const looseInsert = (f: Fixing) => f.kind === "tenon" || f.kind === "spline" || f.kind === "biscuit";

/** One joint: where these parts meet. host: the part let into (a leg, a cabinet side); guests: the parts that go in. */
export type JointInst = {
  index: number;
  host: number;
  guests: number[];
  fixings: Fixing[];
  /** Every part in it (model indices): host, guests, fixings. */
  parts: number[];
  kind: JointKind;
  /** Its kind as the drawing says it: "HAUNCHED MORTISE AND TENON", "HOUSING", "BUTT". */
  name: string;
  /** Where it is in the model: the faces in contact, and the cuts that make it. */
  contact: Box3;
  region: Box3;
  /** The way the guest comes out of the host (a unit axis), so the pulled-apart view pulls it that way. */
  d: V3;
  /** The cuts in it, per part (indices into that part's features). */
  feats: Map<number, number[]>;
  /** Its sizes from the cuts, by name (tenon length, mortise depth, shoulders...), and as the schedule says them. */
  sizes: Record<string, number>;
  sizesText: string;
  /** How it's held: "2 / M12 x 90 BOLTS", "Ø10 x 90 PEG", "GLUED", "FIXING TBC". */
  fixNote: string;
  /** For a joint the code can't name: what is cut, in words. */
  what?: string;
  /** Faces meeting, for a butt: which of the guest's (END, EDGE, FACE) meets which of the host's. */
  faces?: string;
  through?: boolean;
  haunched?: boolean;
  /** The host's cuts in it (model), if any. */
  hostCut: Box3 | null;
  /** Per model axis: the host's cuts here run its whole length that way (a groove the length of a stile). */
  hostRuns: boolean[];
  /** The joint type it belongs to (index into JointSet.types). */
  type: number;
  /** A panel (a lattice, a board, its slats) held in a frame member's rebate or clamped between two: its unit (see
   *  panelUnits). All the places one panel is held are one joint type. */
  panel?: number;
  /** A scarf: where the faces its halves meet on turn (see scarfTurns). */
  turns?: Turn[];
  /** A scarf: the model axis its halves step across (the depth of the splice). */
  across?: number;
  /** A scarf whose ends are not cut square (under-squinted, or a post foot's bevelled shoulders): each such end. */
  squint?: Squint[];
  /** A mitre: how it is set out (its face, its angle, the loose piece across it and where that goes). */
  mitre?: MitreSetOut;
  /** A birdsmouth (a level seat and a plumb cut in a member at a slope): how it is set out. */
  seat?: SeatSetOut;
  /** What each cut in it is, where its own kind would mislead (a mitre's cut, the housing for its slip tenon): by part,
   *  by feature index. */
  roles?: Map<number, Map<number, "mitre" | "housing">>;
};

/** A station of a set-out chain: a point in the model it's measured to, and what is there ("SLIP TENON"). */
export type SetOutStation = { p: V3; what: string };
/** A chain of sizes along a model direction, its stations in order along it. */
export type SetOutChain = { dir: V3; st: SetOutStation[] };
/**
 * A mitre, set out as a maker sets it out (December 2026: a mitre with a slip tenon was measured along the model's axes,
 * 84.9 and 90 across a 45 degree cut, sizes no one could place). face: the mitre face's normal, from the host into the
 * guest; normal: square to both members (a section through the mitre and its loose piece is drawn square to it); the
 * mitre's two ends, at the outside corner and the inside corner; each member's cut, degrees off square (the host's,
 * the guest's); the loose piece let into both (a slip tenon, a spline, dowels), with its own sides' directions in the
 * section (along the mitre first, then across it, pointing from the host to the guest); and the chains a detail must
 * give: in the section, along the mitre (from the outside corner) and across it (the housing in each member, square to
 * the mitre face when the piece is), and through the members' depth (the piece's thickness and where it sits).
 */
export type MitreSetOut = {
  face: V3;
  normal: V3;
  outer: V3;
  inner: V3;
  angles: [number, number];
  insert?: { part: number; axes: [V3, V3] };
  chains: SetOutChain[];
  depth: SetOutChain | null;
};
/**
 * A notch with level and plumb faces in a member set at a slope (a rafter's birdsmouth on its plate), set out as it's cut:
 * the section square to the member's thickness (normal), the seat measured level from the plumb cut, the plumb cut's
 * depth from the seat, and the member's pitch written. (Measured along the model's axes it gave the box of a pitched
 * cut, a size no line of any section gives, and the recipe's own set was refused.)
 */
export type SeatSetOut = { normal: V3; chains: SetOutChain[]; pitch: number; along: V3 };
/** The sizes a chain gives, from each station to the next. */
export const chainSizes = (c: SetOutChain) => c.st.slice(1).map((s, i) => Math.abs(dot(s.p, c.dir) - dot(c.st[i].p, c.dir)));
/** A mitre's angle as the drawing writes it: one figure when both members are cut alike. */
export const mitreWords = (mt: MitreSetOut, host: string, guest: string) => {
  const [a, b] = mt.angles.map((x) => fmt(x));
  return a === b ? `${a}° MITRE` : `MITRE ${a}° ON ${host}, ${b}° ON ${guest}`;
};

/**
 * An end of a scarf that is not square to the members: at which end of the splice (0 its low end along the members, 1
 * its high end); the corner of that end's face on the member's surface and its inner corner (the top of the nib, or of
 * the lap's butt), each along the members and across the depth; how far apart they are along the members (its
 * set-back) and across the depth (the nib's depth); its angle off square; and whether it is undercut (the inner
 * corner the one further out, so the halves hook together) or bevelled the other way.
 */
export type Squint = { end: 0 | 1; surface: [number, number]; inner: [number, number]; back: number; depth: number; angle: number; undercut: boolean };

/**
 * A place where the faces two halves of a scarf meet on turn: along a model axis, where (the top of a nib, a table's
 * levels, a lap's level, a blade's shoulder or cheek), and the box of the face's edge or face lying there (so a size is
 * set out at the end of the splice its corner is at).
 */
export type Turn = { axis: number; at: number; box: Box3 };

export type JointType = {
  index: number;
  kind: JointKind;
  name: string;
  insts: JointInst[];
  /** Part numbers: the hosts, the guests, the fixings. */
  hostMarks: number[];
  guestMarks: number[];
  fixMarks: number[];
  /** "APRON & END APRON TO LEG", "RAFTER NOTCHED OVER BEAM". */
  title: string;
  sizesText: string;
  fixNote: string;
  butt: boolean;
  /** Its detail's letter (A, B... skipping I, O, Q), or null: a butt in the schedule only (more than six butt types). */
  letter: string | null;
  /** Whose joint it is (19.7), from the model's design record: his (AS DIRECTED) or the assistant's (SUGGESTED). */
  by?: "owner" | "assistant";
  /** The design rules its proportions follow (20.2, from the record), as far as its sizes bear them out. */
  rules?: string[];
  /** What the record says it is, in its own words (a short description, under its name on the detail). */
  words?: string;
  /** A panel held in rebates (see JointInst.panel). */
  panel?: boolean;
};

export type JointSet = { insts: JointInst[]; types: JointType[]; buttsInScheduleOnly: boolean };

export const KIND_NAME: Record<JointKind, string> = {
  "mortise and tenon": "MORTISE AND TENON",
  bridle: "BRIDLE",
  housing: "HOUSING",
  slot: "SLOT",
  rebate: "REBATE",
  groove: "GROOVE",
  "tongue and groove": "TONGUE AND GROOVE",
  halving: "HALVING",
  notch: "NOTCH",
  birdsmouth: "BIRDSMOUTH",
  dovetail: "DOVETAIL",
  "box joint": "BOX JOINT",
  mitre: "MITRE",
  scarf: "SCARF",
  dowelled: "DOWELLED",
  bolted: "BOLTED",
  screwed: "SCREWED",
  butt: "BUTT",
  unnamed: "JOINT",
};

/** The recipes (Stage 9.2) and the joint each makes. */
const RECIPE_KIND: Record<string, JointKind> = {
  butt: "butt",
  mitre: "mitre",
  half_lap: "halving",
  housing: "housing",
  mortise_tenon: "mortise and tenon",
  bridle: "bridle",
  dovetail: "dovetail",
  box_joint: "box joint",
  dowel: "dowelled",
  tongue_groove: "tongue and groove",
  birdsmouth: "birdsmouth",
  scarf: "scarf",
};

/* ---------------- small geometry ---------------- */

type P2 = [number, number];
const sizeOf = (b: Box3): V3 => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
const centre = (b: Box3): V3 => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
const boxUnion = (a: Box3 | null, b: Box3): Box3 => (a ? { min: [0, 1, 2].map((i) => Math.min(a.min[i], b.min[i])) as V3, max: [0, 1, 2].map((i) => Math.max(a.max[i], b.max[i])) as V3 } : { min: [...b.min] as V3, max: [...b.max] as V3 });
const boxInter = (a: Box3, b: Box3): Box3 | null => {
  const min: V3 = [0, 0, 0],
    max: V3 = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    min[i] = Math.max(a.min[i], b.min[i]);
    max[i] = Math.min(a.max[i], b.max[i]);
    if (max[i] - min[i] < -1e-6) return null;
  }
  return { min, max };
};
const grown = (b: Box3, by: number | V3): Box3 => {
  const g = typeof by === "number" ? [by, by, by] : by;
  return { min: [b.min[0] - g[0], b.min[1] - g[1], b.min[2] - g[2]], max: [b.max[0] + g[0], b.max[1] + g[1], b.max[2] + g[2]] };
};
const inBox = (p: V3, b: Box3, tol = 0.01) => [0, 1, 2].every((i) => p[i] >= b.min[i] - tol && p[i] <= b.max[i] + tol);
export const AXIS: V3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
/** Which model axis a direction runs along (0, 1, 2), or -1 if it's slanted. */
export const axisOf = (d: V3): number => (Math.abs(d[0]) > 0.999 ? 0 : Math.abs(d[1]) > 0.999 ? 1 : Math.abs(d[2]) > 0.999 ? 2 : -1);
const r1 = (v: number) => Math.round(v * 10) / 10;
const fmt = (v: number) => {
  const r = Math.round(v);
  return Math.abs(v - r) < 0.05 ? String(r) : (Math.round(v * 10) / 10).toFixed(1);
};

/** A box in a part's drawing frame, back in the model. */
export function toModelBox(p: PartInfo, b: Box3): Box3 {
  const inv = invert(p.modelToDraw);
  const out = emptyBox();
  for (const i of [0, 1]) for (const j of [0, 1]) for (const k of [0, 1]) grow(out, apply(inv, [i ? b.max[0] : b.min[0], j ? b.max[1] : b.min[1], k ? b.max[2] : b.min[2]]));
  return out;
}
/** A part's drawing axis (0 length, 1 thickness, 2 width) as a model direction. */
export const drawAxis = (p: PartInfo, a: number): V3 => [p.modelToDraw.r[a * 3], p.modelToDraw.r[a * 3 + 1], p.modelToDraw.r[a * 3 + 2]];

function basis(n: V3): [V3, V3] {
  const u = norm(Math.abs(n[0]) < 0.9 ? cross(n, [1, 0, 0]) : cross(n, [0, 1, 0]));
  return [u, cross(n, u)];
}
const area2d = (p: P2[]) => {
  let a = 0;
  for (let i = 0; i < p.length; i++) a += p[i][0] * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * p[i][1];
  return a / 2;
};
/** A convex polygon clipped by another convex one (both counter-clockwise). */
function clipConvex(subject: P2[], clip: P2[]): P2[] {
  let out = subject;
  for (let i = 0; i < clip.length && out.length; i++) {
    const a = clip[i],
      b = clip[(i + 1) % clip.length];
    const side = (p: P2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const inp = out;
    out = [];
    for (let k = 0; k < inp.length; k++) {
      const p = inp[k],
        q = inp[(k + 1) % inp.length];
      const sp = side(p),
        sq = side(q);
      if (sp >= -1e-9) out.push(p);
      if ((sp >= -1e-9) !== (sq >= -1e-9)) {
        const t = sp / (sp - sq);
        out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
  }
  return out;
}
const polyBox = (polys: Poly[]) => {
  const b = emptyBox();
  for (const p of polys) for (const v of p.v) grow(b, v);
  return b;
};

/** Where two parts' faces lie on each other: the area, where, and each face's outward normal (a's side) with its area. */
export type Contact = { area: number; box: Box3; faces: { n: V3; area: number; c: V3; pts?: V3[] }[] };

export function contactOf(a: Poly[], b: Poly[]): Contact | null {
  const bb = polyBox(b);
  const ab = polyBox(a);
  const near = boxInter(grown(ab, 0.01), grown(bb, 0.01));
  if (!near) return null;
  const key = (n: V3) => `${Math.round(n[0] * 1000)},${Math.round(n[1] * 1000)},${Math.round(n[2] * 1000)}`;
  const byN = new Map<string, Poly[]>();
  for (const q of b) {
    if (!q.v.some((v) => inBox(v, near, 0.02)) && !boxInter(polyBox([q]), near)) continue;
    const k = key(q.p.n);
    byN.set(k, [...(byN.get(k) ?? []), q]);
  }
  let area = 0;
  let box: Box3 | null = null;
  const faces: Contact["faces"] = [];
  for (const p of a) {
    const pb = polyBox([p]);
    if (!boxInter(pb, near)) continue;
    const list = byN.get(key([-p.p.n[0], -p.p.n[1], -p.p.n[2]]));
    if (!list) continue;
    const n = p.p.n;
    const [u, v] = basis(n);
    const P = (x: V3): P2 => [dot(x, u), dot(x, v)];
    let sp = p.v.map(P);
    if (area2d(sp) < 0) sp = sp.reverse();
    for (const q of list) {
      if (Math.abs(p.p.w + q.p.w) > 0.01) continue;
      if (!boxInter(grown(pb, 0.01), polyBox([q]))) continue;
      let sq = q.v.map(P);
      if (area2d(sq) < 0) sq = sq.reverse();
      const o = clipConvex(sp, sq);
      if (o.length < 3) continue;
      const ar = area2d(o);
      if (ar < 1e-4) continue;
      area += ar;
      const w = p.p.w;
      const pts = o.map(([x, y]): V3 => [u[0] * x + v[0] * y + n[0] * w, u[1] * x + v[1] * y + n[1] * w, u[2] * x + v[2] * y + n[2] * w]);
      const ob = emptyBox();
      for (const x of pts) grow(ob, x);
      box = boxUnion(box, ob);
      faces.push({ n, area: ar, c: centre(ob), pts });
    }
  }
  return area > 0.5 && box ? { area, box, faces } : null;
}

/* ---------------- the parts ---------------- */

/** A fixing: round and small (a bolt, a dowel, a peg), or steel, or named as one. */
function fixingOf(p: PartInfo, name: string): Fixing["kind"] | null {
  const n = name.toLowerCase();
  // (a rod is a rod, threaded or not: called by its own name, never a bolt; a bolt has a head, a rod has nuts at both ends)
  if (/\brods?\b/.test(n) && !/\bbolts?\b/.test(n)) return "rod";
  if (/\bbolts?\b|coach|\bnuts?\b|washer/.test(n)) return "bolt";
  if (/\bscrews?\b/.test(n)) return "screw";
  if (/\bnails?\b|brad/.test(n)) return "nail";
  // (a loose piece housed in both members: a slip, loose or floating tenon, a domino; a spline or feather; a biscuit)
  if (/\b(slip|loose|floating|false|free|fish)[ -]?tenons?\b|\bdominos?\b/.test(n)) return "tenon";
  if (/\bsplines?\b|\bfeathers?\b|\bloose tongues?\b/.test(n)) return "spline";
  if (/\bbiscuits?\b/.test(n)) return "biscuit";
  if (/\bpegs?\b|\bpins?\b|treenail|trenail/.test(n)) return "peg";
  if (/\bdowels?\b/.test(n)) return "dowel";
  if (/\bkeys?\b/.test(n)) return "key";
  if (/\bwedges?\b/.test(n)) return "wedge";
  if (/fish ?plates?|splice plates?|steel plates?/.test(n)) return "plate";
  if (p.round && Math.min(p.T, p.W) <= 30) return p.material === "steel" ? "bolt" : "dowel";
  if (p.material === "steel" && Math.max(p.T, p.W) <= 30 && p.L <= 400) return "pin";
  return null;
}
/** A name for more than one: "SLIP TENONS". */
export const plural = (s: string, many = true) => (!many || /S$/.test(s) ? s : `${s}S`);
/** What a loose piece is called on the drawing: its own name where that says what it is ("SLIP TENON"), else its kind. */
function insertLabel(p: PartInfo, k: Fixing["kind"]): string {
  const said = /TENON|SPLINE|FEATHER|TONGUE|BISCUIT|DOMINO/.test(p.label) ? p.label.replace(/ [A-Z]$/, "") : "";
  return said || (k === "spline" ? "SPLINE" : k === "biscuit" ? "BISCUIT" : "LOOSE TENON");
}
/** A part's whole surface area (its faces). */
function surfaceArea(polys: Poly[]): number {
  let t = 0;
  for (const p of polys) {
    const [u, v] = basis(p.p.n);
    t += Math.abs(area2d(p.v.map((x): P2 => [dot(x, u), dot(x, v)])));
  }
  return t;
}

/**
 * A fixing that's bought rather than made, with no cuts of its own: a bolt (with its nut and washers, threaded rod, plain
 * round steel up to 30 across), a screw or a nail. The parts schedule and the joint details say what it is and its size;
 * it gets no part view of its own. Dowels, pegs, keys, wedges, plates and pins are made, and are drawn.
 */
export function boughtFixing(p: PartInfo, name: string): boolean {
  const k = fixingOf(p, name);
  return (k === "bolt" || k === "rod" || k === "screw" || k === "nail") && !p.features.length;
}

/** A panel: thin and broad (a lattice layer, a board, a sheet), its thickness a small part of both its other sizes. */
export const panelLike = (p: PartInfo) => p.T <= 40 && p.T * 8 <= Math.min(p.L, p.W);
/** One cut at the part's end, from one face, through its width: half of a corner half lap (on its own it reads as a
 *  tenon's cheek). */
function lapAtEnd(p: PartInfo, fs: number[]) {
  const cuts = fs.map((i) => p.features[i]).filter((f) => !f.hole);
  if (cuts.length !== 1) return false;
  const f = cuts[0];
  return f.lo[0] !== f.hi[0] && f.lo[2] && f.hi[2] && f.lo[1] !== f.hi[1];
}

/** Parts that hang or slide (doors, lids, drawers): where they close against the carcass is not a joint. */
const hung = (p: PartInfo) => /\b(DOOR|LID|FLAP)S?\b/.test(p.label.toUpperCase());
const drawer = (p: PartInfo) => /\bDRAWER\b/.test(p.label.toUpperCase());

const RECEIVING: Feature["kind"][] = ["mortise", "slot", "housing", "rebate", "groove", "notch", "pocket"];

/**
 * Which of a part's features make this joint: the cuts the contact faces lie on (a face inside the cut's box), each
 * holding a fair share of the contact (a housing crossing a rebate holds only a sliver of the back's contact: not it),
 * or, with nothing touching, the cuts the other part overlaps.
 */
function featsIn(p: PartInfo, faces: Contact["faces"], overlap: Box3 | null, fixFaces: Contact["faces"] = []): number[] {
  const held = p.features.map((f) => {
    const mb = toModelBox(p, f.box);
    return faces.reduce((t, c) => t + (inBox(c.c, mb, 0.02) ? c.area : 0), 0);
  });
  const top = Math.max(0, ...held);
  const out: number[] = [];
  p.features.forEach((f, i) => {
    const mb = toModelBox(p, f.box);
    if (held[i] > 0 && held[i] >= 0.05 * top) out.push(i);
    // a hole with one of the joint's fixings in it, however small beside the joint (a bolt through a long scarf)
    else if (f.hole && fixFaces.some((c) => inBox(c.c, mb, 0.02))) out.push(i);
    else if (!faces.length && overlap && [0, 1, 2].every((k) => Math.min(mb.max[k], overlap.max[k]) - Math.max(mb.min[k], overlap.min[k]) > 0.5)) out.push(i);
  });
  return out;
}

/** A box found inside a slightly smaller one, put back to the full one's faces where it reached them. */
const grownIn = (b: Box3 | null, outer: Box3): Box3 | null => (b ? { min: b.min.map((v, i) => (v <= outer.min[i] + 0.006 ? outer.min[i] : v)) as V3, max: b.max.map((v, i) => (v >= outer.max[i] - 0.006 ? outer.max[i] : v)) as V3 } : null);

/** The box of a part's material inside a box (its polygons clipped to it): a tenon inside a leg, not the apron's box. */
export function materialIn(polys: Poly[], box: Box3): Box3 | null {
  let out: Box3 | null = null;
  for (const p of polys) {
    let pts = p.v;
    for (let i = 0; i < 3 && pts.length; i++)
      for (const [lim, s] of [
        [box.min[i], 1],
        [box.max[i], -1],
      ] as const) {
        const inp = pts;
        pts = [];
        for (let k = 0; k < inp.length; k++) {
          const a = inp[k],
            b = inp[(k + 1) % inp.length];
          const da = (a[i] - lim) * s,
            db = (b[i] - lim) * s;
          if (da >= -1e-9) pts.push(a);
          if ((da >= -1e-9) !== (db >= -1e-9)) {
            const t = da / (da - db);
            pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
          }
        }
        if (!pts.length) break;
      }
    if (pts.length < 3) continue;
    const b = emptyBox();
    for (const v of pts) grow(b, v);
    out = boxUnion(out, b);
  }
  return out && sizeOf(out).every((s) => s > 1e-6) ? out : null;
}

/* ---------------- finding them ---------------- */

export function findAllJoints(m: ModelPayload, built: BuiltModel, parts: PartInfo[], marks: Mark[]): JointSet {
  const live = parts.filter((p) => built.parts[p.index].polys.length);
  const fix = new Map<number, Fixing>();
  const fixingFor = (p: PartInfo, k: Fixing["kind"]): Fixing => ({ part: p.index, mark: p.mark, kind: k, d: Math.min(p.T, p.W), len: p.L, w: Math.max(p.T, p.W), ...(p.material === "steel" ? { steel: true } : {}), ...(k === "rod" && /thread/i.test(m.parts[p.index].name) ? { threaded: true } : {}), ...(k === "tenon" || k === "spline" || k === "biscuit" ? { label: insertLabel(p, k) } : {}) });
  for (const p of live) {
    const k = fixingOf(p, m.parts[p.index].name);
    if (k) fix.set(p.index, fixingFor(p, k));
  }
  // panels and alike slats (a lattice's layers): where one unit's parts lie on each other, that's the panel, not a joint
  const unit = panelUnits(live.filter((p) => !fix.has(p.index)), built);
  // every pair whose faces lie on each other, or that are let into each other
  type Pair = { a: number; b: number; c: Contact | null; overlap: Box3 | null };
  const pairs: Pair[] = [];
  for (let i = 0; i < live.length; i++)
    for (let j = i + 1; j < live.length; j++) {
      const A = live[i],
        B = live[j];
      if (unit.has(A.index) && unit.get(A.index) === unit.get(B.index)) continue;
      const ba = built.parts[A.index].bbox,
        bb = built.parts[B.index].bbox;
      if (!boxInter(grown(ba, 0.02), bb)) continue;
      // a door or a drawer closing against the carcass is not a joint; a drawer's own parts are
      if ((hung(A) || hung(B) || drawer(A) || drawer(B)) && !(drawer(A) && drawer(B))) continue;
      const c = contactOf(built.parts[A.index].polys, built.parts[B.index].polys);
      const ov = boxInter(ba, bb);
      const deep = ov && sizeOf(ov).every((s) => s > 0.5) ? ov : null;
      if (!c && !deep) continue;
      pairs.push({ a: A.index, b: B.index, c, overlap: c ? null : deep });
    }
  // a loose piece whatever it's called: a small part with no cuts of its own, let into exactly two members and lying
  // against them nearly all over (a slip tenon in a mitre, a spline): it's that joint's reinforcement, one place of
  // one joint, not two joints of its own (a mitred corner came out as a halving and a slip tenon "housing", 8 places)
  for (const p of live) {
    if (fix.has(p.index) || unit.has(p.index) || p.features.length || panelLike(p)) continue;
    const touching = pairs.filter((q) => (q.a === p.index || q.b === p.index) && q.c);
    const others = touching.map((q) => (q.a === p.index ? q.b : q.a));
    if (others.length !== 2 || others.some((o) => fix.has(o) || unit.has(o))) continue;
    const vol = built.parts[p.index].volume;
    if (others.some((o) => built.parts[o].volume < 4 * vol)) continue;
    const held = touching.reduce((t, q) => t + q.c!.area, 0);
    if (held < 0.8 * surfaceArea(built.parts[p.index].polys)) continue;
    fix.set(p.index, fixingFor(p, p.round ? "dowel" : p.L >= 4 * p.W && p.T * 3 <= p.W ? "spline" : "tenon"));
  }
  const isFix = (i: number) => fix.has(i);
  const pairOf = new Map<string, Pair>();
  for (const p of pairs) pairOf.set(`${Math.min(p.a, p.b)}|${Math.max(p.a, p.b)}`, p);
  const get = (a: number, b: number) => pairOf.get(`${Math.min(a, b)}|${Math.max(a, b)}`);
  // joints: each pair of members that meet; fixings join the pair they pass through
  type Draft = { a: number; b: number; fixings: number[] };
  const drafts: Draft[] = pairs.filter((p) => !isFix(p.a) && !isFix(p.b)).map((p) => ({ a: p.a, b: p.b, fixings: [] }));
  const touching = (f: number) => pairs.filter((p) => p.a === f || p.b === f).map((p) => (p.a === f ? p.b : p.a));
  const later: number[] = [];
  for (const f of fix.keys()) {
    const members = touching(f).filter((x) => !isFix(x));
    if (members.length < 2) {
      later.push(f);
      continue;
    }
    // the pair it passes through with the most contact; or a new joint of the parts it holds together
    let best: Draft | null = null;
    let bestArea = -1;
    for (const d of drafts)
      if (members.includes(d.a) && members.includes(d.b)) {
        const ar = get(d.a, d.b)?.c?.area ?? 0;
        if (ar > bestArea) ((best = d), (bestArea = ar));
      }
    if (best) best.fixings.push(f);
    else drafts.push({ a: members[0], b: members[1], fixings: [f] });
  }
  // a nut or a washer: with the bolt it sits on
  for (const f of later) {
    const on = touching(f).find((x) => isFix(x) && drafts.some((d) => d.fixings.includes(x)));
    if (on !== undefined) drafts.find((d) => d.fixings.includes(on))!.fixings.push(f);
  }
  const all: JointInst[] = drafts.map((d, i) => describe(m, built, parts, d.a, d.b, d.fixings.map((f) => fix.get(f)!), get, i));
  // a panel held in a frame (a lattice in rebates, clamped between two halves): each place a member holds it is one
  // place of one joint, the panel held in rebates, not a joint per slat and per member
  const insts: JointInst[] = [];
  const held = new Map<string, JointInst>();
  for (const [i, j] of all.entries()) {
    const d = drafts[i];
    const ua = unit.get(d.a),
      ub = unit.get(d.b);
    if ((ua === undefined) === (ub === undefined) || j.fixings.length) {
      insts.push(j);
      continue;
    }
    const u = (ua ?? ub)!,
      member = ua === undefined ? d.a : d.b;
    if (!(j.kind === "rebate" || sandwiched(u, member))) {
      insts.push(j);
      continue;
    }
    // (as the panel's joint, the member is the host and the panel goes in)
    const pan = member === d.a ? d.b : d.a;
    const k = `${u}|${member}`;
    const was = held.get(k);
    if (!was) {
      const one: JointInst = { ...j, host: member, guests: [pan], parts: [member, pan], panel: u, kind: "rebate", feats: new Map([[member, j.feats.get(member) ?? []], [pan, []]]) };
      held.set(k, one);
      insts.push(one);
      continue;
    }
    was.guests.push(pan);
    was.parts.push(pan);
    was.feats.set(pan, []);
    was.contact = boxUnion(was.contact, j.contact);
    was.region = boxUnion(was.region, j.region);
  }
  insts.forEach((j, i) => (j.index = i));
  const types = groupTypes(insts, parts, marks);
  return { insts, types: types.types, buttsInScheduleOnly: types.buttsOnly };

  /** The member touches the panel's broad face, and another member touches its other face there: it's clamped between. */
  function sandwiched(u: number, member: number) {
    const ps = [...unit.entries()].filter(([, x]) => x === u).map(([i]) => i);
    const t = axisOf(drawAxis(parts[ps[0]], 1));
    if (t < 0) return false;
    const ub = ps.reduce<Box3 | null>((b, i) => boxUnion(b, built.parts[i].bbox), null)!;
    const mb = built.parts[member].bbox;
    const side = (b: Box3) => (Math.abs(b.max[t] - ub.min[t]) < 0.05 ? -1 : Math.abs(b.min[t] - ub.max[t]) < 0.05 ? 1 : 0);
    const s = side(mb);
    if (!s) return false;
    const across = [0, 1, 2].filter((i) => i !== t);
    return live.some((q) => {
      if (unit.has(q.index) || q.index === member || isFix(q.index)) return false;
      const qb = built.parts[q.index].bbox;
      return side(qb) === -s && across.every((i) => Math.min(qb.max[i], mb.max[i]) - Math.max(qb.min[i], mb.min[i]) > 1);
    });
  }
}

/**
 * Panels and families of alike slats, each one unit (part index to its unit): a thin broad part (a lattice layer, a
 * board) is one; six or more alike slats (one section and material, lying parallel in one plane) are one; and units
 * lying on each other (a lattice's two layers) are one panel. Where parts of one unit meet, that's no joint.
 */
export function panelUnits(live: PartInfo[], built: BuiltModel): Map<number, number> {
  const unit = new Map<number, number>();
  let n = 0;
  const thick = (p: PartInfo) => axisOf(drawAxis(p, 1));
  for (const p of live) if (panelLike(p) && thick(p) >= 0) unit.set(p.index, n++);
  const fam = new Map<string, PartInfo[]>();
  for (const p of live) {
    if (unit.has(p.index)) continue;
    const t = thick(p);
    // (short pieces too, a lattice's corners: the family is judged by its long ones below)
    if (t < 0 || p.T > 40 || p.W > 150) continue;
    const bb = built.parts[p.index].bbox;
    // (and called the same, before any letter: a rail, a stretcher and a shelf of one section side by side are three
    // parts, not slats)
    const k = `${p.material}|${r1(p.T)}|${r1(p.W)}|${t}|${r1(bb.min[t])}|${labelOf(p.name)}`;
    fam.set(k, [...(fam.get(k) ?? []), p]);
  }
  for (const ps of fam.values()) {
    const along = drawAxis(ps[0], 0);
    if (ps.filter((p) => p.L >= 4 * p.W).length < 6 || ps.some((p) => Math.abs(dot(drawAxis(p, 0), along)) < 0.9999)) continue;
    // (slats with gaps between them: boards laid edge to edge, a top or a run of shelves, are boards, each its own)
    const t = thick(ps[0]);
    const across = norm(cross(along, [t === 0 ? 1 : 0, t === 1 ? 1 : 0, t === 2 ? 1 : 0]));
    const at = ps.map((p) => { const bb = built.parts[p.index].bbox; return dot([(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2], across); }).sort((x, y) => x - y);
    const steps = at.slice(1).map((x, k) => x - at[k]).filter((d) => d > 0.5).sort((x, y) => x - y);
    if (!steps.length || steps[Math.floor(steps.length / 2)] <= ps[0].W + 0.5) continue;
    for (const p of ps) unit.set(p.index, n);
    n++;
  }
  // units lying on each other: their boxes meet across their thickness and overlap in the other two ways
  const boxOf = new Map<number, { b: Box3; t: number }>();
  for (const [i, u] of unit) {
    const was = boxOf.get(u);
    boxOf.set(u, { b: boxUnion(was?.b ?? null, built.parts[i].bbox), t: thick(live.find((p) => p.index === i)!) });
  }
  const parent = new Map<number, number>([...boxOf.keys()].map((u) => [u, u]));
  const find = (u: number): number => (parent.get(u) === u ? u : find(parent.get(u)!));
  const us = [...boxOf.entries()];
  for (let i = 0; i < us.length; i++)
    for (let j = i + 1; j < us.length; j++) {
      const [ua, A] = us[i],
        [ub, B] = us[j];
      if (A.t !== B.t) continue;
      const t = A.t;
      const meet = Math.abs(A.b.max[t] - B.b.min[t]) < 0.05 || Math.abs(B.b.max[t] - A.b.min[t]) < 0.05;
      const over = [0, 1, 2].filter((k) => k !== t).every((k) => Math.min(A.b.max[k], B.b.max[k]) - Math.max(A.b.min[k], B.b.min[k]) > 1);
      if (meet && over) parent.set(find(ua), find(ub));
    }
  for (const [i, u] of unit) unit.set(i, find(u));
  return unit;
}

/** A joint between a and b (with these fixings): which is the host, its kind, its sizes, how it's held. */
function describe(m: ModelPayload, built: BuiltModel, parts: PartInfo[], a: number, b: number, fixings: Fixing[], get: (a: number, b: number) => { c: Contact | null; overlap: Box3 | null } | undefined, index: number): JointInst {
  const pr = get(a, b);
  const c = pr?.c ?? null;
  const overlap = pr?.overlap ?? null;
  // the faces each part shows to the joint: its contact with the other, and with the fixings through it
  const facesOf = (x: number, y: number) => {
    const p = get(x, y);
    if (!p?.c) return [];
    // contact faces are kept with the lower index's normals; flip for the other side
    const flip = Math.min(x, y) !== x;
    return p.c.faces.map((f) => (flip ? { ...f, n: [-f.n[0], -f.n[1], -f.n[2]] as V3 } : f));
  };
  const allFaces = (x: number) => [...facesOf(x, x === a ? b : a), ...fixings.flatMap((f) => facesOf(x, f.part))];
  const PA = parts[a],
    PB = parts[b];
  const fixFaces = (x: number) => fixings.flatMap((f) => facesOf(x, f.part));
  const fa = featsIn(PA, allFaces(a), overlap, fixFaces(a)),
    fb = featsIn(PB, allFaces(b), overlap, fixFaces(b));
  const kinds = (p: PartInfo, fs: number[]) => fs.map((i) => p.features[i]).filter((f) => !f.hole).map((f) => f.kind);
  const ka = kinds(PA, fa),
    kb = kinds(PB, fb);
  const recv = (ks: Feature["kind"][]) => ks.some((k) => RECEIVING.includes(k));
  const tenonish = (ks: Feature["kind"][]) => ks.some((k) => k === "tenon" || k === "end");
  // which is the host (the one let into): the one with a trench, a mortise or a groove cut for the other
  let host = a;
  const vol = (i: number) => built.parts[i].volume;
  const broad = (p: PartInfo, faces: Contact["faces"]) => {
    // contact on its broad face (normal along its thickness): it's the one the other meets
    const t = drawAxis(p, 1);
    return faces.reduce((s, f) => s + (Math.abs(dot(f.n, t)) > 0.99 ? f.area : 0), 0);
  };
  const mortised = (ks: Feature["kind"][]) => ks.some((k) => k === "mortise" || k === "slot");
  if (ka.includes("tenon") && mortised(kb)) host = b;
  else if (kb.includes("tenon") && mortised(ka)) host = a;
  else if (recv(ka) && !recv(kb)) host = a;
  else if (recv(kb) && !recv(ka)) host = b;
  else if (recv(ka) && recv(kb)) host = vol(a) >= vol(b) ? a : b;
  else if (tenonish(ka) && !tenonish(kb)) host = b;
  else if (tenonish(kb) && !tenonish(ka)) host = a;
  else {
    const sa = broad(PA, allFaces(a)),
      sb = broad(PB, allFaces(b));
    host = sa > sb + 1e-6 ? a : sb > sa + 1e-6 ? b : vol(a) >= vol(b) ? a : b;
  }
  // a mitre: the members meet on one slanted face; whatever is cut for a loose piece across it, the larger member is the
  // host (one way at every corner, so the corners are one joint type)
  const mf = mitreFace(c, PA, PB);
  if (mf) host = vol(a) >= vol(b) ? a : b;
  const guest = host === a ? b : a;
  const H = parts[host],
    G = parts[guest];
  const hf = host === a ? fa : fb,
    gf = host === a ? fb : fa;
  const hk = host === a ? ka : kb,
    gk = host === a ? kb : ka;
  // where it is: the contact (or the overlap), and the cuts that make it (a long groove cropped to the joint)
  const contact: Box3 = c?.box ?? overlap ?? boxInter(built.parts[a].bbox, built.parts[b].bbox) ?? emptyBox();
  const cs = sizeOf(contact);
  const near = grown(contact, cs.map((s) => Math.max(12, 0.35 * s)) as V3);
  const cutBox = (p: PartInfo, fs: number[], holes = false) => {
    let out: Box3 | null = null;
    const pb = built.parts[p.index].bbox;
    for (const i of fs) {
      if (!holes && p.features[i].hole) continue;
      const fb = toModelBox(p, p.features[i].box);
      // a cut running the part's whole length (a groove a haunch sits in) only counts where the joint is
      const lim = { min: [...near.min] as V3, max: [...near.max] as V3 };
      for (let k = 0; k < 3; k++)
        if (fb.min[k] <= pb.min[k] + 0.01 && fb.max[k] >= pb.max[k] - 0.01 && pb.max[k] - pb.min[k] > 2 * (contact.max[k] - contact.min[k]) + 1) {
          lim.min[k] = contact.min[k];
          lim.max[k] = contact.max[k];
        }
      const mb = boxInter(fb, lim);
      if (mb) out = boxUnion(out, mb);
    }
    return out;
  };
  const hc = cutBox(H, hf),
    gc = cutBox(G, gf);
  let region = boxUnion(contact, contact);
  if (hc) region = boxUnion(region, hc);
  if (gc) region = boxUnion(region, gc);
  for (const f of fixings) region = boxUnion(region, built.parts[f.part].bbox);
  // the way the guest comes out: no contact face of it pushing into the host that way; most face area behind it
  const gFaces = facesOf(guest, host);
  const gb = built.parts[guest].bbox,
    hb = built.parts[host].bbox;
  let d: V3 = [0, 0, 1];
  {
    let best = -Infinity;
    const away = [0, 1, 2].map((i) => centre(gb)[i] - centre(hb)[i]);
    for (const ax of AXIS)
      for (const s of [1, -1]) {
        const dd: V3 = [ax[0] * s, ax[1] * s, ax[2] * s];
        const blocked = gFaces.some((f) => f.area > 0.5 && dot(dd, f.n) > 0.05);
        const score = (blocked ? -1e9 : 0) + gFaces.reduce((t, f) => t - f.area * dot(dd, f.n), 0) + 1e-6 * dot(dd, away as V3);
        if (score > best) ((best = score), (d = dd));
      }
    if (!gFaces.length) {
      // let in with no faces touching (a gap in the model): the way it's furthest out of the host
      const k = [0, 1, 2].sort((x, y) => Math.abs(away[y]) - Math.abs(away[x]))[0];
      d = [0, 0, 0];
      d[k] = Math.sign(away[k]) || 1;
    }
    // a mitre: the guest runs away from the corner along its own length (its slanted face blocks every way square)
    const gl = drawAxis(G, 0);
    if (mf && axisOf(gl) >= 0) {
      const s = Math.sign(dot(away as V3, gl)) || 1;
      d = [gl[0] * s, gl[1] * s, gl[2] * s].map((x) => Math.round(x)) as V3;
    }
  }
  const di = axisOf(d);
  const cross2 = [0, 1, 2].filter((i) => i !== di);
  // the kind: the recipe's when the model is one; else from what's cut
  const recipe = m.made_by?.recipe;
  let kind: JointKind;
  const hostPrism = (H.features.length && (m.parts[host].cuts ?? []).some((x) => x.type === "prism")) || (m.parts[guest].cuts ?? []).some((x) => x.type === "prism");
  const members = m.parts.filter((p, i) => !fixingOf(parts[i], p.name)).length;
  // two members of one section in line, each cut away for the other: a splice, whatever made it (19.8)
  if (spliced(built, H, G)) kind = "scarf";
  // two members meeting on one slanted face: a mitre, whatever is cut for a loose piece across it (December 2026: the
  // housings for a slip tenon made a mitre read as a halving)
  else if (mf) kind = "mitre";
  else if (recipe && RECIPE_KIND[recipe] && members <= 2) kind = RECIPE_KIND[recipe];
  else if (gk.includes("tenon") && hk.includes("mortise")) kind = "mortise and tenon";
  else if (gk.includes("tenon") && hk.includes("slot")) kind = "bridle";
  else if (hk.includes("groove") && (gk.includes("tenon") || gk.includes("rebate"))) kind = "tongue and groove";
  else if (hk.includes("slot") && !gk.length) kind = "slot";
  else if (hk.includes("housing") && (!gk.length || gk.every((k) => k === "tenon"))) kind = "housing";
  // a part's whole end let into a recess (no tenon on it): a stopped housing
  else if ((hk.includes("mortise") || hk.includes("pocket")) && !gk.length) kind = "housing";
  else if (hk.includes("groove") && !gk.length) kind = "groove";
  // a panel's edge in a rebate (a lattice layer, a board): a rebate, whatever its own cuts are (they're not joinery)
  else if (hk.includes("rebate") && (!gk.length || panelLike(G))) kind = "rebate";
  // two members crossing at a corner, each with one cut from one face at its end: a corner half lap (each cut reads
  // as half a tenon on its own, and the pair came out as "tenons")
  else if (lapAtEnd(H, hf) && lapAtEnd(G, gf) && Math.abs(dot(drawAxis(H, 0), drawAxis(G, 0))) < 0.1) kind = "halving";
  // a part's end let into a cut across another (a shelf into a square post) is housed, whatever that cut is called
  else if (hk.includes("notch") && !gk.length && di >= 0 && Math.abs(dot(drawAxis(G, 0), d)) > 0.99) kind = "housing";
  else if (hk.includes("notch") && !gk.length) kind = hostPrism ? "birdsmouth" : "notch";
  else if (hk.length && gk.length && recv(hk) && recv(gk)) kind = "halving";
  else if (!hk.length && !gk.length) kind = fixings.some((f) => f.kind === "bolt" || f.kind === "rod") ? "bolted" : fixings.some((f) => f.kind === "screw" || f.kind === "nail") ? "screwed" : fixings.some((f) => f.kind === "dowel") ? "dowelled" : holesLineUp(H, G, hf, gf) ? "bolted" : "butt";
  else kind = "unnamed";
  // the sizes, from the cuts
  const sizes: Record<string, number> = {};
  const ext = (bx: Box3, i: number) => bx.max[i] - bx.min[i];
  // the guest's material inside the host (a tenon, a shelf's end), and its own section just outside
  // (faces lying on the host's outside, a tenon's shoulders, aren't inside it)
  const inside = grownIn(materialIn(built.parts[guest].polys, grown(hb, -0.005)), hb);
  let through = false,
    haunched = false;
  const hostLen = axisOf(drawAxis(H, 0));
  // sizes are named by the joint's own axes (u, v across it, sorted by size), so mirror images and turned copies agree
  const uv = [...cross2].sort((x, y) => (hc ? ext(hc, y) - ext(hc, x) : 0) || x - y);
  const tenon = gk.includes("tenon");
  // a cut running right through the host that way (a groove the length of a stile, a through housing): its length
  // there is the part's, not the joint's
  const runsThrough = (p: PartInfo, f: Feature, i: number, pb: Box3) => {
    const mb = toModelBox(p, f.box);
    return mb.min[i] <= pb.min[i] + 0.01 && mb.max[i] >= pb.max[i] - 0.01;
  };
  const hCuts = hf.filter((k) => !H.features[k].hole);
  const runs = [0, 1, 2].map((i) => hCuts.length > 0 && hCuts.every((k) => runsThrough(H, H.features[k], i, hb)));
  if (hc && di >= 0) {
    sizes.depth = ext(hc, di);
    through = hc.min[di] <= hb.min[di] + 0.01 && hc.max[di] >= hb.max[di] - 0.01;
    uv.forEach((i, k) => !runs[i] && (sizes[k ? "cutV" : "cutU"] = ext(hc, i)));
    // set out from the host's faces (the nearer each way; along the host's length that's its end: on the part view)
    uv.forEach((i, k) => {
      if (i === hostLen) return;
      const lo = hc.min[i] - hb.min[i],
        hi = hb.max[i] - hc.max[i];
      if (lo > 0.05 && hi > 0.05) sizes[k ? "fromV" : "fromU"] = Math.min(lo, hi);
    });
  }
  if (inside && di >= 0) {
    sizes.len = ext(inside, di);
    if (sizes.depth !== undefined && !through && sizes.depth - sizes.len > 0.05) sizes.gap = sizes.depth - sizes.len;
    uv.forEach((i, k) => !runs[i] && (sizes[k ? "inV" : "inU"] = ext(inside, i)));
    // a tenon's shoulders: the guest's section just outside the host, against what goes in
    if (tenon) {
      const stub = { min: [...gb.min] as V3, max: [...gb.max] as V3 };
      if (d[di] > 0) ((stub.min[di] = hb.max[di]), (stub.max[di] = hb.max[di] + 1));
      else ((stub.max[di] = hb.min[di]), (stub.min[di] = hb.min[di] - 1));
      const sec = materialIn(built.parts[guest].polys, stub) ?? stub;
      uv.forEach((i, k) => {
        const s = [inside.min[i] - sec.min[i], sec.max[i] - inside.max[i]].sort((x, y) => x - y);
        if (s[0] > 0.05) sizes[k ? "shV1" : "shU1"] = s[0];
        if (s[1] > 0.05) sizes[k ? "shV2" : "shU2"] = s[1];
      });
    }
  }
  // a haunch: the guest's cuts at this end go to more than one depth
  if (di >= 0 && (kind === "mortise and tenon" || kind === "bridle")) {
    // (a groove the length of the rail isn't part of its end's shape)
    const depths = new Set(gf.filter((i) => !G.features[i].hole && !runsThrough(G, G.features[i], di, gb)).map((i) => r1(ext(toModelBox(G, G.features[i].box), di))));
    if (depths.size > 1) {
      haunched = true;
      sizes.haunch = Math.max(...depths) - Math.min(...depths);
      // the tenon proper is what goes in past the haunch; the haunch is the rest of its width
      const past = { min: [...hb.min] as V3, max: [...hb.max] as V3 };
      if (d[di] > 0) past.max[di] = hb.max[di] - sizes.haunch - 0.5;
      else past.min[di] = hb.min[di] + sizes.haunch + 0.5;
      const proper = materialIn(built.parts[guest].polys, past);
      if (proper && inside)
        uv.forEach((i, k) => {
          if (runs[i]) return;
          const full = ext(inside, i),
            t = ext(proper, i);
          sizes[k ? "inV" : "inU"] = t;
          if (full - t > 0.05) sizes.haunchW = full - t;
        });
    }
  }
  // a scarf: its shape and sizes from the faces where its halves meet (19.8)
  let scarf: ReturnType<typeof scarfShape> | null = null;
  let turns: Turn[] | undefined;
  if (kind === "scarf" && c && hostLen >= 0) {
    // (a halved scarf made with bridled ends is called that; any other with blades is a bladed scarf)
    const made = m.made_by, bridled = made?.recipe === "repair_halved" && (made.params as Record<string, unknown>).ends === "bridled";
    const sc = scarfShape(c, contact, hb, hostLen, bridled);
    for (const k of Object.keys(sizes)) delete sizes[k];
    Object.assign(sizes, sc.sizes);
    scarf = sc;
    turns = scarfTurns(c, hostLen);
    // where it is: the splice and what holds it (a plain scarf's cut is the part's whole end, as the code finds it)
    region = boxUnion(contact, contact);
    for (const f of fixings) region = boxUnion(region, built.parts[f.part].bbox);
  }
  // a mitre: its sizes are the ones it's set out by (its angle, the loose piece's place along it and its housing in
  // each member square to the mitre face), not the model's axes across a slanted cut
  let mitre: MitreSetOut | undefined;
  let roles: JointInst["roles"];
  if (kind === "mitre" && c) {
    const face = mf;
    if (face) {
      mitre = mitreSetOut(built, H, G, c, face, host === a, fixings, parts);
      for (const k of Object.keys(sizes)) delete sizes[k];
      const [ah, ag] = mitre.angles;
      if (Math.abs(ah - ag) < 0.05) sizes.mitre = ah;
      else ((sizes.mitreH = ah), (sizes.mitreG = ag));
      mitre.chains.forEach((ch, i) => chainSizes(ch).forEach((v, k) => (sizes[`${i ? "x" : "a"}${k}`] = v)));
      if (mitre.depth) chainSizes(mitre.depth).forEach((v, k) => (sizes[`t${k}`] = v));
      // which of its cuts is the mitre and which a housing for the loose piece (the one the piece's box holds)
      const ins = mitre.insert ? built.parts[mitre.insert.part].bbox : null;
      roles = new Map();
      for (const [p, fs] of [[H, hf], [G, gf]] as const) {
        const m = new Map<number, "mitre" | "housing">();
        for (const i of fs) {
          if (p.features[i].hole) continue;
          const mb = toModelBox(p, p.features[i].box);
          m.set(i, ins && [0, 1, 2].every((k) => mb.min[k] >= ins.min[k] - 0.5 && mb.max[k] <= ins.max[k] + 0.5) ? "housing" : "mitre");
        }
        roles.set(p.index, m);
      }
    }
  }
  // dowelled: how deep each member's holes go, along the dowels (the dowels' own length is in the fixing's words)
  if (kind === "dowelled" && di >= 0) {
    const holeDepth = (p: PartInfo, fs: number[]) => Math.max(0, ...fs.map((i) => p.features[i]).filter((f) => f.hole && axisOf(drawAxis(p, f.hole.axis)) === di).map((f) => ext(toModelBox(p, f.box), di)));
    const hd = holeDepth(H, hf),
      gd = holeDepth(G, gf);
    if (hd > 0.5) sizes.holeH = hd;
    if (gd > 0.5) sizes.holeG = gd;
  }
  // a birdsmouth (a notch in a member at a slope, cut level and plumb): its seat, its plumb cut's depth, its pitch
  let seat: SeatSetOut | null = null;
  if ((kind === "birdsmouth" || kind === "notch") && c) {
    seat = seatSetOut(H, c, host === a);
    if (seat) {
      for (const k of Object.keys(sizes)) delete sizes[k];
      sizes.pitch = seat.pitch;
      seat.chains.forEach((ch, i) => chainSizes(ch).forEach((v, k) => (sizes[`${i ? "p" : "s"}${k}`] = v)));
    }
  }
  // the words: its kind as drawn, its key sizes, how it's held
  let name = KIND_NAME[kind];
  if (scarf) {
    name = scarf.name;
    const plates = fixings.filter((f) => f.kind === "plate");
    if (plates.length) name += plates.every((f) => f.steel) ? ", STEEL FISHPLATES" : ", FISHPLATES";
    if (fixings.some((f) => f.kind === "key")) name += ", KEYED";
    if (fixings.some((f) => f.kind === "wedge")) name += ", WEDGED";
    if (fixings.some((f) => f.kind === "bolt")) name += ", BOLTED";
    else if (fixings.some((f) => f.kind === "rod")) name += ", WITH RODS";
  } else if (kind === "mitre") {
    // with what crosses it: its loose piece by name ("MITRE, SLIP TENON"), else dowels, bolts, screws
    const ins = fixings.find((f) => looseInsert(f));
    if (ins) name += ins.kind === "spline" ? ", SPLINED" : ins.kind === "biscuit" ? ", BISCUITED" : `, ${ins.label ?? "LOOSE TENON"}`;
    else if (fixings.some((f) => f.kind === "dowel")) name += ", DOWELLED";
    else if (fixings.some((f) => f.kind === "peg")) name += ", PEGGED";
    else if (fixings.some((f) => f.kind === "bolt")) name += ", BOLTED";
    else if (fixings.some((f) => f.kind === "screw" || f.kind === "nail")) name += fixings.some((f) => f.kind === "screw") ? ", SCREWED" : ", NAILED";
  } else {
    if (kind === "mortise and tenon") name = `${haunched ? "HAUNCHED " : ""}${through ? "THROUGH " : ""}MORTISE AND TENON`;
    if (kind === "halving" && lapAtEnd(H, hf) && lapAtEnd(G, gf)) name = "CORNER HALF LAP";
    if (kind === "rebate" && panelLike(G) && gk.length) name = "PANEL IN REBATE";
    if (kind === "bolted" && !fixings.some((f) => f.kind === "bolt") && fixings.some((f) => f.kind === "rod")) name = fixings.some((f) => f.threaded) ? "HELD WITH THREADED RODS" : "HELD WITH RODS";
    if (fixings.some((f) => f.kind === "peg")) name += ", PEGGED";
    else if (fixings.some((f) => f.kind === "bolt") && kind !== "bolted") name += ", BOLTED";
    else if (fixings.some((f) => f.kind === "rod") && kind !== "bolted") name += ", WITH RODS";
    else if (fixings.some((f) => f.kind === "dowel") && kind !== "dowelled") name += ", DOWELLED";
    else if (fixings.some((f) => f.kind === "screw") && kind !== "screwed") name += ", SCREWED";
  }
  const tw = [sizes.inU, sizes.inV].filter((x) => x !== undefined).sort((x, y) => x - y);
  let sizesText = "";
  if (kind === "mortise and tenon" || kind === "bridle") sizesText = `TENON ${tw.map(fmt).join(" x ")} x ${fmt(sizes.len ?? 0)} LONG${sizes.gap ? `, ${fmt(sizes.gap)} CLEAR` : ""}${haunched ? `, HAUNCH ${fmt(sizes.haunch!)}${sizes.haunchW ? ` x ${fmt(sizes.haunchW)}` : ""}` : ""}`;
  else if (seat) sizesText = `SEAT ${fmt(chainSizes(seat.chains[0])[0] ?? 0)}, ${fmt(chainSizes(seat.chains[1])[0] ?? 0)} DEEP AT THE PLUMB CUT, ${fmt(seat.pitch)}° PITCH`;
  else if (kind === "housing" || kind === "slot" || kind === "groove" || kind === "rebate" || kind === "notch" || kind === "birdsmouth" || kind === "tongue and groove") {
    const w = hc ? Math.min(...cross2.map((i) => ext(hc, i))) : 0;
    sizesText = `${KIND_NAME[kind]} ${fmt(w)} x ${fmt(sizes.depth ?? 0)} DEEP${sizes.gap ? `, ${fmt(sizes.gap)} CLEAR` : ""}`;
  } else if (kind === "halving") sizesText = `LAP ${fmt(sizes.len ?? 0)} DEEP`;
  else if (scarf) sizesText = scarf.text;
  else if (mitre) {
    // its angle, and the housing each side when the loose piece is square to the mitre (its depth square to the face)
    const across = mitre.chains[1];
    const deep = across && across.st.some((s) => s.what.includes("MITRE")) ? chainSizes(across) : [];
    sizesText = `${mitreWords(mitre, H.label, G.label)}${deep.length === 2 ? (Math.abs(deep[0] - deep[1]) < 0.05 ? `, HOUSED ${fmt(deep[0])} EACH SIDE` : `, HOUSED ${fmt(deep[0])} AND ${fmt(deep[1])}`) : ""}`;
  }
  // which faces meet (a butt): the guest's end, edge or face on the host's
  const faceName = (p: PartInfo, n: V3) => (Math.abs(dot(n, drawAxis(p, 0))) > 0.99 ? "END" : Math.abs(dot(n, drawAxis(p, 1))) > 0.99 ? "FACE" : "EDGE");
  let faces: string | undefined;
  const gMain = gFaces.slice().sort((x, y) => y.area - x.area)[0];
  if (gMain) faces = `${faceName(G, gMain.n)} TO ${faceName(H, [-gMain.n[0], -gMain.n[1], -gMain.n[2]])}`;
  if (kind === "butt" || kind === "screwed" || kind === "bolted" || kind === "dowelled") {
    sizesText = faces ? `${faces}` : "";
    if (cs.some((x) => x > 0.05)) {
      const across = cross2.map((i) => cs[i]).filter((x) => x > 0.05);
      if (kind === "butt") sizes.contact = Math.min(...across);
    }
  }
  // how it's held
  const fixNote = fixingNote(fixings, kind, m.note ?? "", H, G, hf, gf);
  let what: string | undefined;
  if (kind === "unnamed") {
    const cutWords = (p: PartInfo, ks: Feature["kind"][]) => (ks.length ? `${[...new Set(ks)].map((k) => k.toUpperCase()).join(" AND ")} IN ${p.label}` : "");
    what = [cutWords(H, hk), cutWords(G, gk)].filter(Boolean).join(", ") || "NOTHING CUT";
    sizesText = what;
  }
  const feats = new Map<number, number[]>([
    [host, hf],
    [guest, gf],
  ]);
  for (const f of fixings) feats.set(f.part, []);
  return { index, host, guests: [guest], fixings, parts: [host, guest, ...fixings.map((f) => f.part)], kind, name, contact, region, d, feats, sizes, sizesText, fixNote, ...(what ? { what } : {}), ...(faces ? { faces } : {}), through, haunched, hostCut: hc, hostRuns: runs, type: -1, ...(turns?.length ? { turns } : {}), ...(scarf ? { across: scarf.across } : {}), ...(scarf?.squint.length ? { squint: scarf.squint } : {}), ...(mitre ? { mitre } : {}), ...(seat ? { seat } : {}), ...(roles ? { roles } : {}) };
}

/** Holes in both parts at the joint, on one line: a bolt or a dowel with no part for it in the model. */
function holesLineUp(H: PartInfo, G: PartInfo, hf: number[], gf: number[]) {
  const hs = hf.map((i) => H.features[i]).filter((f) => f.hole);
  const gs = gf.map((i) => G.features[i]).filter((f) => f.hole);
  return hs.length > 0 && gs.length > 0;
}

/**
 * Two members of one section in line, overlapping along their length (each cut away for the other): a splice. Their
 * length axes agree, their sections line up within a millimetre, and neither lies wholly along the other.
 */
function spliced(built: BuiltModel, A: PartInfo, B: PartInfo) {
  const la = drawAxis(A, 0),
    lb = drawAxis(B, 0);
  const L = axisOf(la);
  if (L < 0 || Math.abs(dot(la, lb)) < 0.999) return false;
  const ba = built.parts[A.index].bbox,
    bb = built.parts[B.index].bbox;
  for (let i = 0; i < 3; i++) if (i !== L && (Math.abs(ba.min[i] - bb.min[i]) > 1 || Math.abs(ba.max[i] - bb.max[i]) > 1)) return false;
  const ov = Math.min(ba.max[L], bb.max[L]) - Math.max(ba.min[L], bb.min[L]);
  return ov > 1 && ov < Math.min(ba.max[L] - ba.min[L], bb.max[L] - bb.min[L]) - 1;
}

/** A box's extent along a direction (its eight corners'). */
function boxSpan(b: Box3, e: V3): [number, number] {
  let lo = Infinity,
    hi = -Infinity;
  for (const i of [0, 1]) for (const j of [0, 1]) for (const k of [0, 1]) {
    const s = dot([i ? b.max[0] : b.min[0], j ? b.max[1] : b.min[1], k ? b.max[2] : b.min[2]], e);
    lo = Math.min(lo, s);
    hi = Math.max(hi, s);
  }
  return [lo, hi];
}

/**
 * A mitre's face: two members at an angle to each other whose faces meet on one plane, slanted to both their lengths
 * (neither square to one nor along it): its normal (a's side), else null. A halving's or a tenon's faces lie square or
 * along, a splice's members are in line: neither is a mitre.
 */
function mitreFace(c: Contact | null, A: PartInfo, B: PartInfo): V3 | null {
  if (!c) return null;
  const la = drawAxis(A, 0),
    lb = drawAxis(B, 0);
  if (Math.abs(dot(la, lb)) > 0.98) return null;
  const total = c.faces.reduce((t, f) => t + f.area, 0);
  const by = new Map<string, { n: V3; area: number }>();
  for (const f of c.faces) {
    const k = f.n.map((x) => Math.round(x * 1000)).join(",");
    const e = by.get(k) ?? { n: f.n, area: 0 };
    e.area += f.area;
    by.set(k, e);
  }
  const top = [...by.values()].sort((x, y) => y.area - x.area)[0];
  if (!top || top.area < 0.95 * total) return null;
  const ca = Math.abs(dot(top.n, la)),
    cb = Math.abs(dot(top.n, lb));
  return ca > 0.05 && ca < 0.995 && cb > 0.05 && cb < 0.995 ? top.n : null;
}

/**
 * How a mitre is set out (see MitreSetOut), from the model: the mitre's line from its contact, the loose piece's own
 * sides from its faces, every station a point on the parts, so a detail can dimension each chain from what it draws.
 */
function mitreSetOut(built: BuiltModel, H: PartInfo, G: PartInfo, c: Contact, faceA: V3, hostIsA: boolean, fixings: Fixing[], parts: PartInfo[]): MitreSetOut {
  const face: V3 = hostIsA ? faceA : [-faceA[0], -faceA[1], -faceA[2]];
  const lh = drawAxis(H, 0),
    lg = drawAxis(G, 0);
  let N = norm(cross(lh, lg));
  // (one way round whichever member is which, so like corners give like chains: its largest part positive)
  const big = [0, 1, 2].reduce((i, k) => (Math.abs(N[k]) > Math.abs(N[i]) ? k : i), 0);
  if (N[big] < 0) N = [-N[0], -N[1], -N[2]];
  const t = norm(cross(N, face));
  const pts = c.faces.flatMap((f) => f.pts ?? []);
  const hb = built.parts[H.index].bbox,
    gb = built.parts[G.index].bbox;
  const ins = fixings.find((f) => looseInsert(f)) ?? fixings.find((f) => f.kind === "dowel" || f.kind === "peg");
  const ib = ins ? built.parts[ins.part].bbox : null;
  // the section's level: through the loose piece's middle, else the middle of the mitre
  const level = ib ? dot(centre(ib), N) : (Math.min(...pts.map((p) => dot(p, N))) + Math.max(...pts.map((p) => dot(p, N)))) / 2;
  const onLevel = (p: V3): V3 => {
    const k = level - dot(p, N);
    return [p[0] + N[0] * k, p[1] + N[1] * k, p[2] + N[2] * k];
  };
  const lo = pts.reduce((a, p) => (dot(p, t) < dot(a, t) ? p : a)),
    hi = pts.reduce((a, p) => (dot(p, t) > dot(a, t) ? p : a));
  // the inside corner is the end nearer both members (between their middles); the outside one the other
  const mid = [0, 1, 2].map((k) => (centre(hb)[k] + centre(gb)[k]) / 2) as V3;
  const flat = (p: V3) => {
    const q = [p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]] as V3;
    const k = dot(q, N);
    return Math.hypot(q[0] - N[0] * k, q[1] - N[1] * k, q[2] - N[2] * k);
  };
  const [outer, inner] = flat(lo) >= flat(hi) ? [onLevel(lo), onLevel(hi)] : [onLevel(hi), onLevel(lo)];
  const offSquare = (l: V3) => (Math.acos(Math.min(1, Math.abs(dot(face, l)))) * 180) / Math.PI;
  const out: MitreSetOut = { face, normal: N, outer, inner, angles: [offSquare(lh), offSquare(lg)], chains: [], depth: null };
  if (!ins || !ib) return out;
  // the loose piece's own sides in the section: its faces square to it (a turned tenon's sides, not its box)
  const polys = built.parts[ins.part].polys;
  const dirs = new Map<string, { n: V3; area: number }>();
  for (const p of polys) {
    if (Math.abs(dot(p.p.n, N)) > 0.01) continue;
    const n: V3 = p.p.n[[0, 1, 2].reduce((i, k) => (Math.abs(p.p.n[k]) > Math.abs(p.p.n[i]) ? k : i), 0)] < 0 ? [-p.p.n[0], -p.p.n[1], -p.p.n[2]] : p.p.n;
    const k = n.map((x) => Math.round(x * 200)).join(",");
    const [u, v] = basis(p.p.n);
    const e = dirs.get(k) ?? { n, area: 0 };
    e.area += Math.abs(area2d(p.v.map((x): P2 => [dot(x, u), dot(x, v)])));
    dirs.set(k, e);
  }
  // (a round piece, a dowel across the mitre: its own length is one of them)
  const round = roundFixing(ins);
  let e1: V3 = round ? drawAxis(parts[ins.part], 0) : ([...dirs.values()].sort((x, y) => y.area - x.area)[0]?.n ?? face);
  if (Math.abs(dot(e1, N)) > 0.01) e1 = face;
  const e2 = norm(cross(N, e1));
  // along the mitre first (the one nearer its line), pointing from the outside corner in; across it from host to guest
  const tl = norm([inner[0] - outer[0], inner[1] - outer[1], inner[2] - outer[2]]);
  let [along, across] = Math.abs(Math.abs(dot(e1, tl)) - Math.abs(dot(e2, tl))) > 1e-6 ? (Math.abs(dot(e1, tl)) > Math.abs(dot(e2, tl)) ? [e1, e2] : [e2, e1]) : Math.abs(dot(e1, lh)) >= Math.abs(dot(e2, lh)) ? [e1, e2] : [e2, e1];
  if (dot(along, tl) < 0) along = [-along[0], -along[1], -along[2]];
  if (dot(across, face) < 0 || (Math.abs(dot(across, face)) < 1e-6 && dot(across, lh) < 0)) across = [-across[0], -across[1], -across[2]];
  out.insert = { part: ins.part, axes: [along, across] };
  const vs = polys.flatMap((p) => p.v);
  const ic = onLevel(centre(ib));
  const span = (e: V3) => [Math.min(...vs.map((v) => dot(v, e))), Math.max(...vs.map((v) => dot(v, e)))];
  const at = (e: V3, s: number): V3 => {
    const k = s - dot(ic, e);
    return [ic[0] + e[0] * k, ic[1] + e[1] * k, ic[2] + e[2] * k];
  };
  const word = ins.label ?? (ins.kind === "dowel" ? "DOWEL" : "PEG");
  const chain = (e: V3, extra: SetOutStation[]): SetOutChain => {
    const st: SetOutStation[] = [...span(e).map((s) => ({ p: at(e, s), what: word })), ...extra].sort((x, y) => dot(x.p, e) - dot(y.p, e));
    const kept: SetOutStation[] = [];
    for (const s of st) {
      const last = kept[kept.length - 1];
      if (last && Math.abs(dot(s.p, e) - dot(last.p, e)) < 0.05) {
        if (!last.what.includes(s.what)) last.what = `${last.what}, ${s.what}`;
        continue;
      }
      kept.push({ ...s });
    }
    return { dir: e, st: kept };
  };
  const corners = (e: V3): SetOutStation[] => (Math.abs(dot(outer, e) - dot(inner, e)) < 0.05 ? [{ p: outer, what: "MITRE" }] : [{ p: outer, what: "OUTSIDE CORNER" }, { p: inner, what: "INSIDE CORNER" }]);
  out.chains = [chain(along, corners(along)), chain(across, corners(across))];
  // through the depth: the members' faces that way, and the piece in them
  const faces: SetOutStation[] = [hb, gb].flatMap((b) => boxSpan(b, N)).map((s, i) => ({ p: at(N, s), what: i % 2 ? "BACK FACE" : "FRONT FACE" }));
  out.depth = chain(N, faces);
  return out;
}

/**
 * A birdsmouth's set-out (see SeatSetOut), from the faces where the member at a slope sits on the other: the level ones
 * (the seat) and the plumb ones square to the section (the plumb cut). Null when the member isn't at a slope, the section
 * isn't square to a model axis, or it has no seat and plumb cut.
 */
function seatSetOut(H: PartInfo, c: Contact, hostIsA: boolean): SeatSetOut | null {
  const L = drawAxis(H, 0),
    N = drawAxis(H, 1);
  const Z: V3 = [0, 0, 1];
  if (axisOf(L) >= 0 || axisOf(N) < 0 || Math.abs(N[2]) > 0.01) return null;
  const faces = c.faces.map((f) => ({ ...f, n: (hostIsA ? f.n : [-f.n[0], -f.n[1], -f.n[2]]) as V3 }));
  const seat = faces.filter((f) => f.n[2] < -0.99 && f.pts?.length).flatMap((f) => f.pts!);
  const plumb = faces.filter((f) => Math.abs(f.n[2]) < 0.01 && Math.abs(dot(f.n, N)) < 0.01 && f.pts?.length).flatMap((f) => f.pts!);
  if (!seat.length || !plumb.length) return null;
  let e = norm(cross(N, Z));
  const at = plumb[0];
  // level, from the plumb cut towards the seat's far end; plumb, from the seat down the plumb cut
  if (seat.reduce((t, p) => t + dot(p, e), 0) / seat.length < dot(at, e)) e = [-e[0], -e[1], -e[2]];
  const end = seat.reduce((m, p) => (dot(p, e) > dot(m, e) ? p : m));
  const level = seat[0][2];
  const bottom = plumb.reduce((m, p) => (Math.abs(p[2] - level) > Math.abs(m[2] - level) ? p : m));
  const pitch = (Math.asin(Math.min(1, Math.abs(L[2]))) * 180) / Math.PI;
  const along: V3 = dot(L, e) >= 0 ? L : [-L[0], -L[1], -L[2]];
  return {
    normal: N[[0, 1, 2].reduce((i, k) => (Math.abs(N[k]) > Math.abs(N[i]) ? k : i), 0)] < 0 ? [-N[0], -N[1], -N[2]] : N,
    chains: [
      { dir: e, st: [{ p: at, what: "PLUMB CUT" }, { p: end, what: "END OF SEAT" }] },
      { dir: Z, st: [{ p: bottom, what: "FOOT OF PLUMB CUT" }, { p: seat[0], what: "SEAT" }].sort((x, y) => x.p[2] - y.p[2]) },
    ],
    pitch,
    along,
  };
}

/**
 * A scarf's shape and sizes from the faces where its halves meet. Its length along the members is the contact's. A face
 * on a slope is a splay: with square ends, a stop-splayed scarf (its nibs the ends' height); without, a plain scarf (and
 * its slope). No slope: flat faces at two levels, a tabled scarf (the table the step between); at one level, a halved
 * splice (the lap its depth), or with tongues at its ends whose cheeks are inside the width a bladed scarf.
 * An end that is neither square nor the splay (steeper than 45 degrees to the members) is a squinted end: with a splay
 * or a lap beside it the scarf is under-squinted (undercut ends) or has bevelled shoulders (a post foot's), and its
 * nib's depth, its set-back and its angle are measured from that face's own corners.
 */
function scarfShape(c: Contact, contact: Box3, hb: Box3, L: number, bridled = false): { sizes: Record<string, number>; name: string; text: string; across: number; squint: Squint[] } {
  const len = contact.max[L] - contact.min[L];
  const cr = [0, 1, 2].filter((i) => i !== L);
  // the way the halves step (the depth across the splice): where the faces' normals point, other than along it
  const weight = cr.map((i) => c.faces.reduce((s, f) => s + (Math.abs(f.n[L]) < 0.99 ? f.area * Math.abs(f.n[i]) : 0), 0));
  const D = weight[0] >= weight[1] ? cr[0] : cr[1];
  const depth = hb.max[D] - hb.min[D];
  const big = c.faces.filter((f) => f.area > 1);
  const sloped = big.filter((f) => Math.abs(f.n[L]) > 0.02 && Math.abs(f.n[L]) < 0.99);
  const flat = big.filter((f) => Math.abs(f.n[L]) <= 0.02 && Math.abs(f.n[D]) > 0.99);
  // the square ends: at each end of the splice, how high the faces there reach across it (in one piece or several)
  const endAt = (s: number) => {
    const pts = c.faces.filter((f) => Math.abs(f.n[L]) >= 0.99 && Math.abs(f.c[L] - s) < 0.5).flatMap((f) => f.pts ?? []);
    return pts.length ? Math.max(...pts.map((p) => p[D])) - Math.min(...pts.map((p) => p[D])) : 0;
  };
  const ends = [endAt(contact.min[L]), endAt(contact.max[L])].filter((h) => h > 0.5);
  const W2 = cr.find((i) => i !== D)!, out = { across: D, squint: [] as Squint[] };
  // the ends that are not square: steep faces (nearer square than along the members) at an end of the splice
  const steep = big.filter((f) => Math.abs(f.n[L]) < 0.99 && Math.abs(f.n[L]) > Math.abs(f.n[D]) && Math.abs(f.n[W2]) < 0.02 && (f.pts?.length ?? 0) > 2);
  const splay = sloped.filter((f) => !steep.includes(f));
  if (steep.length && (splay.length || flat.length)) {
    for (const e of [0, 1] as const) {
      const at = e === 0 ? contact.min[L] : contact.max[L];
      const pts = steep.filter((f) => f.pts!.some((p) => Math.abs(p[L] - at) < 0.05)).flatMap((f) => f.pts!);
      if (!pts.length) continue;
      // its two corners in the profile: the one at the splice's very end, and the one furthest in from it
      const far = pts.reduce((a, p) => (Math.abs(p[L] - at) > Math.abs(a[L] - at) ? p : a)), near = pts.find((p) => Math.abs(p[L] - at) < 0.05)!;
      const onFace = (p: V3) => Math.abs(p[D] - hb.min[D]) < 0.05 || Math.abs(p[D] - hb.max[D]) < 0.05;
      if (onFace(far) === onFace(near)) continue;
      const surface = onFace(near) ? near : far, inner = onFace(near) ? far : near, back = Math.abs(far[L] - near[L]), deep = Math.abs(far[D] - near[D]);
      out.squint.push({ end: e, surface: [surface[L], surface[D]], inner: [inner[L], inner[D]], back, depth: deep, angle: (Math.atan2(back, deep) * 180) / Math.PI, undercut: inner === near });
    }
  }
  if (out.squint.length) {
    const q = out.squint[0], how = q.undercut ? "UNDER-SQUINTED" : "BEVELLED SHOULDERS", endsText = `ENDS ${q.undercut ? "UNDERCUT" : "BEVELLED"} ${fmt(q.angle)}°`;
    const more = { squint: q.angle, back: q.back };
    if (splay.length) {
      const nibs = [...new Set(out.squint.map((x) => r1(x.depth)))].sort((x, y) => y - x);
      return { ...out, sizes: { splice: len, nib: nibs[0], ...(nibs.length > 1 ? { nib2: nibs[nibs.length - 1] } : {}), ...more }, name: `STOP-SPLAYED SCARF, ${how}`, text: `${fmt(len)} LONG, NIBS ${nibs.map(fmt).join(" & ")}, ${endsText}` };
    }
    const at = [...new Set(flat.map((f) => r1(f.c[D])))].sort((x, y) => x - y);
    if (at.length === 1) {
      const lap = Math.min(at[0] - hb.min[D], hb.max[D] - at[0]);
      return { ...out, sizes: { splice: len, lap, ...more }, name: `HALVED SPLICE, ${how}`, text: `${fmt(len)} LONG, LAP ${fmt(lap)} DEEP, ${endsText}` };
    }
    out.squint = [];
  }
  if (sloped.length) {
    if (ends.length) {
      const nibs = [...new Set(ends.map(r1))].sort((x, y) => y - x);
      return { ...out, sizes: { splice: len, nib: nibs[0], ...(nibs.length > 1 ? { nib2: nibs[nibs.length - 1] } : {}) }, name: "STOP-SPLAYED SCARF", text: `${fmt(len)} LONG, NIBS ${nibs.map(fmt).join(" & ")}` };
    }
    const slope = len / depth;
    return { ...out, sizes: { splice: len, slope }, name: "SCARF", text: `1 IN ${fmt(slope)}, ${fmt(len)} LONG` };
  }
  const levels = [...new Set(flat.map((f) => r1(f.c[D])))].sort((x, y) => x - y);
  if (levels.length >= 2) {
    const table = levels[levels.length - 1] - levels[0];
    return { ...out, sizes: { splice: len, table }, name: "TABLED SCARF", text: `${fmt(len)} LONG, TABLE ${fmt(table)}` };
  }
  const lap = levels.length ? Math.min(levels[0] - hb.min[D], hb.max[D] - levels[0]) : depth / 2;
  // blades: tongues at the ends of the lap, their cheeks faces inside the width
  const cheeks = big.some((f) => Math.abs(f.n[W2]) > 0.99 && f.c[W2] > hb.min[W2] + 0.05 && f.c[W2] < hb.max[W2] - 0.05);
  return { ...out, sizes: { splice: len, lap }, name: cheeks ? (bridled ? "HALVED SPLICE, BRIDLED ENDS" : "BLADED SCARF") : "HALVED SPLICE", text: `${fmt(len)} LONG, LAP ${fmt(lap)} DEEP` };
}

/**
 * Where a scarf's meeting faces turn, from the faces themselves (so a half cut in one piece, its whole profile one cut,
 * gives them as surely as one cut level by level). The faces lying in one plane are taken together (the model cuts a
 * face into pieces; where two pieces meet is no turn). A face square to an axis turns at its own plane, once for each
 * stretch of it along the members (a table's two lands, a blade at each end); every face also turns at its two ends
 * along the other axes (the top of a nib, where its square end meets the splay).
 */
function scarfTurns(c: Contact, L: number): Turn[] {
  const planes = new Map<string, V3[][]>();
  for (const f of c.faces) {
    if (!f.pts?.length) continue;
    const k = `${Math.round(f.n[0] * 1000)},${Math.round(f.n[1] * 1000)},${Math.round(f.n[2] * 1000)},${Math.round(dot(f.n, f.pts[0]) * 100)}`;
    planes.set(k, [...(planes.get(k) ?? []), f.pts]);
  }
  const boxOf = (pts: V3[]) => {
    const b = emptyBox();
    for (const p of pts) grow(b, p);
    return b;
  };
  // the stretches a set of pieces covers along an axis: their spans there, joined where they touch
  const stretches = (pieces: V3[][], j: number) => {
    const spans = pieces.map((p) => ({ lo: Math.min(...p.map((x) => x[j])), hi: Math.max(...p.map((x) => x[j])), pieces: [p] })).sort((x, y) => x.lo - y.lo);
    const out: typeof spans = [];
    for (const s of spans) {
      const last = out[out.length - 1];
      if (last && s.lo <= last.hi + 0.01) ((last.hi = Math.max(last.hi, s.hi)), last.pieces.push(...s.pieces));
      else out.push({ ...s, pieces: [...s.pieces] });
    }
    return out;
  };
  const out: Turn[] = [];
  for (const [k, pieces] of planes) {
    const n = k.split(",").map((x) => Number(x) / 1000);
    for (let j = 0; j < 3; j++) {
      // (square to this axis: it lies at one place along it; a long splay's face is nearly square to the depth and isn't)
      const all = pieces.flat();
      const ends = [Math.min(...all.map((p) => p[j])), Math.max(...all.map((p) => p[j]))];
      if (ends[1] - ends[0] < 0.01 && Math.abs(n[j]) > 0.99) {
        // its own plane: once for each stretch of it along the members
        for (const s of j === L ? [{ pieces }] : stretches(pieces, L)) out.push({ axis: j, at: s.pieces[0][0][j], box: boxOf(s.pieces.flat()) });
        continue;
      }
      // where it stops this way: its two ends (not where a key's pocket breaks it: that's the pocket's side, not a turn)
      for (const e of ends) out.push({ axis: j, at: e, box: boxOf(all.filter((p) => Math.abs(p[j] - e) < 0.01)) });
    }
  }
  return out;
}

function fixingNote(fixings: Fixing[], kind: JointKind, note: string, H: PartInfo, G: PartInfo, hf: number[], gf: number[]): string {
  if (fixings.length) {
    const groups = new Map<string, { f: Fixing; n: number }>();
    for (const f of fixings) {
      const k = `${f.kind}|${r1(f.d)}|${r1(f.len)}|${r1(f.w ?? 0)}|${f.steel ? 1 : 0}|${f.label ?? ""}`;
      const g = groups.get(k);
      if (g) g.n++;
      else groups.set(k, { f, n: 1 });
    }
    return [...groups.values()]
      .map(({ f, n }) => {
        const many = n > 1;
        const what = {
          bolt: many ? "BOLTS" : "BOLT",
          rod: f.threaded ? (many ? "THREADED RODS" : "THREADED ROD") : many ? "RODS" : "ROD",
          screw: many ? "SCREWS" : "SCREW",
          dowel: many ? "DOWELS" : "DOWEL",
          peg: many ? "PEGS" : "PEG",
          nail: many ? "NAILS" : "NAIL",
          pin: many ? "PINS" : "PIN",
          key: many ? "KEYS" : "KEY",
          wedge: many ? "FOLDING WEDGES" : "WEDGE",
          plate: f.steel ? (many ? "STEEL PLATES" : "STEEL PLATE") : many ? "FISHPLATES" : "FISHPLATE",
          // (a loose piece by its own name: "SLIP TENON", "SPLINE")
          tenon: plural(f.label ?? "LOOSE TENON", many),
          spline: plural(f.label ?? "SPLINE", many),
          biscuit: plural(f.label ?? "BISCUIT", many),
        }[f.kind];
        const size = f.kind === "bolt" || (f.kind === "rod" && f.steel) ? `M${fmt(f.d)} x ${fmt(f.len)}` : roundFixing(f) ? `Ø${fmt(f.d)} x ${fmt(f.len)}` : `${fmt(f.d)} x ${fmt(f.w ?? f.d)} x ${fmt(f.len)}`;
        return `${n} / ${size} ${what}`;
      })
      .join(" + ");
  }
  const holes = [...hf.map((i) => H.features[i]), ...gf.map((i) => G.features[i])].filter((f) => f.hole);
  if (holes.length && holesLineUp(H, G, hf, gf)) {
    const d = holes[0].hole!.d;
    const n = hf.map((i) => H.features[i]).filter((f) => f.hole).length;
    return `${n} / Ø${fmt(d)} HOLES, FIXING TBC`;
  }
  // what the model's note says, else to be confirmed
  if ((kind === "groove" || kind === "tongue and groove") && /\bfloat/i.test(note)) return "FLOATING, NO GLUE";
  if (gluedByNote(note, kind)) return "GLUED";
  return "FIXING TBC";
}

/**
 * Whether the model's note says this kind of joint is glued. A fixing is never shown that nobody said: "glued" anywhere
 * in a note used to glue every joint but butts and grooves, so a panel in a rebate came out glued when only the corner
 * laps were. Now a clause naming a kind of joint ("laps glued", "glued scarf") glues that kind only; one saying the
 * joints are glued ("joints glued", "glued throughout") glues the kinds usually glued, never a panel in a rebate, a
 * groove, a notch or a butt.
 */
export function gluedByNote(note: string, kind: JointKind): boolean {
  const NAMES: [RegExp, JointKind][] = [
    [/\b(half[ -]?laps?|laps?|halving)\b/, "halving"],
    [/\b(tenons?|mortises?)\b/, "mortise and tenon"],
    [/\bbridles?\b/, "bridle"],
    [/\bhousings?\b/, "housing"],
    [/\bdovetails?\b/, "dovetail"],
    [/\bbox joints?\b/, "box joint"],
    [/\bmitres?\b/, "mitre"],
    [/\bscarf/, "scarf"],
    [/\bdowel/, "dowelled"],
    [/\b(tongues?|tongue and groove)\b/, "tongue and groove"],
    [/\bslots?\b/, "slot"],
  ];
  const USUAL: JointKind[] = ["mortise and tenon", "bridle", "housing", "halving", "dovetail", "box joint", "mitre", "scarf", "dowelled", "slot", "tongue and groove"];
  const low = note.toLowerCase();
  // (a bare "Glued." is about what the note is about: the kinds it names, as a scarf recipe's "A 1 in 8 scarf. Glued.")
  const inNote = NAMES.filter(([re]) => re.test(low)).map(([, k]) => k);
  for (const clause of low.split(/[.;\n]/)) {
    if (!/\bglue/.test(clause) || /\b(no|not|without|never)\s+glue/.test(clause)) continue;
    const named = NAMES.filter(([re]) => re.test(clause)).map(([, k]) => k);
    if (named.length) {
      if (named.includes(kind)) return true;
      continue;
    }
    if (/\b(joints?|all|throughout|everything|frame)\b/.test(clause)) {
      if (USUAL.includes(kind)) return true;
      continue;
    }
    if (inNote.length ? inNote.includes(kind) : USUAL.includes(kind)) return true;
  }
  return false;
}

/* ---------------- grouping into joint types ---------------- */

// (detail letters skip G as well as I, O and Q: a detail G's views would be G1, G2, the same names as the general
// arrangement's views, and a check or a bot naming G2 couldn't tell them apart)
const LETTERS = "ABCDEFHJKLMNPRSTUVWXYZ".split("");

/** "BOTTOM, SHELF & TOP" */
const andList = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} & ${xs[xs.length - 1]}` : (xs[0] ?? ""));

function groupTypes(insts: JointInst[], parts: PartInfo[], marks: Mark[]): { types: JointType[]; buttsOnly: boolean } {
  // the same joint: the same kind and name, the same sizes (to a tenth), the same fixing, and either the same host or
  // the same guest part (aprons and end aprons into a leg, a panel into its stiles, rails and mullion)
  const sizeKey = (j: JointInst) =>
    Object.entries(j.sizes)
      .map(([k, v]) => `${k}=${r1(v)}`)
      .sort()
      .join(",");
  const plain = (j: JointInst) => j.kind === "butt" || j.kind === "screwed" || j.kind === "bolted" || j.kind === "dowelled";
  const sig = (j: JointInst) => `${j.kind}|${j.name}|${sizeKey(j)}|${j.fixNote}|${plain(j) ? (j.faces ?? "") : ""}|${j.what ?? ""}`;
  const parent = insts.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const hostMark = (j: JointInst) => parts[j.host].mark;
  const guestMarks = (j: JointInst) => j.guests.map((g) => parts[g].mark).sort((x, y) => x - y).join(",");
  for (let i = 0; i < insts.length; i++)
    for (let j = 0; j < i; j++) {
      const A = insts[i],
        B = insts[j];
      // (a panel held in a frame: every member holding it is a place of the one joint)
      if (A.panel !== undefined || B.panel !== undefined) {
        if (A.panel === B.panel) parent[find(i)] = find(j);
        continue;
      }
      if (sig(A) !== sig(B)) continue;
      if (hostMark(A) !== hostMark(B) && guestMarks(A) !== guestMarks(B)) continue;
      if (!sameEnd(A, B, parts)) continue;
      parent[find(i)] = find(j);
    }
  const groups = new Map<number, JointInst[]>();
  insts.forEach((j, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), j]));
  const list = [...groups.values()];
  // a panel's places: those in a rebate first, a rail's (running across) before a stile's, so its detail is a section
  // through a rail and its rebate
  const horiz = (j: JointInst) => Math.abs(drawAxis(parts[j.host], 0)[2]) < 0.5;
  for (const js of list) if (js[0].panel !== undefined) js.sort((x, y) => Number(!x.hostCut) - Number(!y.hostCut) || Number(horiz(y)) - Number(horiz(x)) || x.index - y.index);
  // order: joinery first, by host part number then guest; butts last
  const rank = (js: JointInst[]) => (js[0].kind === "butt" ? 1 : 0);
  list.sort((x, y) => rank(x) - rank(y) || hostMark(x[0]) - hostMark(y[0]) || Number(guestMarks(x[0]).split(",")[0]) - Number(guestMarks(y[0]).split(",")[0]) || x[0].index - y[0].index);
  const label = (n: number) => marks[n - 1]?.label ?? String(n);
  const butts = list.filter((g) => g[0].kind === "butt").length;
  const buttsOnly = butts > 6;
  let li = 0;
  const types: JointType[] = list.map((js, ti) => {
    const j = js[0];
    const hostMarks = [...new Set(js.map(hostMark))].sort((x, y) => x - y);
    const guests = [...new Set(js.flatMap((x) => x.guests.map((g) => parts[g].mark)))].sort((x, y) => x - y);
    const fixMarks = [...new Set(js.flatMap((x) => x.fixings.map((f) => f.mark)))].sort((x, y) => x - y);
    // (each name once: a lattice's thirty lengths of slat are all "SLAT 30 X 10", and a panel's slats are named without
    // the letter each length may have)
    const panel = j.panel !== undefined;
    const hn = andList([...new Set(hostMarks.map(label))]),
      gn = andList([...new Set(guests.map((m) => (panel ? label(m).replace(/ [A-Z]$/, "") : label(m))))]);
    const title = panel ? `${gn} IN ${hn}` : j.kind === "notch" || j.kind === "birdsmouth" ? `${hn} ${j.kind === "notch" ? "NOTCHED" : "BIRDSMOUTHED"} OVER ${gn}` : j.kind === "halving" && hn === gn ? `${hn} TO ${gn}` : `${gn} TO ${hn}`;
    const butt = j.kind === "butt";
    const letter = butt && buttsOnly ? null : LETTERS[li++ % LETTERS.length];
    for (const x of js) x.type = ti;
    // (a panel's fixing: what the places say when they agree, else to be confirmed)
    const fixNote = panel ? (js.every((x) => x.fixNote === j.fixNote) ? j.fixNote : "FIXING TBC") : j.fixNote;
    const name = panel ? (js.some((x) => x.hostCut) ? "PANEL HELD IN REBATES" : "PANEL HELD BETWEEN MEMBERS") : j.name;
    return { index: ti, kind: j.kind, name, insts: js, hostMarks, guestMarks: guests, fixMarks, title, sizesText: j.sizesText, fixNote, butt, letter, ...(panel ? { panel: true } : {}) };
  });
  return { types, buttsOnly };
}

/**
 * Two joints near their host's end (their detail shows the end) go together only if they're the same distance from it.
 * Near: within one and a half times the cut's own length that way, or 25 mm.
 */
function sameEnd(A: JointInst, B: JointInst, parts: PartInfo[]) {
  const endOf = (j: JointInst) => {
    if (!j.hostCut) return null;
    const li0 = axisOf(drawAxis(parts[j.host], 0));
    if (li0 >= 0 && j.hostRuns[li0]) return null;
    const h = parts[j.host];
    const box = toModelBox(h, { min: [0, 0, 0], max: [h.L, h.T, h.W] });
    const li = axisOf(drawAxis(h, 0));
    if (li < 0) return null;
    const lo = j.hostCut.min[li] - box.min[li],
      hi = box.max[li] - j.hostCut.max[li];
    const near = Math.max(25, 1.5 * (j.hostCut.max[li] - j.hostCut.min[li]));
    const dist = Math.min(lo, hi);
    return dist <= near ? r1(dist) : null;
  };
  return endOf(A) === endOf(B);
}

/**
 * Whose each joint type is (Stage 19.7), from the model's design record: a joint listed there by the parts it joins
 * (their names or kinds, "apron" and "leg") takes its owner and, where the model has no fixing for it, his words for
 * how it's held ("TOP SCREWED THROUGH BUTTONS"); one not listed is his if he set the whole design, else a suggestion.
 * No record (an older model): nothing is said either way.
 */
/**
 * The record in a model's design that is a joint type's own: one naming parts on both sides of it, else (not for a panel
 * held all round) the first whose parts are all in it; undefined when none is. Shared by the drawing and the tool that
 * records a joint, so what's recorded is what's drawn.
 */
export function recordFor(t: JointType, design: ModelDesign | undefined, m: ModelPayload, parts: PartInfo[]) {
  if (!design?.joints?.length) return undefined;
  const words = (s: string) =>
    s
      .toUpperCase()
      .replace(/[^A-Z0-9 ]/g, " ")
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w.replace(/(?<=[A-Z]{3})(ES|S)$/, ""));
  const has = (want: string, name: string) => words(want).every((w) => words(name).includes(w));
  // (a record may name its parts by their ids, "P1" and "F-rb", as a bot writes them, or by their names or kinds)
  const named = (idx: number[]) => [...new Set(idx.flatMap((i) => [m.parts[i].name, parts[i].label, m.parts[i].id]))];
  const names = named(t.insts.flatMap((j) => j.parts));
  // a record names the parts on both sides of the joint (the rail and the stile it goes into), so a joint type that
  // groups many hosts (a panel's groove in stiles and rails) takes the record for that joint, not one whose parts
  // only happen to be among its hosts (found at the merge, when the source of a suggestion went under it); else the
  // first record whose parts are all in it, as before
  const hosts = named(t.insts.map((j) => j.host)),
    guests = named(t.insts.flatMap((j) => j.guests));
  const inIt = (d: { parts: string[] }) => d.parts.length > 0 && d.parts.every((w) => names.some((n) => has(w, n)));
  const across = (d: { parts: string[] }) => d.parts.length < 2 || (d.parts.some((w) => hosts.some((n) => has(w, n))) && d.parts.some((w) => guests.some((n) => has(w, n))));
  // (a panel held all round has many hosts: only a record naming the panel itself is its record, never one that only
  // happens to name two of its hosts, as a corner joint's does)
  return design.joints.find((d) => inIt(d) && across(d)) ?? (t.panel ? undefined : design.joints.find(inIt));
}

export function applyDesign(js: JointSet, design: ModelDesign | undefined, m: ModelPayload, parts: PartInfo[]) {
  if (!design) return;
  for (const t of js.types) {
    const rec = recordFor(t, design, m, parts);
    t.by = rec?.by ?? (design.by === "owner" ? "owner" : "assistant");
    // the rules its proportions follow, where the record says (a recipe's own, or the assistant's), and its sizes agree
    const rules = (rec?.rules ?? []).filter((id) => JOINT_RULE_IDS.includes(id) && followsRule(id, t, parts) !== false);
    if (rules.length) t.rules = [...new Set(rules)];
    if (rec?.fixing && t.insts.every((j) => !j.fixings.length)) {
      const said = rec.fixing.toUpperCase().slice(0, 40);
      t.fixNote = said;
      for (const j of t.insts) j.fixNote = said;
    }
    // what it's called, as the record names it (the owner's or the bot's word over the code's guess), everywhere it's said
    // (but never a size the model hasn't got: a record's "20 SLIP TENON 50 X 70" over a slip tenon 20 x 84.9 x 84.9 gave
    // the title a size no part has; then the model's own words say what it is, with its loose piece's size)
    if (rec?.name) {
      const own = ownWords(t);
      const nm = sizesHeld(rec.name, t, parts) ? rec.name.trim().toUpperCase().slice(0, 40) : t.name;
      t.name = nm;
      for (const j of t.insts) j.name = nm;
      // (and its few words on what it is, unless they only say the name again)
      const said = rec.kind?.trim().toUpperCase().slice(0, 60);
      const words = said && sizesHeld(said, t, parts) ? said : own;
      if (words && words !== nm) t.words = words;
    }
  }
}

/** A joint's own words, from the model: its name, and the size of the loose piece across it ("MITRE, 20 x 84.9 x 84.9
 *  SLIP TENON"). */
function ownWords(t: JointType): string {
  const ins = t.insts[0].fixings.find((f) => looseInsert(f));
  return ins ? `${t.name.replace(/, [^,]*$/, "")}, ${fmt(ins.d)} x ${fmt(ins.w ?? ins.d)} x ${fmt(ins.len)} ${ins.label ?? "LOOSE TENON"}` : t.name;
}

/** Every figure in words a record gives is one the joint has (a size of its own, of a part in it, of its loose piece or
 *  fixing, its angle), to the tenth it's written to. */
function sizesHeld(words: string, t: JointType, parts: PartInfo[]): boolean {
  const said = [...words.matchAll(/\d+(?:\.\d+)?/g)].map((x) => Number(x[0]));
  if (!said.length) return true;
  const has = new Set<number>();
  for (const j of t.insts) {
    for (const v of Object.values(j.sizes)) has.add(r1(v));
    for (const i of j.parts) for (const v of [parts[i].T, parts[i].W, parts[i].L]) has.add(r1(v));
    for (const f of j.fixings) for (const v of [f.d, f.len, f.w ?? f.d]) has.add(r1(v));
    for (const a of j.mitre?.angles ?? []) has.add(r1(a));
  }
  return said.every((v) => [...has].some((h) => Math.abs(h - v) <= 0.05 + (Number.isInteger(v) ? 0.5 : 0)));
}

/**
 * Whether a joint type's sizes bear out a proportion rule its record says it follows (connected at the merge of Stages
 * 19 and 20): true or false where the joint's measured sizes can show it, null for a rule they can't (a panel floating,
 * a top on buttons). So the schedule never names a source for a size that doesn't follow it. Within a millimetre (the
 * recipes round to it); a halving's lap within half of one.
 */
export function followsRule(id: string, t: JointType, parts: PartInfo[]): boolean | null {
  const j = t.insts[0];
  const g = parts[j.guests[0]],
    h = parts[j.host];
  const tenon = [j.sizes.inU, j.sizes.inV].filter((x): x is number => x !== undefined).sort((a, b) => a - b)[0];
  switch (id) {
    case "tenon_third":
      return t.kind === "mortise and tenon" && tenon !== undefined && Math.abs(3 * tenon - g.T) <= 3;
    case "bridle_thirds":
      return t.kind === "bridle" && tenon !== undefined && [g.T, h.T].some((T) => Math.abs(3 * tenon - T) <= 3);
    case "halving_half":
      return t.kind === "halving" && j.sizes.len !== undefined && [g.T, h.T].some((T) => Math.abs(2 * j.sizes.len! - T) <= 1);
    case "framing_scarf":
      return t.kind === "scarf" && j.sizes.splice !== undefined && [g.W, g.T].some((d) => j.sizes.splice! >= 4 * d - 1 && j.sizes.splice! <= 5 * d + 1);
    case "glued_scarf":
      return t.kind === "scarf" && j.sizes.slope !== undefined && j.sizes.slope >= 12 - 0.05;
  }
  return null;
}

/**
 * What a joint's detail must give (check A23), each size with what it is, and the words it must write (an angle): ONE
 * list, read by the detail that draws them (details.ts) and the check that looks for them (checks.ts), so the two can't
 * disagree (December 2026: the check asked a mitre's detail for a depth along the model's axes that its section had no
 * line to measure from, and every issue was refused). A plain butt gives nothing of its own. A scarf: its splice, nibs,
 * table, lap and its ends' set-back. A mitre: its angle written, and with a loose piece across it each chain it's set
 * out by (along the mitre from the outside corner, across it: the housing in each member, and through the depth).
 * Anything else: the depth of the host's cut and the length of what goes in.
 */
export function jointMust(inst: JointInst, butt = inst.kind === "butt"): { sizes: { what: string; value: number }[]; words: { what: string; re: RegExp; value: string }[] } {
  const s = inst.sizes;
  if (butt) return { sizes: [], words: [] };
  if (inst.kind === "scarf")
    return {
      sizes: [
        ["the splice's length", s.splice],
        ["the nibs", s.nib],
        ["the table", s.table],
        ["the lap", s.lap],
        // (ends that are not square, under-squinted or bevelled: how far each is set back along the members)
        ["the ends' set-back", s.back],
      ].flatMap(([what, v]) => (typeof v === "number" && v > 0.5 ? [{ what: what as string, value: v }] : [])),
      words: [],
    };
  if (inst.kind === "mitre" && inst.mitre) {
    const mt = inst.mitre;
    const named = ["along the mitre", "across the mitre (the housing each side)"];
    const sizes = [...mt.chains.map((c, i) => ({ c, what: named[i] })), ...(mt.depth ? [{ c: mt.depth, what: "through the depth" }] : [])].flatMap(({ c, what }) => chainSizes(c).flatMap((v, k) => (v > 0.5 ? [{ what: `${what}, ${c.st[k].what.toLowerCase()} to ${c.st[k + 1].what.toLowerCase()}`, value: v }] : [])));
    const ang = mt.angles.map((a) => fmt(a));
    return { sizes, words: [{ what: "the mitre's angle", re: /(\d+(?:\.\d+)?)° (?:MITRE|ON )/g, value: ang[0] === ang[1] ? ang[0] : ang.join(" and ") }] };
  }
  if (inst.seat) {
    const named = ["the seat, from the plumb cut", "the plumb cut's depth, from the seat"];
    return { sizes: inst.seat.chains.flatMap((c, i) => chainSizes(c).flatMap((v) => (v > 0.5 ? [{ what: named[i], value: v }] : []))), words: [{ what: "the pitch", re: /(\d+(?:\.\d+)?)° PITCH/g, value: fmt(inst.seat.pitch) }] };
  }
  return {
    sizes: [
      ["the depth of the cut", s.depth],
      ["what goes in", s.len],
      // (a dowelled joint: each member's holes, along the dowels)
      ["the dowel holes' depth in the part they go into", s.holeH],
      ["the dowel holes' depth in the part that goes on", s.holeG],
    ].flatMap(([what, v]) => (typeof v === "number" && v > 0.5 ? [{ what: what as string, value: v }] : [])),
    words: [],
  };
}

/** The joint types' count of places, for the schedule. */
export const placesOf = (t: JointType) => t.insts.length;
export { andList as jointAndList, fmt as jointFmt, centre as boxCentre3, sizeOf as boxSize3, boxInter as boxInter3, boxUnion as boxUnion3, grown as boxGrown3, inBox as inBox3 };

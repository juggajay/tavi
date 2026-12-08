// Stick-framed roofs (the roof maker): a gable or a skillion over walls, every member its own part at its real size
// with its real cuts, as one model, so a bot never places a rafter by hand and the numbers the cuts are made to come from
// here, never from the bot. Built on roof planes (roof-planes.ts): a skillion is one plane over two plates, a gable two
// planes meeting at a ridge; roof-hips.ts adds hip and valley members on the same planes and profiles. Every member size, the pitch, the
// spacings and the overhangs come from his words, his drawings or a saved framing style; one that none gives is asked
// for, never made up. Pure; millimetres.
//
// The roof's own frame: x along the eaves from the start (0) to the end (length), y across from the front (0) to the
// back (width), both to the outside faces of the wall frames; z up from the floor. On an arrangement of walls that frame
// is placed on the plan (site: its origin and the eaves' direction), so the roof's parts sit on the walls where they are.
// A gable's planes: P1 bears on the front wall and rises to the back, P2 on the back wall and rises to the front; they
// meet at the ridge. A skillion's one plane P1 bears on the low (front) wall and the high (back) wall. A birdsmouth's
// heel sits on the outside top corner of the plate (on a skillion's high wall, its inside top corner), so the set-out
// line runs through every heel. Ids say what a member is and stay the same when the roof is made again: "P1-r1200" is
// plane P1's common rafter 1200 from the set-out end, "P1-start" and "P1-end" its end rafters, "ridge", "CJ-r1200" the
// ceiling joist beside the rafter pair at 1200, "CT-r1200" its collar tie, "GS-start-1950" the gable stud 1950 from the
// front on the start end, "P1-OR-start-2" the second outrigger up the slope, "P1-fly-start", "P1-B3" the third batten,
// "P1-fascia"; on a hip roof "CT-P1-r3000" the collar tie beside that common's pair and "P1-UP1" plane P1's first row
// of underpurlin (roof-hip-ties.ts). The owner's own changes find their rafter by that id each time.
import { z } from "zod";
import type { Dim3, ModelMaterial, ModelPart, ModelPayload, RecipeValue, Solid, Vec3 } from "../shared/protocol.js";
import { MAX_ROOF_PARTS, ROOF_RECIPE } from "../store/model.js";
import { commonRafter } from "../shared/calc/roof.js";
import { buildPart } from "../shared/model3d/build.js";
import { intersect, volumeOf } from "../shared/model3d/csg.js";
import { type Cut, type P2, type Plane, type Profile, RAD, heightAbovePlate, hull, overlapDepth, rafterProfile, ridgeOf, upAngle } from "./roof-planes.js";
import { ROOF_STYLE, ROOF_STYLE_SHAPE, type RoofStyle, SIZED, num } from "./roof-input.js";
import { type RoofSkeleton } from "./roof-skeleton.js";
import { resolveHipRoof, buildHipRoof } from "./roof-hips.js";

export const MIN_GAP = 20; // a rafter on the set-out closer than this to an end rafter is left out
export const MIN_STUD = 100; // a gable stud shorter than this is left out
export const MIN_CREEPER = 300; // a hip roof's creeper whose finished length is under this is left out
export const MIN_BATTEN = 300; // a hip roof's batten piece shorter than this (on the rafters, long point to long point) is left out
export const MIN_UNDERPURLIN = 600; // a hip roof's underpurlin piece shorter than this (long point to long point) is left out
const MATERIALS = ["pine", "hardwood", "oak", "walnut", "ply", "mdf", "steel", "concrete", "plain"] as const;
const EPS = 1e-6;

/* ---------------- what a roof takes ---------------- */

const TAG = z.string({ error: "must be a short name such as R1" }).trim().min(1, "must be a short name such as R1").max(12, "is 12 characters at most").regex(/^[\w.-]+$/, "uses letters, numbers, dots and dashes only");
const n = z.number({ error: "must be a number" }).refine(Number.isFinite, "must be a number");
const PT = z.tuple([n, n]);
const SIDE = z.object({ wall: z.string().max(40), z: n, width: n, plates: z.object({ count: n, thickness: n }).optional() });
/** The walls it bears on, read from an arrangement by the tools (roof-tools.ts) and kept, so it's made again exactly. */
const SITE = z.object({
  arrangement: z.string().max(200),
  item: z.string().max(200),
  origin: PT,
  dir: PT,
  length: n,
  width: n,
  front: SIDE,
  back: SIDE,
  ends: z.array(z.object({ at: z.enum(["start", "end"]), wall: z.string().max(40), z: n, x0: n, x1: n, y0: n, y1: n })).max(2),
});
const OVERRIDE = z.object({
  do: z.enum(["move", "double", "remove", "add"], { error: 'do is "move", "double", "remove" or "add"' }),
  member: z.string().max(40).optional(),
  by: num(-30000, 30000).optional(),
  side: z.enum(["start", "end"], { error: 'side is "start" or "end"' }).optional(),
  at: num(0, 30000).optional(),
  plane: z.string().max(4).optional(),
});
const STYLE_REF = z.object({ name: z.string().max(40), from: z.string().max(80).optional(), roof: ROOF_STYLE.optional() });
/** A hip end finished in a Dutch gable, on its wall's edge: one of the gable's width, its setback from the end wall's
 *  outside, or its barge length (foot to ridge along the rafter); the waling plate's size if not the rafters'. */
const DUTCH = z.object({ width: num(1, 30000).optional(), setback: num(0, 15000).optional(), barge: num(1, 20000).optional(), trimmer: SIZED.optional() }, { error: "must be { width }, { setback } or { barge } in mm, and trimmer: { size } if it isn't the rafters' size" }).strict();
/** A hip roof's edge said by its wall's piece name (a roof made on an arrangement's walls): eave or gable, or its own
 *  overhang or Dutch gable. Its place and plate height are the wall's own. */
export const WALL_EDGE = z.union([z.enum(["eave", "gable"]), z.object({ kind: z.enum(["eave", "gable"]).optional(), overhang: num(0, 1500).optional(), dutch_gable: DUTCH.optional() }).strict()], { error: 'must be "eave", "gable" or { kind, overhang, dutch_gable }' });
/**
 * A hip roof on an arrangement's walls (roof-walls.ts): its outline in its own frame (origin and dir put that frame on the
 * plan), the outside of the walls; each edge's walls (one, or more in one line at one height), their top and thickness;
 * the walls inside the outline, and any not named in around; and what he said by wall name (walls: around, edges).
 */
const HIP_SITE = z.object({
  arrangement: z.string().max(200),
  item: z.string().max(200),
  origin: PT,
  dir: PT,
  points: z.array(PT).min(4).max(24),
  sides: z.array(z.object({ walls: z.array(z.string().max(40)).min(1).max(24), z: n, width: n }).strict()).min(4).max(24),
  inside: z.array(z.string().max(40)).max(24),
  others: z.array(z.string().max(40)).max(24).optional(),
  walls: z.object({ around: z.array(z.string().max(40)).max(24).optional(), edges: z.record(z.string().max(40), WALL_EDGE).optional() }).strict().optional(),
}).strict();
export const ROOF = z.object({
  tag: TAG,
  title: z.string().max(120).optional(),
  kind: z.string({ error: 'must be "gable", "skillion", "hip" or "hip-and-valley"' }).trim().min(1).max(40),
  pitch: num(1, 75, "°").optional(),
  outline: z.object({ length: num(500, 30000).optional(), width: num(500, 20000).optional(), points: z.array(PT).min(4).max(24).optional(), edges: z.array(z.union([z.enum(["eave", "gable"]), z.object({ kind: z.enum(["eave", "gable"]), pitch: n.optional(), plate_height: n.optional(), wall: z.string().max(40).optional(), overhang: num(0, 1500).optional(), dutch_gable: DUTCH.optional() }).strict()])).max(24).optional(), at: z.tuple([num(-50000, 50000), num(-50000, 50000)]).optional() }, { error: "give length and width, or points and an eave or gable value for each edge" }).strict().optional(),
  dormers: z.unknown().optional(),
  pitches: z.array(n).optional(),
  plate_heights: z.array(n).optional(),
  ridge_junctions: z.array(z.object({ through: z.string().max(60), incoming: z.string().max(60) }).strict()).max(24).optional(),
  compound_cap_extension_mm: z.number().min(0).max(30000).optional(),
  plate_height: num(300, 12000).optional(),
  low_plate_height: num(300, 12000).optional(),
  high_plate_height: num(300, 12000).optional(),
  plate_width: num(35, 400).optional(),
  site: z.union([SITE, HIP_SITE]).optional(),
  ...ROOF_STYLE_SHAPE,
  high_overhang: num(0, 1500).optional(),
  low_beam: SIZED.optional(),
  high_beam: SIZED.optional(),
  material: z.enum(MATERIALS, { error: `material is one of ${MATERIALS.join(", ")}` }).optional(),
  style: STYLE_REF.optional(),
  overrides: z.array(OVERRIDE).max(60, "takes 60 changes at most").optional(),
  from: z.string().max(80).optional(),
});
export type RoofInput = z.infer<typeof ROOF>;
export type RoofOverride = z.infer<typeof OVERRIDE>;
export type RoofSite = z.infer<typeof SITE>;
export type HipSite = z.infer<typeof HIP_SITE>;
export type WallEdge = z.infer<typeof WALL_EDGE>;
/** A hip roof's walls, when it was made on them (its site has an outline). */
export const hipSite = (w: RoofInput): HipSite | undefined => (w.site && "points" in w.site ? w.site : undefined);
const KEYS = Object.keys(ROOF.shape);

/** A roof that can't be made, in one sentence naming the roof. */
export class RoofError extends Error {}
const refuse = (why: string): never => {
  throw new RoofError(why);
};
const r1 = (v: number) => Math.round(v * 10) / 10;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r0 = (v: number) => String(Math.round(v));
const words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));
const sec = (s: [number, number]) => `${r1(s[0])} x ${r1(s[1])}`;
export const HIPS = "use a hip or hip-and-valley roof with an outline polygon";

/** Read a roof the bot gave: a plain sentence for the first thing wrong. */
export function parseRoof(raw: unknown): RoofInput {
  const o = (raw ?? {}) as Record<string, unknown>;
  const who = typeof o.tag === "string" && o.tag.trim() ? o.tag.trim() : "The roof";
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) refuse(`${who}: give it as a group of named values.`);
  if (o.dormers !== undefined && o.dormers !== false) refuse(`${who}: dormers aren't built yet.`);
  const extra = Object.keys(o).filter((k) => !KEYS.includes(k));
  if (extra.length) refuse(`${who}: "${extra[0]}" isn't something a roof takes. It takes ${words(KEYS.filter((k) => k !== "site" && k !== "style"))}.`);
  const r = ROOF.safeParse(raw);
  if (r.success) return r.data;
  const i = r.error.issues[0];
  return refuse(`${who}${i.path.length ? ` (${i.path.map(String).join(" ")})` : ""}: ${i.message}.`);
}

/** The roof kinds which the maker builds. */
export function roofKind(tag: string, kind: unknown): "gable" | "skillion" | "hip" | "hip-and-valley" {
  const k = String(kind ?? "").trim().toLowerCase();
  if (k === "hip" || k === "hip-and-valley") return k;
  if (k !== "gable" && k !== "skillion") refuse(`${tag}: a roof is a gable, skillion, hip or hip-and-valley here.`);
  return k as "gable" | "skillion";
}

/* ---------------- resolving: the roof's own values, then its style ---------------- */

type Side = { z: number; w: number; wall?: string; plates?: { count: number; thickness: number } };
export type EndWall = { at: "start" | "end"; wall: string; z: number; x0: number; x1: number; y0: number; y1: number };
export type Resolved = {
  input: RoofInput;
  kind: "gable" | "skillion" | "hip" | "hip-and-valley";
  skeleton?: RoofSkeleton;
  hip?: { D: number; t: number };
  valley?: { D: number; t: number };
  L: number;
  B: number;
  origin: P2;
  dir: P2;
  on: string | null;
  front: Side;
  back: Side;
  ends: EndWall[];
  pitch: number;
  pitchFrom: string;
  rafters: { D: number; t: number; S: number; setOut: "start" | "end"; rule?: "ridge_ends" | "corner" };
  ridge?: { D: number; t: number };
  eave: number;
  /** A hip roof: each outline edge's own overhang, in the outline's order (a gable edge has none). */
  eaves?: number[];
  /** A hip roof whose eaves bear at different heights: each outline edge's plate height, in the outline's order. */
  plates?: number[];
  /** A hip roof's Dutch gables: each on its hip end's edge, its setback d from that wall's outside, the end's span S
   *  (between its side walls' outsides), the gable's width, how he gave it, and the waling plate's size if he gave one. */
  dutch?: { edge: number; d: number; S: number; width: number; given: "width" | "setback" | "barge"; trimmer?: [number, number] }[];
  high: number;
  tail: "plumb" | "square";
  seat: number;
  verge: { o: number; fly?: { D: number; t: number }; out?: { D: number; t: number; S: number } };
  joists?: { D: number; t: number; S?: number };
  ties?: { D: number; t: number; h: number; every: number };
  studs?: { D: number; t: number; S: number };
  battens?: { w: number; t: number; S: number; first: number };
  fascia?: { D: number; t: number };
  /** A hip roof's underpurlins: their section, where (mid, or a level distance in from the wall), and how many rows. */
  purlins?: { D: number; t: number; at: "mid" | number; rows: number };
  beams:{ low?: { D: number; t: number }; high?: { D: number; t: number } };
  material: ModelMaterial;
  /** Where each value came from: "given", "style <name>", "walls <arrangement>" or "assumed". */
  from: Record<string, string>;
  assumed: string[];
};

/** Everything the roof needs, from its own input first and then its style; what neither gives is listed, not guessed. */
export function resolveRoof(w: RoofInput): { r: Resolved; missing: string[] } {
  const tag = w.tag;
  const kind = roofKind(tag, w.kind);
  if (kind === "hip" || kind === "hip-and-valley") {
    try {
      return resolveHipRoof(w, kind);
    } catch (e) {
      throw wallWords(e, w);
    }
  }
  if (hipSite(w)) refuse(`${tag}: its walls were read for a hip roof's outline; read them again for a ${kind} with change_roof_frame walls, naming ${kind === "gable" ? "the two walls its eaves bear on" : "its low and high walls"}.`);
  if (w.outline?.points || w.outline?.edges) refuse(`${tag}: give a hip or hip-and-valley kind for an outline polygon.`);
  if (w.pitches?.some(p => p !== w.pitch)) refuse(`${tag}: a ${kind} takes one pitch; for unequal pitches give it as kind hip with outline points and edges such as [{ "kind": "eave", "pitch": 25 }, "gable", { "kind": "eave", "pitch": 35 }, "gable"] (each eave its own pitch, every eave at one height; no verge framing or gable studs there yet).`);
  if (w.plate_heights?.some(h => h !== w.plate_height)) refuse(`${tag}: different plate heights aren't built for this roof.`);
  const st = w.style?.roof, styleWord = w.style ? `style ${w.style.name}` : "";
  const missing: string[] = [],
    from: Record<string, string> = {},
    assumed: string[] = [];
  const pick = <T>(key: string, own: T | undefined, styled: T | undefined, need: string | null): T | undefined => {
    if (own !== undefined) return ((from[key] = "given"), own);
    if (styled !== undefined) return ((from[key] = styleWord), styled);
    if (need) missing.push(need);
    return undefined;
  };
  /** An optional group: his own (false: none), else the style's (false: none). */
  const group = <T>(key: string, own: T | false | undefined, styled: T | false | undefined): T | undefined => {
    if (own === false) return undefined;
    if (own !== undefined) return ((from[key] = "given"), own);
    if (styled !== undefined && styled !== false) return ((from[key] = styleWord), styled);
    return undefined;
  };
  // the outline and the plates it bears on: from the walls, or as numbers
  let L = 0,
    B = 0,
    origin: P2 = [0, 0],
    dir: P2 = [1, 0];
  let front: Side = { z: 0, w: 0 },
    back: Side = { z: 0, w: 0 };
  let ends: EndWall[] = [];
  let on: string | null = null;
  if (w.site) {
    const s = w.site as RoofSite;
    ({ length: L, width: B, origin, dir } = s);
    front = { z: s.front.z, w: s.front.width, wall: s.front.wall, plates: s.front.plates };
    back = { z: s.back.z, w: s.back.width, wall: s.back.wall, plates: s.back.plates };
    ends = s.ends.map((e) => ({ ...e }));
    on = s.arrangement;
    for (const k of ["outline", "plate_height", "low_plate_height", "high_plate_height", "plate_width"] as const) if (w[k] !== undefined) refuse(`${tag}: it sits on the walls of ${s.arrangement}, so its ${k.replace(/_/g, " ")} comes from them; leave it out.`);
    if (w.low_beam || w.high_beam) refuse(`${tag}: it sits on the walls' top plates; a beam on top of them isn't built. Leave the beams out.`);
    from.outline = from.plates = `walls ${s.arrangement}`;
  } else {
    if (!w.outline) missing.push("the roof's outline: its length along the eaves and its width across, to the outside of the wall frames");
    else {
      if (w.outline.length === undefined || w.outline.width === undefined) refuse(`${tag}: give the outline's length and width.`);
      L = w.outline.length!; B = w.outline.width!;
      origin = w.outline.at ?? [0, 0];
      from.outline = "given";
    }
    const pw = w.plate_width;
    const lowW = w.low_beam ? w.low_beam.size[1] : pw,
      highW = w.high_beam ? w.high_beam.size[1] : pw;
    if (kind === "gable") {
      if (w.low_plate_height !== undefined || w.high_plate_height !== undefined) refuse(`${tag}: a gable's eaves bear at one height: give plate_height, not low and high plate heights.`);
      if (w.plate_height === undefined) missing.push("the wall plates' height (floor to the top of the top plate)");
      if (pw === undefined) missing.push("the wall plates' width (the wall frames' thickness)");
      front = { z: w.plate_height ?? 0, w: pw ?? 90 };
      back = { z: w.plate_height ?? 0, w: pw ?? 90 };
      // the gable end walls under the roof's ends: the plates' width thick, between the eave walls, at the same height
      if (w.outline && pw !== undefined && w.plate_height !== undefined) {
        ends = [{ at: "start", wall: "start wall", z: w.plate_height, x0: 0, x1: pw, y0: pw, y1: B - pw }, { at: "end", wall: "end wall", z: w.plate_height, x0: L - pw, x1: L, y0: pw, y1: B - pw }];
      }
    } else {
      if (w.plate_height !== undefined) refuse(`${tag}: a skillion bears on a low plate and a high one: give low_plate_height (and high_plate_height or the pitch), not plate_height.`);
      if (w.low_plate_height === undefined) missing.push("the low side's plate height (floor to the top of the plate or beam)");
      if (lowW === undefined || highW === undefined) missing.push("the plates' width (the wall frames' thickness, or a beam's)");
      front = { z: w.low_plate_height ?? 0, w: lowW ?? 90 };
      back = { z: w.high_plate_height ?? NaN, w: highW ?? 90 };
    }
    from.plates = "given";
  }
  if (L > 0 && B > 0 && front.w + back.w > B - 100) refuse(`${tag}: its plates take ${r1(front.w + back.w)} of its ${r1(B)} width.`);
  // the pitch: given; a skillion's, or from its two plates' heights
  let pitch = w.pitch;
  let pitchFrom = "given";
  if (kind === "gable") {
    if (pitch === undefined) missing.push("the pitch");
    if (Math.abs(front.z - back.z) > 1) refuse(`${tag}: ${front.wall ?? "the front plate"} is at ${r1(front.z)} but ${back.wall ?? "the back plate"} is at ${r1(back.z)}; a gable's two eaves bear at one height.`);
  } else {
    const heel = B - back.w; // the high plate's inside face, from the low wall's outside face
    if (pitch === undefined) {
      if (Number.isNaN(back.z)) missing.push("the pitch, or the high side's plate height");
      else if (back.z <= front.z + 1) refuse(`${tag}: ${back.wall ?? "the high plate"}'s top (${r1(back.z)}) is no higher than ${front.wall ?? "the low plate"}'s (${r1(front.z)}), so a skillion between them would be flat or fall the wrong way; its high side has to be higher.`);
      else ((pitch = Math.atan((back.z - front.z) / heel) / RAD), (pitchFrom = "the two plates' heights"));
    } else if (Number.isNaN(back.z)) {
      back.z = front.z + heel * Math.tan(pitch * RAD);
      pitchFrom = "given";
      assumed.push(`the high side's plate top is at ${r1(back.z)} above the floor, which a ${r1(pitch)}° pitch from the low plate at ${r1(front.z)} needs`);
    }
  }
  // a value inside a group: his own, else the style's
  const field = <G extends Record<string, unknown>, K extends keyof G>(key: string, own: G | undefined, styled: G | undefined, k: K, need: string | null): G[K] | undefined =>
    pick(key, own?.[k] as G[K] | undefined, styled?.[k] as G[K] | undefined, need);
  const D = field("rafter_size", w.rafters, st?.rafters, "size", "the rafters' size");
  const S = field("spacing", w.rafters, st?.rafters, "spacing", "the rafter spacing");
  let setOut = field("set_out_from", w.rafters, st?.rafters, "set_out_from", null);
  if (!setOut) ((setOut = "start"), (from.set_out_from = "assumed"), assumed.push("the rafters are set out from the start"));
  const ridgeIn = kind === "gable" ? field("ridge", w.ridge, st?.ridge, "size", "the ridge's size") : undefined;
  if (kind === "skillion" && w.ridge) refuse(`${tag}: a skillion has no ridge; leave the ridge out.`);
  const eave = pick("eave_overhang", w.eave_overhang, st?.eave_overhang, kind === "gable" ? "the eave overhang (level, from the wall frame to the end of the rafter; 0 for none)" : "the low side's eave overhang (level, from the wall frame to the end of the rafter; 0 for none)") ?? 0;
  const high = kind === "skillion" ? (pick("high_overhang", w.high_overhang, undefined, "the high side's overhang (level, from the wall frame to the end of the rafter; 0 for none)") ?? 0) : 0;
  if (kind === "gable" && w.high_overhang !== undefined) refuse(`${tag}: a gable has two eaves alike; give eave_overhang, not high_overhang.`);
  const tailIn = pick("tail_cut", w.tail_cut, st?.tail_cut, eave > 0 || high > 0 ? "how the rafter tails are cut (plumb or square)" : null);
  const tail = tailIn ?? "plumb";
  if (tail === "square" && (eave === 0 || (kind === "skillion" && high === 0)) && tailIn) refuse(`${tag}: a square-cut tail needs an overhang to be cut on; with none the tail is cut plumb at the wall. Give the overhang, or tail_cut plumb.`);
  const vo = field("verge", w.verge, st?.verge, "overhang", kind === "gable" ? "the overhang at the gable ends (level, from the end wall frame to the outside of the barge; 0 for none)" : "the overhang at the skillion's sides (level, from the side wall frame to the outside of the barge; 0 for none)");
  const fly = field("fly_rafter", w.verge, st?.verge, "fly_rafter", null);
  const outIn = field("outriggers", w.verge, st?.verge, "outriggers", null);
  if ((vo ?? 0) > 0 && !fly && !outIn) missing.push("what carries the overhang at the ends: a fly rafter (its size), outriggers (their size and spacing), or both");
  if (fly && !fly.size) missing.push("the fly rafters' size");
  if (outIn && !outIn.size) missing.push("the outriggers' size");
  if (outIn && outIn.spacing === undefined) missing.push("the outriggers' spacing up the slope");
  if ((fly || outIn) && (vo ?? 0) === 0) refuse(`${tag}: a fly rafter or outriggers carry an overhang at the ends, but the overhang there is 0. Give the overhang, or leave them out.`);
  // the birdsmouth's seat: given, or the plate's full width (said)
  const seatGiven = pick("seat", w.seat, st?.seat, null);
  const plateW = kind === "gable" ? Math.min(front.w, back.w) : front.w;
  const seat = seatGiven ?? front.w;
  if (seatGiven === undefined) ((from.seat = "assumed"), assumed.push(`each birdsmouth's seat is the full width of the plate it sits on (${r1(front.w)})`));
  if (seat > plateW + EPS) refuse(`${tag}: a ${r1(seat)} birdsmouth seat is wider than the ${r1(plateW)} plate it sits on.`);
  if (tail === "square" && D && pitch !== undefined) {
    const least = D[0] * Math.sin(pitch * RAD) + 10;
    if (eave < least || (kind === "skillion" && high < least)) refuse(`${tag}: a square-cut tail on a ${r1(D[0])} rafter at ${r1(pitch)}° needs an overhang of ${r1(least)} at least to be cut on; give more overhang, or tail_cut plumb.`);
  }
  // optional members: only as stated
  const cj = group("ceiling_joists", w.ceiling_joists, st?.ceiling_joists);
  const ct = group("collar_ties", w.collar_ties, st?.collar_ties);
  const gs = group("gable_studs", w.gable_studs, st?.gable_studs);
  const bt = group("battens", w.battens, st?.battens);
  const fa = group("fascia", w.fascia, st?.fascia);
  if (group("underpurlins", w.underpurlins, st?.underpurlins)) refuse(`${tag}: underpurlins are built on hip roofs only so far. Leave them out, or make it a hip roof.`);
  if (kind === "skillion" && (cj || ct || gs)) refuse(`${tag}: ${cj ? "ceiling joists" : ct ? "collar ties" : "gable studs"} are for a gable; a skillion's ceiling goes on its rafters, and studs under its end rafters aren't built yet. Leave them out.`);
  if (cj && !cj.size) missing.push("the ceiling joists' size");
  if (cj && !cj.beside_rafters && cj.spacing === undefined) missing.push("where the ceiling joists go: beside every rafter, or their spacing");
  if (ct && !ct.size) missing.push("the collar ties' size");
  if (ct && ct.height === undefined) missing.push("the collar ties' height (from the top of the plate to the tie's underside)");
  if (ct && ct.every === undefined) missing.push("which rafter pairs get a collar tie (every pair, or every second or third)");
  if (gs && !gs.size) missing.push("the gable studs' size");
  if (gs && gs.spacing === undefined) missing.push("the gable studs' spacing");
  if (bt && !bt.size) missing.push("the battens' size");
  if (bt && bt.spacing === undefined) missing.push("the batten spacing");
  if (fa && !fa.size) missing.push("the fascia's size");
  if (fa && tail === "square") refuse(`${tag}: a fascia is fixed to plumb-cut tails; make the tails plumb, or leave the fascia out.`);
  let firstBatten = bt?.first;
  if (bt && firstBatten === undefined) ((firstBatten = 0), assumed.push("the bottom batten sits at the end of the rafter tails"));
  let material = w.material;
  if (!material) ((material = "pine"), (from.material = "assumed"), assumed.push("the timber is shown as pine"));
  if (gs && !ends.length && w.site) assumed.push("no gable end walls were found under the ends, so no gable studs go in");
  if (gs && !w.site && w.outline) assumed.push(`the gable end walls are taken as ${r1(front.w)} thick at the plates' height, between the eave walls`);
  const r: Resolved = {
    input: w,
    kind,
    L,
    B,
    origin,
    dir,
    on,
    front,
    back,
    ends,
    pitch: pitch ?? 20,
    pitchFrom,
    rafters: { D: D?.[0] ?? 140, t: D?.[1] ?? 45, S: S ?? 600, setOut },
    ...(ridgeIn ? { ridge: { D: ridgeIn[0], t: ridgeIn[1] } } : {}),
    eave,
    high,
    tail,
    seat,
    verge: { o: vo ?? 0, ...(fly?.size ? { fly: { D: fly.size[0], t: fly.size[1] } } : {}), ...(outIn?.size && outIn.spacing !== undefined ? { out: { D: outIn.size[0], t: outIn.size[1], S: outIn.spacing } } : {}) },
    ...(cj?.size ? { joists: { D: cj.size[0], t: cj.size[1], ...(cj.beside_rafters ? {} : { S: cj.spacing }) } } : {}),
    ...(ct?.size && ct.height !== undefined && ct.every !== undefined ? { ties: { D: ct.size[0], t: ct.size[1], h: ct.height, every: ct.every } } : {}),
    ...(gs?.size && gs.spacing !== undefined ? { studs: { D: gs.size[0], t: gs.size[1], S: gs.spacing } } : {}),
    ...(bt?.size && bt.spacing !== undefined ? { battens: { w: bt.size[0], t: bt.size[1], S: bt.spacing, first: firstBatten ?? 0 } } : {}),
    ...(fa?.size ? { fascia: { D: fa.size[0], t: fa.size[1] } } : {}),
    beams: { ...(w.low_beam ? { low: { D: w.low_beam.size[0], t: w.low_beam.size[1] } } : {}), ...(w.high_beam ? { high: { D: w.high_beam.size[0], t: w.high_beam.size[1] } } : {}) },
    material,
    from,
    assumed,
  };
  return { r, missing };
}

/* ---------------- building ---------------- */

export type MemberKind = "rafter" | "end_rafter" | "fly_rafter" | "ridge" | "hip" | "valley" | "crown_rafter" | "creeper" | "valley_creeper" | "cripple_creeper" | "outrigger" | "ceiling_joist" | "collar_tie" | "gable_stud" | "batten" | "fascia" | "beam" | "underpurlin";
/** A member in the roof's own frame, as the drawings read it: its plan outline, its outline in the section across the
 *  roof (y, z), its extent along x, and for a rafter its profile and centre. */
export type RoofMember = {
  id: string;
  name: string;
  kind: MemberKind;
  plane?: string;
  plan: P2[];
  sec: P2[];
  x: [number, number];
  size: [number, number];
  length: number;
  profile?: Profile;
  centre?: number;
  cutting?: MemberCutting;
  /** "a" for a member running across the roof (its section is its side), "x" for one along it (its section is its end). */
  runs: "a" | "x";
  /** A hip roof with different plate heights: the top of the plate its birdsmouth sits on. */
  plate?: number;
};
export type MemberCutting = {
  id: string; kind: MemberKind; length_mm: number; top_edge_mm: number; setout_length_mm: number; measured: string;
  to_each_cut_mm: Record<string, number>; pitch_deg: number; plumb_to_edge_deg: number; plumb_off_square_deg: number;
  seat_to_edge_deg: number; edge_cuts: { end: string; against: string; off_square_deg: number; to_side_deg: number }[];
  birdsmouth?: { heel_mm: number; seat_end_mm: number; seat_mm: number; remaining_seat_mm: number; heel_removed: boolean; plumb_mm: number; square_mm: number; bearing_mm: number; height_above_plate_mm?: number; seat_faces_mm?: Vec3[][]; bearing_faces_mm?: Vec3[][] };
  tail: string; drop_mm: number; convention: string; ridge_reduction_mm: number; ridge_reductions_mm: Record<string, number>;
  neighbour_difference_mm?: number; meets: string[]; setout_ends: [Vec3, Vec3];
  /** A hip roof: the level overhang its tail runs out to (0: it stops at the outside of the plate); none on a member with no end at an eave. */
  eave_mm?: number;
  /** Unit plane normal and face vertices in member axes, x from the low top long point. */
  roof_plane_cuts?: { end: "low" | "high"; plane: string; normal: Vec3; offset_mm: number; face_mm: Vec3[] }[];
  /** A hip roof's hip or valley deeper than the rafters, notched over the underpurlins that meet under it: a flat notch
   *  across its underside, from and to (along it from its low top long point, as its other stations) and how deep,
   *  square to its underside. */
  notches?: { over: string[]; from_mm: number; to_mm: number; depth_mm: number }[];
};
export type RafterKind = { kind: string; count: number; planes: string; size: string; overall_mm: number; measured: string; to_each_cut_mm: Record<string, number>; plumb_cut: string; seat_cut: string; birdsmouth: string; tail: string; ids: string[] };
export type OverrideResult = { n: number; what: string; result: string };
export type RoofFacts = {
  roof: string;
  kind: string;
  geometry: string;
  measured: string;
  outline_mm: { length: number; width: number };
  planes: { plane: string; bears_on: string; pitch_deg: number; rise_per_1000_run: number; run_mm: number; rise_mm: number; eave_overhang_mm?: number }[];
  heights_mm: Record<string, number>;
  ridge?: string;
  set_out: string;
  rafter_centres_mm: Record<string, number>;
  /** A hip roof: what each plane's rafters are set out from, and where those are along its eave. */
  set_out_planes?: { plane: string; from: string; at_mm: number[] }[];
  rafters: RafterKind[];
  members: Record<string, number>;
  metres_by_section: { section: string; metres: number; members: number }[];
  overhangs: Record<string, string>;
  /** A hip roof with different plate heights: each edge's in words, and what happens where two heights meet, corner by corner. */
  plate_heights?: { by_edge: string; where: string[] };
  /** A hip roof's Dutch gables, each in words with its sizes. */
  dutch_gables?: { edge: number; plane: string; width_mm: number; setback_mm: number; height_mm: number; foot_mm: number; barge_mm: number; span_mm: number; gable_rafters: string[]; waling_plate: string; jack_rafters: string[]; said: string }[];
  bears: string[];
  battens?: string;
  /** A hip roof's battens, plane by plane: its rows, each row's pieces (long point to long point on the rafters), how
   *  their ends are cut, where the top row stops, and the metres. */
  batten_planes?: { plane: string; rows: number; pieces: number; metres: number; row_lengths_mm: number[][]; end_cuts: string; top_row: string; left_out?: string }[];
  /** A hip roof's fascias: each board, long point to long point, with its two ends; each square end said corner by corner. */
  fascias?: { size: string; said: string; boards: { id: string; plane: string; length_mm: number; ends: string[] }[]; corners: string[]; metres: number };
  /** A hip roof's collar ties: each beside a pair of commons across a ridge, its length long point to long point on
   *  its underside and its underside above the floor. */
  collar_ties?: { size: string; said: string; ties: { id: string; ridge: string; rafters: [string, string]; length_mm: number; underside_mm: number }[]; metres: number };
  /** A hip roof's underpurlins: how they are seated and placed, then each piece (long point to long point), its row, where
   *  its top face's centre is (in from its wall, and above the floor) and its two ends in words. */
  underpurlins?: { size: string; said: string; rows: { row: number; at: string }[]; pieces: { id: string; plane: string; row: number; at_mm: number; top_mm: number; length_mm: number; ends: string[] }[]; metres: number };
  left_out?: string[];
  /** A hip roof made on an arrangement's walls: its outline as read from them, edge by edge (plan points), the walls
   *  inside it, any not named in around, and all that in words. */
  on_walls?: { arrangement: string; edges: { edge: number; walls: string[]; from_mm: P2; to_mm: P2; length_mm: number; plate_mm: number; width_mm: number }[]; inside: string[]; not_read?: string[]; said: string };
  overrides?: OverrideResult[];
  warnings?: string[];
  assumed?: string[];
  parts: number;
  cutting?: MemberCutting[];
  skeleton?: RoofSkeleton;
  frame?: { origin: P2; dir: P2 };
};
export type RoofGeom = { r: Resolved; planes: Plane[]; members: RoofMember[]; skeleton?: RoofSkeleton; faces?: RoofSkeleton; ridgeTop?: number; ridgeY?: number; top0: number; xs: [number, number]; centres: Record<string, number>; battenFamily?: { rows: number; length: number; per: string } };
export type RoofMade = { payload: ModelPayload; facts: RoofFacts; geom: RoofGeom };

const describeOverride = (o: RoofOverride) => (o.do === "move" ? `move ${o.member ?? "?"} ${r1(Math.abs(o.by ?? 0))} toward the ${(o.by ?? 0) >= 0 ? "end" : "start"}` : o.do === "double" ? `double ${o.member ?? "?"} on its ${o.side ?? "end"} side` : o.do === "remove" ? `take out ${o.member ?? "?"}` : `add a rafter at ${r1(o.at ?? 0)}${o.plane ? ` on ${o.plane}` : ""}`);
type Raft = { id: string; kind: "end" | "common" | "added" | "double"; x0: number; x1: number };

/** Build the roof from what resolveRoof found (a missing size has already stopped it). Refusals are one sentence. */
export function buildRoof(r: Resolved): RoofMade {
  if (r.kind === "hip" || r.kind === "hip-and-valley") {
    const s = hipSite(r.input);
    try {
      const made = buildHipRoof(r);
      return s ? onItsWalls(made, s) : made;
    } catch (e) {
      throw wallWords(e, r.input);
    }
  }
  const tag = r.input.tag, { L, B, kind } = r;
  const p = r.pitch, c = Math.cos(p * RAD), s = Math.sin(p * RAD), T = Math.tan(p * RAD);
  const { D, t, S } = r.rafters;
  if (S < t + MIN_GAP) refuse(`${tag}: rafters ${r1(t)} thick at ${r1(S)} centres would nearly touch; the spacing needs to be ${r1(t + MIN_GAP)} at least.`);
  if (L < 2 * t + MIN_GAP) refuse(`${tag}: it's only ${r1(L)} long, too short for its two end rafters.`);
  const zf = r.front.z;
  // the top edge's height over the eave line at the heel: the rafter's depth plumb, less the birdsmouth's plumb cut
  const f = commonRafter(B / 2, p, { depth: D, seat: r.seat, ridge: r.ridge?.t });
  const top0 = D / c - r.seat * T;
  if (top0 < D / c / 3) refuse(`${tag}: a ${r1(r.seat)} seat at ${r1(p)}° cuts ${r1(r.seat * s)} into a ${r1(D)} rafter, leaving too little of it over the plate.`);
  const planes: Plane[] = kind === "gable" ? [{ id: "P1", a: [0, 0], dir: [1, 0], up: [0, 1], z0: zf, pitch: p }, { id: "P2", a: [L, B], dir: [-1, 0], up: [0, -1], z0: r.back.z, pitch: p }] : [{ id: "P1", a: [0, 0], dir: [1, 0], up: [0, 1], z0: zf, pitch: p }];
  const yOf = (pl: Plane, u: number) => (pl.up[1] > 0 ? u : B - u);
  const topAt = (u: number) => top0 + u * T; // above the eave line
  // where each plane ends: a ridge (gable) or the high tail (skillion)
  let uHigh: number, ridgeTop: number | undefined, ridgeY: number | undefined;
  const highCut = (pl: Plane): Cut => (kind === "gable" ? { kind: "ridge", u: uHigh } : { kind: "high_tail", u: B + r.high, shape: r.tail });
  const lowCut: Cut = { kind: "tail", u: -r.eave, shape: r.eave > 0 ? r.tail : "plumb" };
  const birds = (pl: Plane): Cut[] => (kind === "gable" ? [{ kind: "birdsmouth", u: 0, plate: 0 }] : [{ kind: "birdsmouth", u: 0, plate: 0 }, { kind: "birdsmouth", u: B - r.back.w, plate: r.back.z - zf }]);
  if (kind === "gable") {
    const rg = ridgeOf(planes[0], planes[1])!;
    ridgeY = rg.run[0];
    uHigh = ridgeY - r.ridge!.t / 2;
    if (uHigh < r.front.w + 50) refuse(`${tag}: the roof is too narrow for its ridge.`);
    ridgeTop = zf + topAt(uHigh);
  } else uHigh = B + r.high;
  // the skillion's high plate: the rafters have to sit on it (its seat between nothing and its width)
  if (kind === "skillion") {
    const heel = B - r.back.w, under = topAt(heel) - D / c, need = r.back.z - zf;
    const seatH = (need - under) / T;
    const at = (v: number) => r1(zf + v);
    const right = zf + topAt(heel) - D / c + r.seat * T; // the plate height that gives the same seat as the low one
    if (seatH <= 1) refuse(`${tag}: at ${r1(p)}° the rafters pass ${r1(under - need)} above ${r.back.wall ?? "the high plate"} (its top at ${at(need)}), so they wouldn't bear on it; its top needs to be at ${r1(right)}, or give the pitch its two plates make.`);
    if (seatH > r.back.w + 0.5) refuse(`${tag}: at ${r1(p)}° ${r.back.wall ?? "the high plate"}'s top at ${at(need)} is ${r1(need - under - r.back.w * T)} too high for the rafters to sit on; it needs to be at ${r1(right)}, or give the pitch its two plates make.`);
  }
  const material = r.material;
  const parts: ModelPart[] = [];
  const members: RoofMember[] = [];
  const leftOut: string[] = [];
  const warnings: string[] = [];
  // a member's part in the roof's own frame; moved onto the plan at the end
  const rot0 = (x: Vec3) => (x[0] || x[1] || x[2] ? { rot: x } : {});
  const addPart = (m: Omit<RoofMember, "plan" | "x" | "sec"> & { plan: P2[]; x: [number, number]; sec: P2[] }, stock: Solid, at: Vec3, rot: Vec3, grain: "x" | "y" | "z", apart: Vec3, cuts?: Solid[]) => {
    parts.push({ id: m.id, name: m.name, material, grain, stock, at: [r3(at[0]), r3(at[1]), r3(at[2])], ...rot0(rot), ...(cuts?.length ? { cuts } : {}), apart });
    members.push(m);
  };
  const box = (x0: number, x1: number, y0: number, y1: number): P2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

  // ---- the rafters' places along the roof: an end rafter flush with each end, the commons at centres from the set-out end ----
  const lists = new Map<string, Raft[]>();
  const centres: Record<string, number> = {};
  const base: Raft[] = [{ id: "start", kind: "end", x0: 0, x1: t }, { id: "end", kind: "end", x0: L - t, x1: L }];
  for (let k = 1; k * S < L; k++) {
    const cd = k * S, x = r.rafters.setOut === "start" ? cd : L - cd, x0 = x - t / 2, x1 = x + t / 2, id = `r${r0(cd)}`;
    if (x0 < t + MIN_GAP - EPS || x1 > L - t - MIN_GAP + EPS) {
      if (x0 < L && x1 > 0) leftOut.push(`${id} (centre ${r1(x)} from the start): it would sit on or right beside the end rafter`);
      continue;
    }
    base.push({ id, kind: "common", x0, x1 });
  }
  for (const pl of planes) lists.set(pl.id, base.map((x) => ({ ...x })));
  // the owner's own changes, in order; one that no longer fits is said, and the rest still go on
  const results: OverrideResult[] = [];
  (r.input.overrides ?? []).forEach((o, i) => {
    const num = i + 1, what = describeOverride(o), say = (result: string) => results.push({ n: num, what, result });
    const m = o.member ? /^(P\d+)-(.+)$/.exec(o.member) : null;
    const onPlanes = (o.plane ?? m?.[1]) ? planes.filter((pl) => pl.id === (o.plane ?? m?.[1])) : planes;
    if (!onPlanes.length) return say(`not done: there's no plane ${o.plane ?? m?.[1]}; the planes are ${words(planes.map((x) => x.id))}`);
    const clear = (list: Raft[], x0: number, x1: number, not?: Raft) => {
      if (x0 < -EPS || x1 > L + EPS) return "it would go past the end of the roof";
      const hit = list.find((q) => q !== not && x0 < q.x1 - EPS && x1 > q.x0 + EPS);
      return hit ? `it would overlap ${hit.id}` : null;
    };
    if (o.do === "add") {
      if (o.at === undefined) return say("not done: say where, as at (the rafter's centre from the roof's start)");
      const x0 = o.at - t / 2, why = onPlanes.map((pl) => clear(lists.get(pl.id)!, x0, x0 + t)).find(Boolean);
      if (why) return say(`no longer fits: ${why}`);
      for (const pl of onPlanes) lists.get(pl.id)!.push({ id: `a${r0(o.at)}`, kind: "added", x0, x1: x0 + t });
      return say("done");
    }
    if (!o.member) return say("not done: say which rafter, by its id");
    const id = m ? m[2] : o.member;
    const found = onPlanes.map((pl) => ({ pl, list: lists.get(pl.id)!, q: lists.get(pl.id)!.find((x) => x.id === id) }));
    if (found.some((x) => !x.q)) return say(found.every((x) => !x.q) ? `no longer fits: there's no rafter ${o.member} now` : `no longer fits: ${o.member} isn't on ${words(found.filter((x) => !x.q).map((x) => x.pl.id))} now`);
    if (o.do === "remove") {
      const end = found.find((x) => x.q!.kind === "end");
      if (end) return say(`not done: ${o.member} is an end rafter, which stays flush with the end`);
      for (const x of found) x.list.splice(x.list.indexOf(x.q!), 1);
      return say("done");
    }
    if (o.do === "move") {
      if (found.some((x) => x.q!.kind === "end")) return say(`not done: ${o.member} is an end rafter, which stays flush with the end`);
      const by = o.by ?? 0;
      const why = found.map((x) => clear(x.list, x.q!.x0 + by, x.q!.x1 + by, x.q)).find(Boolean);
      if (why) return say(`no longer fits: ${why}`);
      for (const x of found) ((x.q!.x0 = r3(x.q!.x0 + by)), (x.q!.x1 = r3(x.q!.x1 + by)));
      return say("done");
    }
    const side = o.side ?? (found[0].q!.id === "end" ? "start" : "end");
    const why = found.map((x) => clear(x.list, side === "end" ? x.q!.x1 : x.q!.x0 - t, (side === "end" ? x.q!.x1 : x.q!.x0 - t) + t)).find(Boolean);
    if (why) return say(`no longer fits: ${why}`);
    for (const x of found) {
      let nid = `${x.q!.id}-dbl`;
      for (let k = 2; x.list.some((q) => q.id === nid); k++) nid = `${x.q!.id}-dbl${k}`;
      const x0 = side === "end" ? x.q!.x1 : x.q!.x0 - t;
      x.list.push({ id: nid, kind: "double", x0, x1: x0 + t });
    }
    return say("done");
  });
  for (const list of lists.values()) list.sort((a, b) => a.x0 - b.x0);

  // ---- the verge at each end: fly rafters and outriggers ----
  const vo = r.verge.o, fly = r.verge.fly, out = r.verge.out;
  const xs: [number, number] = vo > 0 ? [-vo, L + vo] : [0, L];
  if (out && out.D > D / 2 + EPS) refuse(`${tag}: ${r1(out.D)} deep outriggers would be housed more than halfway into the ${r1(D)} end rafters.`);
  if (fly && Math.abs(fly.t) > vo + EPS) refuse(`${tag}: a ${r1(fly.t)} fly rafter doesn't fit in a ${r1(vo)} overhang at the ends.`);

  // ---- the rafters, end rafters and fly rafters, on each plane ----
  const thetaOf = (pl: Plane) => upAngle(pl);
  const leftOfUp = (pl: Plane): P2 => [-pl.up[1], pl.up[0]];
  const ownTop = (prof: Profile, u: number) => prof.own(u, topAt(u));
  // outriggers' places up the slope (their centres along the top edge from the heel's line, at their spacing)
  const outU: number[] = [];
  if (out) {
    const step = out.S * c;
    for (let k = 1; ; k++) {
      const uc = k * step;
      if (uc + (out.t / 2) * c > (kind === "gable" ? uHigh : B - r.back.w) - EPS) break;
      outU.push(uc - (out.t / 2) * c);
    }
    if (!outU.length) refuse(`${tag}: outriggers at ${r1(out.S)} centres don't fit up the slope.`);
  }
  // (a fly rafter keeps its top in the roof's plane too: every one is made on the commons' top line)
  const rafterPart = (pl: Plane, id: string, name: string, kindM: MemberKind, x0: number, depth: number, thick: number, cuts: Cut[], housings: number[]) => {
    const prof = rafterProfile(p, depth, top0, cuts);
    if (typeof prof === "string") refuse(`${tag}: ${id}: ${prof}.`);
    const pr = prof as Profile;
    // the own frame's origin in the section, then on the plan; the thickness from x0 to x0 + thick
    const [uo, wo] = pr.origin;
    const lo = leftOfUp(pl);
    const xc = x0 + thick / 2;
    const yAt = yOf(pl, uo);
    const at: Vec3 = [xc - lo[0] * (thick / 2), yAt - lo[1] * (thick / 2), pl.z0 + wo];
    const hs: Solid[] = housings.map((u) => {
      const a = ownTop(pr, u)[0];
      return { type: "box", size: [r3(out!.t), r3(thick + 2), r3(out!.D + 1)], at: [r3(a), -1, r3(depth - out!.D)] };
    });
    const secPts = pr.sec.map(([u, w]): P2 => [yOf(pl, u), pl.z0 + w]);
    const ys = secPts.map((q) => q[0]);
    addPart({ id, name, kind: kindM, plane: pl.id, plan: box(x0, x0 + thick, Math.min(...ys), Math.max(...ys)), sec: secPts, x: [x0, x0 + thick], size: [depth, thick], length: pr.length, profile: pr, centre: xc, runs: "a" }, { type: "prism", points: pr.pts.map(([a, b]) => [r3(a), r3(b)]), plane: "xz", depth: thick }, at, [0, -p, thetaOf(pl)], "x", [0, 0, 300], hs);
  };
  for (const pl of planes) {
    const list = lists.get(pl.id)!;
    const cuts = [lowCut, ...birds(pl), highCut(pl)];
    for (const q of list) {
      const id = `${pl.id}-${q.id}`;
      const isEnd = q.kind === "end";
      rafterPart(pl, id, isEnd ? "End rafter" : "Common rafter", isEnd ? "end_rafter" : "rafter", q.x0, D, t, cuts, isEnd && out ? outU : []);
      if (q.kind !== "end") centres[`${pl.id}-${q.id}`] = r1((q.x0 + q.x1) / 2);
    }
    if (fly) {
      if (fly.D > D + 100) warnings.push(`the ${sec([fly.D, fly.t])} fly rafters are much deeper than the rafters`);
      const fcuts = [lowCut, highCut(pl)];
      rafterPart(pl, `${pl.id}-fly-start`, "Fly rafter", "fly_rafter", -vo, fly.D, fly.t, fcuts, []);
      rafterPart(pl, `${pl.id}-fly-end`, "Fly rafter", "fly_rafter", L + vo - fly.t, fly.D, fly.t, fcuts, []);
    }
  }

  // ---- the ridge ----
  if (kind === "gable") {
    const rd = r.ridge!, y0 = ridgeY! - rd.t / 2, x0 = fly ? xs[0] : 0, x1 = fly ? xs[1] : L;
    if (rd.D < D / c - 0.5) warnings.push(`the ${r1(rd.D)} ridge is shallower than the rafters' ${r1(D / c)} plumb cut`);
    addPart({ id: "ridge", name: "Ridge", kind: "ridge", plan: box(x0, x1, y0, y0 + rd.t), sec: box(y0, y0 + rd.t, ridgeTop! - rd.D, ridgeTop!), x: [x0, x1], size: [rd.D, rd.t], length: x1 - x0, runs: "x" }, { type: "box", size: [r3(x1 - x0), r3(rd.t), r3(rd.D)] }, [x0, y0, ridgeTop! - rd.D], [0, 0, 0], "x", [0, 0, 500]);
  }

  // ---- outriggers: over the end rafter (housed into it) from the first rafter inside to the barge ----
  if (out) {
    for (const pl of planes) {
      const list = lists.get(pl.id)!;
      const inner = list.filter((q) => q.kind !== "end");
      for (const end of ["start", "end"] as const) {
        const next = end === "start" ? inner[0] : inner[inner.length - 1];
        if (!next) refuse(`${tag}: outriggers need a rafter inside each end rafter to fix to.`);
        const xa = end === "start" ? (fly ? xs[0] + fly.t : xs[0]) : next.x1;
        const xb = end === "start" ? next.x0 : fly ? xs[1] - fly.t : xs[1];
        outU.forEach((u, k) => {
          const id = `${pl.id}-OR-${end}-${k + 1}`;
          const lower: P2 = [u + out.D * s, topAt(u) - out.D * c]; // its underside's lower edge, in the section
          const corners: P2[] = [lower, [u, topAt(u)], [u + out.t * c, topAt(u) + out.t * s], [lower[0] + out.t * c, lower[1] + out.t * s]];
          const secPts = corners.map(([uu, ww]): P2 => [yOf(pl, uu), pl.z0 + ww]);
          const ys = secPts.map((q) => q[0]);
          const thDir = pl.up[1] > 0 ? 0 : 180;
          const xStart = pl.up[1] > 0 ? xa : xb;
          addPart({ id, name: "Outrigger", kind: "outrigger", plane: pl.id, plan: box(xa, xb, Math.min(...ys), Math.max(...ys)), sec: secPts, x: [xa, xb], size: [out.D, out.t], length: xb - xa, runs: "x" }, { type: "box", size: [r3(xb - xa), r3(out.t), r3(out.D)] }, [xStart, yOf(pl, lower[0]), pl.z0 + lower[1]], [p, 0, thDir], "x", [0, 0, 350]);
        });
      }
    }
  }

  // ---- ceiling joists and collar ties: beside the common rafters, on the side facing the middle of the roof ----
  const pairs = kind === "gable" ? lists.get("P1")!.filter((q) => (q.kind === "common" || q.kind === "added") && lists.get("P2")!.some((o) => Math.abs(o.x0 - q.x0) < EPS)) : [];
  const allRafters = [...lists.values()].flat();
  const beside = (q: Raft, thick: number): [number, number] | null => {
    const toward = (q.x0 + q.x1) / 2 < L / 2 ? 1 : -1;
    const x0 = toward > 0 ? q.x1 : q.x0 - thick;
    const hit = allRafters.some((o) => x0 < o.x1 - EPS && x0 + thick > o.x0 + EPS);
    return hit ? null : [x0, x0 + thick];
  };
  if (r.joists) {
    const j = r.joists;
    const at: { id: string; x: [number, number] }[] = [];
    const spacingIsRafters = j.S === undefined || Math.abs(j.S - S) < 0.5;
    if (spacingIsRafters) for (const q of pairs) {
      const x = beside(q, j.t);
      if (x) at.push({ id: `CJ-${q.id}`, x });
      else leftOut.push(`the ceiling joist beside ${q.id}: there's another rafter in the way`);
    }
    else
      for (let k = 1; k * j.S! < L; k++) {
        const cd = k * j.S!, xc = r.rafters.setOut === "start" ? cd : L - cd, x0 = xc - j.t / 2;
        if (x0 < t + EPS || x0 + j.t > L - t - EPS) continue;
        const hit = allRafters.find((o) => x0 < o.x1 - EPS && x0 + j.t > o.x0 + EPS);
        const x = hit ? beside(hit, j.t) : ([x0, x0 + j.t] as [number, number]);
        if (x && !at.some((a) => a.x[0] < x[1] - EPS && a.x[1] > x[0] + EPS)) at.push({ id: `CJ-${r0(cd)}`, x });
        else leftOut.push(`the ceiling joist at ${r0(cd)}: it would land on a rafter or another joist`);
      }
    const zt = zf + j.D, snip = zt > zf + top0 + EPS;
    const yIn = snip ? (zt - zf - top0) / T : 0;
    const outline: P2[] = snip ? [[0, zf], [B, zf], [B, zf + top0], [B - yIn, zt], [yIn, zt], [0, zf + top0]] : box(0, B, zf, zt);
    if (snip && yIn > B / 2 - 10) refuse(`${tag}: ${r1(j.D)} deep ceiling joists would stand above the roof.`);
    for (const a of at) addPart({ id: a.id, name: "Ceiling joist", kind: "ceiling_joist", plan: box(a.x[0], a.x[1], 0, B), sec: outline, x: a.x, size: [j.D, j.t], length: B, runs: "a" }, { type: "prism", points: outline.map(([y, zz]) => [r3(y), r3(zz)]), plane: "yz", depth: r3(j.t) }, [a.x[0], 0, 0], [0, 0, 0], "y", [0, 0, -300]);
    if (snip) warnings.push(`the ceiling joists' top corners are cut to the roof's slope at the walls (${r1(yIn)} in from each end)`);
  }
  if (r.ties) {
    const tt = r.ties, zc = zf + tt.h, ztop = zc + tt.D;
    const yL = (zz: number) => (zz - zf - top0) / T;
    if (r.joists && zc < zf + r.joists.D - EPS) refuse(`${tag}: collar ties ${r1(tt.h)} above the plate would sit in the ${r1(r.joists.D)} ceiling joists; they need to be higher.`);
    if (ridgeTop !== undefined && ztop > ridgeTop - r.ridge!.D + EPS) refuse(`${tag}: collar ties ${r1(tt.h)} above the plate would run into the ridge; their top must be at ${r1(ridgeTop - r.ridge!.D - zf)} above the plate or lower.`);
    if (yL(zc) < 0) refuse(`${tag}: collar ties ${r1(tt.h)} above the plate are below the rafters there; they need to be ${r1(top0)} up at least.`);
    const outline: P2[] = [[yL(zc), zc], [B - yL(zc), zc], [B - yL(ztop), ztop], [yL(ztop), ztop]];
    pairs.forEach((q, k) => {
      if (k % tt.every) return;
      const x = beside(q, tt.t);
      if (!x) return void leftOut.push(`the collar tie beside ${q.id}: there's another rafter in the way`);
      addPart({ id: `CT-${q.id}`, name: "Collar tie", kind: "collar_tie", plan: box(x[0], x[1], yL(zc), B - yL(zc)), sec: outline, x, size: [tt.D, tt.t], length: B - 2 * yL(zc), runs: "a" }, { type: "prism", points: outline.map(([y, zz]) => [r3(y), r3(zz)]), plane: "yz", depth: r3(tt.t) }, [x[0], 0, 0], [0, 0, 0], "y", [0, 0, -150]);
    });
  }

  // ---- gable studs: on each gable end wall, under the end rafters and the ridge, set out from the ridge line ----
  if (r.studs && kind === "gable") {
    const gs = r.studs, yr = ridgeY!, rt = r.ridge!.t, rb = ridgeTop! - r.ridge!.D;
    const ceil = (y: number, side: -1 | 1) => (y < yr - rt / 2 - EPS || (y < yr - rt / 2 + EPS && side < 0) ? zf + top0 + y * T - D / c : y > yr + rt / 2 + EPS || (y > yr + rt / 2 - EPS && side > 0) ? zf + top0 + (B - y) * T - D / c : rb);
    for (const e of r.ends) {
      if (gs.D > e.x1 - e.x0 + EPS) refuse(`${tag}: ${r1(gs.D)} deep gable studs are wider than ${e.wall}'s ${r1(e.x1 - e.x0)} frame.`);
      const x0 = e.at === "start" ? e.x0 : e.x1 - gs.D;
      const ys = [yr];
      for (let k = 1; k * gs.S < B; k++) ys.push(yr - k * gs.S, yr + k * gs.S);
      for (const yc of ys.sort((a, b) => a - b)) {
        const ya = yc - gs.t / 2, yb = yc + gs.t / 2;
        if (ya < e.y0 - EPS || yb > e.y1 + EPS) continue;
        // its top: under the end rafter or the ridge, whichever is over it (two heights where it straddles a face)
        const brk = [ya, ...[yr - rt / 2, yr + rt / 2].filter((y) => y > ya + EPS && y < yb - EPS), yb];
        const topPts: P2[] = [];
        for (let i = brk.length - 1; i > 0; i--) {
          const hi = brk[i], lo = brk[i - 1];
          topPts.push([hi, ceil(hi, -1)], [lo, ceil(lo, 1)]);
        }
        const tp = topPts.filter((q, i) => !i || Math.hypot(q[0] - topPts[i - 1][0], q[1] - topPts[i - 1][1]) > 1e-6);
        const low = Math.min(...tp.map((q) => q[1])) - e.z;
        const id = `GS-${e.at}-${r0(yc)}`;
        if (low < MIN_STUD) {
          if (low > 0) leftOut.push(`${id}: it would be only ${r1(low)} long`);
          continue;
        }
        const outline: P2[] = [[ya, e.z], [yb, e.z], ...tp];
        addPart({ id, name: "Gable stud", kind: "gable_stud", plan: box(x0, x0 + gs.D, ya, yb), sec: outline, x: [x0, x0 + gs.D], size: [gs.D, gs.t], length: Math.max(...tp.map((q) => q[1])) - e.z, runs: "a" }, { type: "prism", points: outline.map(([y, zz]) => [r3(y), r3(zz)]), plane: "yz", depth: r3(gs.D) }, [x0, 0, 0], [0, 0, 0], "z", [e.at === "start" ? -400 : 400, 0, 0]);
      }
    }
  }

  // ---- fascias: on the plumb tails, their tops in the roof's plane ----
  if (r.fascia) {
    const fa = r.fascia;
    const ends: { id: string; pl: Plane; u: number; outward: 1 | -1 }[] = kind === "gable" ? planes.map((pl) => ({ id: `${pl.id}-fascia`, pl, u: -r.eave, outward: -1 as const })) : [{ id: "P1-fascia", pl: planes[0], u: -r.eave, outward: -1 }, { id: "P1-fascia-high", pl: planes[0], u: B + r.high, outward: 1 }];
    for (const e of ends) {
      const u0 = e.outward < 0 ? e.u - fa.t : e.u, u1 = u0 + fa.t;
      const ztop = e.pl.z0 + topAt(e.u), zb = ztop - fa.D;
      const ya = yOf(e.pl, u0), yb = yOf(e.pl, u1);
      const y0 = Math.min(ya, yb);
      addPart({ id: e.id, name: "Fascia", kind: "fascia", plane: e.pl.id, plan: box(xs[0], xs[1], y0, y0 + fa.t), sec: box(y0, y0 + fa.t, zb, ztop), x: xs, size: [fa.D, fa.t], length: xs[1] - xs[0], runs: "x" }, { type: "box", size: [r3(xs[1] - xs[0]), r3(fa.t), r3(fa.D)] }, [xs[0], y0, zb], [0, 0, 0], "x", [0, (y0 < B / 2 ? -1 : 1) * 400, 0]);
    }
  }

  // ---- beams a skillion bears on, where stated ----
  if (r.beams.low) addPart({ id: "low-beam", name: "Beam", kind: "beam", plan: box(0, L, 0, r.beams.low.t), sec: box(0, r.beams.low.t, zf - r.beams.low.D, zf), x: [0, L], size: [r.beams.low.D, r.beams.low.t], length: L, runs: "x" }, { type: "box", size: [r3(L), r3(r.beams.low.t), r3(r.beams.low.D)] }, [0, 0, zf - r.beams.low.D], [0, 0, 0], "x", [0, 0, -300]);
  if (r.beams.high) addPart({ id: "high-beam", name: "Beam", kind: "beam", plan: box(0, L, B - r.beams.high.t, B), sec: box(B - r.beams.high.t, B, r.back.z - r.beams.high.D, r.back.z), x: [0, L], size: [r.beams.high.D, r.beams.high.t], length: L, runs: "x" }, { type: "box", size: [r3(L), r3(r.beams.high.t), r3(r.beams.high.D)] }, [0, B - r.beams.high.t, r.back.z - r.beams.high.D], [0, 0, 0], "x", [0, 0, -300]);

  // ---- battens: on the rafters, from the tails up, at their spacing ----
  let battenFamily: RoofGeom["battenFamily"];
  if (r.battens) {
    const bt = r.battens;
    const rows: { pl: Plane; k: number; u: number }[] = [];
    for (const pl of planes) {
      // along the top edge from the tail's top corner to the ridge's face (or the high tail)
      const uEnd = kind === "gable" ? uHigh : B + r.high - (r.tail === "square" ? D * s : 0);
      const uStart = -r.eave;
      const len = (uEnd - uStart) / c;
      for (let k = 0; bt.first + k * bt.S + bt.w <= len + EPS; k++) rows.push({ pl, k, u: uStart + (bt.first + k * bt.S) * c });
      const last = rows.filter((x) => x.pl === pl).at(-1);
      if (last) warnings.push(`${pl.id}'s top batten stops ${r1(len - (bt.first + last.k * bt.S + bt.w))} short of the ${kind === "gable" ? "ridge" : "high end"}`);
    }
    if (parts.length + rows.length > MAX_ROOF_PARTS) {
      battenFamily = { rows: rows.length, length: xs[1] - xs[0], per: words(planes.map((pl) => `${rows.filter((x) => x.pl === pl).length} on ${pl.id}`)) };
    } else
      for (const { pl, k, u } of rows) {
        const id = `${pl.id}-B${k + 1}`;
        const corners: P2[] = [[u, topAt(u)], [u + bt.w * c, topAt(u) + bt.w * s], [u + bt.w * c - bt.t * s, topAt(u) + bt.w * s + bt.t * c], [u - bt.t * s, topAt(u) + bt.t * c]];
        const secPts = corners.map(([uu, ww]): P2 => [yOf(pl, uu), pl.z0 + ww]);
        const ys = secPts.map((q) => q[0]);
        const thDir = pl.up[1] > 0 ? 0 : 180, xStart = pl.up[1] > 0 ? xs[0] : xs[1];
        addPart({ id, name: "Batten", kind: "batten", plane: pl.id, plan: box(xs[0], xs[1], Math.min(...ys), Math.max(...ys)), sec: secPts, x: xs, size: [bt.w, bt.t], length: xs[1] - xs[0], runs: "x" }, { type: "box", size: [r3(xs[1] - xs[0]), r3(bt.w), r3(bt.t)] }, [xStart, yOf(pl, u), pl.z0 + topAt(u)], [p, 0, thDir], "x", [0, 0, 700]);
      }
  }

  // ---- a last look: an optional member that would run into another is left out, and said ----
  const optional: MemberKind[] = ["ceiling_joist", "collar_tie", "gable_stud", "batten", "fascia", "outrigger"];
  const hulls = members.map((m) => hull(m.sec));
  const solids = new Map<string, ReturnType<typeof buildPart>>();
  const solid = (part: ModelPart) => {
    let built = solids.get(part.id);
    if (!built) { built = buildPart(part); solids.set(part.id, built); }
    return built.polys;
  };
  for (let i = members.length - 1; i >= 0; i--) {
    const a = members[i];
    if (!optional.includes(a.kind)) continue;
    const hit = members.find((b, j) => {
      if (j === i || b.id === a.id) return false;
      if (a.kind === "outrigger" && (b.kind === "end_rafter" || b.kind === "fly_rafter" || b.kind === "outrigger")) return false;
      if (b.kind === "outrigger" && (a.kind === "batten" || a.kind === "fascia")) return false;
      if (Math.min(a.x[1], b.x[1]) - Math.max(a.x[0], b.x[0]) <= 0.5) return false;
      if (overlapDepth(hulls[i], hulls[j]) <= 0.5) return false;
      // A hull fills real notches, such as a gable stud's shoulders beside the ridge.
      return volumeOf(intersect(solid(parts[i]), solid(parts[j]))) > 0.5;
    });
    if (hit) {
      leftOut.push(`${a.id}: it would run into ${hit.id}`);
      members.splice(i, 1);
      hulls.splice(i, 1);
      parts.splice(i, 1);
    }
  }
  if (parts.length > MAX_ROOF_PARTS) refuse(`${tag} would have ${parts.length} members; a roof frame takes ${MAX_ROOF_PARTS} at most. Make it as two roofs, or leave some optional members out.`);

  // ---- onto the plan: the roof's own frame placed by its site (the walls it sits on) ----
  const [ox, oy] = r.origin, [dx, dy] = r.dir, nn: P2 = [-dy, dx];
  const phi = (Math.atan2(dy, dx) * 180) / Math.PI;
  const toPlan = (x: number, y: number): P2 => [ox + dx * x + nn[0] * y, oy + dy * x + nn[1] * y];
  const moved = Math.abs(ox) > EPS || Math.abs(oy) > EPS || Math.abs(phi) > 1e-9;
  if (moved)
    for (const q of parts) {
      const at = q.at!, w2 = toPlan(at[0], at[1]);
      q.at = [r3(w2[0]), r3(w2[1]), at[2]];
      const rot = q.rot ?? [0, 0, 0];
      if (Math.abs(phi) > 1e-9) q.rot = [rot[0], rot[1], r3(rot[2] + phi)];
      if (q.apart) {
        const ap = q.apart;
        q.apart = [r3(dx * ap[0] + nn[0] * ap[1]), r3(dy * ap[0] + nn[1] * ap[1]), ap[2]];
      }
    }

  // the sizes shown: the roof's length and width over everything, and the rise from the plates to its top
  const all = members.flatMap((m) => m.plan);
  const minX = Math.min(...all.map((q) => q[0])), maxX = Math.max(...all.map((q) => q[0])), minY = Math.min(...all.map((q) => q[1])), maxY = Math.max(...all.map((q) => q[1]));
  const zTop = Math.max(...members.flatMap((m) => m.sec.map((q) => q[1])));
  const P3 = (x: number, y: number, zz: number): Vec3 => { const q = toPlan(x, y); return [r3(q[0]), r3(q[1]), r3(zz)]; };
  const dims: Dim3[] = [{ a: P3(minX, minY - 200, zf), b: P3(maxX, minY - 200, zf), show: "together" }, { a: P3(minX - 200, minY, zf), b: P3(minX - 200, maxY, zf), show: "together" }, { a: P3(minX - 200, minY - 200, zf), b: P3(minX - 200, minY - 200, zTop), show: "together" }];

  const facts = roofFacts(r, members, { top0, uHigh, ridgeTop, ridgeY, centres, leftOut, results, warnings, battenFamily, f });
  const params = JSON.parse(JSON.stringify(r.input)) as Record<string, RecipeValue>;
  const payload: ModelPayload = {
    parts,
    dims,
    note: `${tag}: ${kind} roof ${r1(L)} x ${r1(B)} at ${r1(p)}°, rafters ${sec([D, t])} at ${r1(S)}${r.on ? `, on ${r.on}` : ""}`.slice(0, 200),
    made_by: { recipe: ROOF_RECIPE, params },
  };
  return { payload, facts, geom: { r, planes, members, ridgeTop, ridgeY, top0, xs, centres, ...(battenFamily ? { battenFamily } : {}) } };
}

/* ---------------- the facts for cutting it ---------------- */

function roofFacts(r: Resolved, members: RoofMember[], g: { top0: number; uHigh: number; ridgeTop?: number; ridgeY?: number; centres: Record<string, number>; leftOut: string[]; results: OverrideResult[]; warnings: string[]; battenFamily?: RoofGeom["battenFamily"]; f: ReturnType<typeof commonRafter> }): RoofFacts {
  const { L, B, kind } = r, p = r.pitch, tag = r.input.tag;
  const T = Math.tan(p * RAD), per = Math.round(T * 1000);
  const src = (k: string) => (r.from[k] === "given" ? (r.input.from ? `given, ${r.input.from}` : "given") : (r.from[k] ?? "given"));
  const bearsWord = (sd: Side, what: string) => `${sd.wall ? `${sd.wall}'s top plate` : what} at ${r1(sd.z)} (${r1(sd.w)} wide)`;
  const planes = kind === "gable" ? [
    { plane: "P1", bears_on: bearsWord(r.front, "the front plate"), pitch_deg: r1(p), rise_per_1000_run: per, run_mm: r1(g.ridgeY!), rise_mm: r1(g.ridgeY! * T) },
    { plane: "P2", bears_on: bearsWord(r.back, "the back plate"), pitch_deg: r1(p), rise_per_1000_run: per, run_mm: r1(B - g.ridgeY!), rise_mm: r1((B - g.ridgeY!) * T) },
  ] : [{ plane: "P1", bears_on: `${bearsWord(r.front, "the low plate")} and ${bearsWord(r.back, "the high plate")}`, pitch_deg: r1(p), rise_per_1000_run: per, run_mm: r1(B - r.back.w), rise_mm: r1(r.back.z - r.front.z) }];
  // each kind of rafter once, with its cuts measured along it from the long point of its tail
  const rafters: RafterKind[] = [];
  const groups = new Map<string, RoofMember[]>();
  for (const m of members.filter((x) => x.profile)) {
    const k = `${m.name}|${r1(m.length)}|${m.size.join("x")}`;
    groups.set(k, [...(groups.get(k) ?? []), m]);
  }
  const plumbWords = `${r1(90 - p)}° to the edge (bevel ${r1(p)}° off square): ${per} rise in 1000 run`;
  const seatWords = `${r1(p)}° to the edge (level): the same ${per} in 1000`;
  for (const ms of groups.values()) {
    const m = ms[0], pr = m.profile!;
    const cuts: Record<string, number> = { "tail, long point": 0 };
    pr.birds.forEach((b, i) => {
      const which = pr.birds.length > 1 ? (i ? " (high plate)" : " (low plate)") : "";
      cuts[`birdsmouth heel${which}`] = r1(b.heel[0]);
      cuts[`birdsmouth seat ends${which}`] = r1(b.seatEnd[0]);
    });
    const highWord = kind === "gable" ? "ridge plumb cut, long point (top edge)" : "high tail, long point";
    cuts[highWord] = r1(pr.length);
    const b0 = pr.birds[0];
    const planesOf = [...new Set(ms.map((x) => x.plane!))];
    rafters.push({
      kind: m.name,
      count: ms.length,
      planes: planesOf.map((pl) => `${pl} (${ms.filter((x) => x.plane === pl).length})`).join(" and ") + (planesOf.length > 1 ? ", mirror images" : ""),
      size: sec(m.size),
      overall_mm: r1(pr.length),
      measured: "long point to long point",
      to_each_cut_mm: cuts,
      plumb_cut: plumbWords,
      seat_cut: seatWords,
      birdsmouth: b0 ? pr.birds.map((b, i) => `${pr.birds.length > 1 ? (i ? "high plate: " : "low plate: ") : ""}seat ${r1(b.seat)} wide (level), plumb cut ${r1(b.plumb)} high, ${r1(b.square)} deep square to the rafter (${Math.round((b.square / m.size[0]) * 100)}% of its depth); ${r1(heightAbovePlate(b))} of rafter over the plate, measured plumb`).join("; ") : "none: it doesn't bear on a plate",
      tail: r.eave > 0 ? `${r.tail === "plumb" ? "plumb" : "square to the rafter"}, the eave ${r1(r.eave)} measured level from the wall frame to the tail's furthest point` : "plumb, flush with the wall frame (no eave)",
      ids: ms.length > 6 ? [...ms.slice(0, 6).map((x) => x.id), `and ${ms.length - 6} more`] : ms.map((x) => x.id),
    });
  }
  const count: Record<string, number> = {};
  for (const m of members) count[m.name] = (count[m.name] ?? 0) + 1;
  const bySec = new Map<string, { metres: number; members: number }>();
  for (const m of members) {
    const k = m.kind === "batten" ? `${r1(m.size[0])} x ${r1(m.size[1])} (batten)` : sec(m.size);
    const v = bySec.get(k) ?? { metres: 0, members: 0 };
    bySec.set(k, { metres: v.metres + m.length / 1000, members: v.members + 1 });
  }
  if (g.battenFamily && r.battens) bySec.set(`${r1(r.battens.w)} x ${r1(r.battens.t)} (batten)`, { metres: (g.battenFamily.rows * g.battenFamily.length) / 1000, members: g.battenFamily.rows });
  const heights: Record<string, number> = kind === "gable" ? { "top of the wall plates": r1(r.front.z), "set-out line at the ridge's centre": r1(r.front.z + g.ridgeY! * T), "top of the ridge": r1(g.ridgeTop!) } : { "top of the low plate": r1(r.front.z), "top of the high plate": r1(r.back.z) };
  const ri = r.ridge;
  const centresOut: Record<string, number> = {};
  for (const [k, v] of Object.entries(g.centres)) {
    const [pl, id] = [k.slice(0, k.indexOf("-")), k.slice(k.indexOf("-") + 1)];
    if (kind === "gable" && pl === "P2" && g.centres[`P1-${id}`] === v) continue;
    centresOut[kind === "gable" && pl === "P1" && g.centres[`P2-${id}`] === v ? id : k] = r.rafters.setOut === "start" ? v : r1(L - v);
  }
  const bears = [
    ...(kind === "gable" ? [`P1's rafters sit on ${r.front.wall ?? "the front plate"} and P2's on ${r.back.wall ?? "the back plate"}, each with a birdsmouth, and meet the ridge at their plumb cuts`] : [`P1's rafters sit on ${r.front.wall ?? "the low plate"} and ${r.back.wall ?? "the high plate"}, a birdsmouth on each`]),
    ...(members.some((m) => m.kind === "ceiling_joist") ? [`the ceiling joists sit on ${r.front.wall ?? "the front plate"} and ${r.back.wall ?? "the back plate"}, each beside a rafter`] : []),
    ...(members.some((m) => m.kind === "gable_stud") ? [`the gable studs stand on ${words([...new Set(r.ends.map((e) => e.wall))])} under the end rafters and the ridge`] : []),
    ...(members.some((m) => m.kind === "outrigger") ? ["the outriggers are housed into the end rafters and fixed to the first rafter inside"] : []),
    ...(members.some((m) => m.kind === "fly_rafter") ? [kind === "gable" ? "the fly rafters are carried by the ridge (run out to them) and the outriggers or fascia" : "the fly rafters are carried by the outriggers or fascias"] : []),
  ];
  const facts: RoofFacts = {
    roof: tag,
    kind: kind === "gable" ? "gable: two planes meeting at a ridge" : "skillion: one plane",
    geometry: `x runs along the eaves from the start (0) to the end (${r1(L)}), y across from the front (0) to the back (${r1(B)}), both to the outside of the wall frames; z up from the floor.${r.on ? ` It sits on the walls of ${r.on}.` : ""}`,
    measured: "Every length is long point to long point along the member. On a rafter, each cut's place is measured along its length from the long point of its tail; a birdsmouth's heel is where its seat meets its plumb cut, on the plate's outside top corner, and the set-out line runs through it.",
    outline_mm: { length: r1(L), width: r1(B) },
    planes,
    heights_mm: heights,
    ...(ri ? { ridge: `${sec([ri.D, ri.t])}, ${r1(members.find((m) => m.kind === "ridge")?.length ?? L)} long, its top at ${r1(g.ridgeTop!)} (${src("ridge")}); the rafters' plumb cuts meet its faces, ${r1(g.f.ridgeOff)} short of the set-out length to its centre` } : {}),
    set_out: `rafters ${sec([r.rafters.D, r.rafters.t])} at ${r1(r.rafters.S)} centres, set out from the ${r.rafters.setOut} (${src("set_out_from")}); an end rafter flush with each end; the first common's centre is ${r1(r.rafters.S)} from the set-out end`,
    rafter_centres_mm: centresOut,
    rafters,
    members: count,
    metres_by_section: [...bySec].map(([k, v]) => ({ section: k, metres: Math.round(v.metres * 100) / 100, members: v.members })),
    overhangs: {
      [kind === "gable" ? "eaves" : "low side"]: `${r1(r.eave)} level from the wall frame (${src("eave_overhang")})`,
      ...(kind === "skillion" ? { "high side": `${r1(r.high)} level from the wall frame (${src("high_overhang")})` } : {}),
      [kind === "gable" ? "gable ends" : "sides"]: r.verge.o > 0 ? `${r1(r.verge.o)} level from the end wall frame to the outside of the ${r.verge.fly ? "fly rafter" : "outriggers"}${r.verge.out ? `, outriggers ${sec([r.verge.out.D, r.verge.out.t])} at ${r1(r.verge.out.S)} up the slope` : ""}` : "none: the end rafters are flush with the end walls",
    },
    bears,
    ...(g.battenFamily && r.battens ? { battens: `${g.battenFamily.rows} rows of ${r1(r.battens.w)} x ${r1(r.battens.t)} at ${r1(r.battens.S)} centres (${g.battenFamily.per}), each ${r1(g.battenFamily.length)} long: counted, not modelled one by one, so the model stays within ${MAX_ROOF_PARTS} members` } : {}),
    ...(g.leftOut.length ? { left_out: g.leftOut } : {}),
    ...(g.results.length ? { overrides: g.results.sort((a, b) => a.n - b.n) } : {}),
    ...(g.warnings.length || (r.rafters && g.f.bird && g.f.bird.frac > 1 / 3) ? { warnings: [...g.warnings, ...(g.f.bird && g.f.bird.frac > 1 / 3 ? [`each birdsmouth cuts ${Math.round(g.f.bird.frac * 100)}% into the rafter's depth; how deep one may be is set by the framing rules (AS 1684) or the engineer`] : [])] } : {}),
    ...(r.assumed.length ? { assumed: r.assumed } : {}),
    parts: members.length,
  };
  return facts;
}

/* ---------------- a hip roof on an arrangement's walls ---------------- */

/** A hip roof on walls: a refusal naming its outline's edges ("edge 3") says each one's walls too ("edge 3 (W3)"). */
function wallWords(e: unknown, w: RoofInput): unknown {
  const s = hipSite(w);
  if (!s || !(e instanceof RoofError)) return e;
  const who = (k: string) => (s.sides[Number(k) - 1] ? `${k} (${s.sides[Number(k) - 1].walls.join(" and ")})` : k);
  const said = e.message.replace(/\b(edges?) (\d+(?:(?:, | and )\d+)*)/g, (_all, word: string, list: string) => `${word} ${list.replace(/\d+/g, who)}`);
  return said === e.message ? e : new RoofError(said);
}

/** Its plan point from a point in the roof's own frame. */
const onPlan = (s: { origin: P2; dir: P2 }, p: P2): P2 => [s.origin[0] + s.dir[0] * p[0] - s.dir[1] * p[1], s.origin[1] + s.dir[1] * p[0] + s.dir[0] * p[1]];

/** A hip roof made on walls: its facts say the outline as read from them, edge by edge, and the walls inside it. */
function onItsWalls(made: RoofMade, s: HipSite): RoofMade {
  const n = s.points.length;
  const edges = s.sides.map((x, i) => {
    const a = s.points[i], b = s.points[(i + 1) % n];
    return { edge: i + 1, walls: x.walls, from_mm: onPlan(s, a).map(r1) as P2, to_mm: onPlan(s, b).map(r1) as P2, length_mm: r1(Math.hypot(b[0] - a[0], b[1] - a[1])), plate_mm: x.z, width_mm: x.width };
  });
  const inside = s.inside.length ? ` ${words(s.inside)} ${s.inside.length > 1 ? "are" : "is"} inside the outline, so no edge bears on ${s.inside.length > 1 ? "them" : "it"}.` : "";
  const unused = s.others?.length ? ` Not named in around, so not read: ${words(s.others)}.` : "";
  const said = `Its outline is the outside of the walls of ${s.arrangement} as they stand, each corner where the two frames meet: ${edges.map((e) => `edge ${e.edge} on ${words(e.walls)} (${e.length_mm} long, plate ${e.plate_mm})`).join("; ")}. Each edge's plate is its wall's top and the plates are the walls' ${s.sides[0].width} thickness.${inside}${unused}`;
  made.facts.on_walls = { arrangement: s.arrangement, edges, inside: s.inside, ...(s.others?.length ? { not_read: s.others } : {}), said };
  made.facts.geometry = `${made.facts.geometry} It sits on the walls of ${s.arrangement}.`;
  made.payload.note = `${made.payload.note ?? ""}, on ${s.arrangement}`.slice(0, 200);
  return made;
}

/** A roof from its description (its style already in it): the model and its facts, or a sentence saying why not. */
export function makeRoofFrame(raw: unknown): RoofMade | { error: string; missing?: string[] } {
  try {
    const w = parseRoof(raw);
    const { r, missing } = resolveRoof(w);
    if (missing.length) return { error: `${w.tag} needs ${words(missing)}. Give ${missing.length > 1 ? "them" : "it"} on the roof or in its framing style, then try again.`, missing };
    return buildRoof(r);
  } catch (e) {
    if (e instanceof RoofError) return { error: e.message };
    throw e;
  }
}
export type { RoofStyle };

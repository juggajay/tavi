// Wall frames from a wall's description (the wall maker): studs, plates, noggings and each opening's framing at their
// real sizes, as one model, so a bot never places a stud by hand. Every member size comes from the wall's own input or
// its framing style; one that neither gives is asked for, never made up. Pure; millimetres.
//
// Geometry: the wall runs along +x from its start (x 0) to its end (x length); its thickness is y 0 to the stud depth
// (y 0 is the face on your right walking from start to end); z runs up from the underside of the bottom plate (the
// floor) to the top of the top plate (its height). An opening's offset is from the wall's start to the near side of
// its clear hole, and its width is that hole between the jack studs under the lintel (or, when said, between the full
// height jamb studs). Ids say what a member is and stay the same when the wall is made again: a stud on the set-out is
// "s1350" (1350 from the set-out end), an opening's members carry its tag ("D01-jamb-s1"), a nogging its row and
// the member on its start side ("n1-s450"). The owner's own changes (overrides) find their member by that id each time.
import { z } from "zod";
import type { Dim3, ModelMaterial, ModelPart, ModelPayload, RecipeValue, Vec3 } from "../shared/protocol.js";
import { MAX_DIMS, MAX_WALL_PARTS, WALL_RECIPE } from "../store/model.js";
import { ROOF_STYLE } from "./roof-input.js";
import { FLOOR_STYLE } from "./floor-frame.js";
import { STAIR_STYLE } from "./stair.js";
import { DECK_STYLE } from "./deck.js";
import { PERGOLA_STYLE } from "./pergola.js";
import { CEILING_MEMBERS } from "./ceiling-frame.js";

export const MIN_GAP = 20; // a stud on the set-out closer than this to another one is left out
export const MIN_BAY = 100; // a bay narrower than this gets no nogging (a stub between two close studs)
export const ENDS = ["through", "between", "free"] as const;
export type EndKind = (typeof ENDS)[number];
export const MEETS: Record<EndKind, string> = { through: "runs through", between: "fits between", free: "free end" };
const MATERIALS = ["pine", "hardwood", "oak", "walnut", "ply", "mdf", "steel", "concrete", "plain"] as const;
const EPS = 1e-6;

/* ---------------- what a wall and a style take ---------------- */

const num = (lo: number, hi: number, unit = " mm") => z.number({ error: "must be a number" }).refine(Number.isFinite, "must be a number").refine((v) => v >= lo && v <= hi, `must be from ${lo} to ${hi.toLocaleString("en-AU")}${unit}`);
const whole = (lo: number, hi: number) => z.number({ error: "must be a whole number" }).int("must be a whole number").min(lo, `must be ${lo} at least`).max(hi, `must be ${hi} at most`);
const SEC = z.tuple([num(19, 600), num(10, 300)], { error: "must be [depth, thickness] in mm, such as [90, 45]" });
const TAG = z.string({ error: "must be a short name such as W1 or D01" }).trim().min(1, "must be a short name such as W1 or D01").max(12, "is 12 characters at most").regex(/^[\w.-]+$/, "uses letters, numbers, dots and dashes only");
const MEMBER = z.object({ size: SEC, pieces: whole(1, 6).optional(), on: z.enum(["edge", "flat"], { error: 'on is "edge" or "flat"' }).optional() }, { error: "must be { size: [depth, thickness], pieces, on: edge or flat }" });
const PLATES = z.object({ count: whole(1, 4), thickness: num(10, 150) }, { error: "must be { count, thickness }" });
const NOGGINGS = z.object({ rows: whole(0, 6).optional(), heights: z.array(num(1, 6000)).max(6, "takes 6 rows at most").optional(), size: SEC.optional(), staggered: z.boolean().optional() }, { error: "must be { rows or heights, size, staggered }" });
const END = z.object({ meets: z.enum(ENDS, { error: 'meets is "through", "between" or "free"' }).optional(), studs: whole(1, 6).optional() }, { error: "must be { meets, studs }" });
const OPENING = z.object({
  tag: TAG,
  offset: num(0, 30000),
  width: num(100, 12000),
  height: num(100, 6000),
  sill: num(0, 6000),
  width_is: z.enum(["clear", "between_jambs"], { error: 'width_is is "clear" or "between_jambs"' }).optional(),
  lintel: MEMBER.optional(),
  jamb_studs: whole(0, 4).optional(),
  jack_studs: whole(0, 4).optional(),
  sill_trimmer: MEMBER.optional(),
  from: z.string().max(80).optional(),
});
const JUNCTION = z.object({ at: num(0, 30000), width: num(19, 600).optional(), studs: whole(1, 6).optional(), wall: TAG.optional() });
const OVERRIDE = z.object({ do: z.enum(["move", "double", "remove", "add"], { error: 'do is "move", "double", "remove" or "add"' }), member: z.string().max(40).optional(), by: num(-30000, 30000).optional(), side: z.enum(["start", "end"], { error: 'side is "start" or "end"' }).optional(), at: num(0, 30000).optional() });
const SHARED = {
  studs: SEC.optional(),
  spacing: num(100, 1200).optional(),
  set_out_from: z.enum(["start", "end"], { error: 'set_out_from is "start" or "end"' }).optional(),
  bottom_plates: PLATES.optional(),
  top_plates: PLATES.optional(),
  noggings: NOGGINGS.optional(),
  material: z.enum(MATERIALS, { error: `material is one of ${MATERIALS.join(", ")}` }).optional(),
};
export const STYLE = z.object({
  name: z.string().trim().min(1, "needs a name").max(40, "a name is 40 characters at most"),
  from: z.string().max(80).optional(),
  ...SHARED,
  corners: z.object({ through: whole(1, 6).optional(), between: whole(1, 6).optional(), free: whole(1, 6).optional(), junction: whole(1, 6).optional() }).optional(),
  jamb_studs: whole(0, 4).optional(),
  jack_studs: z.union([whole(0, 4), z.array(z.object({ up_to: num(1, 12000), count: whole(0, 4) })).min(1).max(8)], { error: "must be a number, or a list of { up_to, count } by opening width" }).optional(),
  sill_trimmer: MEMBER.optional(),
  width_is: z.enum(["clear", "between_jambs"], { error: 'width_is is "clear" or "between_jambs"' }).optional(),
  lintels: z.array(z.object({ up_to: num(1, 12000), size: SEC, pieces: whole(1, 6).optional(), on: z.enum(["edge", "flat"]).optional() })).max(12, "takes 12 rows at most").optional(),
  // the job's roof members, for the roof maker (roof-frame.ts); a wall doesn't read them
  roof: ROOF_STYLE.optional(),
  floor: FLOOR_STYLE.optional(),
  stair: STAIR_STYLE.optional(),
  deck: DECK_STYLE.optional(),
  pergola: PERGOLA_STYLE.optional(),
  ceiling: z.object(CEILING_MEMBERS).strict().optional(),
});
export const WALL = z.object({
  tag: TAG,
  title: z.string().max(120).optional(),
  length: num(100, 30000),
  height: num(300, 6000),
  ...SHARED,
  start: END.optional(),
  end: END.optional(),
  junctions: z.array(JUNCTION).max(8, "takes 8 junctions at most").optional(),
  openings: z.array(OPENING).max(16, "takes 16 openings at most").optional(),
  outside: z.enum(["right", "left"], { error: 'outside is "right" or "left"' }).optional(),
  style: STYLE.optional(),
  overrides: z.array(OVERRIDE).max(60, "takes 60 changes at most").optional(),
  from: z.string().max(80).optional(),
});
export type WallStyle = z.infer<typeof STYLE>;
export type WallInput = z.infer<typeof WALL>;
export type OpeningInput = z.infer<typeof OPENING>;
export type Override = z.infer<typeof OVERRIDE>;
type Member = z.infer<typeof MEMBER>;
const KEYS = { wall: Object.keys(WALL.shape), opening: Object.keys(OPENING.shape), style: Object.keys(STYLE.shape) };

/** A wall that can't be made, in one sentence naming the wall or opening. */
export class WallError extends Error {}
const refuse = (why: string): never => {
  throw new WallError(why);
};
const r1 = (v: number) => Math.round(v * 10) / 10;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r0 = (v: number) => String(Math.round(v));
export const words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));
export const memberText = (m: Member) => `${(m.pieces ?? 1) > 1 ? `${m.pieces}/` : ""}${m.size[0]} x ${m.size[1]}${m.on ? ` on ${m.on}` : ""}`;

/** Read a wall (or a style) the bot gave: a plain sentence for the first thing wrong, naming where. */
function parse<T>(schema: z.ZodType<T>, raw: unknown, kind: "wall" | "style"): T {
  const o = (raw ?? {}) as Record<string, unknown>;
  const who = typeof o.tag === "string" && o.tag.trim() ? o.tag.trim() : typeof o.name === "string" && o.name.trim() ? o.name.trim() : kind === "wall" ? "The wall" : "The style";
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) refuse(`${who}: give it as a group of named values.`);
  const extra = Object.keys(o).filter((k) => !KEYS[kind].includes(k));
  if (extra.length) refuse(`${who}: "${extra[0]}" isn't something a ${kind === "wall" ? "wall" : "framing style"} takes. It takes ${words(KEYS[kind])}.`);
  if (kind === "wall" && Array.isArray(o.openings))
    for (const op of o.openings as Record<string, unknown>[]) {
      const bad = op && typeof op === "object" ? Object.keys(op).filter((k) => !KEYS.opening.includes(k)) : [];
      if (bad.length) refuse(`${who}, opening ${String(op.tag ?? "")}: "${bad[0]}" isn't something an opening takes. It takes ${words(KEYS.opening)}.`);
    }
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  const i = r.error.issues[0], p = i.path;
  let where = who;
  if (p[0] === "openings" && typeof p[1] === "number") {
    const t = (o.openings as Record<string, unknown>[])?.[p[1]]?.tag;
    where += `, opening ${typeof t === "string" && t ? t : p[1] + 1}${p.length > 2 ? ` (${p.slice(2).join(" ")})` : ""}`;
  } else if (p.length) where += ` (${p.map(String).join(" ")})`;
  return refuse(`${where}: ${i.message}.`);
}
export const parseStyle = (raw: unknown) => parse(STYLE, raw, "style");
export const parseWall = (raw: unknown) => parse(WALL, raw, "wall");

/* ---------------- resolving: the wall's own facts, then its style ---------------- */

export type Opening = OpeningInput & { kind: "door" | "window"; jambs: number; jacks: number; lintelM: Member; sillM?: Member; widthIs: "clear" | "between_jambs"; a: number; b: number; head: number; src: Record<string, string> };
export type Resolved = {
  w: WallInput;
  t: number; D: number; s: number; setOut: "start" | "end";
  bottom: { count: number; thickness: number }; top: { count: number; thickness: number };
  nog: { heights: number[]; size?: [number, number]; staggered: boolean };
  ends: { start: number; end: number };
  junctions: { at: number; width: number; studs: number; wall?: string }[];
  openings: Opening[];
  material: ModelMaterial; outside: "right" | "left";
  /** Where each value came from: "given", "style <name>" or "assumed". */
  from: Record<string, string>;
  assumed: string[];
};

/** Everything the wall needs, from its own input first and then its style; what neither gives is listed, not guessed. */
export function resolveWall(w: WallInput): { r: Resolved; missing: string[]; refused: string[] } {
  // missing: asked for together; refused: a table that doesn't reach (kept apart so the table he checks still shows the wall)
  const st = w.style, missing: string[] = [], refused: string[] = [], from: Record<string, string> = {}, assumed: string[] = [];
  const styleWord = st ? `style ${st.name}` : "";
  function pick<T>(key: string, own: T | undefined, styled: T | undefined, need: string | null): T | undefined {
    if (own !== undefined) return ((from[key] = "given"), own);
    if (styled !== undefined) return ((from[key] = styleWord), styled);
    if (need) missing.push(need);
    return undefined;
  }
  const studs = pick("studs", w.studs, st?.studs, "the stud size") ?? [90, 45];
  const [D, t] = studs;
  const s = pick("spacing", w.spacing, st?.spacing, "the stud spacing") ?? 450;
  let setOut = pick("set_out_from", w.set_out_from, st?.set_out_from, null);
  if (!setOut) ((setOut = "start"), (from.set_out_from = "assumed"), assumed.push("the studs are set out from the wall's start"));
  const bottom = pick("bottom_plates", w.bottom_plates, st?.bottom_plates, "the bottom plates (how many and how thick)") ?? { count: 1, thickness: 45 };
  const top = pick("top_plates", w.top_plates, st?.top_plates, "the top plates (how many and how thick)") ?? { count: 2, thickness: 45 };
  const nogIn = pick("noggings", w.noggings, st?.noggings, "the nogging rows (rows 0 if there are none)");
  const heights = nogIn?.heights?.length ? [...nogIn.heights] : [];
  const rows = heights.length ? 0 : (nogIn?.rows ?? 0);
  const zb = bottom.count * bottom.thickness, zt = w.height - top.count * top.thickness;
  for (let i = 1; i <= rows; i++) heights.push(r1(zb + ((zt - zb) * i) / (rows + 1)));
  // a wall's own noggings without a size take the style's size; neither: asked for
  const nogSize = heights.length ? (nogIn?.size ?? (w.noggings && st?.noggings?.size) ?? undefined) : undefined;
  if (heights.length && !nogSize) missing.push("the nogging size");
  let material = pick("material", w.material, st?.material, null);
  if (!material) ((material = "pine"), (from.material = "assumed"), assumed.push("the timber is shown as pine"));
  const end = (which: "start" | "end", e: WallInput["start"]) => {
    if (e?.studs !== undefined) return ((from[which] = "given"), e.studs);
    const n = e?.meets ? st?.corners?.[e.meets] : undefined;
    if (n !== undefined) return ((from[which] = styleWord), n);
    missing.push(e?.meets ? `how many studs make up the ${which} (it ${MEETS[e.meets]})` : `how the ${which} is made up (it runs through, fits between or is free, and how many studs)`);
    return 1;
  };
  const ends = { start: end("start", w.start), end: end("end", w.end) };
  const junctions = (w.junctions ?? []).map((j) => {
    const studs = j.studs ?? st?.corners?.junction;
    if (studs === undefined) missing.push(`how many studs take the junction at ${r1(j.at)}${j.wall ? ` (${j.wall})` : ""}`);
    return { at: j.at, width: j.width ?? D, studs: studs ?? 2, wall: j.wall };
  });
  const tags = new Set<string>();
  const openings: Opening[] = (w.openings ?? []).map((o) => {
    if (tags.has(o.tag.toLowerCase())) refuse(`${w.tag}: two openings are called ${o.tag}; give each its own tag.`);
    tags.add(o.tag.toLowerCase());
    const of: Record<string, string> = {};
    const own = <T>(key: string, v: T | undefined, styled: T | undefined, need: string | null) => {
      if (v !== undefined) return ((of[key] = "given"), v);
      if (styled !== undefined) return ((of[key] = styleWord), styled);
      if (need) missing.push(need);
      return undefined;
    };
    const widthIs = own("width_is", o.width_is, st?.width_is, null) ?? ((of.width_is = "the usual meaning"), "clear" as const);
    const jambs = own("jamb_studs", o.jamb_studs, st?.jamb_studs, `how many jamb studs go each side of ${o.tag}`) ?? 1;
    let jacks = o.jack_studs;
    if (jacks !== undefined) of.jack_studs = "given";
    else if (typeof st?.jack_studs === "number") ((jacks = st.jack_studs), (of.jack_studs = styleWord));
    const clearGuess = widthIs === "clear" ? o.width : o.width - 2 * (jacks ?? 1) * t;
    if (jacks === undefined && Array.isArray(st?.jack_studs)) {
      const row = [...st.jack_studs].sort((p, q) => p.up_to - q.up_to).find((x) => clearGuess <= x.up_to + EPS);
      if (!row) refused.push(`${w.tag}: ${o.tag} is ${r1(clearGuess)} wide, but the jack stud table in ${styleWord} only goes up to ${r1(Math.max(...st.jack_studs.map((x) => x.up_to)))}; say how many jack studs go each side of ${o.tag}.`);
      ((jacks = row?.count ?? 1), (of.jack_studs = row ? styleWord : "refused"));
    }
    if (jacks === undefined) ((jacks = 1), missing.push(`how many jack studs go each side of ${o.tag}`));
    const clear = widthIs === "clear" ? o.width : o.width - 2 * jacks * t;
    if (clear < 50) refuse(`${w.tag}: ${o.tag} is ${r1(o.width)} between its jamb studs, which leaves no hole once its jack studs are in.`);
    let lintelM = o.lintel;
    if (lintelM) of.lintel = "given";
    else if (st?.lintels?.length) {
      const row = [...st.lintels].sort((p, q) => p.up_to - q.up_to).find((x) => clear <= x.up_to + EPS);
      if (!row) refused.push(`${w.tag}: ${o.tag} is ${r1(clear)} wide, but the lintel table in ${styleWord} only goes up to ${r1(Math.max(...st.lintels.map((x) => x.up_to)))}; give ${o.tag} its own lintel size.`);
      if (row) ((lintelM = { size: row.size, pieces: row.pieces, on: row.on }), (of.lintel = styleWord));
      else of.lintel = "refused";
    } else missing.push(`a lintel size for ${o.tag}`);
    const kind = o.sill > 0 ? ("window" as const) : ("door" as const);
    const sillM = kind === "window" ? own("sill_trimmer", o.sill_trimmer, st?.sill_trimmer, `a sill trimmer size for ${o.tag}`) : undefined;
    const a = widthIs === "clear" ? o.offset : o.offset + jacks * t;
    return { ...o, kind, jambs, jacks, lintelM: lintelM ?? { size: [140, 45], pieces: 1 }, sillM, widthIs, a, b: a + clear, head: o.sill + o.height, src: of };
  });
  const outside = w.outside ?? "right";
  return { r: { w, t, D, s, setOut, bottom, top, nog: { heights, size: nogSize, staggered: !!nogIn?.staggered }, ends, junctions, openings, material, outside, from, assumed }, missing, refused };
}

/* ---------------- building ---------------- */

type Kind = "end" | "junction" | "common" | "jamb" | "jack" | "short" | "added" | "double";
type Stud = { id: string; name: string; kind: Kind; x0: number; x1: number; z0: number; z1: number; zone?: [number, number]; tag?: string };
type Flat = { id: string; name: string; x0: number; x1: number; y0: number; y1: number; z0: number; z1: number; tag?: string; kind: "plate" | "lintel" | "sill" | "nogging" };
export type OverrideResult = { n: number; what: string; result: string };
export type WallFacts = {
  wall: string;
  size_mm: { length: number; height: number; thickness: number };
  geometry: string;
  set_out: string;
  width_means: string;
  ends: Record<string, string>;
  junctions?: string[];
  members: Record<string, number>;
  stud_centres_mm: Record<string, number>;
  openings: { tag: string; kind: string; clear_hole_mm: [number, number]; width: number; height: number; sill: number; head: number; lintel: string; framing: string; members: string[] }[];
  noggings: string;
  left_out?: string[];
  overrides?: OverrideResult[];
  assumed?: string[];
  parts: number;
};
export type WallMade = { payload: ModelPayload; facts: WallFacts; resolved: Resolved };

const kindName: Record<Kind, string> = { end: "End stud", junction: "Junction stud", common: "Stud", jamb: "Jamb stud", jack: "Jack stud", short: "Short stud", added: "Stud", double: "Stud" };
const describeOverride = (o: Override) =>
  o.do === "move" ? `move ${o.member ?? "?"} ${r1(Math.abs(o.by ?? 0))} toward the ${(o.by ?? 0) >= 0 ? "end" : "start"}` : o.do === "double" ? `double ${o.member ?? "?"} on its ${o.side ?? "end"} side` : o.do === "remove" ? `take out ${o.member ?? "?"}` : `add a stud at ${r1(o.at ?? 0)}`;

/** Build the wall from what resolveWall found (a missing size has already stopped it). Refusals are one sentence. */
export function buildWall(r: Resolved): WallMade {
  const { w, t, D, s } = r, L = w.length, H = w.height, tag = w.tag;
  const zb = r.bottom.count * r.bottom.thickness, zt = H - r.top.count * r.top.thickness;
  if (zt - zb < 300) refuse(`${tag}: the plates take ${r1(zb + H - zt)} of its ${r1(H)} height, which leaves less than 300 for the studs.`);
  if (s < t + MIN_GAP) refuse(`${tag}: studs ${r1(t)} thick at ${r1(s)} centres would nearly touch; the spacing needs to be ${r1(t + MIN_GAP)} at least.`);
  if ((r.ends.start + r.ends.end) * t > L - EPS) refuse(`${tag}: its ${r.ends.start + r.ends.end} end studs take more than its ${r1(L)} length.`);
  const yOf = (across: number) => (r.outside === "right" ? [0, across] : [D - across, D]);
  const studs: Stud[] = [], flats: Flat[] = [], leftOut: string[] = [];
  const stud = (id: string, kind: Kind, x0: number, z0: number, z1: number, extra: Partial<Stud> = {}) => studs.push({ id, name: kindName[kind], kind, x0: r3(x0), x1: r3(x0 + t), z0: r3(z0), z1: r3(z1), ...extra });
  for (let i = 0; i < r.ends.start; i++) stud(`start${i + 1}`, "end", i * t, zb, zt);
  for (let i = 0; i < r.ends.end; i++) stud(`end${i + 1}`, "end", L - (i + 1) * t, zb, zt);
  const ends = [{ name: "the studs at its start", x0: 0, x1: r.ends.start * t }, { name: "the studs at its end", x0: L - r.ends.end * t, x1: L }];
  for (const j of r.junctions) {
    const x0 = j.at + (j.width - j.studs * t) / 2, x1 = x0 + j.studs * t, what = `the junction at ${r1(j.at)}${j.wall ? ` (${j.wall})` : ""}`;
    if (x0 < -EPS || x1 > L + EPS) refuse(`${tag}: ${what} runs past the wall, which is ${r1(L)} long.`);
    for (const e of ends) if (x0 < e.x1 - EPS && x1 > e.x0 + EPS) refuse(`${tag}: ${what} overlaps ${e.name}.`);
    for (let i = 0; i < j.studs; i++) stud(`j${r0(j.at)}-${i + 1}`, "junction", x0 + i * t, zb, zt);
    ends.push({ name: what, x0, x1 });
  }
  // openings: the hole a..b, jack studs beside it under the lintel, jamb studs outside them full height
  const ops = [...r.openings].sort((p, q) => p.a - q.a).map((o) => {
    const [ld, lt] = o.lintelM.size, lp = o.lintelM.pieces ?? 1, edge = (o.lintelM.on ?? "edge") === "edge";
    const lUp = edge ? ld : lp * lt, lAcross = edge ? lp * lt : ld;
    const ls = o.a - o.jacks * t, le = o.b + o.jacks * t, z0 = ls - o.jambs * t, z1 = le + o.jambs * t;
    if (lAcross > D + EPS) refuse(`${tag}: ${o.tag}'s lintel is ${r1(lAcross)} across the wall, wider than the ${r1(D)} studs.`);
    if (o.head + lUp > zt + EPS) refuse(`${tag}: ${o.tag}'s head at ${r1(o.head)} and its ${r1(lUp)} lintel reach ${r1(o.head + lUp)}, above the underside of the top plate at ${r1(zt)}.`);
    let sUp = 0;
    if (o.sillM) {
      const [sd, sth] = o.sillM.size, sp = o.sillM.pieces ?? 1, sEdge = o.sillM.on === "edge";
      sUp = sEdge ? sd : sp * sth;
      const sAcross = sEdge ? sp * sth : sd;
      if (sAcross > D + EPS) refuse(`${tag}: ${o.tag}'s sill trimmer is ${r1(sAcross)} across the wall, wider than the ${r1(D)} studs.`);
      if (o.sill - sUp < zb - EPS) refuse(`${tag}: ${o.tag}'s sill at ${r1(o.sill)} leaves no room for its ${r1(sUp)} sill trimmer above the bottom plate (the sill needs to be ${r1(zb + sUp)} at least).`);
    }
    if (z0 < -EPS) refuse(`${tag}: ${o.tag}'s framing starts ${r1(-z0)} before the wall's start; its offset needs to be ${r1(o.offset - z0)} at least.`);
    if (z1 > L + EPS) refuse(`${tag}: ${o.tag}'s framing runs ${r1(z1 - L)} past the wall's end (it reaches ${r1(z1)}; the wall is ${r1(L)} long).`);
    for (const e of ends) if (z0 < e.x1 - EPS && z1 > e.x0 + EPS) refuse(`${tag}: ${o.tag}'s jamb studs would overlap ${e.name} by ${r1(Math.min(z1, e.x1) - Math.max(z0, e.x0))}; move it or say how that end is framed.`);
    return { o, ls, le, z0, z1, lUp, lAcross, sUp, edge, lp, ld, lt };
  });
  ops.forEach((p, i) => {
    const q = ops[i + 1];
    if (!q) return;
    if (q.o.a < p.o.b - EPS) refuse(`${tag}: ${p.o.tag} and ${q.o.tag} overlap.`);
    if (q.z0 < p.z1 - EPS) refuse(`${tag}: ${p.o.tag} and ${q.o.tag} are too close: their jamb studs would overlap by ${r1(p.z1 - q.z0)}.`);
  });
  for (const p of ops) {
    const { o } = p, zone: [number, number] = [p.z0, p.z1];
    for (let i = 0; i < o.jambs; i++) (stud(`${o.tag}-jamb-s${i + 1}`, "jamb", p.ls - (i + 1) * t, zb, zt, { tag: o.tag }), stud(`${o.tag}-jamb-e${i + 1}`, "jamb", p.le + i * t, zb, zt, { tag: o.tag }));
    for (let i = 0; i < o.jacks; i++) (stud(`${o.tag}-jack-s${i + 1}`, "jack", o.a - (i + 1) * t, zb, o.head, { tag: o.tag, zone }), stud(`${o.tag}-jack-e${i + 1}`, "jack", o.b + i * t, zb, o.head, { tag: o.tag, zone }));
    const [ly0, ly1] = yOf(p.lAcross);
    for (let k = 0; k < p.lp; k++)
      flats.push({ id: `${o.tag}-lintel${k + 1}`, name: `Lintel ${o.tag}`, kind: "lintel", tag: o.tag, x0: p.ls, x1: p.le, ...(p.edge ? { y0: ly0 + k * p.lt, y1: ly0 + (k + 1) * p.lt, z0: o.head, z1: o.head + p.ld } : { y0: ly0, y1: ly1, z0: o.head + k * p.lt, z1: o.head + (k + 1) * p.lt }) });
    if (o.sillM) {
      const [sd, sth] = o.sillM.size, sp = o.sillM.pieces ?? 1, sEdge = o.sillM.on === "edge", [sy0] = yOf(sEdge ? sp * sth : sd);
      for (let k = 0; k < sp; k++)
        flats.push({ id: `${o.tag}-sill${k + 1}`, name: `Sill trimmer ${o.tag}`, kind: "sill", tag: o.tag, x0: o.a, x1: o.b, ...(sEdge ? { y0: sy0 + k * sth, y1: sy0 + (k + 1) * sth, z0: o.sill - sd, z1: o.sill } : { y0: sy0, y1: sy0 + sd, z0: o.sill - (k + 1) * sth, z1: o.sill - k * sth }) });
    }
  }
  const above = (p: (typeof ops)[number]) => ({ z0: p.o.head + p.lUp, z1: zt, x0: p.ls, x1: p.le });
  const below = (p: (typeof ops)[number]) => (p.o.sillM ? { z0: zb, z1: p.o.sill - p.sUp, x0: p.o.a, x1: p.o.b } : null);
  // the studs on the set-out: centres at the spacing from the set-out end; over and under an opening, short studs
  const fixed = studs.filter((x) => x.kind === "end" || x.kind === "junction");
  for (let k = 1; k * s < L; k++) {
    const c = k * s, x = r.setOut === "start" ? c : L - c, x0 = x - t / 2, x1 = x + t / 2, id = `s${r0(c)}`;
    const near = fixed.find((m) => x0 < m.x1 + MIN_GAP && x1 > m.x0 - MIN_GAP);
    if (x0 < 0 || x1 > L || near) {
      leftOut.push(`${id} (centre ${r1(x)} from the start): it would sit on or right beside the ${near ? near.name.toLowerCase() : "end studs"}`);
      continue;
    }
    const p = ops.find((q) => x0 < q.z1 + MIN_GAP && x1 > q.z0 - MIN_GAP);
    if (!p) {
      stud(id, "common", x0, zb, zt);
      continue;
    }
    let used = false;
    const up = above(p), down = below(p);
    if (x0 >= up.x0 + MIN_GAP - EPS && x1 <= up.x1 - MIN_GAP + EPS && up.z1 - up.z0 >= MIN_GAP) ((used = true), stud(`${p.o.tag}-above${r0(c)}`, "short", x0, up.z0, up.z1, { tag: p.o.tag, zone: [up.x0, up.x1] }));
    if (down && x0 >= down.x0 + MIN_GAP - EPS && x1 <= down.x1 - MIN_GAP + EPS && down.z1 - down.z0 >= MIN_GAP) ((used = true), stud(`${p.o.tag}-below${r0(c)}`, "short", x0, down.z0, down.z1, { tag: p.o.tag, zone: [down.x0, down.x1] }));
    if (!used) leftOut.push(`${id} (centre ${r1(x)} from the start): it would sit on ${p.o.tag}'s jamb or jack studs`);
  }
  // the owner's own changes, in order; one that no longer fits is said, and the rest still go on
  const results: OverrideResult[] = [];
  const nogOverrides: [number, Override][] = [];
  const clear = (x0: number, x1: number, z0: number, z1: number, not?: Stud) => {
    if (x0 < -EPS || x1 > L + EPS) return "it would go past the end of the wall";
    const hit = studs.find((m) => m !== not && x0 < m.x1 - EPS && x1 > m.x0 + EPS && z0 < m.z1 - EPS && z1 > m.z0 + EPS);
    return hit ? `it would overlap ${hit.id} (${hit.name.toLowerCase()})` : null;
  };
  const fullFits = (x0: number, x1: number, not?: Stud) => {
    const p = ops.find((q) => x0 < q.z1 - EPS && x1 > q.z0 + EPS);
    return p ? `it would land in ${p.o.tag}` : clear(x0, x1, zb, zt, not);
  };
  const within = (m: Stud, x0: number, x1: number) => (m.zone && (x0 < m.zone[0] - EPS || x1 > m.zone[1] + EPS) ? `it would go outside the space ${m.tag ? `over or under ${m.tag}` : "it is in"}` : null);
  (w.overrides ?? []).forEach((o, i) => {
    const n = i + 1, what = describeOverride(o), say = (result: string) => results.push({ n, what, result });
    if (o.do === "add") {
      if (o.at === undefined) return say("not done: say where, as at (the stud's centre from the wall's start)");
      const x0 = o.at - t / 2, why = fullFits(x0, x0 + t);
      return why ? say(`no longer fits: ${why}`) : (stud(`a${r0(o.at)}`, "added", x0, zb, zt), say("done"));
    }
    if (!o.member) return say("not done: say which member, by its id");
    if (/^n\d+-/.test(o.member)) return o.do === "remove" ? void nogOverrides.push([n, o]) : say("not done: a nogging can only be taken out");
    const m = studs.find((x) => x.id === o.member);
    if (!m) return say(flats.some((f) => f.id === o.member) ? `not done: ${o.member} is part of ${o.member.includes("lintel") || o.member.includes("sill") ? "an opening; change the opening instead" : "the plates, which stay"}` : `no longer fits: there's no ${o.member} now`);
    if (o.do === "remove") {
      if (m.kind === "jamb" || m.kind === "jack") return say(`not done: ${m.id} frames ${m.tag}; change the opening instead`);
      studs.splice(studs.indexOf(m), 1);
      return say("done");
    }
    if (o.do === "move") {
      if (!["common", "short", "added", "double"].includes(m.kind)) return say(`not done: ${m.id} is ${m.kind === "end" || m.kind === "junction" ? `${m.kind === "end" ? "an" : "a"} ${m.name.toLowerCase()}, which stays where the wall's make-up puts it` : `part of ${m.tag}'s framing; change the opening instead`}`);
      const by = o.by ?? 0, x0 = m.x0 + by, x1 = m.x1 + by;
      const why = within(m, x0, x1) ?? (m.kind === "short" ? clear(x0, x1, m.z0, m.z1, m) : fullFits(x0, x1, m));
      if (why) return say(`no longer fits: ${why}`);
      ((m.x0 = r3(x0)), (m.x1 = r3(x1)));
      return say("done");
    }
    if (m.kind === "jamb" || m.kind === "jack") return say(`not done: ${m.id} frames ${m.tag}; change its ${m.kind} studs instead`);
    const side = o.side ?? "end", x0 = side === "end" ? m.x1 : m.x0 - t, x1 = x0 + t;
    const why = within(m, x0, x1) ?? (m.z0 > zb + EPS || m.z1 < zt - EPS ? clear(x0, x1, m.z0, m.z1) : fullFits(x0, x1));
    if (why) return say(`no longer fits: ${why}`);
    let id = `${m.id}-dbl`.slice(0, 40);
    for (let k = 2; studs.some((x) => x.id === id); k++) id = `${m.id}-dbl${k}`.slice(0, 40);
    studs.push({ ...m, id, kind: m.kind === "short" ? "short" : "double", name: m.kind === "short" ? m.name : "Stud", x0: r3(x0), x1: r3(x1) });
    return say("done");
  });
  // noggings: in each bay between members that cover the row's height, unless an opening, lintel or sill is there
  const [nd, nt] = r.nog.size ?? [D, t];
  if (r.nog.heights.length && nd > D + EPS) refuse(`${tag}: the ${r1(nd)} noggings are deeper than the ${r1(D)} studs.`);
  const blocks = ops.flatMap((p) => [{ x0: p.o.a, x1: p.o.b, z0: p.o.sill, z1: p.o.head }, { x0: p.ls, x1: p.le, z0: p.o.head, z1: p.o.head + p.lUp }, ...(p.o.sillM ? [{ x0: p.o.a, x1: p.o.b, z0: p.o.sill - p.sUp, z1: p.o.sill }] : [])]);
  const [ny0, ny1] = yOf(nd);
  const nogRows = new Map<string, number>();
  let nogCount = 0;
  [...r.nog.heights].sort((p, q) => p - q).forEach((h, ri) => {
    const lo = h - nt / 2 - (r.nog.staggered ? nt / 2 : 0), hi = h + nt / 2 + (r.nog.staggered ? nt / 2 : 0);
    if (lo < zb - EPS || hi > zt + EPS) refuse(`${tag}: the nogging row at ${r1(h)} would run into the ${lo < zb ? "bottom" : "top"} plate; it needs to be between ${r1(zb + (hi - lo) / 2)} and ${r1(zt - (hi - lo) / 2)}.`);
    const covers = (m: Stud, z0: number, z1: number) => m.z0 <= z0 + EPS && m.z1 >= z1 - EPS;
    const z0 = h - nt / 2, z1 = h + nt / 2;
    const there = studs.filter((m) => m.z0 < z1 - EPS && m.z1 > z0 + EPS).sort((p, q) => p.x0 - q.x0);
    let bay = 0;
    for (let i = 0; i + 1 < there.length; i++) {
      const p = there[i], q = there[i + 1], x0 = p.x1, x1 = q.x0;
      if (x1 - x0 < MIN_BAY || !covers(p, z0, z1) || !covers(q, z0, z1)) continue;
      let shift = r.nog.staggered ? (bay % 2 ? nt / 2 : -nt / 2) : 0;
      const free = (sh: number) => covers(p, z0 + sh, z1 + sh) && covers(q, z0 + sh, z1 + sh) && !blocks.some((b) => x0 < b.x1 - EPS && x1 > b.x0 + EPS && z0 + sh < b.z1 - EPS && z1 + sh > b.z0 + EPS);
      if (!free(shift)) shift = 0;
      if (!free(shift)) continue;
      bay++;
      const nog = { id: `n${ri + 1}-${p.id}`.slice(0, 40), name: "Nogging", kind: "nogging" as const, x0, x1, y0: ny0, y1: ny1, z0: r3(z0 + shift), z1: r3(z1 + shift) };
      const overlap = flats.find((f) => f.kind === "nogging" && nog.x0 < f.x1 - EPS && nog.x1 > f.x0 + EPS && nog.z0 < f.z1 - EPS && nog.z1 > f.z0 + EPS);
      if (overlap) refuse(`${tag}: the nogging rows at ${r1(nogRows.get(overlap.id)!)} and ${r1(h)} overlap; move one row farther apart.`);
      flats.push(nog);
      nogRows.set(nog.id, h);
      nogCount++;
    }
  });
  for (const [n, o] of nogOverrides) {
    const i = flats.findIndex((f) => f.id === o.member);
    if (i < 0) results.push({ n, what: describeOverride(o), result: `no longer fits: there's no ${o.member} now` });
    else (flats.splice(i, 1), nogCount--, results.push({ n, what: describeOverride(o), result: "done" }));
  }
  results.sort((p, q) => p.n - q.n);
  for (let i = 0; i < r.bottom.count; i++) flats.push({ id: `bp${i + 1}`, name: "Bottom plate", kind: "plate", x0: 0, x1: L, y0: 0, y1: D, z0: i * r.bottom.thickness, z1: (i + 1) * r.bottom.thickness });
  for (let i = 0; i < r.top.count; i++) flats.push({ id: `tp${i + 1}`, name: "Top plate", kind: "plate", x0: 0, x1: L, y0: 0, y1: D, z0: zt + i * r.top.thickness, z1: zt + (i + 1) * r.top.thickness });

  // the parts: plates first, then the studs along the wall, then each opening's lintel and sill, then the noggings
  // pulled apart, the plates lift off, and an opening's framing and the noggings come out past the outside face
  const pull = (k: number): Vec3 => [0, (r.outside === "right" ? -1 : 1) * D * 3 * k, 0];
  const part = (id: string, name: string, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, grain: "x" | "z", apart?: Vec3): ModelPart => ({
    id, name, material: r.material, grain, stock: { type: "box", size: [r3(x1 - x0), r3(y1 - y0), r3(z1 - z0)] }, at: [r3(x0), r3(y0), r3(z0)], ...(apart ? { apart } : {}),
  });
  const sorted = [...studs].sort((p, q) => p.x0 - q.x0 || p.z0 - q.z0);
  const plates = flats.filter((f) => f.kind === "plate"), opening = flats.filter((f) => f.kind === "lintel" || f.kind === "sill"), nogs = flats.filter((f) => f.kind === "nogging"); // row by row, along the wall
  const parts: ModelPart[] = [
    ...plates.map((f) => part(f.id, f.name, f.x0, f.x1, f.y0, f.y1, f.z0, f.z1, "x", f.z0 < zb ? [0, 0, -250 - f.z0 * 2] : [0, 0, 250 + (f.z0 - zt) * 2])),
    ...sorted.map((m) => part(m.id, m.name, m.x0, m.x1, 0, D, m.z0, m.z1, "z", m.kind === "jack" || m.kind === "short" ? pull(0.6) : undefined)),
    ...opening.map((f) => part(f.id, f.name, f.x0, f.x1, f.y0, f.y1, f.z0, f.z1, "x", pull(1))),
    ...nogs.map((f) => part(f.id, f.name, f.x0, f.x1, f.y0, f.y1, f.z0, f.z1, "x", pull(0.4))),
  ];
  if (parts.length > MAX_WALL_PARTS) refuse(`${tag} would have ${parts.length} members; a wall frame takes ${MAX_WALL_PARTS} at most. Make it as two walls.`);

  // the sizes shown: length and height; each opening's place from the start, stacked over the wall one line each so
  // none reads as a chain; and its width and height on its outside face
  const fy = r.outside === "right" ? -60 : D + 60;
  const dims: Dim3[] = [{ a: [0, fy * 2, 0], b: [L, fy * 2, 0], show: "together" }, { a: [-150, fy, 0], b: [-150, fy, H], show: "together" }];
  ops.forEach((p, k) => {
    if (dims.length + 3 > MAX_DIMS) return;
    const o = p.o, over = H + 150 * (k + 1);
    dims.push({ a: [0, fy, over], b: [o.a, fy, over], show: "together" }, { a: [o.a, fy, o.head - 80], b: [o.b, fy, o.head - 80], show: "together" }, { a: [o.b - 80, fy, o.kind === "door" ? 0 : o.sill], b: [o.b - 80, fy, o.head], show: "together" });
  });
  const count: Record<string, number> = {};
  for (const p of parts) count[p.name] = (count[p.name] ?? 0) + 1;
  const src = (k: string) => (r.from[k] === "given" ? (w.from ? `given, ${w.from}` : "given") : r.from[k]);
  const sOut = `${D} x ${t} at ${r1(s)} centres, set out from the ${r.setOut === "start" ? "start" : "end"} (${src("set_out_from")}); the first stud centre is ${r1(s)} from that end`;
  const facts: WallFacts = {
    wall: tag,
    size_mm: { length: r1(L), height: r1(H), thickness: r1(D) },
    geometry: `x runs from the start (0) to the end (${r1(L)}), y across the wall (y 0 is the face on your right walking from start to end; the outside is on the ${r.outside}), z up from the floor.`,
    set_out: sOut,
    width_means: "An opening's width is its clear hole between the jack studs under the lintel; the lintel sits on the jack studs and runs to the full-height jamb studs. Openings marked between_jambs were measured between the jamb studs instead.",
    ends: Object.fromEntries((["start", "end"] as const).map((e) => [e, `${w[e]?.meets ? `${MEETS[w[e]!.meets!]}, ` : ""}${r.ends[e]} ${r.ends[e] === 1 ? "stud" : "studs"} (${src(e)})`])),
    ...(r.junctions.length ? { junctions: r.junctions.map((j) => `${j.wall ?? "a wall"} meets its side at ${r1(j.at)} to ${r1(j.at + j.width)}: ${j.studs} studs`) } : {}),
    members: count,
    stud_centres_mm: Object.fromEntries(sorted.filter((m) => m.z0 <= zb + EPS && m.z1 >= zt - EPS).map((m) => [m.id, r1((m.x0 + m.x1) / 2)])),
    openings: ops.map((p) => {
      const o = p.o, mine = parts.filter((q) => q.id.startsWith(`${o.tag}-`)).map((q) => q.id);
      const nAbove = studs.filter((m) => m.kind === "short" && m.tag === o.tag && m.z0 > o.head - EPS).length, nBelow = studs.filter((m) => m.kind === "short" && m.tag === o.tag && m.z1 < o.head).length;
      return {
        tag: o.tag, kind: o.kind, clear_hole_mm: [r1(o.a), r1(o.b)], width: r1(o.b - o.a), height: r1(o.height), sill: r1(o.sill), head: r1(o.head),
        lintel: `${memberText(o.lintelM)}, ${r1(p.le - p.ls)} long, ${r1(o.head)} to ${r1(o.head + p.lUp)} (${o.src.lintel})`,
        framing: `${o.jambs} jamb and ${o.jacks} jack ${o.jambs + o.jacks === 2 ? "stud" : "studs"} each side (${[...new Set([o.src.jamb_studs, o.src.jack_studs])].join(", ")})${o.sillM ? `; sill trimmer ${memberText(o.sillM)} (${o.src.sill_trimmer})` : ""}; ${nAbove} short studs above${o.sillM ? `, ${nBelow} below` : ""}${o.widthIs === "between_jambs" ? `; its width was given between the jamb studs (${r1(o.width)})` : ""}`,
        members: mine,
      };
    }),
    noggings: r.nog.heights.length ? `${r.nog.heights.length} ${r.nog.heights.length === 1 ? "row" : "rows"} centred at ${words(r.nog.heights.map((h) => r0(h)))}, ${nd} x ${nt}${r.nog.staggered ? ", staggered" : ""} (${src("noggings")}): ${nogCount} noggings` : `none (${src("noggings")})`,
    ...(leftOut.length ? { left_out: leftOut } : {}),
    ...(results.length ? { overrides: results } : {}),
    ...(r.assumed.length ? { assumed: r.assumed } : {}),
    parts: parts.length,
  };
  const params = JSON.parse(JSON.stringify(w)) as Record<string, RecipeValue>;
  const payload: ModelPayload = { parts, dims, note: `${tag}: ${r1(L)} long, ${r1(H)} high, studs ${D} x ${t} at ${r1(s)}${ops.length ? `, ${ops.length} ${ops.length === 1 ? "opening" : "openings"}` : ""}`.slice(0, 200), made_by: { recipe: WALL_RECIPE, params } };
  return { payload, facts, resolved: r };
}

/** A wall from its description (with its style already in it): the model and its facts, or a sentence saying why not. */
export function makeWallFrame(raw: unknown): WallMade | { error: string; missing?: string[] } {
  try {
    const w = parseWall(raw);
    const { r, missing, refused } = resolveWall(w);
    if (refused.length) return { error: refused[0] };
    if (missing.length) return { error: `${w.tag} needs ${words(missing)}. Give them on the wall or in its framing style, then try again.`, missing };
    return buildWall(r);
  } catch (e) {
    if (e instanceof WallError) return { error: e.message };
    throw e;
  }
}

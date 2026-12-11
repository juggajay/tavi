// The checks a 3D model passes on the way in (Stage 9.1): what the brain may describe, and the limits. A model that
// breaks one is refused with a plain reason naming the part, so the brain can fix it and try again. Used by the model
// tools and the items store. The shapes themselves are checked after (src/shared/model3d/check.ts): those are facts
// for the brain, not refusals.
import { z } from "zod";
import { outlineProblem } from "../shared/model3d/solids.js";
import { FACE_AXIS, FACES, GROOVE_DEPTH, edgeWordsProblem, squareTurn } from "../shared/model3d/cadFields.js";

export const MAX_PARTS = 60;
/** A wall frame from the wall maker (src/workshop/wall-frame.ts): a 12 m wall at 300 centres with two nogging rows and
 *  a few openings is about 170 members. Only that maker sets its recipe; anything described by hand keeps to 60. */
export const MAX_WALL_PARTS = 200;
export const WALL_RECIPE = "wall_frame";
/** A lattice or slatted panel from the lattice maker (src/workshop/lattice.ts): each slat its own part, so two layers at
 *  50 centres over a 2.4 by 2.1 opening are about 130 slats. Only that maker sets its recipe. */
export const MAX_LATTICE_PARTS = 400;
export const LATTICE_RECIPE = "lattice";
/** A stick-framed roof from the roof maker (src/workshop/roof-frame.ts): each member its own part. A 15 by 10 m gable at
 *  450 centres with ceiling joists beside every rafter, collar ties at every second pair, gable studs, fly rafters with
 *  outriggers and fascias is 201 members; battens at 330 add 38 more. 400 keeps a roof to a third of an arrangement's
 *  1,200 parts, so the walls under it fit too; past it the battens are counted instead of modelled. Only that maker sets
 *  its recipe. */
export const MAX_ROOF_PARTS = 400;
// The L-shaped hip-and-valley proof roof (main span 6 m, wing span 4 m, 600 centres) is 87 members, including every
// creeper and diagonal member. It uses this same limit; hip roofs do not get a larger allowance.
export const ROOF_RECIPE = "roof_frame";
/** Makers that set their own recipe on what they make, each with the most parts its model may have (a floor, deck or
 *  ceiling of a small house is a few hundred members; a stair or a pergola far fewer). A maker listed here needs no
 *  other change in this file. */
export const FLOOR_RECIPE = "floor_frame";
export const STAIR_RECIPE = "stair";
export const DECK_RECIPE = "deck";
export const PERGOLA_RECIPE = "pergola";
export const CEILING_RECIPE = "ceiling_frame";
/** A frameless cabinet from the cabinet maker (src/workshop/cabinet.ts): one cabinet, at most 59 parts (its sides, bottom,
 *  rails, back, plinth, 3 fixed and 8 adjustable shelves, 2 doors and 6 drawers of 6 parts each); the dowels its joints
 *  add are made by the CAD engine and counted in the cut list, not here. It keeps to an ordinary model's 60. */
export const CABINET_RECIPE = "cabinet";
export const MAKERS: Record<string, { most: number; a: string; noun: string; split: string }> = {
  [FLOOR_RECIPE]: { most: 400, a: "a floor frame", noun: "members", split: "Make it as two floors." },
  [STAIR_RECIPE]: { most: 200, a: "a stair", noun: "parts", split: "Make it as two flights." },
  [DECK_RECIPE]: { most: 400, a: "a deck", noun: "members", split: "Make it as two decks." },
  [PERGOLA_RECIPE]: { most: 300, a: "a pergola", noun: "members", split: "Make it as two pergolas." },
  [CEILING_RECIPE]: { most: 400, a: "a ceiling frame", noun: "members", split: "Make it as two ceilings." },
  [CABINET_RECIPE]: { most: MAX_PARTS, a: "a cabinet", noun: "parts", split: "Make it as two cabinets." },
};
/** The most parts a model may have: a recipe-made frame, roof or lattice more than one described by hand. */
export const partsLimit = (recipe?: string) => (recipe === WALL_RECIPE ? MAX_WALL_PARTS : recipe === LATTICE_RECIPE ? MAX_LATTICE_PARTS : recipe === ROOF_RECIPE ? MAX_ROOF_PARTS : (recipe !== undefined && MAKERS[recipe]?.most) || MAX_PARTS);
const LIMIT_WORDS: Record<string, string> = { [WALL_RECIPE]: `a wall frame takes ${MAX_WALL_PARTS} members at most`, [LATTICE_RECIPE]: `a lattice takes ${MAX_LATTICE_PARTS} slats at most`, [ROOF_RECIPE]: `a roof frame takes ${MAX_ROOF_PARTS} members at most` };
for (const [recipe, k] of Object.entries(MAKERS)) LIMIT_WORDS[recipe] = `${k.a} takes ${k.most} ${k.noun} at most`;
/** Several saved models in one view (arrange_models): its pieces, and its parts with its base. A house of 12 walls of
 *  about 90 members is about 1,100 parts; at 1,216 parts the viewer opened in half a second and turned at 18 ms a frame in
 *  headless Edge at phone width, and past that it had to drop its shadows to keep up (timings in docs/v3/NOTES.md). */
export const MAX_PIECES = 24;
export const MAX_ARRANGED_PARTS = 1200;
/** How much a recipe may keep to remake its model (a wall's whole description, its openings and changes). */
export const MAX_RECIPE_INPUT = 40_000;
export const MAX_CUTS = 24;
export const MAX_DIMS = 40;
export const MAX_COORD = 50_000;
export const MAX_NAME = 40;
export const MAX_NOTE = 200;

const n = z.number({ error: "must be a real number" }).refine(Number.isFinite, "must be a real number").refine((v) => Math.abs(v) <= MAX_COORD, `must be within ±${MAX_COORD.toLocaleString("en-AU")} mm`);
const pos = n.refine((v) => v > 0, "must be above zero");
const v3 = z.tuple([n, n, n], { error: "must be three numbers [x, y, z]" });
const deg = z.tuple([n, n, n], { error: "must be three angles in degrees [x, y, z]" });
const axis = z.enum(["x", "y", "z"], { error: 'must be "x", "y" or "z"' });

export const SOLID = z.discriminatedUnion(
  "type",
  [
    z.object({ type: z.literal("box"), size: z.tuple([pos, pos, pos], { error: "must be three sizes above zero [x, y, z]" }), at: v3.optional(), rot: deg.optional() }),
    z.object({ type: z.literal("cyl"), r: pos, h: pos, axis, at: v3 }),
    z.object({
      type: z.literal("prism"),
      points: z
        .array(z.tuple([n, n]), { error: "must be a list of [u, v] points" })
        .min(3, "an outline needs 3 points at least")
        .max(24, "an outline takes 24 points at most")
        .superRefine((pts, ctx) => {
          const p = outlineProblem(pts);
          if (p) ctx.addIssue({ code: "custom", message: p });
        }),
      plane: z.enum(["xy", "xz", "yz"], { error: 'must be "xy", "xz" or "yz"' }),
      depth: pos,
      at: v3.optional(),
    }),
  ],
  { error: 'type must be "box", "cyl" or "prism"' },
);

/* The CAD fields (joints, edges, holes, profile): worked out by the CAD engine (src/cad). Here only their shape and
   sizes; whether the parts really meet is the engine's to say, in the same plain way. */
export const MAX_JOINTS = 8;
export const MAX_EDGES = 12;
export const MAX_HOLE_ROWS = 8;
const nonNeg = n.refine((v) => v >= 0, "must be zero or more");
const whole = (most: number) => z.number({ error: "must be a whole number" }).int("must be a whole number").min(1, "must be 1 or more").max(most, `must be ${most} at most`);
const face = z.enum(["left", "right", "front", "back", "bottom", "top"], { error: "must be left, right, front, back, bottom or top" });
const mate = z.string({ error: "needs mate: the id of the part it goes into" }).min(1, "needs mate: the id of the part it goes into").max(MAX_NAME, `mate is ${MAX_NAME} characters at most`);
/** true for the usual size, or a size in mm. */
const trueOrSize = (what: string, size: string) =>
  z.union([z.literal(true), n.refine((v) => v > 0, "must be above zero")], { error: `${what} must be true (the usual size) or ${size}` });
export const JOINT = z.discriminatedUnion(
  "kind",
  [
    z
      .object({ kind: z.literal("tenon"), mate, type: z.enum(["blind", "through"], { error: 'type must be "blind" or "through"' }).optional(), thick: pos.optional(), length: pos.optional(), shoulders: z.tuple([nonNeg, nonNeg], { error: "shoulders must be two sizes [low side, high side] in mm" }).optional(), haunch: trueOrSize("haunch", "its length in mm, how far it stands out from the shoulder").optional() })
      .superRefine((j, ctx) => {
        if (j.haunch !== undefined && j.length !== undefined && typeof j.haunch === "number" && j.haunch >= j.length) ctx.addIssue({ code: "custom", path: ["haunch"], message: `the haunch (${j.haunch}) must be shorter than the tenon (${j.length}); it is the stub beside it` });
      }),
    z.object({ kind: z.literal("housing"), mate, depth: pos.optional(), stopped: nonNeg.optional() }),
    z.object({ kind: z.literal("dowels"), mate, d: pos.optional(), length: pos.optional(), count: whole(12).optional(), step: pos.optional() }),
    z.object({ kind: z.literal("half_lap"), mate }),
    z.object({ kind: z.literal("dovetail"), mate, tails: whole(12).optional(), slope: n.refine((v) => v >= 3 && v <= 20, "slope is the 1 in N of the tails' sides: between 3 and 20 (7 is usual)").optional(), pin: pos.optional(), lap: trueOrSize("lap", "the thickness left on the pin board's face, in mm").optional() }),
    z
      .object({ kind: z.literal("mitre"), mate, dowels: whole(6).optional(), d: pos.optional(), length: pos.optional(), spline: z.literal(true, { error: "spline must be true (a loose spline across the mitre); give its sizes as thick and depth" }).optional(), thick: pos.optional(), depth: pos.optional() })
      .superRefine((j, ctx) => {
        if (j.dowels !== undefined && j.spline) ctx.addIssue({ code: "custom", path: ["spline"], message: "a mitre takes dowels or a spline, not both; choose one" });
        for (const k of ["d", "length"] as const) if (j[k] !== undefined && j.dowels === undefined) ctx.addIssue({ code: "custom", path: [k], message: `${k} is the dowels' size: give dowels (how many) too, or leave ${k} out` });
        for (const k of ["thick", "depth"] as const) if (j[k] !== undefined && !j.spline) ctx.addIssue({ code: "custom", path: [k], message: `${k} is the spline's size: give spline true too, or leave ${k} out` });
      }),
    z
      .object({ kind: z.literal("groove"), mate, width: pos.optional(), depth: pos.optional(), clearance: nonNeg.optional(), stopped: z.union([nonNeg, z.tuple([nonNeg, nonNeg])], { error: "stopped must be how far short of the mate's ends the groove stops: one size for both ends, or two, [low end, high end]" }).optional() })
      .superRefine((j, ctx) => {
        if (j.clearance !== undefined && j.clearance >= (j.depth ?? GROOVE_DEPTH)) ctx.addIssue({ code: "custom", path: ["clearance"], message: `a clearance of ${j.clearance} leaves the panel nothing in a ${j.depth ?? GROOVE_DEPTH} deep groove; make it smaller (1 is usual)` });
      }),
  ],
  { error: "kind must be tenon, housing, dowels, half_lap, dovetail, mitre or groove" },
);
const edgeWords = z.string({ error: 'edge must be words such as "top", "top front", "vertical" or "all"' }).max(40, "edge is 40 characters at most").superRefine((s, ctx) => {
  const p = edgeWordsProblem(s);
  if (p) ctx.addIssue({ code: "custom", message: p });
});
export const EDGE = z.discriminatedUnion(
  "kind",
  [
    z.object({ kind: z.literal("round"), edge: edgeWords.optional(), size: pos.optional() }),
    z.object({ kind: z.literal("chamfer"), edge: edgeWords.optional(), size: pos.optional() }),
    z.object({ kind: z.literal("rebate"), face, along: face, width: pos, depth: pos }).superRefine((e, ctx) => {
      if (FACE_AXIS[e.face][0] !== FACE_AXIS[e.along][0]) return;
      const meets = FACES.filter((f) => FACE_AXIS[f][0] !== FACE_AXIS[e.face][0]);
      ctx.addIssue({ code: "custom", path: ["along"], message: `a rebate runs along an edge of its face, so along must be a side that meets ${e.face} (${meets.slice(0, -1).join(", ")} or ${meets.at(-1)})` });
    }),
  ],
  { error: "kind must be round, chamfer or rebate" },
);
export const HOLES = z
  .object({ face, d: pos.refine((v) => v <= 50, "a hole is 50 across at most").optional(), depth: pos.optional(), inset: z.union([nonNeg, z.array(nonNeg).min(1, "inset needs one distance at least").max(6, "inset takes 6 rows at most")], { error: "inset must be a number, or a list of distances from the low edge" }).optional(), from: nonNeg.optional(), to: pos.optional(), step: pos.optional() })
  .superRefine((h, ctx) => {
    const d = h.d ?? 5;
    if (h.step !== undefined && h.step <= d) ctx.addIssue({ code: "custom", path: ["step"], message: `the step (${h.step}) must be more than the hole's size (${d}), or the holes run together` });
    if (h.from !== undefined && h.to !== undefined && h.to < h.from) ctx.addIssue({ code: "custom", path: ["to"], message: `to (${h.to}) must be past from (${h.from})` });
  });
export const PROFILE = z.discriminatedUnion(
  "shape",
  [z.object({ shape: z.literal("round") }), z.object({ shape: z.literal("arch"), edge: z.enum(["bottom", "top"], { error: 'edge must be "bottom" or "top"' }).optional(), rise: z.number({ error: "an arch needs its rise: how far the curve rises at its middle, in mm" }).refine(Number.isFinite, "must be a real number").refine((v) => v > 0 && v <= MAX_COORD, "must be above zero") })],
  { error: 'shape must be "round" or "arch"' },
);

export const PART = z.object({
  id: z.string().min(1, "needs an id").max(MAX_NAME, `id is ${MAX_NAME} characters at most`),
  name: z.string().min(1, "needs a name").max(MAX_NAME, `name is ${MAX_NAME} characters at most`),
  material: z.enum(["pine", "hardwood", "oak", "walnut", "ply", "mdf", "steel", "concrete", "plain"], { error: "material must be pine, hardwood, oak, walnut, ply, mdf, steel, concrete or plain" }),
  stock: SOLID,
  cuts: z.array(SOLID).max(MAX_CUTS, `a part takes ${MAX_CUTS} cuts at most`).optional(),
  at: v3.optional(),
  rot: deg.optional(),
  grain: axis.optional(),
  apart: v3.optional(),
  place: z.object({ turn: n, at: v3 }).optional(),
  joints: z.array(JOINT).max(MAX_JOINTS, `a part takes ${MAX_JOINTS} joints at most`).optional(),
  edges: z.array(EDGE).max(MAX_EDGES, `a part takes ${MAX_EDGES} edge treatments at most`).optional(),
  holes: z.array(HOLES).max(MAX_HOLE_ROWS, `a part takes ${MAX_HOLE_ROWS} sets of holes at most`).optional(),
  profile: PROFILE.optional(),
});

/** Why a part can't take a joint (the engine finds where parts meet from their square boxes), or null. */
function notSquare(p: z.infer<typeof PART>): string | null {
  if (p.stock.type !== "box") return `${p.name} isn't a box`;
  for (const r of [p.rot, p.stock.rot]) if (!squareTurn(r)) return `${p.name} is turned ${r!.filter((d) => Math.abs(d / 90 - Math.round(d / 90)) >= 1e-9).map((d) => `${Math.round(d * 10) / 10}°`).join(" and ")}`;
  return null;
}

const ARRANGEMENT = z.object({
  base: z.object({ size: z.tuple([pos, pos, pos]), part: z.string().max(MAX_NAME) }).optional(),
  pieces: z
    .array(z.object({ name: z.string().min(1).max(MAX_NAME), item: z.string().max(200), title: z.string().max(200), at: v3, turn: n, size: v3, parts: z.array(z.string().max(MAX_NAME)).min(1).max(MAX_ARRANGED_PARTS), line: z.object({ from: v3, to: z.tuple([n, n]), side: z.enum(["left", "right"]) }).optional() }))
    .min(1, "an arrangement needs one piece at least")
    .max(MAX_PIECES, `an arrangement takes ${MAX_PIECES} pieces at most`),
});

// a recipe's own sizes: numbers, short words and yes/no; a wall's openings and changes are lists and groups of those
type Kept = number | string | boolean | Kept[] | { [k: string]: Kept };
const KEPT: z.ZodType<Kept> = z.lazy(() => z.union([z.number(), z.string().max(200), z.boolean(), z.array(KEPT).max(200), z.record(z.string().max(MAX_NAME), KEPT)]));
const PARAMS = z.record(z.string().max(MAX_NAME), KEPT).refine((p) => JSON.stringify(p).length <= MAX_RECIPE_INPUT, `what made it is ${MAX_RECIPE_INPUT.toLocaleString("en-AU")} characters at most`);

export const DIM = z.object({ a: v3, b: v3, text: z.string().max(MAX_NAME, `text is ${MAX_NAME} characters at most`).optional(), part: z.string().max(MAX_NAME).optional(), show: z.enum(["together", "apart"], { error: 'show is "together" or "apart"' }).optional() });

export const MODEL = z
  .object({
    parts: z.array(PART).min(1, "a model needs at least one part").max(MAX_ARRANGED_PARTS, `an arrangement takes ${MAX_ARRANGED_PARTS} parts at most`),
    dims: z.array(DIM).max(MAX_DIMS, `a model takes ${MAX_DIMS} sizes at most`).optional(),
    note: z.string().max(MAX_NOTE, `the note is ${MAX_NOTE} characters at most`).optional(),
    made_by: z.object({ recipe: z.string().max(MAX_NAME), params: PARAMS }).optional(),
    // who chose how it goes together (Stage 19.7)
    design: z
      .object({
        by: z.enum(["owner", "assistant", "mixed"]),
        // rules: the design rules its proportions follow (ids; one the drawing doesn't know is left out there)
        joints: z.array(z.object({ parts: z.array(z.string().max(MAX_NAME)).min(1).max(4), kind: z.string().max(60), name: z.string().max(40).optional(), fixing: z.string().max(60).optional(), by: z.enum(["owner", "assistant"]), rules: z.array(z.string().max(40)).max(6).optional() })).max(30).optional(),
      })
      .optional(),
    arrangement: ARRANGEMENT.optional(),
  })
  .superRefine((m, ctx) => {
    // an ordinary model keeps to its 60 parts; only the arrangement tools and the wall maker make the larger kinds
    const most = partsLimit(m.made_by?.recipe);
    if (!m.arrangement && m.parts.length > most) ctx.addIssue({ code: "custom", path: ["parts"], message: LIMIT_WORDS[m.made_by?.recipe ?? ""] ?? `a model takes ${MAX_PARTS} parts at most` });
    const ids = new Set<string>();
    m.parts.forEach((p, i) => {
      if (ids.has(p.id)) ctx.addIssue({ code: "custom", path: ["parts", i, "id"], message: `"${p.id}" is used by two parts; each part needs its own id` });
      if (p.place && !m.arrangement) ctx.addIssue({ code: "custom", path: ["parts", i, "place"], message: "place is set only in an arrangement" });
      ids.add(p.id);
    });
    // the CAD fields: a profile reshapes a box; each joint names another part, and both are square boxes
    const byId = new Map(m.parts.map((p) => [p.id, p]));
    m.parts.forEach((p, i) => {
      if (p.profile && p.stock.type !== "box") ctx.addIssue({ code: "custom", path: ["parts", i, "profile"], message: "a profile reshapes a box stock; give the part a box stock (its size is the outline's box)" });
      (p.joints ?? []).forEach((j, k) => {
        const other = byId.get(j.mate);
        if (j.mate === p.id) return void ctx.addIssue({ code: "custom", path: ["parts", i, "joints", k, "mate"], message: "a part can't be joined to itself; mate is the id of the part it goes into" });
        if (!other) return void ctx.addIssue({ code: "custom", path: ["parts", i, "joints", k, "mate"], message: `there's no part "${j.mate}" for it to join; mate is the id of the part it goes into` });
        const why = notSquare(p) ?? notSquare(other);
        if (why) ctx.addIssue({ code: "custom", path: ["parts", i, "joints", k], message: `joints need box-shaped parts square to the model (turned only by whole right angles), and ${why}` });
      });
    });
    if (m.arrangement) {
      const used = new Set<string>(), names = new Set<string>(), base = m.arrangement.base?.part;
      if (base && !ids.has(base)) ctx.addIssue({ code: "custom", path: ["arrangement", "base", "part"], message: `there's no part "${base}"` });
      m.arrangement.pieces.forEach((pc, i) => {
        if (names.has(pc.name.toLowerCase())) ctx.addIssue({ code: "custom", path: ["arrangement", "pieces", i, "name"], message: `two pieces are called "${pc.name}"` });
        names.add(pc.name.toLowerCase());
        for (const id of pc.parts) {
          if (!ids.has(id) || id === base) ctx.addIssue({ code: "custom", path: ["arrangement", "pieces", i, "parts"], message: `there's no part "${id}"` });
          else if (used.has(id)) ctx.addIssue({ code: "custom", path: ["arrangement", "pieces", i, "parts"], message: `"${id}" is in two pieces` });
          used.add(id);
        }
      });
    }
    (m.dims ?? []).forEach((d, i) => {
      if (d.part && !ids.has(d.part)) ctx.addIssue({ code: "custom", path: ["dims", i, "part"], message: `there's no part "${d.part}"` });
      if (Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1], d.b[2] - d.a[2]) < 1e-6) ctx.addIssue({ code: "custom", path: ["dims", i], message: "its two ends are the same point" });
    });
  });

/** Null when the model is fine; otherwise one plain sentence about the first thing wrong, naming the part. */
export function modelProblem(p: unknown): string | null {
  const m = p as { parts?: unknown[]; dims?: unknown[]; arrangement?: unknown; made_by?: { recipe?: unknown } };
  if (Array.isArray(m?.parts) && m.arrangement && m.parts.length > MAX_ARRANGED_PARTS) return `That's ${m.parts.length} parts; an arrangement takes ${MAX_ARRANGED_PARTS} at most. Leave a piece out or use simpler models.`;
  if (Array.isArray(m?.parts) && !m.arrangement && m.made_by?.recipe === WALL_RECIPE && m.parts.length > MAX_WALL_PARTS) return `That's ${m.parts.length} members; a wall frame takes ${MAX_WALL_PARTS} at most. Make it as two walls.`;
  if (Array.isArray(m?.parts) && !m.arrangement && m.made_by?.recipe === LATTICE_RECIPE && m.parts.length > MAX_LATTICE_PARTS) return `That's ${m.parts.length} slats; a lattice takes ${MAX_LATTICE_PARTS} at most. Make it as two panels.`;
  if (Array.isArray(m?.parts) && !m.arrangement && m.made_by?.recipe === ROOF_RECIPE && m.parts.length > MAX_ROOF_PARTS) return `That's ${m.parts.length} members; a roof frame takes ${MAX_ROOF_PARTS} at most. Make it as two roofs.`;
  const maker = typeof m?.made_by?.recipe === "string" ? MAKERS[m.made_by.recipe] : undefined;
  if (Array.isArray(m?.parts) && !m.arrangement && maker && m.parts.length > maker.most) return `That's ${m.parts.length} ${maker.noun}; ${maker.a} takes ${maker.most} at most. ${maker.split}`;
  if (Array.isArray(m?.parts) && !m.arrangement && !maker && m.made_by?.recipe !== WALL_RECIPE && m.made_by?.recipe !== LATTICE_RECIPE && m.made_by?.recipe !== ROOF_RECIPE && m.parts.length > MAX_PARTS) return `That's ${m.parts.length} parts; a model takes ${MAX_PARTS} at most. Leave out the small bits that don't change how it goes together.`;
  if (Array.isArray(m?.dims) && m.dims.length > MAX_DIMS) return `That's ${m.dims.length} sizes; a model takes ${MAX_DIMS} at most. Keep the ones that matter.`;
  const r = MODEL.safeParse(p);
  if (r.success) return null;
  const i = r.error.issues[0];
  const path = i.path;
  const parts = (p as { parts?: { name?: unknown }[] })?.parts;
  let where = "The model";
  if (path[0] === "parts" && typeof path[1] === "number") {
    const nm = parts?.[path[1]]?.name;
    where = `Part ${path[1] + 1}${typeof nm === "string" && nm ? ` (${nm.slice(0, MAX_NAME)})` : ""}`;
    const listed: Record<string, string> = { cuts: "cut", joints: "joint", edges: "edge", holes: "holes" };
    if (typeof path[2] === "string" && listed[path[2]] && typeof path[3] === "number") where += `, ${listed[path[2]]} ${path[3] + 1}${path.length > 4 ? ` (${path.slice(4).join(".")})` : ""}`;
    else if (path[2] === "profile") where += `, profile${path.length > 3 ? ` (${path.slice(3).join(".")})` : ""}`;
    else if (path.length > 2) where += ` (${path.slice(2).join(".")})`;
  } else if (path[0] === "dims" && typeof path[1] === "number") where = `Size ${path[1] + 1}${path.length > 2 ? ` (${path.slice(2).join(".")})` : ""}`;
  else if (path.length) where = String(path.join("."));
  return `${where}: ${i.message}.`;
}

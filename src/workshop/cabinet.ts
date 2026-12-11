// Frameless sheet cabinets: one base, wall or tall cabinet per model, from a few sizes. Every part is a board in
// millimetres, placed as it looks finished, with the CAD engine's fields doing the real shapes: the carcass dowelled or
// housed together, the back in grooves (or a rebate, or planted on), shelf-pin holes in the sides, hinge cup holes in
// the doors, drawer boxes dowelled or dovetailed with their bottoms in grooves.
//
// Where it stands: x 0 is the left side's outside face, y 0 the carcass's front edge (overlay doors and drawer fronts
// stand in front of it, in negative y), z 0 the cabinet's underside (the floor for a base or tall cabinet). Nothing is
// turned. A later "run" of cabinets can place each one by that datum; this file knows nothing about runs.
//
// The hardware numbers (shelf pins, hinge cups, drawer runners) are common values, not a standard: they depend on the
// fitting bought, so they sit in one profile with every value named, and the proposal says so for each.
import { z } from "zod";
import type { CadHoles, CadJoint, Dim3, ModelMaterial, ModelPart, ModelPayload, RecipeValue, Vec3 } from "../shared/protocol.js";
import { CABINET_RECIPE, MAX_HOLE_ROWS, MAX_PARTS, modelProblem } from "../store/model.js";

export class CabinetError extends Error {}
const fail = (s: string): never => {
  throw new CabinetError(s);
};

/** Shelf pins, hinge cups and drawer runners: common values, not a standard. Check the sheet of the fitting bought. */
export const HARDWARE = {
  pins: { d_mm: 5, depth_mm: 10, step_mm: 32, front_mm: 37, back_mm: 37, first_mm: 64, last_mm: 64 },
  hinges: { cup_mm: 35, cup_depth_mm: 13, edge_mm: 5, end_mm: 100, third_over_mm: 900, fourth_over_mm: 1600 },
  runners: { side_mm: 13, step_mm: 50, shortest_mm: 250, back_mm: 10, below_mm: 10, above_mm: 25 },
} as const;
/** Each hardware value in words, for the proposal table. */
export const HARDWARE_WORDS: Record<string, string> = {
  "pins.d_mm": "Shelf-pin holes across",
  "pins.depth_mm": "Shelf-pin holes deep",
  "pins.step_mm": "Shelf-pin holes apart (up and down)",
  "pins.front_mm": "Front row of pin holes in from the front edge",
  "pins.back_mm": "Back row of pin holes in from the back of the inside (the back's face)",
  "pins.first_mm": "First pin hole above the shelf space's floor",
  "pins.last_mm": "Last pin hole at least this below the shelf space's ceiling",
  "hinges.cup_mm": "Hinge cup holes across",
  "hinges.cup_depth_mm": "Hinge cup holes deep",
  "hinges.edge_mm": "Hinge cup hole's edge in from the door's hinge edge",
  "hinges.end_mm": "Hinge cup centres from the door's top and bottom",
  "hinges.third_over_mm": "A third hinge on doors higher than",
  "hinges.fourth_over_mm": "A fourth hinge on doors higher than",
  "runners.side_mm": "Room for each drawer runner, each side of the box",
  "runners.step_mm": "Runner lengths come in steps of",
  "runners.shortest_mm": "Shortest runner",
  "runners.back_mm": "Room behind the drawer box",
  "runners.below_mm": "Room under each drawer box",
  "runners.above_mm": "Room over each drawer box (to lift it onto its runners)",
};
const HW_SOURCE: Record<keyof typeof HARDWARE, string> = {
  pins: "common value; check your shelf pins' sheet",
  hinges: "common value; check your hinge's sheet",
  runners: "common value; check your runner's sheet",
};

const mm = (lo: number, hi: number) => z.number().finite().min(lo).max(hi);
const count = (hi: number) => z.number().int().min(0).max(hi);
const KINDS = ["base", "wall", "tall"] as const;
export type CabinetKind = (typeof KINDS)[number];
const pins = z.object({ d_mm: mm(3, 10), depth_mm: mm(3, 15), step_mm: mm(16, 96), front_mm: mm(10, 200), back_mm: mm(10, 200), first_mm: mm(16, 300), last_mm: mm(16, 300) }).partial().strict();
const hinges = z.object({ cup_mm: mm(20, 50), cup_depth_mm: mm(5, 15), edge_mm: mm(2, 10), end_mm: mm(40, 300), third_over_mm: mm(300, 3000), fourth_over_mm: mm(300, 3000) }).partial().strict();
const runners = z.object({ side_mm: mm(0, 40), step_mm: mm(10, 100), shortest_mm: mm(100, 600), back_mm: mm(0, 100), below_mm: mm(0, 60), above_mm: mm(0, 80) }).partial().strict();
export const CABINET = z
  .object({
    kind: z.enum(KINDS).optional(),
    title: z.string().max(120).optional(),
    from: z.string().max(80).optional(),
    width_mm: mm(150, 3000).optional(),
    height_mm: mm(200, 2400).optional(),
    depth_mm: mm(150, 800).optional(),
    board_mm: z.union([z.literal(16), z.literal(18)]).optional(),
    material: z.enum(["ply", "mdf"]).optional(),
    construction: z.enum(["dowels", "housings"]).optional(),
    back: z.object({ style: z.enum(["groove", "rebate", "planted"]).optional(), thickness_mm: mm(3, 12).optional(), inset_mm: mm(3, 60).optional(), depth_mm: mm(3, 12).optional() }).strict().optional(),
    toe: z.object({ style: z.enum(["notch", "plinth"]).optional(), height_mm: mm(50, 250).optional(), setback_mm: mm(0, 150).optional() }).strict().optional(),
    top: z.object({ style: z.enum(["rails", "full"]).optional(), rail_mm: mm(50, 200).optional() }).strict().optional(),
    shelves: z.object({ adjustable: count(8).optional(), fixed: count(3).optional(), fixed_at_mm: z.array(mm(0, 2400)).max(3).optional() }).strict().optional(),
    doors: z.object({ count: count(2).optional(), hinge: z.enum(["left", "right"]).optional() }).strict().optional(),
    fronts: z.object({ style: z.enum(["overlay", "inset"]).optional(), reveal_mm: mm(0, 10).optional(), gap_mm: mm(0, 10).optional() }).strict().optional(),
    drawers: z
      .object({
        count: count(6).optional(),
        heights_mm: z.array(mm(60, 1000)).max(6).optional(),
        box: z.object({ thickness_mm: mm(12, 19).optional(), corners: z.enum(["dowels", "dovetails"]).optional(), bottom_mm: mm(3, 12).optional(), bottom_up_mm: mm(6, 30).optional() }).strict().optional(),
      })
      .strict()
      .optional(),
    hardware: z.object({ pins: pins.optional(), hinges: hinges.optional(), runners: runners.optional() }).strict().optional(),
  })
  .strict();
export type CabinetInput = z.infer<typeof CABINET>;

/** What a field is called in the proposal table. */
export const CABINET_WORDS: Record<string, string> = {
  kind: "Kind of cabinet",
  width_mm: "Width (outside)",
  height_mm: "Height (underside to top)",
  depth_mm: "Depth (carcass, front edge to the back; fronts stand in front)",
  board_mm: "Board thickness",
  material: "Board (its colour in 3D; name the real board on the drawing)",
  construction: "Carcass joints",
  "back.style": "Back",
  "back.thickness_mm": "Back thickness",
  "back.inset_mm": "Back's groove in from the back edge",
  "back.depth_mm": "Back's groove or rebate into the sides",
  "toe.style": "Toe kick",
  "toe.height_mm": "Toe kick height",
  "toe.setback_mm": "Toe kick set back from the front",
  "top.style": "Top",
  "top.rail_mm": "Top rails wide",
  "shelves.adjustable": "Adjustable shelves (on pins)",
  "shelves.fixed": "Fixed shelves (housed)",
  "shelves.fixed_at_mm": "Fixed shelves' top faces above the underside",
  "doors.count": "Doors",
  "doors.hinge": "One door hinged on its",
  "fronts.style": "Doors and drawer fronts",
  "fronts.reveal_mm": "Fronts' edge reveal",
  "fronts.gap_mm": "Gap between fronts",
  "drawers.count": "Drawers",
  "drawers.heights_mm": "Drawer front heights, top first",
  "drawers.box.thickness_mm": "Drawer box sides, front and back",
  "drawers.box.corners": "Drawer box corners",
  "drawers.box.bottom_mm": "Drawer bottoms (in grooves)",
  "drawers.box.bottom_up_mm": "Drawer bottom's underside above the box's lower edge",
};

/** Every value settled: what was given, else the default, with where each came from. */
export type CabinetSpec = {
  kind: CabinetKind;
  W: number;
  H: number;
  D: number;
  t: number;
  material: "ply" | "mdf";
  construction: "dowels" | "housings";
  back: { style: "groove" | "rebate" | "planted"; thickness: number; inset: number; depth: number };
  toe: { style: "notch" | "plinth"; height: number; setback: number } | null;
  top: { style: "rails" | "full"; rail: number };
  shelves: { adjustable: number; fixed: number; fixed_at: number[] | null };
  doors: { count: number; hinge: "left" | "right" };
  fronts: { style: "overlay" | "inset"; reveal: number; gap: number };
  drawers: { count: number; heights: number[] | null; box: { thickness: number; corners: "dowels" | "dovetails"; bottom: number; up: number } };
  hw: { pins: { [K in keyof (typeof HARDWARE)["pins"]]: number }; hinges: { [K in keyof (typeof HARDWARE)["hinges"]]: number }; runners: { [K in keyof (typeof HARDWARE)["runners"]]: number } };
};

/** Short names for values in a refusal, where the path's own words read badly. */
const SHORT_NAMES: Record<string, string> = {
  "drawers.heights_mm": "drawer front heights",
  "drawers.count": "number of drawers",
  "doors.count": "number of doors",
  "doors.hinge": "door's hinge side",
  "shelves.adjustable": "number of adjustable shelves",
  "shelves.fixed": "number of fixed shelves",
  "shelves.fixed_at_mm": "fixed shelf heights",
  "drawers.box.thickness_mm": "drawer box thickness",
  "drawers.box.corners": "drawer box corners",
  "drawers.box.bottom_mm": "drawer bottom thickness",
  "drawers.box.bottom_up_mm": "drawer bottom's height in its box",
  "top.rail_mm": "top rail width",
  "toe.height_mm": "toe kick height",
  "toe.setback_mm": "toe kick setback",
  "back.inset_mm": "back's inset",
  "back.depth_mm": "back's groove depth",
  "back.thickness_mm": "back thickness",
  "fronts.reveal_mm": "fronts' reveal",
  "fronts.gap_mm": "gap between fronts",
};

export function parseCabinet(raw: unknown): CabinetInput {
  const p = CABINET.safeParse(raw);
  if (p.success) return p.data;
  const i = p.error.issues[0] as { code: string; path: PropertyKey[]; keys?: string[]; minimum?: number | bigint; maximum?: number | bigint; values?: unknown[]; expected?: string; origin?: string };
  const named = i.path.filter((x): x is string => typeof x === "string");
  const where = named.join(".");
  const name = SHORT_NAMES[where] ?? (where.startsWith("hardware.") ? HARDWARE_WORDS[where.slice(9)]?.toLowerCase() : undefined) ?? named.map((x) => x.replace(/_mm$/, "").replace(/_/g, " ")).join(" ");
  if (i.code === "unrecognized_keys") {
    const keys = (i.keys ?? []).map((k) => (where ? `${where}.${k}` : k));
    return fail(`${keys.join(", ")} ${keys.length === 1 ? "isn't a value" : "aren't values"} the cabinet maker knows; give only its named values (kind, width_mm, height_mm, depth_mm, board_mm, material, construction, back, toe, top, shelves, doors, fronts, drawers, hardware).`);
  }
  if (where === "board_mm") return fail("The board is 18 or 16 thick here; give board_mm 18 or 16.");
  if (where === "kind") return fail("A cabinet here is a base, wall or tall cabinet; give kind base, wall or tall.");
  if (i.origin === "array" && i.code === "too_big") return fail(`The cabinet takes at most ${i.maximum} ${name}; give fewer.`);
  if (i.origin === "string") return fail(`The cabinet's ${name} is too long; keep it under ${i.maximum} letters.`);
  if (i.code === "too_small") return fail(`The cabinet's ${name} must be at least ${i.minimum}; give a larger value.`);
  if (i.code === "too_big") return fail(`The cabinet's ${name} must be at most ${i.maximum}; give a smaller value.`);
  if (i.code === "invalid_value" && i.values) return fail(`The cabinet's ${name} is one of ${i.values.join(", ")}; give one of those.`);
  const as = i.expected === "int" ? "a whole number" : i.expected === "number" ? "a number of millimetres" : i.expected === "array" ? "a list" : i.expected === "object" ? "a group of named values" : `a ${i.expected ?? "value"}`;
  if (!name) return fail(`The cabinet's values aren't understood; give them as ${as}.`);
  return fail(`The value for the cabinet's ${name} isn't understood; ${i.code === "invalid_type" ? `give it as ${as}` : "check it against the named values"}.`);
}

const KIND_SIZES: Record<CabinetKind, { W: number; H: number; D: number; why: string }> = {
  base: { W: 600, H: 870, D: 560, why: "default for a base cabinet: a 720 carcass on a 150 toe kick, 560 deep, under a benchtop" },
  wall: { W: 600, H: 720, D: 300, why: "default for a wall cabinet" },
  tall: { W: 600, H: 2100, D: 560, why: "default for a tall cabinet" },
};
const HEIGHTS: Record<CabinetKind, [number, number]> = { base: [400, 1000], wall: [250, 1200], tall: [1200, 2400] };

/** Every value settled, with where each came from; what's missing (only the kind) is listed. */
export function resolveCabinet(input: CabinetInput) {
  const from: Record<string, string> = {};
  const given = input.from ? `given (${input.from})` : "given";
  const missing: string[] = [];
  if (!input.kind) missing.push("kind: a base, wall or tall cabinet");
  const kind: CabinetKind = input.kind ?? "base";
  const take = <T>(key: string, v: T | undefined, d: T, why: string): T => {
    from[key] = v !== undefined ? given : why;
    return v !== undefined ? v : d;
  };
  from.kind = input.kind ? given : "missing";
  const sizes = KIND_SIZES[kind];
  const W = take("width_mm", input.width_mm, sizes.W, "default: a common cabinet width");
  const H = take("height_mm", input.height_mm, sizes.H, sizes.why);
  const D = take("depth_mm", input.depth_mm, sizes.D, sizes.why);
  const t = take("board_mm", input.board_mm, 18, "default (16 also made)");
  const material = take("material", input.material, "ply" as const, "default; the model's material is only its colour");
  const construction = take("construction", input.construction, "dowels" as const, "default (housings offered: top, bottom and fixed shelves housed into the sides)");
  const b = input.back ?? {};
  const backStyle = take("back.style", b.style, "groove" as const, "default (a rebate in the sides, or planted on, offered)");
  const backT = take("back.thickness_mm", b.thickness_mm, 6, "default");
  const halfSide = Math.min(10, Math.round(t / 2));
  const back = {
    style: backStyle,
    thickness: backT,
    inset: backStyle === "groove" ? take("back.inset_mm", b.inset_mm, 10, "default: room behind the back for a wall that isn't straight") : 0,
    depth: backStyle !== "planted" ? take("back.depth_mm", b.depth_mm, halfSide, `default: half the side, at most 10`) : 0,
  };
  let toe: CabinetSpec["toe"] = null;
  if (kind !== "wall") {
    const o = input.toe ?? {};
    toe = { style: take("toe.style", o.style, "notch" as const, "default (a separate plinth under the carcass offered)"), height: take("toe.height_mm", o.height_mm, 150, "default"), setback: take("toe.setback_mm", o.setback_mm, 50, "default") };
  }
  const top = {
    style: take("top.style", input.top?.style, kind === "base" ? ("rails" as const) : ("full" as const), kind === "base" ? "default for a base cabinet, under a benchtop (a full top offered)" : `a ${kind} cabinet's top shows, so it is a full top`),
    rail: 0,
  };
  if (top.style === "rails") top.rail = take("top.rail_mm", input.top?.rail_mm, 100, "default");
  const dr = input.drawers ?? {};
  const drawerCount = take("drawers.count", dr.count, 0, "default: none");
  const box = dr.box ?? {};
  const drawers: CabinetSpec["drawers"] = { count: drawerCount, heights: null, box: { thickness: 16, corners: "dowels", bottom: 6, up: 10 } };
  if (drawerCount > 0) {
    drawers.heights = dr.heights_mm ?? null;
    from["drawers.heights_mm"] = dr.heights_mm ? given : "default: equal fronts, or 150 each over doors";
    drawers.box = {
      thickness: take("drawers.box.thickness_mm", box.thickness_mm, 16, "default"),
      corners: take("drawers.box.corners", box.corners, "dowels" as const, "default (dovetails offered)"),
      bottom: take("drawers.box.bottom_mm", box.bottom_mm, 6, "default"),
      up: take("drawers.box.bottom_up_mm", box.bottom_up_mm, 10, "default"),
    };
  }
  const doorsDefault = drawerCount > 0 ? 0 : W < 600 ? 1 : 2;
  const doors = {
    count: take("doors.count", input.doors?.count, doorsDefault, drawerCount > 0 ? "default: the drawers fill the front" : W < 600 ? "default: one door under 600 wide" : "default: a pair from 600 wide"),
    hinge: "left" as "left" | "right",
  };
  if (doors.count === 1) doors.hinge = take("doors.hinge", input.doors?.hinge, "left" as const, "default");
  const frontsStyle = take("fronts.style", input.fronts?.style, "overlay" as const, "default: full overlay (inset offered)");
  const fronts = {
    style: frontsStyle,
    reveal: take("fronts.reveal_mm", input.fronts?.reveal_mm, frontsStyle === "overlay" ? 1.5 : 2, frontsStyle === "overlay" ? "default for overlay fronts: half of a 3 gap to the next cabinet" : "default for inset fronts: the gap all round in the opening"),
    gap: take("fronts.gap_mm", input.fronts?.gap_mm, frontsStyle === "overlay" ? 3 : 2, `default for ${frontsStyle} fronts`),
  };
  const sh = input.shelves ?? {};
  const fixedDefault = kind === "tall" ? 1 : 0;
  const fixed = take("shelves.fixed", sh.fixed, sh.fixed_at_mm ? sh.fixed_at_mm.length : fixedDefault, sh.fixed_at_mm ? "as many as the heights given" : kind === "tall" ? "default for a tall cabinet: one, in the middle, to keep the sides straight" : "default: none");
  const onlyDrawers = drawerCount > 0 && doors.count === 0;
  const adjDefault = onlyDrawers ? 0 : kind === "base" ? 1 : kind === "wall" ? (H >= 500 ? 2 : 1) : 4;
  const adjustable = take("shelves.adjustable", sh.adjustable, adjDefault, onlyDrawers ? "default: the drawers fill it" : `default for a ${kind} cabinet`);
  const shelves = { adjustable, fixed, fixed_at: sh.fixed_at_mm ?? null };
  if (fixed > 0) from["shelves.fixed_at_mm"] = sh.fixed_at_mm ? given : "default: spaced evenly";
  const hw = structuredClone(HARDWARE) as unknown as CabinetSpec["hw"];
  for (const group of ["pins", "hinges", "runners"] as const) {
    const own = (input.hardware?.[group] ?? {}) as Record<string, number | undefined>;
    for (const k of Object.keys(HARDWARE[group])) {
      const v = own[k];
      if (v !== undefined) (hw[group] as Record<string, number>)[k] = v;
      from[`hardware.${group}.${k}`] = v !== undefined ? given : HW_SOURCE[group];
    }
  }
  const spec: CabinetSpec = { kind, W, H, D, t, material, construction, back, toe, top, shelves, doors, fronts, drawers, hw };
  return { spec, from, missing, input };
}
export type CabinetResolved = ReturnType<typeof resolveCabinet>;

/* ---------------- the facts said back ---------------- */
export type FrontFact = { id: string; name: string; size_mm: [number, number]; from_left_mm: number; from_floor_mm: number; hinge?: "left" | "right"; hinge_cups_mm?: number[] };
export type ShelfFact = { id: string; kind: "fixed" | "adjustable"; size_mm: Vec3; top_face_mm: number; on_pin_hole_mm?: number };
export type PinRowFact = { space: string; first_mm: number; last_mm: number; holes_per_row: number; rows_mm_from_front: number[] };
export type DrawerFact = { id: string; front_mm: [number, number]; box_mm: { width: number; depth: number; height: number }; box_bottom_from_floor_mm: number; runner_mm: number; corners: string };
export type CabinetFacts = {
  cabinet: string;
  datum: string;
  measured: string;
  construction: string;
  back: string;
  toe?: string;
  top: string;
  fronts: FrontFact[];
  shelves: ShelfFact[];
  pin_rows: PinRowFact[];
  drawers: DrawerFact[];
  dowels: string;
  hardware: string;
  parts: number;
  counts: Record<string, number>;
  arrangement_placement: { at: Vec3; turn: number };
  warnings: string[];
};
export type CabinetMade = { payload: ModelPayload; facts: CabinetFacts; spec: CabinetSpec };

const r1 = (v: number) => Math.round(v * 10) / 10;
/** The most a carcass joint's dowels are apart. */
export const DOWEL_APART = 150;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const EPS = 1e-6;

/** The cabinet as parts. Refuses impossible combinations in one sentence that says why and what would work. */
export function buildCabinet(resolved: CabinetResolved): CabinetMade {
  if (resolved.missing.length) fail(`Give ${resolved.missing.join(", ")} before making the cabinet.`);
  const s = resolved.spec;
  const { kind, W, H, D, t, construction } = s;
  const warnings: string[] = [];
  const [hLo, hHi] = HEIGHTS[kind];
  if (H < hLo || H > hHi) fail(`A ${kind} cabinet is made from ${hLo} to ${hHi} high here${kind === "tall" ? " (its sides are cut from one 2400 sheet)" : ""}, and ${H} was given; give a height in that range${H > hHi && kind !== "tall" ? ", or make it a tall cabinet" : ""}.`);
  if (W > 1200) fail(`A cabinet wider than 1200 needs a divider to hold its shelves and top up; make it as two cabinets.`);
  // ---- toe, top and the carcass box
  const toe = s.toe;
  if (kind === "wall" && resolved.input.toe) fail("A wall cabinet hangs on the wall, so it has no toe kick; leave toe out.");
  if (kind !== "base" && resolved.input.top?.style === "rails") fail(`Rails instead of a top are for a base cabinet under a benchtop; a ${kind} cabinet's top shows, so leave top out (it has a full top).`);
  if (toe && toe.setback >= D / 2) fail(`A toe kick set back ${toe.setback} goes more than halfway under a ${D} deep cabinet; give a setback under ${D / 2} (50 is usual).`);
  const zb = toe ? toe.height : 0; // the carcass box's underside: the bottom panel's underside
  const sideZ0 = toe?.style === "plinth" ? toe.height : 0;
  if (H - zb < 200) fail(`A ${toe!.height} toe kick leaves the carcass only ${H - zb} high; give a lower toe kick or a taller cabinet (the carcass needs 200 at least).`);
  if (s.top.style === "rails" && s.top.rail * 2 + 40 > D) fail(`Two ${s.top.rail} wide rails don't fit across a ${D} deep top with room between them; give narrower rails (top.rail_mm) or a full top.`);
  // ---- the back
  const tb = s.back.thickness;
  const grooved = s.back.style === "groove";
  const backFront = grooved ? D - s.back.inset - tb : D - tb; // the back's front face: where the inside ends
  if (backFront < D * 0.6 || backFront < 120) fail(`The back sits ${r1(D - backFront)} in from the back edge, which leaves only ${r1(backFront)} inside; give a smaller back inset (back.inset_mm) or a deeper cabinet.`);
  // the bottom, top and back rail stop at the back's face, and the back runs past them in the sides' grooves (or
  // rebates), from the bottom's underside to the top: housed parts can't cross the grooves, and dowels over that depth
  // sit on the two rows of shelf-pin holes (37 from the front, 37 from the back's face), one line of holes for both
  const yPanelBack = backFront; // where the bottom, top and back rail end
  const sideDepth = s.back.style === "planted" ? D - tb : D;
  // ---- fronts
  const overlay = s.fronts.style === "overlay";
  const { reveal, gap } = s.fronts;
  const tf = t; // fronts are the board's thickness
  const xLo = overlay ? reveal : t + reveal,
    xHi = W - xLo;
  const zLo = overlay ? zb + reveal : zb + t + reveal,
    zHi = overlay ? H - reveal : H - t - reveal;
  const yFront = overlay ? -tf : 0; // the fronts' front face... their min y
  const nDr = s.drawers.count;
  const nDoors = s.doors.count;
  if (nDr > 0 && kind !== "base") fail(`Drawers are made in base cabinets here (their runners and fronts are laid out for one); leave drawers out of a ${kind} cabinet, or make a base cabinet.`);
  if (s.doors.count !== 1 && resolved.input.doors?.hinge) fail(`doors.hinge is for a single door; ${nDoors === 2 ? "a pair is hinged on its two outside edges" : "there is no door to hinge"}, so leave hinge out.`);
  if (nDr === 0 && resolved.input.drawers?.heights_mm) fail("Drawer heights were given with no drawers; give drawers.count too, or leave the heights out.");
  if (nDr === 0 && resolved.input.drawers?.box) fail("Drawer box sizes were given with no drawers; give drawers.count too, or leave box out.");
  const span = zHi - zLo;
  let heights: number[] = [];
  if (nDr > 0) {
    const given = s.drawers.heights;
    if (nDoors === 0) {
      if (given && given.length === nDr) {
        const total = given.reduce((a, b) => a + b, 0) + (nDr - 1) * gap;
        if (Math.abs(total - span) > 0.5) fail(`The drawer fronts add up to ${r1(total)} with ${nDr === 2 ? "the" : `their ${nDr - 1}`} gap${nDr === 2 ? "" : "s"} of ${gap}, but the front is ${r1(span)} high; give heights that add up to ${r1(span - (nDr - 1) * gap)}, or give all but the bottom one and it takes what is left.`);
        heights = [...given];
      } else if (given && given.length === nDr - 1) {
        const rest = span - given.reduce((a, b) => a + b, 0) - (nDr - 1) * gap;
        if (rest < 80) fail(`Those drawer fronts leave the bottom one ${r1(rest)} high; it needs 80 at least, so give smaller heights above it.`);
        heights = [...given, r1(rest)];
      } else if (given) fail(`Give a height for each of the ${nDr} drawer fronts (or for all but the bottom one, which takes what is left), or leave the heights out for equal fronts.`);
      else {
        const each = Math.floor(((span - (nDr - 1) * gap) / nDr) * 2) / 2;
        heights = Array.from({ length: nDr }, (_, i) => (i < nDr - 1 ? each : r1(span - (nDr - 1) * gap - each * (nDr - 1))));
      }
    } else {
      if (given && given.length !== nDr) fail(`With doors under the drawers, give a height for each of the ${nDr} drawer fronts (the doors take what is left below), or leave them out for 150 each.`);
      heights = given ? [...given] : Array.from({ length: nDr }, () => 150);
    }
    for (const [i, h] of heights.entries()) if (h < 80) fail(`Drawer front ${i + 1} would be ${r1(h)} high; a drawer front needs 80 at least, so give fewer drawers or taller fronts.`);
  }
  // fronts from the top down: drawers, then the doors take the rest
  type Rect = { x0: number; x1: number; z0: number; z1: number };
  const drawerFronts: Rect[] = [];
  let zCursor = zHi;
  for (const h of heights) {
    drawerFronts.push({ x0: xLo, x1: xHi, z0: zCursor - h, z1: zCursor });
    zCursor -= h + gap;
  }
  const doorTop = nDr > 0 ? zCursor : zHi;
  const doorH = doorTop - zLo;
  const hinge = s.hw.hinges;
  const doors: (Rect & { hinge: "left" | "right" })[] = [];
  if (nDoors > 0) {
    const minDoor = 2 * hinge.end_mm + hinge.cup_mm + 20;
    if (doorH < minDoor) fail(nDr > 0 ? `The drawers leave the doors only ${r1(doorH)} high, too short for two hinges ${hinge.end_mm} from each end (${minDoor} at least); give lower drawer fronts or fewer drawers, or no doors.` : `The doors would be only ${r1(doorH)} high, too short for two hinges ${hinge.end_mm} from each end (${minDoor} at least); give a taller cabinet, or no doors.`);
    if (nDoors === 1) doors.push({ x0: xLo, x1: xHi, z0: zLo, z1: doorTop, hinge: s.doors.hinge });
    else {
      const mid = W / 2;
      doors.push({ x0: xLo, x1: mid - gap / 2, z0: zLo, z1: doorTop, hinge: "left" }, { x0: mid + gap / 2, x1: xHi, z0: zLo, z1: doorTop, hinge: "right" });
    }
    const dw = doors[0].x1 - doors[0].x0;
    const cupCentre = hinge.edge_mm + hinge.cup_mm / 2;
    if (dw < 2 * cupCentre + 60) fail(`${nDoors === 2 ? "Each of a pair of doors" : "The door"} would be only ${r1(dw)} wide; give one door, or a wider cabinet.`);
    if (dw > 650) warnings.push(`Each door is ${r1(dw)} wide; doors over about 600 wide tend to sag, so think about ${nDoors === 1 ? "a pair" : "two cabinets"}.`);
  }
  // ---- inside: where shelves and drawer boxes can go
  const inLo = zb + t; // the bottom's top face
  const inHi = H - t; // the top's or rails' underside
  const frontIn = overlay ? 0 : tf; // inset fronts stand in the opening: boxes and shelves stay behind them
  const drawerRooms: { lo: number; hi: number }[] = drawerFronts.map((f, i) => {
    const hi = i === 0 ? inHi : Math.min(inHi, (drawerFronts[i - 1].z0 + f.z1) / 2);
    const below = i + 1 < drawerFronts.length ? drawerFronts[i + 1].z1 : nDoors > 0 ? doorTop : null;
    const lo = below === null ? inLo : Math.max(inLo, (f.z0 + below) / 2);
    return { lo, hi };
  });
  const zoneTop = nDr > 0 ? (nDoors > 0 ? drawerRooms[drawerRooms.length - 1].lo : inLo) : inHi;
  const { adjustable, fixed } = s.shelves;
  if (nDr > 0 && nDoors === 0 && adjustable + fixed > 0) fail("The drawers fill the whole front, so there is nowhere for shelves; leave shelves out, or put doors under the drawers.");
  // ---- fixed shelves (housed), then the spaces between them for adjustable ones
  const fixedZ: number[] = [];
  if (fixed > 0) {
    const at = s.shelves.fixed_at;
    if (at && at.length !== fixed) fail(`${fixed} fixed shelves were asked for with ${at.length} height${at.length === 1 ? "" : "s"}; give a height for each, or leave the heights out and they are spaced evenly.`);
    for (let i = 0; i < fixed; i++) fixedZ.push(at ? at[i] - t : Math.round(inLo + ((zoneTop - inLo) * (i + 1)) / (fixed + 1) - t / 2));
    fixedZ.sort((a, b) => a - b);
    let below = inLo;
    for (const z of fixedZ) {
      if (z < below + 60) fail(`A fixed shelf with its top at ${r1(z + t)} is less than 60 above the ${below === inLo ? "bottom" : "shelf below it"}; give its height (shelves.fixed_at_mm, each shelf's top face above the underside) at least ${r1(below + 60 + t)}.`);
      below = z + t;
    }
    if (zoneTop - below < 60) fail(`The top fixed shelf is less than 60 under ${nDr > 0 ? "the drawers" : "the top"}; give it lower (shelves.fixed_at_mm) or fewer fixed shelves.`);
  }
  const bays: { lo: number; hi: number; shelves: number; name: string }[] = [];
  {
    let lo = inLo;
    for (const [i, z] of [...fixedZ, zoneTop].entries()) {
      bays.push({ lo, hi: z, shelves: 0, name: fixedZ.length === 0 ? "inside" : i === 0 ? "under the first fixed shelf" : i === fixedZ.length ? "over the top fixed shelf" : `over fixed shelf ${i}` });
      lo = z + t;
    }
  }
  for (let k = 0; k < adjustable; k++) {
    // each shelf to the space that has the most height per shelf
    let best = bays[0];
    for (const b of bays) if ((b.hi - b.lo) / (b.shelves + 1) > (best.hi - best.lo) / (best.shelves + 1)) best = b;
    best.shelves++;
  }
  const pin = s.hw.pins;
  const usable = backFront; // the inside's depth, from the front edge to the back's face
  if (adjustable > 0 && usable - pin.back_mm - pin.front_mm < 2 * pin.step_mm) fail(`The inside is only ${r1(usable)} deep, too shallow for two rows of shelf pins ${pin.front_mm} from the front and ${pin.back_mm} from the back; give fixed shelves, or a deeper cabinet.`);
  type Row = { bay: (typeof bays)[number]; holes: number[] };
  const rows: Row[] = [];
  for (const bay of bays) {
    if (!bay.shelves) continue;
    const first = bay.lo + pin.first_mm,
      last = bay.hi - pin.last_mm;
    const n = Math.floor((last - first) / pin.step_mm + 1e-9) + 1;
    if (n < bay.shelves + 1 || n < 2) fail(`The space ${bay.name} is only ${r1(bay.hi - bay.lo)} high: too little for ${bay.shelves} adjustable shel${bay.shelves === 1 ? "f" : "ves"} on pins (holes start ${pin.first_mm} above its floor and stop ${pin.last_mm} under its ceiling); give fewer adjustable shelves or fewer fixed ones.`);
    rows.push({ bay, holes: Array.from({ length: n }, (_, i) => first + i * pin.step_mm) });
  }
  // ---- drawer boxes
  const run = s.hw.runners;
  const bx = s.drawers.box;
  if (nDr > 0 && bx.corners === "dowels" && bx.thickness < 15) fail(`Dowelled drawer corners need box sides 15 thick or more (an 8 dowel wants 3 of board each side of it); give drawers.box.thickness_mm 15 or more, or dovetailed corners (drawers.box.corners dovetails).`);
  const boxW = W - 2 * t - 2 * run.side_mm;
  const roomDeep = usable - frontIn - run.back_mm;
  const runner = Math.floor((roomDeep + EPS) / run.step_mm) * run.step_mm;
  if (nDr > 0) {
    if (boxW < 2 * bx.thickness + 80) fail(`The drawer boxes would be only ${r1(boxW)} wide outside; give a wider cabinet (or less runner room, hardware.runners.side_mm).`);
    if (runner < run.shortest_mm) fail(`The inside is only ${r1(roomDeep)} deep in front of the back for a drawer, and the shortest runner is ${run.shortest_mm}; make the cabinet deeper, or leave drawers out.`);
    if (bx.up + bx.bottom > 40) fail(`A drawer bottom ${bx.bottom} thick ${bx.up} up sits too high in its box; give drawers.box.bottom_up_mm 10 or so.`);
  }
  const boxes = drawerRooms.map((room, i) => {
    const h = Math.floor((room.hi - room.lo - run.below_mm - run.above_mm + EPS) / 5) * 5;
    const minH = bx.up + bx.bottom + 40;
    if (h < Math.max(60, minH)) fail(`Drawer ${i + 1}'s front leaves room for a box only ${Math.max(0, h)} high (${run.below_mm} under it and ${run.above_mm} over it for the runner); a box needs ${Math.max(60, minH)} at least, so give that front more height or have fewer drawers.`);
    return { z0: room.lo + run.below_mm, h };
  });

  // ---------------- the parts ----------------
  const parts: ModelPart[] = [];
  const material: ModelMaterial = s.material;
  const add = (p: ModelPart) => {
    parts.push(p);
    return p;
  };
  const boxPart = (id: string, name: string, min: Vec3, max: Vec3, grain: "x" | "y" | "z", extra: Partial<ModelPart> = {}): ModelPart => {
    const size: Vec3 = [r3(max[0] - min[0]), r3(max[1] - min[1]), r3(max[2] - min[2])];
    if (size.some((v) => v <= 0)) fail(`The ${name.toLowerCase()} comes out with no size; check the cabinet's sizes.`);
    return add({ id, name, material, stock: { type: "box", size }, at: [r3(min[0]), r3(min[1]), r3(min[2])], grain, ...extra });
  };
  // the carcass's joints: dowels along the joint, or housings (stopped short of the front so they don't show)
  const dowelD = 8,
    dowelL = 2 * (t - 6);
  let dowelCount = 0;
  const dowels = (mate: string, length: number, edge: number, step = DOWEL_APART): CadJoint => {
    const room = length - 2 * edge;
    const n = Math.max(2, Math.ceil(room / step - EPS) + 1);
    dowelCount += n;
    return { kind: "dowels", mate, d: dowelD, length: dowelL, count: n, step: r3(room / (n - 1)) };
  };
  const STOP = 10;
  const carcassJoint = (mate: string, along: number, stopped = true): CadJoint => (construction === "dowels" ? dowels(mate, along, Math.min(37, along / 4)) : { kind: "housing", mate, ...(stopped ? { stopped: STOP } : {}) });
  const housed = (mate: string): CadJoint => ({ kind: "housing", mate, stopped: STOP });

  // sides
  const sideH = H - sideZ0;
  const sideHoles = (inner: "left" | "right"): CadHoles[] => {
    if (!rows.length) return [];
    const out: CadHoles[] = [];
    const front = pin.front_mm,
      backRow = usable - pin.back_mm;
    if (sideH > sideDepth) {
      for (const r of rows) out.push({ face: inner, d: pin.d_mm, depth: pin.depth_mm, inset: [front, r3(backRow)], from: r3(r.holes[0] - sideZ0), to: r3(r.holes[r.holes.length - 1] - sideZ0), step: pin.step_mm });
    } else {
      // a side deeper than it is high: its rows of holes run front to back, one row per hole height
      const all = rows.flatMap((r) => r.holes.map((h) => r3(h - sideZ0)));
      for (let i = 0; i < all.length; i += 6) out.push({ face: inner, d: pin.d_mm, depth: pin.depth_mm, inset: all.slice(i, i + 6), from: front, to: r3(backRow), step: r3(backRow - front) });
    }
    if (out.length > MAX_HOLE_ROWS) fail(`The shelf-pin holes come to ${out.length} sets in each side, more than the ${MAX_HOLE_ROWS} a part takes; give fewer fixed shelves.`);
    return out;
  };
  const sideCuts = toe?.style === "notch" ? [{ type: "box" as const, size: [t + 2, toe.setback + 1, toe.height + 1] as Vec3, at: [-1, -1, -1] as Vec3 }] : undefined;
  const sideEdges = (inner: "left" | "right") => (s.back.style === "rebate" ? [{ kind: "rebate" as const, face: inner, along: "back" as const, width: tb, depth: s.back.depth }] : undefined);
  const sides = (["left", "right"] as const).map((which) => {
    const inner = which === "left" ? "right" : "left";
    const x0 = which === "left" ? 0 : W - t;
    const holes = sideHoles(inner);
    return boxPart(which === "left" ? "side-l" : "side-r", "Side", [x0, 0, sideZ0], [x0 + t, sideDepth, H], "z", {
      ...(sideCuts ? { cuts: sideCuts } : {}),
      ...(sideEdges(inner) ? { edges: sideEdges(inner) } : {}),
      ...(holes.length ? { holes } : {}),
    });
  });
  const between = (id: string, name: string, y0: number, y1: number, z0: number, z1: number, grain: "x" | "y" | "z", joints: (mate: string, i: number) => CadJoint, x0 = t, x1 = W - t) => boxPart(id, name, [x0, y0, z0], [x1, y1, z1], grain, { joints: sides.map((sd, i) => joints(sd.id, i)) });

  // bottom, top or rails
  between("bottom", "Bottom", 0, yPanelBack, zb, zb + t, "x", (m) => carcassJoint(m, yPanelBack));
  if (s.top.style === "full") between("top", "Top", 0, yPanelBack, H - t, H, "x", (m) => carcassJoint(m, yPanelBack));
  else {
    between("rail-f", "Front rail", 0, s.top.rail, H - t, H, "x", (m) => carcassJoint(m, s.top.rail));
    between("rail-b", "Back rail", yPanelBack - s.top.rail, yPanelBack, H - t, H, "x", (m) => carcassJoint(m, s.top.rail, false));
  }
  // a toe board between the notched sides (dowelled up into the bottom's underside, its ends against the sides; housed
  // into the sides when the carcass is housed), or a plinth under the carcass
  if (toe?.style === "notch") {
    if (construction === "dowels") boxPart("toe", "Toe board", [t, toe.setback, 0], [W - t, toe.setback + t, zb], "x", { joints: [dowels("bottom", W - 2 * t, 37)] });
    else between("toe", "Toe board", toe.setback, toe.setback + t, 0, zb, "x", (m) => carcassJoint(m, zb, false));
  }
  if (toe?.style === "plinth") {
    const pf = boxPart("plinth-f", "Plinth front", [0, toe.setback, 0], [W, toe.setback + t, zb], "x");
    const pb = boxPart("plinth-b", "Plinth back", [0, sideDepth - t, 0], [W, sideDepth, zb], "x");
    if (sideDepth - t - (toe.setback + t) < 40) fail(`The plinth's ends come out too short; give a smaller toe setback.`);
    for (const which of ["l", "r"] as const) {
      const x0 = which === "l" ? 0 : W - t;
      boxPart(`plinth-${which}`, "Plinth end", [x0, toe.setback + t, 0], [x0 + t, sideDepth - t, zb], "y", { joints: [pf, pb].map((m) => carcassJoint(m.id, zb, false)) });
    }
  }
  // the back
  {
    const back = s.back;
    if (back.style === "groove") {
      const y0 = D - back.inset - tb;
      // (where the sides run on below the bottom, past a notched toe kick, the grooves stop at the bottom's underside,
      // so none shows below the bottom or out of the sides' ends)
      const below = r1(zb - sideZ0);
      boxPart("back", "Back", [t, y0, zb], [W - t, y0 + tb, H], "z", { joints: sides.map((m) => ({ kind: "groove", mate: m.id, depth: back.depth, ...(below > 0 ? { stopped: [below, 0] as [number, number] } : {}) })) });
    } else if (back.style === "rebate") boxPart("back", "Back", [t - back.depth, D - tb, zb], [W - t + back.depth, D, H], "z");
    else boxPart("back", "Back", [0, D - tb, zb], [W, D, H], "z");
  }
  // shelves: fixed ones housed into the sides; adjustable ones resting on pins, 1 clear each side
  const shelfFront = overlay ? 0 : tf + 2;
  const shelfFacts: ShelfFact[] = [];
  fixedZ.forEach((z, i) => {
    const p = between(`shelf-f${i + 1}`, "Fixed shelf", shelfFront, backFront, z, z + t, "x", (m) => housed(m));
    shelfFacts.push({ id: p.id, kind: "fixed", size_mm: [W - 2 * t, r1(backFront - shelfFront), t], top_face_mm: r1(z + t) });
  });
  {
    let n = 0;
    for (const r of rows) {
      const k = r.bay.shelves;
      const used = new Set<number>();
      for (let j = 1; j <= k; j++) {
        const target = r.bay.lo + ((r.bay.hi - r.bay.lo) * j) / (k + 1) - t / 2;
        // the hole whose pin the shelf rests on: nearest the even spacing, one not taken, leaving room for the shelf
        const order = r.holes.map((h, i) => ({ i, d: Math.abs(h + pin.d_mm / 2 - target) })).sort((a, b) => a.d - b.d);
        const pick = order.find((o) => ![...used].some((u) => Math.abs(u - o.i) * pin.step_mm < t + pin.d_mm + 1) && r.holes[o.i] + pin.d_mm / 2 + t <= r.bay.hi - 1);
        if (!pick) fail(`There aren't enough shelf-pin holes ${r.bay.name} for ${k} shelves; give fewer adjustable shelves.`);
        used.add(pick!.i);
        const hole = r.holes[pick!.i];
        const z0 = hole + pin.d_mm / 2;
        n++;
        const p = boxPart(`shelf-a${n}`, "Shelf", [t + 1, shelfFront, z0], [W - t - 1, backFront - 2, z0 + t], "x");
        shelfFacts.push({ id: p.id, kind: "adjustable", size_mm: [W - 2 * t - 2, r1(backFront - 2 - shelfFront), t], top_face_mm: r1(z0 + t), on_pin_hole_mm: r1(hole) });
      }
    }
    shelfFacts.sort((a, b) => a.top_face_mm - b.top_face_mm);
  }
  // doors, with hinge cup holes in the back face
  const frontFacts: FrontFact[] = [];
  doors.forEach((d, i) => {
    const dw = r3(d.x1 - d.x0),
      dh = r3(d.z1 - d.z0);
    const n = 2 + Number(dh > hinge.third_over_mm) + Number(dh > hinge.fourth_over_mm);
    const at = Array.from({ length: n }, (_, k) => r3(hinge.end_mm + (k * (dh - 2 * hinge.end_mm)) / (n - 1)));
    const c = hinge.edge_mm + hinge.cup_mm / 2;
    const across = d.hinge === "left" ? c : r3(dw - c);
    // the face's long way decides how the engine's rows run: up the door, or across it (then each row is one cup, at a
    // hinge's height, and its spacing is the hinges')
    const holes: CadHoles = dh > dw ? { face: "back", d: hinge.cup_mm, depth: hinge.cup_depth_mm, inset: [across], from: hinge.end_mm, to: r3(dh - hinge.end_mm), step: r3((dh - 2 * hinge.end_mm) / (n - 1)) } : { face: "back", d: hinge.cup_mm, depth: hinge.cup_depth_mm, inset: at, from: across, to: across, step: r3((dh - 2 * hinge.end_mm) / (n - 1)) };
    const id = doors.length === 1 ? "door" : i === 0 ? "door-l" : "door-r";
    boxPart(id, "Door", [d.x0, yFront, d.z0], [d.x1, yFront + tf, d.z1], "z", { holes: [holes] });
    frontFacts.push({ id, name: "Door", size_mm: [dw, dh], from_left_mm: r1(d.x0), from_floor_mm: r1(d.z0), hinge: d.hinge, hinge_cups_mm: at.map(r1) });
  });
  // drawers: a front, and a box behind it (sides the full depth, front and back between them, or dovetailed corners)
  const drawerFacts: DrawerFact[] = [];
  drawerFronts.forEach((f, i) => {
    const k = i + 1;
    const fid = `drawer${k}-front`;
    boxPart(fid, "Drawer front", [f.x0, yFront, f.z0], [f.x1, yFront + tf, f.z1], "x");
    frontFacts.push({ id: fid, name: "Drawer front", size_mm: [r1(f.x1 - f.x0), r1(f.z1 - f.z0)], from_left_mm: r1(f.x0), from_floor_mm: r1(f.z0) });
    const b = boxes[i],
      bt = bx.thickness;
    const x0 = t + run.side_mm,
      x1 = W - t - run.side_mm,
      y0 = frontIn,
      y1 = frontIn + runner,
      z0 = b.z0,
      z1 = b.z0 + b.h;
    const dovetails = bx.corners === "dovetails";
    // the box's corners: dowels kept clear of the bottom's grooves (3 past them) and of the box's top edge
    const edge = Math.max(20, bx.up + bx.bottom + dowelD / 2 + 3);
    const boxDowels = (mate: string): CadJoint => {
      const room = b.h - 2 * edge;
      const n = room >= 120 ? 3 : 2;
      dowelCount += n;
      return { kind: "dowels", mate, d: dowelD, length: 2 * (bt - 6), count: n, step: r3(room / (n - 1)) };
    };
    const bf = boxPart(`drawer${k}-box-f`, "Drawer box front", [dovetails ? x0 : x0 + bt, y0, z0], [dovetails ? x1 : x1 - bt, y0 + bt, z1], "x");
    const bb = boxPart(`drawer${k}-box-b`, "Drawer box back", [dovetails ? x0 : x0 + bt, y1 - bt, z0], [dovetails ? x1 : x1 - bt, y1, z1], "x");
    for (const which of ["l", "r"] as const) {
      const sx = which === "l" ? x0 : x1 - bt;
      const p = boxPart(`drawer${k}-side-${which}`, "Drawer side", [sx, y0, z0], [sx + bt, y1, z1], "y");
      if (dovetails) p.joints = [{ kind: "dovetail", mate: bf.id }, { kind: "dovetail", mate: bb.id }];
    }
    if (!dovetails) {
      bf.joints = [boxDowels(`drawer${k}-side-l`), boxDowels(`drawer${k}-side-r`)];
      bb.joints = [boxDowels(`drawer${k}-side-l`), boxDowels(`drawer${k}-side-r`)];
    }
    boxPart(`drawer${k}-bottom`, "Drawer bottom", [x0 + bt, y0 + bt, z0 + bx.up], [x1 - bt, y1 - bt, z0 + bx.up + bx.bottom], "x", { joints: [bf.id, bb.id, `drawer${k}-side-l`, `drawer${k}-side-r`].map((m) => ({ kind: "groove", mate: m })) });
    drawerFacts.push({ id: `drawer${k}`, front_mm: [r1(f.x1 - f.x0), r1(f.z1 - f.z0)], box_mm: { width: r1(boxW), depth: runner, height: b.h }, box_bottom_from_floor_mm: r1(z0), runner_mm: runner, corners: dovetails ? "through dovetails, tails on the sides" : `dowelled, ${dowelD} x ${2 * (bt - 6)}` });
  });
  if (parts.length > MAX_PARTS) fail(`That cabinet comes to ${parts.length} parts, more than the ${MAX_PARTS} a model takes; give fewer drawers or shelves.`);
  // pulled apart: the way it goes together, each part out from the carcass
  {
    const k = Math.max(W, D, 400) * 0.45;
    const move = (id: string, v: Vec3) => {
      const p = parts.find((q) => q.id === id);
      if (p) p.apart = v.map((x) => Math.round(x)) as Vec3;
    };
    move("side-l", [-k, 0, 0]);
    move("side-r", [k, 0, 0]);
    move("top", [0, 0, k * 0.8]);
    move("rail-f", [0, 0, k * 0.8]);
    move("rail-b", [0, 0, k * 0.8]);
    move("back", [0, k * 1.2, 0]);
    move("bottom", [0, 0, -k * 0.25]);
    move("toe", [0, -k * 0.6, -k * 0.25]);
    for (const id of ["plinth-f", "plinth-b", "plinth-l", "plinth-r"]) move(id, [0, 0, -k * 0.6]);
    for (const p of parts) {
      if (p.name === "Fixed shelf") p.apart = [0, Math.round(-k * 0.5), 0];
      if (p.name === "Shelf") p.apart = [0, Math.round(-k * 1.1), 0];
      if (p.name === "Door") p.apart = [Math.round((p.id === "door-l" ? -1 : p.id === "door-r" ? 1 : 0) * k * 0.3), Math.round(-k * 2), 0];
      if (p.name === "Drawer front") p.apart = [0, Math.round(-k * 2.2), 0];
      const dm = /^drawer\d+-(side-l|side-r|box-f|box-b|bottom)$/.exec(p.id);
      if (dm) {
        const out = Math.round(-k * 1.3);
        const own: Record<string, Vec3> = { "side-l": [-k * 0.25, out, 0], "side-r": [k * 0.25, out, 0], "box-f": [0, out - k * 0.3, 0], "box-b": [0, out + k * 0.25, 0], bottom: [0, out, -k * 0.12] };
        p.apart = own[dm[1]].map((x) => Math.round(x)) as Vec3;
      }
    }
  }
  const dims: Dim3[] = [
    { a: [0, yFront, 0], b: [W, yFront, 0] },
    { a: [W, 0, 0], b: [W, 0, H] },
    { a: [W, 0, 0], b: [W, D, 0] },
  ];
  const params = JSON.parse(JSON.stringify(stripMeta(resolved.input))) as Record<string, RecipeValue>;
  const note = `${kind} cabinet ${W} x ${H} x ${D}, ${t} board, ${construction}, ${nDoors} door${nDoors === 1 ? "" : "s"}${nDr ? `, ${nDr} drawer${nDr === 1 ? "" : "s"}` : ""}`.slice(0, 200);
  const payload: ModelPayload = { parts, dims, note, made_by: { recipe: CABINET_RECIPE, params } };
  const problem = modelProblem(payload);
  if (problem) fail(`The cabinet can't be shown as a model (${problem.replace(/\.$/, "")}); check its sizes.`);
  const counts: Record<string, number> = {};
  for (const p of parts) counts[p.name] = (counts[p.name] ?? 0) + 1;
  const pinRows: PinRowFact[] = rows.map((r) => ({ space: r.bay.name, first_mm: r1(r.holes[0]), last_mm: r1(r.holes[r.holes.length - 1]), holes_per_row: r.holes.length, rows_mm_from_front: [pin.front_mm, r1(usable - pin.back_mm)] }));
  const placementY = nDoors || nDr ? Math.min(0, yFront) : 0;
  const facts: CabinetFacts = {
    cabinet: `${kind} cabinet, ${W} wide, ${H} high, ${D} deep, ${t} ${s.material} board`,
    datum: `x 0 is the left side's outside face, y 0 the carcass's front edge (${!(nDoors || nDr) ? "no fronts" : overlay ? `the fronts stand in front of it, to y ${yFront}` : "the fronts stand in the opening, flush with it"}), z 0 the cabinet's underside${kind === "wall" ? "" : " (the floor)"}; heights are from z 0`,
    measured: "Sizes are finished boards: width across, then height (a front) or depth; a part's own joints and holes are in the cut list and on its drawing. Drawer box sizes are outside sizes; runner length is the box's depth.",
    construction: construction === "dowels" ? `dowelled: ${dowelD} x ${dowelL} dowels, 37 in from each edge of a joint (a quarter of a narrow one) and no more than ${DOWEL_APART} apart; fixed shelves housed ${Math.max(3, Math.round(t / 3))} deep, stopped ${STOP} short of the front` : `housed: top, bottom, rails and fixed shelves housed ${Math.max(3, Math.round(t / 3))} deep into the sides, stopped ${STOP} short of the front; the toe board and back rail housed through`,
    back: s.back.style === "groove" ? `${tb} back in grooves ${tb} wide, ${s.back.depth} deep, ${s.back.inset} in from the back edge, in the sides; it runs from the bottom's underside to the top, and the bottom and top stop at its face${zb - sideZ0 > 0 ? `; the grooves stop at the bottom's underside, ${r1(zb - sideZ0)} up the sides, so none shows below it` : ""}` : s.back.style === "rebate" ? `${tb} back in a rebate ${tb} wide and ${s.back.depth} deep in each side; the top and bottom stop at its face` : `${tb} back planted on the back edges, the full width`,
    ...(toe ? { toe: toe.style === "notch" ? `notched sides, ${toe.height} high, ${toe.setback} back, a toe board across` : `a separate plinth ${toe.height} high, its front ${toe.setback} back, under the carcass` } : {}),
    top: s.top.style === "rails" ? `two rails ${s.top.rail} wide, front and back, for a benchtop` : "a full top",
    fronts: frontFacts,
    shelves: shelfFacts,
    pin_rows: pinRows,
    drawers: drawerFacts,
    dowels: dowelCount ? `${dowelCount} dowels ${dowelD} across (carcass ${dowelD} x ${dowelL}${nDr && bx.corners === "dowels" ? `, drawer boxes ${dowelD} x ${2 * (bx.thickness - 6)}` : ""}), bought ready made` : "none",
    hardware: "Shelf pins, hinge cups and runners use common values, not a standard; check the sheet of each fitting before cutting.",
    parts: parts.length,
    counts,
    arrangement_placement: { at: [0, placementY, 0], turn: 0 },
    warnings,
  };
  return { payload, facts, spec: s };
}

/** What a recipe keeps: the values as given (the title and source words go with the model, not the recipe). */
function stripMeta(input: CabinetInput) {
  const { title: _t, ...rest } = input;
  return rest;
}

export function makeCabinet(raw: unknown): CabinetMade | { error: string; missing?: string[] } {
  try {
    const r = resolveCabinet(parseCabinet(raw));
    if (r.missing.length) return { error: `Give ${r.missing.join(", ")} before making the cabinet.`, missing: r.missing };
    return buildCabinet(r);
  } catch (e) {
    if (e instanceof CabinetError) return { error: e.message };
    throw e;
  }
}

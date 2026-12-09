// Made-up models for the CAD engine's tests: one small model per joint or feature, each with the volume worked out by
// hand (a closed form), and three whole pieces (a framed door, a bookcase, a table). Millimetres, z up, front is low y,
// left is low x. Every existing field is as before; joints, edges, holes and profile are the new optional ones.
import type { ModelPart, ModelPayload } from "../../src/shared/protocol.js";

/** One model per joint or feature, with what its numbers should be. */
export const CASES = {
  tenon_blind: {
    parts: [
      { id: "post", name: "Post", material: "hardwood", stock: { type: "box", size: [70, 70, 600] } },
      { id: "rail", name: "Rail", material: "hardwood", stock: { type: "box", size: [400, 35, 90] }, at: [70, 17.5, 300], joints: [{ kind: "tenon", mate: "post" }] },
    ],
  },
  tenon_through: {
    parts: [
      { id: "post", name: "Post", material: "hardwood", stock: { type: "box", size: [70, 70, 600] } },
      { id: "rail", name: "Rail", material: "hardwood", stock: { type: "box", size: [400, 35, 90] }, at: [70, 17.5, 300], joints: [{ kind: "tenon", mate: "post", type: "through" }] },
    ],
  },
  housing: {
    parts: [
      { id: "side", name: "Side", material: "ply", stock: { type: "box", size: [18, 300, 720] } },
      { id: "shelf", name: "Shelf", material: "ply", stock: { type: "box", size: [500, 280, 18] }, at: [18, 0, 350], joints: [{ kind: "housing", mate: "side" }] },
    ],
  },
  housing_stopped: {
    parts: [
      { id: "side", name: "Side", material: "ply", stock: { type: "box", size: [18, 300, 720] } },
      { id: "shelf", name: "Shelf", material: "ply", stock: { type: "box", size: [500, 300, 18] }, at: [18, 0, 350], joints: [{ kind: "housing", mate: "side", stopped: 15 }] },
    ],
  },
  rebate: {
    parts: [{ id: "side", name: "Side", material: "ply", stock: { type: "box", size: [18, 300, 720] }, edges: [{ kind: "rebate", face: "right", along: "back", width: 12, depth: 9 }] }],
  },
  half_lap: {
    parts: [
      { id: "a", name: "Cross rail", material: "pine", stock: { type: "box", size: [600, 90, 45] }, at: [0, 255, 0], joints: [{ kind: "half_lap", mate: "b" }] },
      { id: "b", name: "Cross rail", material: "pine", stock: { type: "box", size: [90, 600, 45] }, at: [255, 0, 0] },
    ],
  },
  dowels: {
    parts: [
      { id: "stile", name: "Stile", material: "oak", stock: { type: "box", size: [45, 35, 700] } },
      { id: "rail", name: "Rail", material: "oak", stock: { type: "box", size: [350, 35, 70] }, at: [45, 0, 400], joints: [{ kind: "dowels", mate: "stile" }] },
    ],
  },
  shelf_pins: {
    parts: [{ id: "side", name: "Side", material: "ply", stock: { type: "box", size: [18, 300, 720] }, holes: [{ face: "right", d: 5, depth: 10, inset: 37, from: 96, to: 624, step: 32 }] }],
  },
  dovetail: {
    parts: [
      { id: "side", name: "Drawer side", material: "oak", stock: { type: "box", size: [400, 15, 120] }, joints: [{ kind: "dovetail", mate: "front" }] },
      { id: "front", name: "Drawer front", material: "oak", stock: { type: "box", size: [20, 300, 120] } },
    ],
  },
  fillet_top: {
    parts: [{ id: "top", name: "Top", material: "oak", stock: { type: "box", size: [900, 400, 25] }, edges: [{ kind: "round", edge: "top", size: 3 }] }],
  },
  chamfer_bottom: {
    parts: [{ id: "top", name: "Top", material: "oak", stock: { type: "box", size: [900, 400, 25] }, edges: [{ kind: "chamfer", edge: "bottom", size: 5 }] }],
  },
  arched_rail: {
    parts: [{ id: "rail", name: "Arched rail", material: "oak", stock: { type: "box", size: [1200, 22, 120] }, profile: { shape: "arch", edge: "bottom", rise: 40 } }],
  },
  round_top: {
    parts: [
      {
        id: "top",
        name: "Round top",
        material: "walnut",
        stock: { type: "box", size: [1000, 1000, 32] },
        profile: { shape: "round" },
        edges: [
          { kind: "round", edge: "top", size: 6 },
          { kind: "chamfer", edge: "bottom", size: 10 },
        ],
      },
    ],
  },
} satisfies Record<string, ModelPayload>;

/** Two edge treatments meeting square at a corner overlap by the integral of (width at height)² over the size. */
function cornerOverlap(r: number, at: (z: number) => number) {
  let s = 0;
  const N = 200_000;
  for (let i = 0; i < N; i++) s += at(((i + 0.5) / N) * r) ** 2;
  return (s * r) / N;
}

/** The hand-worked numbers for each case (mm³ unless said). */
export const CLOSED = {
  tenon_blind: { tenon: 12 * 70 * 47 },
  tenon_through: { tenon: 12 * 70 * 70 },
  housing: { removed: 280 * 18 * 6 },
  housing_stopped: { removed: (300 - 15) * 18 * 6 },
  rebate: { removed: 12 * 9 * 720 },
  half_lap: { removedEach: (90 * 90 * 45) / 2 },
  // two 8 x 40 dowels, half of each in each part
  dowels: { removedEach: 2 * Math.PI * 4 * 4 * 20 },
  // 2 rows (37 in from each long edge) of 17 holes (96 to 624 at 32), 5 across and 10 deep
  shelf_pins: { removed: 34 * Math.PI * 2.5 * 2.5 * 10, count: 34 },
  // the corner the two boards share, 20 x 15 x 120; the tails: 2 tails 45 wide at the end, 45 - 2 x 20 / 7 at the baseline
  dovetail: { corner: 20 * 15 * 120, tails: 2 * ((45 + (45 - 40 / 7)) / 2) * 20 * 15 },
  fillet_top: (() => {
    const r = 3;
    return { removed: r * r * (1 - Math.PI / 4) * 2 * (900 + 400) - 4 * cornerOverlap(r, (z) => r - Math.sqrt(r * r - (r - z) ** 2)) };
  })(),
  chamfer_bottom: (() => {
    const c = 5;
    return { removed: 0.5 * c * c * 2 * (900 + 400) - 4 * cornerOverlap(c, (z) => c - z) };
  })(),
  arched_rail: (() => {
    const L = 1200,
      h = 40;
    const R = (L * L) / 4 / (2 * h) + h / 2;
    const seg = R * R * Math.acos((R - h) / R) - (R - h) * Math.sqrt(2 * R * h - h * h);
    return { radius: R, removed: seg * 22 };
  })(),
  round_top: (() => {
    // Pappus: the disc less the fillet's and the chamfer's rings, each its section's area times its centroid's path
    const R = 500,
      t = 32,
      f = 6,
      c = 10;
    const spandrel = f * f * (1 - Math.PI / 4),
      xbar = (f * (10 - 3 * Math.PI)) / (3 * (4 - Math.PI));
    return { volume: Math.PI * R * R * t - spandrel * 2 * Math.PI * (R - xbar) - 0.5 * c * c * 2 * Math.PI * (R - c / 3) };
  })(),
};

/** 1. A framed door: mortise and tenon at each corner, the outer front edges of the stiles rounded. */
export const DOOR: ModelPayload = {
  note: "Door frame 500 x 700, stiles 60 x 22, rails 70 and 90 x 22, blind tenons",
  parts: [
    { id: "stile_l", name: "Stile", material: "oak", stock: { type: "box", size: [60, 22, 700] }, edges: [{ kind: "round", edge: "front left", size: 2 }] },
    { id: "stile_r", name: "Stile", material: "oak", stock: { type: "box", size: [60, 22, 700] }, at: [440, 0, 0], edges: [{ kind: "round", edge: "front right", size: 2 }] },
    { id: "rail_t", name: "Top rail", material: "oak", stock: { type: "box", size: [380, 22, 70] }, at: [60, 0, 630], joints: [{ kind: "tenon", mate: "stile_l" }, { kind: "tenon", mate: "stile_r" }] },
    { id: "rail_b", name: "Bottom rail", material: "oak", stock: { type: "box", size: [380, 22, 90] }, at: [60, 0, 0], joints: [{ kind: "tenon", mate: "stile_l" }, { kind: "tenon", mate: "stile_r" }] },
  ],
};

/** 2. A bookcase: top, bottom and a fixed shelf housed (the fixed shelf stopped 10 from the front), the back in rebates,
 *  two runs of shelf-pin holes each side, two loose shelves. */
const pins = (face: "left" | "right") => [
  { face, d: 5, depth: 10, inset: [37, 194], from: 224, to: 544 },
  { face, d: 5, depth: 10, inset: [37, 194], from: 704, to: 1088 },
];
export const BOOKCASE: ModelPayload = {
  note: "Bookcase 800 x 250 x 1200, 18 ply, housed shelves, 5 mm shelf pins at 32",
  parts: [
    { id: "side_l", name: "Side", material: "ply", stock: { type: "box", size: [18, 250, 1200] }, edges: [{ kind: "rebate", face: "right", along: "back", width: 9, depth: 9 }], holes: pins("right") },
    { id: "side_r", name: "Side", material: "ply", stock: { type: "box", size: [18, 250, 1200] }, at: [782, 0, 0], edges: [{ kind: "rebate", face: "left", along: "back", width: 9, depth: 9 }], holes: pins("left") },
    { id: "top", name: "Top", material: "ply", stock: { type: "box", size: [764, 241, 18] }, at: [18, 0, 1182], joints: [{ kind: "housing", mate: "side_l" }, { kind: "housing", mate: "side_r" }] },
    { id: "bottom", name: "Bottom", material: "ply", stock: { type: "box", size: [764, 241, 18] }, at: [18, 0, 80], joints: [{ kind: "housing", mate: "side_l" }, { kind: "housing", mate: "side_r" }] },
    { id: "fixed", name: "Fixed shelf", material: "ply", stock: { type: "box", size: [764, 241, 18] }, at: [18, 0, 620], joints: [{ kind: "housing", mate: "side_l", stopped: 10 }, { kind: "housing", mate: "side_r", stopped: 10 }] },
    { id: "shelf1", name: "Loose shelf", material: "ply", stock: { type: "box", size: [762, 230, 18] }, at: [19, 0, 352] },
    { id: "shelf2", name: "Loose shelf", material: "ply", stock: { type: "box", size: [762, 230, 18] }, at: [19, 0, 896] },
    { id: "back", name: "Back", material: "ply", stock: { type: "box", size: [782, 9, 1200] }, at: [9, 241, 0] },
    { id: "plinth", name: "Plinth", material: "ply", stock: { type: "box", size: [764, 18, 80] }, at: [18, 20, 0] },
  ],
};

/** 3. A table: legs, aprons tenoned into the legs (the front and back ones arched), a top with rounded corners and edges. */
const leg = (id: string, x: number, y: number): ModelPart => ({ id, name: "Leg", material: "oak", stock: { type: "box", size: [55, 55, 692] }, at: [x, y, 0], edges: [{ kind: "chamfer", edge: "bottom", size: 3 }] });
const apronX = (id: string, y: number, l: string, r: string): ModelPart => ({ id, name: "Arched apron", material: "oak", stock: { type: "box", size: [930, 22, 100] }, at: [85, y, 592], profile: { shape: "arch", edge: "bottom", rise: 30 }, joints: [{ kind: "tenon", mate: l }, { kind: "tenon", mate: r }] });
const apronY = (id: string, x: number, f: string, b: string): ModelPart => ({ id, name: "Side apron", material: "oak", stock: { type: "box", size: [22, 480, 100] }, at: [x, 85, 592], joints: [{ kind: "tenon", mate: f }, { kind: "tenon", mate: b }] });
export const TABLE: ModelPayload = {
  note: "Table 1100 x 650 x 720, oak, legs 55 x 55, aprons 100 x 22 tenoned, front and back aprons arched 30",
  parts: [
    leg("leg_fl", 30, 30),
    leg("leg_fr", 1015, 30),
    leg("leg_bl", 30, 565),
    leg("leg_br", 1015, 565),
    apronX("apron_f", 36, "leg_fl", "leg_fr"),
    apronX("apron_b", 592, "leg_bl", "leg_br"),
    apronY("apron_l", 36, "leg_fl", "leg_bl"),
    apronY("apron_r", 1042, "leg_fr", "leg_br"),
    {
      id: "top",
      name: "Top",
      material: "oak",
      stock: { type: "box", size: [1100, 650, 28] },
      at: [0, 0, 692],
      edges: [
        { kind: "round", edge: "vertical", size: 40 },
        { kind: "round", edge: "top", size: 5 },
        { kind: "chamfer", edge: "bottom", size: 4 },
      ],
    },
  ],
};

/** A finished size, thinnest first (thickness, width, length), to compare with a cut list. */
export const sorted = (v: number[]) => [...v].sort((a, b) => a - b);

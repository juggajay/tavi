// The cabinet maker on its own (src/workshop/cabinet.ts), without the CAD engine: every default and where it came from,
// each part's size and place worked out by hand, the shelf-pin rows, the hinge cup holes, the drawer boxes, the dowels,
// and every refusal in its own plain sentence. Made-up cabinets.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { CABINET_RECIPE, MAKERS, MAX_PARTS, modelProblem } from "../../src/store/model.js";
import { DOWEL_APART, HARDWARE, makeCabinet, resolveCabinet, parseCabinet, type CabinetMade } from "../../src/workshop/cabinet.js";
import type { CadHoles, CadJoint, ModelPart } from "../../src/shared/protocol.js";

const made = (input: unknown): CabinetMade => {
  const r = makeCabinet(input);
  if ("error" in r) assert.fail(r.error);
  return r;
};
const refusal = (input: unknown) => {
  const r = makeCabinet(input);
  assert.ok("error" in r, `refused: ${JSON.stringify(input)}`);
  return r.error;
};
const part = (m: CabinetMade, id: string) => {
  const p = m.payload.parts.find((x) => x.id === id);
  assert.ok(p, id);
  return p;
};
const place = (p: ModelPart) => ({ at: p.at, size: p.stock.type === "box" ? p.stock.size : null });

// ---- the defaults, each with where it came from
{
  const r = resolveCabinet(parseCabinet({ kind: "base" }));
  const s = r.spec;
  assert.deepEqual([s.W, s.H, s.D, s.t, s.material, s.construction], [600, 870, 560, 18, "ply", "dowels"]);
  assert.deepEqual(s.back, { style: "groove", thickness: 6, inset: 10, depth: 9 });
  assert.deepEqual(s.toe, { style: "notch", height: 150, setback: 50 });
  assert.deepEqual(s.top, { style: "rails", rail: 100 });
  assert.deepEqual(s.shelves, { adjustable: 1, fixed: 0, fixed_at: null });
  assert.deepEqual(s.doors, { count: 2, hinge: "left" });
  assert.deepEqual(s.fronts, { style: "overlay", reveal: 1.5, gap: 3 });
  assert.equal(s.drawers.count, 0);
  assert.deepEqual(s.hw, HARDWARE);
  assert.deepEqual(r.missing, []);
  assert.equal(r.from.width_mm, "default: a common cabinet width");
  assert.equal(r.from.height_mm, "default for a base cabinet: a 720 carcass on a 150 toe kick, 560 deep, under a benchtop");
  assert.equal(r.from.board_mm, "default (16 also made)");
  assert.equal(r.from.construction, "default (housings offered: top, bottom and fixed shelves housed into the sides)");
  assert.equal(r.from["back.style"], "default (a rebate in the sides, or planted on, offered)");
  assert.equal(r.from["toe.style"], "default (a separate plinth under the carcass offered)");
  assert.equal(r.from["top.style"], "default for a base cabinet, under a benchtop (a full top offered)");
  assert.equal(r.from["doors.count"], "default: a pair from 600 wide");
  assert.equal(r.from["fronts.style"], "default: full overlay (inset offered)");
  // every hardware value says it is a common value, to be checked against the fitting's own sheet
  assert.equal(r.from["hardware.hinges.cup_mm"], "common value; check your hinge's sheet");
  assert.equal(r.from["hardware.pins.front_mm"], "common value; check your shelf pins' sheet");
  assert.equal(r.from["hardware.runners.side_mm"], "common value; check your runner's sheet");
  assert.deepEqual(HARDWARE, {
    pins: { d_mm: 5, depth_mm: 10, step_mm: 32, front_mm: 37, back_mm: 37, first_mm: 64, last_mm: 64 },
    hinges: { cup_mm: 35, cup_depth_mm: 13, edge_mm: 5, end_mm: 100, third_over_mm: 900, fourth_over_mm: 1600 },
    runners: { side_mm: 13, step_mm: 50, shortest_mm: 250, back_mm: 10, below_mm: 10, above_mm: 25 },
  });
  // given values say so, with where they came from when told
  const g = resolveCabinet(parseCabinet({ kind: "wall", width_mm: 450, from: "Sample kitchen plan" }));
  assert.equal(g.from.width_mm, "given (Sample kitchen plan)");
  assert.equal(g.from.kind, "given (Sample kitchen plan)");
  assert.deepEqual([g.spec.H, g.spec.D, g.spec.toe, g.spec.top.style, g.spec.doors.count, g.spec.shelves.adjustable], [720, 300, null, "full", 1, 2]);
  assert.equal(g.from["doors.count"], "default: one door under 600 wide");
  assert.equal(g.from["top.style"], "a wall cabinet's top shows, so it is a full top");
  const tall = resolveCabinet(parseCabinet({ kind: "tall" }));
  assert.deepEqual([tall.spec.H, tall.spec.D, tall.spec.shelves.fixed, tall.spec.shelves.adjustable], [2100, 560, 1, 4]);
  assert.equal(tall.from["shelves.fixed"], "default for a tall cabinet: one, in the middle, to keep the sides straight");
  const drawers = resolveCabinet(parseCabinet({ kind: "base", drawers: { count: 3 } }));
  assert.deepEqual([drawers.spec.doors.count, drawers.spec.shelves.adjustable], [0, 0]);
  assert.deepEqual(drawers.spec.drawers.box, { thickness: 16, corners: "dowels", bottom: 6, up: 10 });
  assert.equal(drawers.from["doors.count"], "default: the drawers fill the front");
  // the kind is the one thing asked for
  const none = makeCabinet({ width_mm: 600 });
  assert.deepEqual(none, { error: "Give kind: a base, wall or tall cabinet before making the cabinet.", missing: ["kind: a base, wall or tall cabinet"] });
}

// ---- the default base cabinet, part by part. x 0 the left side's outside, y 0 the carcass front edge, z 0 the floor.
// Sides 18 x 560 x 870, a 50 x 150 toe notch out of each; the bottom between them at 150, 564 wide, 544 deep (it stops at
// the back's face: 560 less the 10 inset less the 6 back); two 100 rails at the top; the toe board 50 back; the back 6
// thick in the sides' grooves, from the bottom's underside to the top (720); one shelf on pins; two doors 297 x 717.
{
  const m = made({ kind: "base" });
  assert.equal(m.payload.made_by?.recipe, CABINET_RECIPE);
  assert.deepEqual(m.payload.made_by?.params, { kind: "base" });
  assert.equal(modelProblem(m.payload), null);
  assert.deepEqual(m.payload.parts.map((p) => p.id), ["side-l", "side-r", "bottom", "rail-f", "rail-b", "toe", "back", "shelf-a1", "door-l", "door-r"]);
  assert.deepEqual(m.facts.counts, { Side: 2, Bottom: 1, "Front rail": 1, "Back rail": 1, "Toe board": 1, Back: 1, Shelf: 1, Door: 2 });
  assert.deepEqual(place(part(m, "side-l")), { at: [0, 0, 0], size: [18, 560, 870] });
  assert.deepEqual(place(part(m, "side-r")), { at: [582, 0, 0], size: [18, 560, 870] });
  assert.deepEqual(part(m, "side-l").cuts, [{ type: "box", size: [20, 51, 151], at: [-1, -1, -1] }], "the toe notch, through");
  assert.deepEqual(place(part(m, "bottom")), { at: [18, 0, 150], size: [564, 544, 18] });
  assert.deepEqual(place(part(m, "rail-f")), { at: [18, 0, 852], size: [564, 100, 18] });
  assert.deepEqual(place(part(m, "rail-b")), { at: [18, 444, 852], size: [564, 100, 18] });
  assert.deepEqual(place(part(m, "toe")), { at: [18, 50, 0], size: [564, 18, 150] });
  assert.deepEqual(place(part(m, "back")), { at: [18, 544, 150], size: [564, 6, 720] });
  assert.deepEqual(place(part(m, "door-l")), { at: [1.5, -18, 151.5], size: [297, 18, 717] });
  assert.deepEqual(place(part(m, "door-r")), { at: [301.5, -18, 151.5], size: [297, 18, 717] });
  // the back in a groove in each side, 9 deep (half the side), stopped 150 short of the sides' foot: at the bottom's
  // underside, so no groove shows below the bottom or out of the sides' ends
  assert.deepEqual(part(m, "back").joints, [{ kind: "groove", mate: "side-l", depth: 9, stopped: [150, 0] }, { kind: "groove", mate: "side-r", depth: 9, stopped: [150, 0] }]);
  assert.match(m.facts.back, /; the grooves stop at the bottom's underside, 150 up the sides, so none shows below it$/);
  // dowels: 8 x 24 (12 into each, 6 of the 18 left behind), 37 in from each edge and at most 150 apart. The bottom's 544:
  // 470 between the outer two, so 5 at 117.5, the outer two on the pin rows (37 and 507). A rail's 100: a quarter in, 25,
  // so 2 at 50. The toe board up into the bottom: 564 long, 490 between, 5 at 122.5.
  const dowels = (mate: string, count: number, step: number): CadJoint => ({ kind: "dowels", mate, d: 8, length: 24, count, step });
  assert.equal(DOWEL_APART, 150);
  assert.deepEqual(part(m, "bottom").joints, [dowels("side-l", 5, 117.5), dowels("side-r", 5, 117.5)]);
  assert.deepEqual(part(m, "rail-f").joints, [dowels("side-l", 2, 50), dowels("side-r", 2, 50)]);
  assert.deepEqual(part(m, "rail-b").joints, [dowels("side-l", 2, 50), dowels("side-r", 2, 50)]);
  assert.deepEqual(part(m, "toe").joints, [dowels("bottom", 5, 122.5)]);
  assert.match(m.facts.dowels, /^23 dowels 8 across \(carcass 8 x 24\), bought ready made$/);
  // shelf pins: the inside from the bottom's top (168) to the rails' underside (852); holes from 64 above (232) every 32
  // while at least 64 below the top: 18 holes, the last at 776; rows 37 from the front and 37 from the back's face (507)
  const pins = (face: "left" | "right"): CadHoles => ({ face, d: 5, depth: 10, inset: [37, 507], from: 232, to: 776, step: 32 });
  assert.deepEqual(part(m, "side-l").holes, [pins("right")]);
  assert.deepEqual(part(m, "side-r").holes, [pins("left")]);
  assert.deepEqual(m.facts.pin_rows, [{ space: "inside", first_mm: 232, last_mm: 776, holes_per_row: 18, rows_mm_from_front: [37, 507] }]);
  // the shelf: halfway up the 684 inside, on the hole whose pin puts it nearest (488: its underside on the pin, 490.5);
  // 1 clear of each side, 2 short of the back
  assert.deepEqual(place(part(m, "shelf-a1")), { at: [19, 0, 490.5], size: [562, 542, 18] });
  assert.deepEqual(m.facts.shelves, [{ id: "shelf-a1", kind: "adjustable", size_mm: [562, 542, 18], top_face_mm: 508.5, on_pin_hole_mm: 488 }]);
  // hinge cups in each door's back: 35 across, 13 deep, centres 22.5 from the hinge edge, 100 from each end (517 apart)
  assert.deepEqual(part(m, "door-l").holes, [{ face: "back", d: 35, depth: 13, inset: [22.5], from: 100, to: 617, step: 517 }]);
  assert.deepEqual(part(m, "door-r").holes, [{ face: "back", d: 35, depth: 13, inset: [274.5], from: 100, to: 617, step: 517 }]);
  assert.deepEqual(m.facts.fronts.map((f) => [f.id, f.size_mm, f.from_left_mm, f.from_floor_mm, f.hinge, f.hinge_cups_mm]), [
    ["door-l", [297, 717], 1.5, 151.5, "left", [100, 617]],
    ["door-r", [297, 717], 301.5, 151.5, "right", [100, 617]],
  ]);
  // grain: up the sides, doors and back; across the bottom, rails, toe board and shelf
  assert.deepEqual(m.payload.parts.map((p) => p.grain), ["z", "z", "x", "x", "x", "x", "z", "x", "z", "z"]);
  // where it stands: the doors' front face is y -18, the placement's corner
  assert.deepEqual(m.facts.arrangement_placement, { at: [0, -18, 0], turn: 0 });
  assert.ok(m.payload.parts.every((p) => p.material === "ply"));
  // pulled apart: every part has a move of its own
  assert.ok(m.payload.parts.every((p) => Array.isArray(p.apart) && p.apart.some((v) => v !== 0)));
  assert.deepEqual(m.facts.warnings, []);
}

// ---- three drawers: equal fronts 237 (717 less two gaps of 3, in three); boxes 538 wide (600 less the sides less 13 for
// each runner), 500 deep (544 in front of the back less 10, down to the 50 below), as high as each front's room allows
{
  const m = made({ kind: "base", drawers: { count: 3 } });
  assert.equal(m.payload.parts.length, 25);
  assert.deepEqual(m.facts.fronts.map((f) => [f.id, f.size_mm, f.from_floor_mm]), [
    ["drawer1-front", [597, 237], 631.5],
    ["drawer2-front", [597, 237], 391.5],
    ["drawer3-front", [597, 237], 151.5],
  ]);
  // each front's room: between the middles of the gaps above and below it (the top one up to the rails' underside, the
  // bottom one down to the bottom's top), less 10 under the box and 25 over it, down to 5s: 222 - 35 = 185; 240 - 35 = 205
  assert.deepEqual(m.facts.drawers.map((d) => [d.box_mm, d.box_bottom_from_floor_mm, d.runner_mm]), [
    [{ width: 538, depth: 500, height: 185 }, 640, 500],
    [{ width: 538, depth: 500, height: 205 }, 400, 500],
    [{ width: 538, depth: 500, height: 185 }, 178, 500],
  ]);
  assert.deepEqual(place(part(m, "drawer1-side-l")), { at: [31, 0, 640], size: [16, 500, 185] });
  assert.deepEqual(place(part(m, "drawer1-box-f")), { at: [47, 0, 640], size: [506, 16, 185] });
  assert.deepEqual(place(part(m, "drawer1-box-b")), { at: [47, 484, 640], size: [506, 16, 185] });
  // the bottom between the four, 10 up, 6 thick, in grooves in all four
  assert.deepEqual(place(part(m, "drawer1-bottom")), { at: [47, 16, 650], size: [506, 468, 6] });
  assert.deepEqual(part(m, "drawer1-bottom").joints!.map((j) => [j.kind, j.mate]), [["groove", "drawer1-box-f"], ["groove", "drawer1-box-b"], ["groove", "drawer1-side-l"], ["groove", "drawer1-side-r"]]);
  // the corners dowelled, 8 x 20 in the 16 sides, kept 3 clear of the bottom's groove (23 from the box's lower edge):
  // a 185 box has 139 between, so 3 at 69.5
  assert.deepEqual(part(m, "drawer1-box-f").joints, [
    { kind: "dowels", mate: "drawer1-side-l", d: 8, length: 20, count: 3, step: 69.5 },
    { kind: "dowels", mate: "drawer1-side-r", d: 8, length: 20, count: 3, step: 69.5 },
  ]);
  assert.ok(!m.payload.parts.some((p) => p.name === "Shelf" || p.name === "Door"));
  // dovetailed corners instead: tails on the sides, front and back between them running to the outside
  const dt = made({ kind: "base", drawers: { count: 2, box: { corners: "dovetails" } } });
  assert.deepEqual(part(dt, "drawer1-side-l").joints, [{ kind: "dovetail", mate: "drawer1-box-f" }, { kind: "dovetail", mate: "drawer1-box-b" }]);
  assert.deepEqual(place(part(dt, "drawer1-box-f")).size![0], 538);
  // given heights, the bottom one taking what is left
  const given = made({ kind: "base", drawers: { count: 3, heights_mm: [150, 250] } });
  assert.deepEqual(given.facts.fronts.map((f) => f.size_mm[1]), [150, 250, 311]);
  // drawers over doors: 150 each by default, the doors below take the rest
  const mixed = made({ kind: "base", drawers: { count: 1 }, doors: { count: 2 } });
  assert.deepEqual(mixed.facts.fronts.map((f) => [f.id, f.size_mm]), [["door-l", [297, 564]], ["door-r", [297, 564]], ["drawer1-front", [597, 150]]]);
  assert.equal(mixed.facts.shelves.length, 1);
}

// ---- a wall cabinet: 600 x 720 x 300, a full top and bottom, two shelves, two doors, no toe kick
{
  const m = made({ kind: "wall" });
  assert.deepEqual(m.payload.parts.map((p) => p.id), ["side-l", "side-r", "bottom", "top", "back", "shelf-a1", "shelf-a2", "door-l", "door-r"]);
  assert.deepEqual(place(part(m, "top")), { at: [18, 0, 702], size: [564, 284, 18] });
  assert.deepEqual(place(part(m, "bottom")), { at: [18, 0, 0], size: [564, 284, 18] });
  assert.deepEqual(place(part(m, "back")), { at: [18, 284, 0], size: [564, 6, 720] });
  // the 284 inside: 3 dowels at 105 (37 and 247, on the pin rows)
  assert.deepEqual(part(m, "top").joints![0], { kind: "dowels", mate: "side-l", d: 8, length: 24, count: 3, step: 105 });
  assert.deepEqual(part(m, "side-l").holes, [{ face: "right", d: 5, depth: 10, inset: [37, 247], from: 82, to: 626, step: 32 }]);
  // the shelves' middles at thirds of the 684 inside (246, 474), each on the hole that puts it nearest: holes at 242 and
  // 466, the shelf on top of a 5 pin (2.5 above the hole's centre), so tops at 262.5 and 486.5
  assert.deepEqual(m.facts.shelves.map((s) => [s.on_pin_hole_mm, s.top_face_mm]), [[242, 262.5], [466, 486.5]]);
  assert.deepEqual(m.facts.arrangement_placement.at, [0, -18, 0]);
  assert.equal(m.facts.toe, undefined);
}

// ---- a tall cabinet: 2100 high, one fixed shelf in the middle (housed 6 deep, stopped 10 short of the front), four on
// pins shared between the two spaces, two doors 1947 high with four hinges (over 1600), evenly spaced
{
  const m = made({ kind: "tall", shelves: { fixed: 1 } });
  assert.deepEqual(place(part(m, "shelf-f1")), { at: [18, 0, 1116], size: [564, 544, 18] });
  assert.deepEqual(part(m, "shelf-f1").joints, [{ kind: "housing", mate: "side-l", stopped: 10 }, { kind: "housing", mate: "side-r", stopped: 10 }]);
  assert.deepEqual(m.facts.pin_rows.map((r) => [r.space, r.first_mm, r.last_mm, r.holes_per_row]), [["under the first fixed shelf", 232, 1032, 26], ["over the top fixed shelf", 1198, 1998, 26]]);
  assert.equal(part(m, "side-l").holes!.length, 2);
  assert.equal(m.facts.shelves.filter((s) => s.kind === "adjustable").length, 4);
  const door = m.facts.fronts[0];
  assert.deepEqual([door.size_mm, door.hinge_cups_mm], [[297, 1947], [100, 682.3, 1264.7, 1847]]);
  assert.deepEqual(part(m, "door-l").holes, [{ face: "back", d: 35, depth: 13, inset: [22.5], from: 100, to: 1847, step: 582.333 }]);
  // three hinges between 900 and 1600
  const three = made({ kind: "tall", height_mm: 1200, toe: { height_mm: 100 } });
  assert.equal(three.facts.fronts[0].hinge_cups_mm!.length, 3);
}

// ---- the options: housed carcass, a rebated or planted back, a plinth, a full top, inset fronts, a 16 board
{
  const housed = made({ kind: "base", construction: "housings" });
  assert.deepEqual(part(housed, "bottom").joints, [{ kind: "housing", mate: "side-l", stopped: 10 }, { kind: "housing", mate: "side-r", stopped: 10 }]);
  assert.deepEqual(part(housed, "toe").joints, [{ kind: "housing", mate: "side-l" }, { kind: "housing", mate: "side-r" }], "the toe board housed through");
  assert.deepEqual(part(housed, "rail-b").joints![0], { kind: "housing", mate: "side-l" });
  assert.equal(housed.facts.dowels, "none");
  const rebate = made({ kind: "base", back: { style: "rebate" } });
  assert.deepEqual(part(rebate, "side-l").edges, [{ kind: "rebate", face: "right", along: "back", width: 6, depth: 9 }]);
  assert.deepEqual(place(part(rebate, "back")), { at: [9, 554, 150], size: [582, 6, 720] });
  assert.deepEqual(place(part(rebate, "bottom")).size, [564, 554, 18]);
  const planted = made({ kind: "wall", back: { style: "planted" } });
  assert.deepEqual(place(part(planted, "side-l")).size, [18, 294, 720]);
  assert.deepEqual(place(part(planted, "back")), { at: [0, 294, 0], size: [600, 6, 720] });
  const plinth = made({ kind: "base", toe: { style: "plinth" }, top: { style: "full" } });
  assert.deepEqual(place(part(plinth, "side-l")), { at: [0, 0, 150], size: [18, 560, 720] });
  assert.equal(part(plinth, "side-l").cuts, undefined);
  assert.deepEqual(["plinth-f", "plinth-b", "plinth-l", "plinth-r"].map((id) => place(part(plinth, id))), [
    { at: [0, 50, 0], size: [600, 18, 150] },
    { at: [0, 542, 0], size: [600, 18, 150] },
    { at: [0, 68, 0], size: [18, 474, 150] },
    { at: [582, 68, 0], size: [18, 474, 150] },
  ]);
  assert.ok(part(plinth, "top"));
  const inset = made({ kind: "wall", fronts: { style: "inset" }, board_mm: 16 });
  assert.deepEqual(place(part(inset, "door-l")), { at: [18, 0, 18], size: [281, 16, 684] });
  assert.deepEqual(inset.facts.arrangement_placement.at, [0, 0, 0]);
  // 16 board: dowels 20 long (10 into each, 6 left behind); the back still 284 from the front, so 3 at 105
  assert.deepEqual(part(inset, "bottom").joints![0], { kind: "dowels", mate: "side-l", d: 8, length: 20, count: 3, step: 105 });
  // a door over 600 wide: made, with a word about it
  assert.deepEqual(made({ kind: "base", width_mm: 700, doors: { count: 1 } }).facts.warnings, ["Each door is 697 wide; doors over about 600 wide tend to sag, so think about a pair."]);
  // a door wider than it is high: its cups in rows across it, each row one cup at a hinge's height
  const wide = made({ kind: "base", width_mm: 1200, drawers: { count: 2 }, doors: { count: 2 } });
  assert.deepEqual(part(wide, "door-l").holes, [{ face: "back", d: 35, depth: 13, inset: [100, 311], from: 22.5, to: 22.5, step: 211 }]);
}

// ---- the parts limit: the most this maker makes is under an ordinary model's 60, so it needs no allowance of its own
{
  assert.deepEqual(MAKERS[CABINET_RECIPE], { most: MAX_PARTS, a: "a cabinet", noun: "parts", split: "Make it as two cabinets." });
  const most = made({ kind: "base", height_mm: 1000, toe: { style: "plinth" }, drawers: { count: 6 } });
  // 2 sides, a bottom, 2 rails, the back and 4 plinth boards; each drawer a front, 2 sides, a front and back and a bottom
  assert.equal(most.payload.parts.length, 10 + 6 * 6);
  assert.ok(most.payload.parts.length <= MAX_PARTS);
}

// ---- every refusal: one plain sentence, why and what works
const refusals: [unknown, string][] = [
  [{ kind: "base", colour: "red" }, "colour isn't a value the cabinet maker knows; give only its named values (kind, width_mm, height_mm, depth_mm, board_mm, material, construction, back, toe, top, shelves, doors, fronts, drawers, hardware)."],
  [{ kind: "base", toe: { colour: 1, size: 2 } }, "toe.colour, toe.size aren't values the cabinet maker knows; give only its named values (kind, width_mm, height_mm, depth_mm, board_mm, material, construction, back, toe, top, shelves, doors, fronts, drawers, hardware)."],
  [{ kind: "corner" }, "A cabinet here is a base, wall or tall cabinet; give kind base, wall or tall."],
  [{ kind: "base", board_mm: 12 }, "The board is 18 or 16 thick here; give board_mm 18 or 16."],
  [{ kind: "base", toe: { height_mm: 10 } }, "The cabinet's toe kick height must be at least 50; give a larger value."],
  [{ kind: "base", toe: { height_mm: 900 } }, "The cabinet's toe kick height must be at most 250; give a smaller value."],
  [{ kind: "base", width_mm: "wide" }, "The value for the cabinet's width isn't understood; give it as a number of millimetres."],
  [{ kind: "base", doors: { count: 1.5 } }, "The value for the cabinet's number of doors isn't understood; give it as a whole number."],
  [{ kind: "base", back: { style: "nailed" } }, "The cabinet's back style is one of groove, rebate, planted; give one of those."],
  [{ kind: "base", drawers: { heights_mm: [100, 100, 100, 100, 100, 100, 100] } }, "The cabinet takes at most 6 drawer front heights; give fewer."],
  [{ kind: "base", title: "x".repeat(200) }, "The cabinet's title is too long; keep it under 120 letters."],
  ["cabinet", "The cabinet's values aren't understood; give them as a group of named values."],
  [{ kind: "base", height_mm: 1100 }, "A base cabinet is made from 400 to 1000 high here, and 1100 was given; give a height in that range, or make it a tall cabinet."],
  [{ kind: "tall", height_mm: 1000 }, "A tall cabinet is made from 1200 to 2400 high here (its sides are cut from one 2400 sheet), and 1000 was given; give a height in that range."],
  [{ kind: "base", width_mm: 1500 }, "A cabinet wider than 1200 needs a divider to hold its shelves and top up; make it as two cabinets."],
  [{ kind: "wall", toe: { height_mm: 100 } }, "A wall cabinet hangs on the wall, so it has no toe kick; leave toe out."],
  [{ kind: "tall", top: { style: "rails" } }, "Rails instead of a top are for a base cabinet under a benchtop; a tall cabinet's top shows, so leave top out (it has a full top)."],
  [{ kind: "base", depth_mm: 200, toe: { setback_mm: 100 } }, "A toe kick set back 100 goes more than halfway under a 200 deep cabinet; give a setback under 100 (50 is usual)."],
  [{ kind: "base", height_mm: 400, toe: { height_mm: 250 } }, "A 250 toe kick leaves the carcass only 150 high; give a lower toe kick or a taller cabinet (the carcass needs 200 at least)."],
  [{ kind: "base", depth_mm: 300, top: { rail_mm: 150 } }, "Two 150 wide rails don't fit across a 300 deep top with room between them; give narrower rails (top.rail_mm) or a full top."],
  [{ kind: "wall", depth_mm: 150, back: { inset_mm: 50 } }, "The back sits 56 in from the back edge, which leaves only 94 inside; give a smaller back inset (back.inset_mm) or a deeper cabinet."],
  [{ kind: "wall", drawers: { count: 2 } }, "Drawers are made in base cabinets here (their runners and fronts are laid out for one); leave drawers out of a wall cabinet, or make a base cabinet."],
  [{ kind: "base", doors: { count: 2, hinge: "left" } }, "doors.hinge is for a single door; a pair is hinged on its two outside edges, so leave hinge out."],
  [{ kind: "base", doors: { count: 0, hinge: "right" } }, "doors.hinge is for a single door; there is no door to hinge, so leave hinge out."],
  [{ kind: "base", drawers: { heights_mm: [200] } }, "Drawer heights were given with no drawers; give drawers.count too, or leave the heights out."],
  [{ kind: "base", drawers: { box: { corners: "dovetails" } } }, "Drawer box sizes were given with no drawers; give drawers.count too, or leave box out."],
  [{ kind: "base", drawers: { count: 2, heights_mm: [300, 300] } }, "The drawer fronts add up to 603 with the gap of 3, but the front is 717 high; give heights that add up to 714, or give all but the bottom one and it takes what is left."],
  [{ kind: "base", drawers: { count: 3, heights_mm: [320, 320] } }, "Those drawer fronts leave the bottom one 71 high; it needs 80 at least, so give smaller heights above it."],
  [{ kind: "base", drawers: { count: 4, heights_mm: [200] } }, "Give a height for each of the 4 drawer fronts (or for all but the bottom one, which takes what is left), or leave the heights out for equal fronts."],
  [{ kind: "base", drawers: { count: 2, heights_mm: [150] }, doors: { count: 2 } }, "With doors under the drawers, give a height for each of the 2 drawer fronts (the doors take what is left below), or leave them out for 150 each."],
  [{ kind: "base", drawers: { count: 6 }, height_mm: 600 }, "Drawer front 1 would be 72 high; a drawer front needs 80 at least, so give fewer drawers or taller fronts."],
  [{ kind: "base", drawers: { count: 4 }, doors: { count: 2 } }, "The drawers leave the doors only 105 high, too short for two hinges 100 from each end (255 at least); give lower drawer fronts or fewer drawers, or no doors."],
  [{ kind: "wall", height_mm: 250 }, "The doors would be only 247 high, too short for two hinges 100 from each end (255 at least); give a taller cabinet, or no doors."],
  [{ kind: "wall", width_mm: 150, doors: { count: 2 } }, "Each of a pair of doors would be only 72 wide; give one door, or a wider cabinet."],
  [{ kind: "base", drawers: { count: 3 }, shelves: { adjustable: 1 } }, "The drawers fill the whole front, so there is nowhere for shelves; leave shelves out, or put doors under the drawers."],
  [{ kind: "tall", shelves: { fixed: 2, fixed_at_mm: [900] } }, "2 fixed shelves were asked for with 1 height; give a height for each, or leave the heights out and they are spaced evenly."],
  [{ kind: "tall", shelves: { fixed_at_mm: [200] } }, "A fixed shelf with its top at 200 is less than 60 above the bottom; give its height (shelves.fixed_at_mm, each shelf's top face above the underside) at least 246."],
  [{ kind: "tall", shelves: { fixed_at_mm: [900, 950] } }, "A fixed shelf with its top at 950 is less than 60 above the shelf below it; give its height (shelves.fixed_at_mm, each shelf's top face above the underside) at least 978."],
  [{ kind: "tall", shelves: { fixed_at_mm: [2060] } }, "The top fixed shelf is less than 60 under the top; give it lower (shelves.fixed_at_mm) or fewer fixed shelves."],
  [{ kind: "wall", depth_mm: 150, back: { inset_mm: 3 }, hardware: { pins: { front_mm: 50, back_mm: 50 } } }, "The inside is only 141 deep, too shallow for two rows of shelf pins 50 from the front and 50 from the back; give fixed shelves, or a deeper cabinet."],
  [{ kind: "wall", height_mm: 250, doors: { count: 0 }, shelves: { adjustable: 3 } }, "The space inside is only 214 high: too little for 3 adjustable shelves on pins (holes start 64 above its floor and stop 64 under its ceiling); give fewer adjustable shelves or fewer fixed ones."],
  [{ kind: "base", drawers: { count: 2, box: { thickness_mm: 12 } } }, "Dowelled drawer corners need box sides 15 thick or more (an 8 dowel wants 3 of board each side of it); give drawers.box.thickness_mm 15 or more, or dovetailed corners (drawers.box.corners dovetails)."],
  [{ kind: "base", width_mm: 150, doors: { count: 0 }, drawers: { count: 1 } }, "The drawer boxes would be only 88 wide outside; give a wider cabinet (or less runner room, hardware.runners.side_mm)."],
  [{ kind: "base", depth_mm: 250, drawers: { count: 2 } }, "The inside is only 224 deep in front of the back for a drawer, and the shortest runner is 250; make the cabinet deeper, or leave drawers out."],
  [{ kind: "base", drawers: { count: 2, box: { bottom_mm: 12, bottom_up_mm: 30 } } }, "A drawer bottom 12 thick 30 up sits too high in its box; give drawers.box.bottom_up_mm 10 or so."],
  [{ kind: "base", drawers: { count: 2, heights_mm: [90] } }, "Drawer 1's front leaves room for a box only 40 high (10 under it and 25 over it for the runner); a box needs 60 at least, so give that front more height or have fewer drawers."],
  [{ kind: "base", width_mm: 400, depth_mm: 150, top: { style: "full" }, toe: { style: "plinth", setback_mm: 74.5 }, shelves: { adjustable: 0 }, doors: { count: 1 } }, "The plinth's ends come out too short; give a smaller toe setback."],
];
for (const [input, sentence] of refusals) assert.equal(refusal(input), sentence, JSON.stringify(input));

console.log(`cabinet maker: defaults and their sources, four cabinets part by part, the options, and ${refusals.length} refusals`);

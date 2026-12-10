// The CAD fields on a model part (joints, edges, holes, profile): every existing model stays valid and is told apart
// from one that uses them; a mistake in them comes back as one plain sentence naming the part and saying what would
// work; a half lap or a dovetail is placed crossing on purpose, so the quick checks don't call it a clash; an
// arrangement keeps each joint pointing at its mate. Made-up models only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { modelProblem } from "../../src/store/model.js";
import { edgeWordsProblem, lappedPairs, partUsesCad, usesCad } from "../../src/shared/model3d/cadFields.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import { pieceParts } from "../../src/workshop/arrange.js";
import { diffModels, shapeOf } from "../../src/shared/model3d/diff.js";
import type { ModelPart, ModelPayload } from "../../src/shared/protocol.js";
import { BOOKCASE, CASES, DOOR, TABLE } from "./cad-fixtures.js";

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const plain: ModelPayload = {
  parts: [
    { id: "leg", name: "Leg", material: "pine", stock: { type: "box", size: [90, 90, 700] } },
    { id: "rail", name: "Rail", material: "pine", stock: { type: "box", size: [400, 45, 90] }, at: [90, 20, 500], cuts: [{ type: "cyl", r: 6, h: 45, axis: "y", at: [40, 0, 45] }] },
  ],
};

// An existing model is valid and uses none of it; the new examples are valid and do.
assert.equal(modelProblem(plain), null);
assert.equal(usesCad(plain), false);
assert.equal(usesCad({ parts: [{ ...plain.parts[0], joints: [], edges: [], holes: [] }] }), false, "empty lists ask for nothing");
for (const m of [DOOR, BOOKCASE, TABLE, ...Object.values(CASES)]) {
  assert.equal(modelProblem(m), null, JSON.stringify(m).slice(0, 80));
  assert.equal(usesCad(m), true);
}
assert.equal(partUsesCad(DOOR.parts[2]), true);
assert.equal(partUsesCad(BOOKCASE.parts[5]), false, "a loose shelf has none of it");

// One plain sentence for each kind of mistake, naming the part and what would work.
const withPart = (m: ModelPayload, i: number, change: Partial<ModelPart> & Record<string, unknown>) => {
  const c = clone(m);
  c.parts[i] = { ...c.parts[i], ...change } as ModelPart;
  return c;
};
const said = (m: ModelPayload) => modelProblem(m) ?? "";
assert.match(said(withPart(DOOR, 2, { joints: [{ kind: "mortise", mate: "stile_l" } as never] })), /^Part 3 \(Top rail\), joint 1 \(kind\): kind must be tenon, housing, dowels, half_lap, dovetail, mitre or groove\.$/);
assert.match(said(withPart(DOOR, 2, { joints: [{ kind: "tenon", mate: "stile_x" }] })), /^Part 3 \(Top rail\), joint 1 \(mate\): there's no part "stile_x" for it to join; mate is the id of the part it goes into\.$/);
assert.match(said(withPart(DOOR, 2, { joints: [{ kind: "tenon", mate: "rail_t" }] })), /^Part 3 \(Top rail\), joint 1 \(mate\): a part can't be joined to itself; mate is the id of the part it goes into\.$/);
assert.match(said(withPart(DOOR, 2, { joints: [{ kind: "tenon", mate: "stile_l", thick: -7 }] })), /^Part 3 \(Top rail\), joint 1 \(thick\): must be above zero\.$/);
assert.match(said(withPart(DOOR, 2, { joints: [{ kind: "tenon", mate: "stile_l", type: "wedged" } as never] })), /^Part 3 \(Top rail\), joint 1 \(type\): type must be "blind" or "through"\.$/);
assert.match(said(withPart(DOOR, 2, { joints: [{ kind: "dowels", mate: "stile_l", count: 2.5 }] })), /^Part 3 \(Top rail\), joint 1 \(count\): must be a whole number\.$/);
assert.match(said(withPart(DOOR, 0, { edges: [{ kind: "round", edge: "upper", size: 2 }] })), /^Part 1 \(Stile\), edge 1 \(edge\): "upper" isn't a side: name top, bottom, front, back, left or right, two sides that meet \("top front"\), vertical or all\.$/);
assert.match(said(withPart(DOOR, 0, { edges: [{ kind: "round", edge: "top bottom", size: 2 }] })), /^Part 1 \(Stile\), edge 1 \(edge\): top and bottom are opposite sides, so they share no edge; name two sides that meet, such as "top front"\.$/);
assert.match(said(withPart(DOOR, 0, { edges: [{ kind: "rebate", face: "right", along: "left", width: 9, depth: 9 }] })), /^Part 1 \(Stile\), edge 1 \(along\): a rebate runs along an edge of its face, so along must be a side that meets right \(front, back, bottom or top\)\.$/);
assert.match(said(withPart(DOOR, 0, { edges: [{ kind: "groove", edge: "top", size: 2 } as never] })), /^Part 1 \(Stile\), edge 1 \(kind\): kind must be round, chamfer or rebate\.$/);
assert.match(said(withPart(BOOKCASE, 0, { holes: [{ face: "right", d: 8, step: 6 }] })), /^Part 1 \(Side\), holes 1 \(step\): the step \(6\) must be more than the hole's size \(8\), or the holes run together\.$/);
assert.match(said(withPart(BOOKCASE, 0, { holes: [{ face: "inside" as never }] })), /^Part 1 \(Side\), holes 1 \(face\): must be left, right, front, back, bottom or top\.$/);
assert.match(said(withPart(TABLE, 4, { profile: { shape: "arch" } as never })), /^Part 5 \(Arched apron\), profile \(rise\): an arch needs its rise: how far the curve rises at its middle, in mm\.$/);
assert.match(said(withPart(TABLE, 4, { profile: { shape: "oval" } as never })), /^Part 5 \(Arched apron\), profile \(shape\): shape must be "round" or "arch"\.$/);
assert.match(said(withPart(TABLE, 8, { stock: { type: "cyl", r: 500, h: 28, axis: "z", at: [500, 500, 0] }, profile: { shape: "round" } })), /^Part 9 \(Top\), profile: a profile reshapes a box stock; give the part a box stock \(its size is the outline's box\)\.$/);
assert.match(said(withPart(DOOR, 2, { rot: [0, 0, 30] })), /^Part 3 \(Top rail\), joint 1: joints need box-shaped parts square to the model \(turned only by whole right angles\), and Top rail is turned 30°\.$/);
assert.match(said(withPart(DOOR, 0, { stock: { type: "cyl", r: 30, h: 700, axis: "z", at: [30, 11, 0] } })), /^Part 3 \(Top rail\), joint 1: joints need box-shaped parts square to the model \(turned only by whole right angles\), and Stile isn't a box\.$/);
assert.equal(modelProblem(withPart(DOOR, 2, { rot: [0, 0, 180], at: [440, 22, 630] })), null, "a half turn is still square");

// The side names: one or two that meet, vertical, all.
assert.equal(edgeWordsProblem("top"), null);
assert.equal(edgeWordsProblem("Top  Front"), null);
assert.equal(edgeWordsProblem("vertical"), null);
assert.equal(edgeWordsProblem("all"), null);
assert.match(edgeWordsProblem("top front left") ?? "", /one side or two sides that meet/);
assert.match(edgeWordsProblem("top top") ?? "", /top twice/);

// A half lap is placed crossing on purpose: the quick check (no joints in it) doesn't call that a clash or refuse it.
// The same two rails without the joint still clash, as before.
const lap = CASES.half_lap as ModelPayload;
assert.deepEqual([...lappedPairs(lap)], ["0|1"]);
const lapped = checkModel(lap);
assert.deepEqual(lapped.clashes, []);
assert.deepEqual(lapped.errors, []);
assert.deepEqual(lapped.floating, [], "the two rails still touch");
const crossing = checkModel({ parts: lap.parts.map(({ joints: _j, ...p }) => p) });
assert.equal(crossing.clashes.length, 1);
assert.match(crossing.errors.join(" "), /overlap/);
// a tenon's rail only butts against its stile, so the door has nothing to excuse
assert.deepEqual([...lappedPairs(DOOR)], []);
assert.deepEqual(checkModel(DOOR).clashes, []);

// In an arrangement a piece's ids get its key, and each joint's mate gets the same key.
const piece = pieceParts(DOOR, "door")!;
assert.deepEqual(piece.parts.map((p) => p.id), ["door/stile_l", "door/stile_r", "door/rail_t", "door/rail_b"]);
assert.deepEqual(piece.parts[2].joints?.map((j) => j.mate), ["door/stile_l", "door/stile_r"]);
assert.equal(piece.parts[0].joints, undefined, "a part without joints gets none");
assert.deepEqual(DOOR.parts[2].joints?.map((j) => j.mate), ["stile_l", "stile_r"], "the saved model is unchanged");

// A change to a joint, an edge, holes or a profile is a change (the project space's preview and its steps); a part
// without the fields reads exactly as before.
const longer = clone(DOOR);
longer.parts[2].joints = [{ kind: "tenon", mate: "stile_l", length: 30 }, { kind: "tenon", mate: "stile_r" }];
assert.deepEqual(diffModels(DOOR, longer), { added: [], changed: ["rail_t"], removed: [] });
const rounder = clone(TABLE);
rounder.parts[8].edges = [{ kind: "round", edge: "vertical", size: 60 }];
assert.deepEqual(diffModels(TABLE, rounder).changed, ["top"]);
assert.deepEqual(diffModels(DOOR, clone(DOOR)).changed, []);
assert.equal(shapeOf(plain.parts[0]), JSON.stringify(["Leg", "pine", ["box", [90, 90, 700], [0, 0, 0], [0, 0, 0]], [], [0, 0, 0], [0, 0, 0], null, null]));
assert.equal(shapeOf({ ...plain.parts[0], joints: [] }), shapeOf(plain.parts[0]), "an empty list is no change");

console.log("CAD protocol: existing models untouched, plain sentences for every mistake, laps excused, arrangements keep their mates, a joint change is a change.");

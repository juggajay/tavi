// "Pull apart" always shows the parts separately. A model of several parts where no part was given a move for the
// pulled-apart view used to stay together when pulled apart (a small table of 25 parts, 9 December 2026). Now each part
// moves straight out from the middle, the one sitting at the middle goes up, and the bot is told so it can set the
// moves the way the thing goes together. A model with any move of its own is left exactly as made, and so is one part.
// Only what is looked at in 3D gets the moves (the viewer and the pictures build with spread): the checks, the cut list
// and the shop drawings read the model as it was made.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { buildModel } from "../../src/shared/model3d/build.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import { factsFor } from "../../src/brain/modelTools.js";
import type { ModelPart, ModelPayload } from "../../src/shared/protocol.js";

const box = (id: string, size: [number, number, number], at: [number, number, number], apart?: [number, number, number]): ModelPart =>
  ({ id, name: id, material: "oak", stock: { type: "box", size, at }, ...(apart ? { apart } : {}) });
// A small table: a top on four legs, 600 square and 700 high.
const table = (apart?: [number, number, number]): ModelPayload => ({
  parts: [
    box("top", [600, 600, 30], [0, 0, 670], apart),
    box("leg-a", [50, 50, 670], [0, 0, 0]),
    box("leg-b", [50, 50, 670], [550, 0, 0]),
    box("leg-c", [50, 50, 670], [0, 550, 0]),
    box("leg-d", [50, 50, 670], [550, 550, 0]),
  ],
});

const look = { spread: true };
const auto = buildModel(table(), look);
assert.equal(auto.autoApart, true, "no part had a move, so the moves were given");
const move = (id: string) => auto.parts.find((p) => p.id === id)!.apart;
for (const p of auto.parts) assert.ok(Math.hypot(...p.apart) >= 700 * 0.2 - 1, `${p.id} moves far enough to stand clear`);
assert.ok(move("top")[2] > 0 && move("top")[0] === 0 && move("top")[1] === 0, "the top lifts straight up");
assert.ok(move("leg-a")[0] < 0 && move("leg-a")[1] < 0, "a leg moves out from its own corner");
assert.ok(move("leg-d")[0] > 0 && move("leg-d")[1] > 0);
assert.deepEqual(move("leg-a").slice(0, 2).map(Math.abs), move("leg-d").slice(0, 2).map(Math.abs), "opposite legs move the same distance");
// pulled apart it takes more room than put together, and no two parts sit in the same place
assert.ok(auto.bboxApart.max[2] > auto.bbox.max[2] && auto.bboxApart.min[0] < auto.bbox.min[0]);
const moved = auto.parts.map((p) => ({ min: p.bbox.min.map((v, i) => v + p.apart[i]), max: p.bbox.max.map((v, i) => v + p.apart[i]) }));
for (let i = 0; i < moved.length; i++) for (let j = i + 1; j < moved.length; j++)
  assert.ok([0, 1, 2].some((k) => moved[i].max[k] <= moved[j].min[k] || moved[j].max[k] <= moved[i].min[k]), `${auto.parts[i].id} and ${auto.parts[j].id} stand apart`);
// put together it is unchanged
assert.deepEqual(auto.bbox, buildModel(table([0, 0, 200]), look).bbox);
// the checks and the drawings build without spread: nothing is given
const plain = buildModel(table());
assert.equal(plain.autoApart, undefined);
assert.ok(plain.parts.every((p) => p.apart.every((v) => v === 0)));
assert.deepEqual(plain.bboxApart, plain.bbox);

// The bot is told, in words it can act on.
const told = factsFor(checkModel(table()));
assert.match(told.pulled_apart ?? "", /apart/);
assert.match(told.pulled_apart ?? "", /straight out from the middle/);

// A model with a move of its own is left as made: only the top moves, the legs stay.
const own = buildModel(table([0, 0, 200]), look);
assert.equal(own.autoApart, undefined);
assert.deepEqual(own.parts.map((p) => p.apart), [[0, 0, 200], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]]);
assert.equal(factsFor(checkModel(table([0, 0, 200]))).pulled_apart, undefined);

// One part has nothing to pull apart.
const one = buildModel({ parts: [box("block", [100, 50, 40], [0, 0, 0])] }, look);
assert.equal(one.autoApart, undefined);
assert.deepEqual(one.parts[0].apart, [0, 0, 0]);
assert.deepEqual(one.bboxApart, one.bbox);

// Two parts at the same middle (a block inside a ring's place): both still move, upward.
const stacked = buildModel({ parts: [box("a", [100, 100, 100], [0, 0, 0]), box("b", [20, 20, 20], [40, 40, 40])] }, look);
assert.ok(stacked.parts.every((p) => p.apart[2] > 0));
assert.ok(stacked.parts[1].apart[2] > stacked.parts[0].apart[2], "one above the other, not together");

console.log("Pull apart: a model with no moves of its own pulls apart from the middle and says so; one with its own moves, or one part, is left as made.");

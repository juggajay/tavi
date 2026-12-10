// The model checks with the CAD engine's word (src/shared/model3d/check.ts): a joint the engine made is not a clash, a
// dowel in holes it drilled is in a hole, each part's size is its finished size, and a real problem only the engine
// can see (two tenons meeting inside a post) is told in its plain sentence. Without the engine, the plain boards'
// checks, saying so. A model without the CAD fields: checked as before. Through the real worker; made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { cadChecked, modelTools } from "../../src/brain/modelTools.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { CAD_NOT_INSTALLED, cadEngineState, cadForTests, cadModel, stopCadEngine } from "../../src/cad/service.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { CASES, DOOR } from "./cad-fixtures.js";

const checked = async (m: ModelPayload) => checkModel(m, undefined, cadChecked(await cadModel(m)));

// A model without the fields: the same facts as before (only the timing differs), and no engine.
const plain: ModelPayload = { parts: [{ id: "a", name: "Leg", material: "pine", stock: { type: "box", size: [90, 90, 600] } }, { id: "b", name: "Rail", material: "pine", stock: { type: "box", size: [400, 45, 90] }, at: [60, 20, 300] }] };
const plainFacts = checkModel(plain);
assert.deepEqual({ ...plainFacts, ms: 0 }, { ...checkModel(plain, undefined, undefined), ms: 0 });
assert.equal(plainFacts.clashes.length, 1, "a plain overlap is still a clash");
assert.match(plainFacts.errors[0], /^The leg and the rail overlap: about 30 mm into each other/);
assert.equal(cadEngineState().started, false);

// A half lap and a tenon the engine made: no clash, no error; sizes are finished sizes.
const lap = await checked(CASES.half_lap);
assert.deepEqual([lap.clashes, lap.errors], [[], []]);
const door = await checked(DOOR);
assert.deepEqual([door.clashes, door.errors, door.floating], [[], [], []]);
assert.deepEqual(door.parts.find((p) => p.name === "Top rail")?.size_mm, [460, 22, 70], "the rail with its tenons");
assert.deepEqual(checkModel(DOOR).parts.find((p) => p.name === "Top rail")?.size_mm, [380, 22, 70], "the plain board without");

// A dowel of its own in holes the engine drilled: on the plain boards it cuts into both; with the engine it is in its
// holes, through both, across the joint.
const pegged: ModelPayload = {
  parts: [
    { id: "stile", name: "Stile", material: "oak", stock: { type: "box", size: [45, 35, 700] }, holes: [{ face: "right", d: 8, depth: 20, inset: [17.5], from: 435, to: 435 }] },
    { id: "rail", name: "Rail", material: "oak", stock: { type: "box", size: [350, 35, 70] }, at: [45, 0, 400], holes: [{ face: "left", d: 8, depth: 20, inset: [17.5], from: 35, to: 35 }] },
    { id: "dowel", name: "Dowel", material: "hardwood", stock: { type: "cyl", r: 4, h: 40, axis: "x", at: [0, 0, 0] }, at: [25, 17.5, 435] },
  ],
};
assert.ok(checkModel(pegged).errors.some((e) => /^Dowel cuts into the stile: there's no hole for it there\.$/.test(e)), "the plain boards have no hole");
const inHoles = await checked(pegged);
assert.deepEqual([inHoles.clashes, inHoles.errors], [[], []]);
// ...and one drilled in the wrong place still cuts in: the engine finds the dowel passing into the rail
const offHole = structuredClone(pegged);
offHole.parts[1].holes = [{ face: "left", d: 8, depth: 20, inset: [17.5], from: 20, to: 20 }];
const wrong = await checked(offHole);
assert.match(wrong.errors[0], /^Rail and Dowel pass into each other by about \d+ mm³ once the joints are made\. Place parts so they only meet/);

// Two tenons meeting inside a post: the plain boards only butt, so nothing shows there; the engine says it plainly.
const meet: ModelPayload = {
  parts: [
    { id: "post", name: "Post", material: "oak", stock: { type: "box", size: [45, 45, 700] } },
    { id: "a", name: "Left rail", material: "oak", stock: { type: "box", size: [300, 22, 70] }, at: [-300, 11.5, 300], joints: [{ kind: "tenon", mate: "post", length: 40 }] },
    { id: "b", name: "Right rail", material: "oak", stock: { type: "box", size: [300, 22, 70] }, at: [45, 11.5, 300], joints: [{ kind: "tenon", mate: "post", length: 40 }] },
  ],
};
assert.deepEqual([checkModel(meet).clashes, checkModel(meet).errors], [[], []]);
const met = await checked(meet);
assert.equal(met.errors[0], "Right rail's 40 tenon would meet Left rail's tenon inside Post; make it 3 or shorter, or leave length out and it is shortened to clear.");

// show_model passes the engine's word to the checks: the dowel in its holes is shown, not refused.
const tools = modelTools({ ...newTurnCtx(), turn: newTurn() });
const show = tools.find((t) => t.name === "show_model")!;
const shown = JSON.parse(((await show.handler({ title: "Pegged rail", parts: pegged.parts }, {})) as { content: { text: string }[] }).content[0].text);
assert.ok(shown.item, JSON.stringify(shown).slice(0, 300));
assert.equal(shown.parts.find((p: { name: string }) => p.name === "Rail").size_mm.join(), "350,35,70");

// The engine not to be had: the plain boards' checks, and a sentence saying so.
cadForTests.setPackages({ oc: "replicad-opencascadejs-not-installed" });
cadForTests.clearCache();
const without = await checked(DOOR);
assert.deepEqual(without.parts.find((p) => p.name === "Top rail")?.size_mm, [380, 22, 70]);
assert.ok(without.warnings.includes(`${CAD_NOT_INSTALLED} So these checks are on the plain boards, without the joints, edges and holes.`), JSON.stringify(without.warnings));
cadForTests.setPackages();
cadForTests.clearCache();

await stopCadEngine();
console.log("cad-checks: ok");

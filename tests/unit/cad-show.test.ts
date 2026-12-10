// show_model with the CAD fields: a model that uses them is worked out by the CAD engine before it is shown, so a joint
// that can't be made comes back as one plain sentence and nothing is shown; one that can is shown, with each part's
// finished size including what its joints added. A model without them never starts the engine. The tool's own input
// keeps the new fields, and its words give the placement rule and the defaults. Made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { z } from "zod";
import { modelTools } from "../../src/brain/modelTools.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { PLAIN_ELSEWHERE } from "../../src/cad/facts.js";
import { CAD_NOT_INSTALLED, cadEngineState, cadForTests, stopCadEngine } from "../../src/cad/service.js";
import { getItem } from "../../src/store/items.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { CASES, DOOR } from "./cad-fixtures.js";

const tools = modelTools({ ...newTurnCtx(), turn: newTurn() });
const show = tools.find((t) => t.name === "show_model")!;
const call = async (args: Record<string, unknown>) => JSON.parse(((await show.handler(args, {})) as { content: { text: string }[] }).content[0].text);
const model = (title: string, m: ModelPayload) => ({ title, parts: m.parts });

// A model without the CAD fields: shown as before, and the engine never starts.
const plain = await call({ title: "Two boards", parts: [{ id: "a", name: "Leg", material: "pine", stock: { type: "box", size: [90, 90, 600] } }, { id: "b", name: "Rail", material: "pine", stock: { type: "box", size: [400, 45, 90] }, at: [90, 20, 300] }] });
assert.ok(plain.item, "shown");
assert.equal(plain.joinery, undefined);
assert.equal(cadEngineState().started, false, "a plain model never starts the engine");

// The door: shown, the joints kept on the item, and each rail's finished size with its tenons.
const door = await call(model("Door frame", DOOR));
assert.ok(door.item, JSON.stringify(door).slice(0, 300));
assert.equal(door.check, "No clashes, nothing floating.");
const item = getItem(door.item);
assert.equal(item?.kind, "model");
if (item?.kind === "model") assert.deepEqual(item.payload.parts[2].joints, DOOR.parts[2].joints);
assert.deepEqual(door.joinery.parts.find((p: { part: string }) => p.part === "Top rail"), { part: "Top rail", finished_mm: [460, 22, 70], added: ["blind tenon 7 x 44 x 40", "blind tenon 7 x 44 x 40"] });
assert.ok(door.joinery.joints.includes("tenon, Top rail into Stile: blind, 7 thick, 44 wide, 40 long, shoulders 8 and 18"));
assert.ok(door.joinery.parts.find((p: { part: string }) => p.part === "Stile").notes.includes("rounded front left edges 2"));
// what the bot is told about where these shapes are drawn: the 3D view, yes; what else is made from the model, not yet
assert.equal(door.joinery.drawn, PLAIN_ELSEWHERE);
assert.match(door.joinery.drawn, /^The 3D view draws these exact shapes, and the cut list, part labels, cutting layouts and the model checks use their finished sizes .*; the 3D files \(GLB, STL\), the room file, polished pictures, line drawings made without the app and each part's DXF are made from them too, and save_model as 'step' gives them as a STEP file\. The shop drawings are drawn from them too: each part as it is cut, with its joint, hole and edge sizes on its own sheet, and the dowels and splines in the parts schedule; an arrangement's pieces too, each worked out on its own and placed\.$/);
assert.ok(!/not drawn yet/.test(JSON.stringify(door)), "nothing tells the bot they aren't drawn");
assert.equal(cadEngineState().started, true);

// A half lap's crossing parts are shown (the joint takes the crossing out), not refused as a clash.
const lap = await call(model("Cross halving", CASES.half_lap));
assert.ok(lap.item, JSON.stringify(lap));
assert.equal(lap.clashes, undefined);

// Dowels the joint adds are counted.
const dowelled = await call(model("Dowelled rail", CASES.dowels));
assert.deepEqual(dowelled.joinery.added_parts, ["2 dowels 8 x 40"]);

// A joint that can't be made: one plain sentence, nothing shown.
const before = (await call(model("Door frame", DOOR))).item;
const off = structuredClone(DOOR);
off.parts[2].at = [70, 0, 630];
const refused = await call(model("Door frame", off));
assert.equal(refused.item, undefined);
assert.equal(refused.error, "Top rail doesn't touch Stile end-on; place it so its end butts against Stile's face.");
// a mistake in the fields themselves: the same plain sentence as any other model mistake
const named = structuredClone(DOOR);
named.parts[2].joints = [{ kind: "tenon", mate: "left_stile" }];
assert.match((await call(model("Door frame", named))).error, /^Part 3 \(Top rail\), joint 1 \(mate\): there's no part "left_stile" for it to join; mate is the id of the part it goes into\.$/);
assert.ok(before);

// The tool's own input keeps the new fields (they aren't dropped on the way in).
const parsed = z.object(show.inputSchema).parse(model("Door frame", DOOR)) as { parts: { joints?: unknown; edges?: unknown }[] };
assert.deepEqual(parsed.parts[2].joints, DOOR.parts[2].joints);
assert.deepEqual(parsed.parts[0].edges, DOOR.parts[0].edges);
const both: ModelPayload["parts"] = [...CASES.arched_rail.parts, ...CASES.shelf_pins.parts.map((p) => ({ ...p, id: "s" }))];
const table = z.object(show.inputSchema).parse({ title: "Arch", parts: both }) as { parts: { profile?: unknown; holes?: unknown }[] };
assert.deepEqual(table.parts[0].profile, CASES.arched_rail.parts[0].profile);
assert.deepEqual(table.parts[1].holes, CASES.shelf_pins.parts[0].holes);

// Its words: the one placement rule, and the defaults.
assert.match(show.description, /place every part as it looks finished from outside/);
assert.match(show.description, /the joint adds the tenon or housing length/);
assert.match(show.description, /a third of the rail thick, two thirds into the mate, shortened to clear another tenon/);
assert.match(show.description, /dowels 8 x 40 at 32/);
assert.match(show.description, /1 in 7/);

// The engine missing: models that need it say so plainly; the rest are shown as before.
await stopCadEngine();
cadForTests.clearCache();
cadForTests.setPackages({ oc: "replicad-opencascadejs-not-installed" });
assert.equal((await call(model("Door frame", DOOR))).error, CAD_NOT_INSTALLED);
assert.ok((await call({ title: "One board", parts: [{ id: "a", name: "Leg", material: "pine", stock: { type: "box", size: [90, 90, 600] } }] })).item);
cadForTests.setPackages();
await stopCadEngine();
console.log("CAD in show_model: plain models untouched, CAD models worked out first (finished sizes back), refusals plain, the fields kept, the words say the rule and the defaults, a missing engine said plainly.");

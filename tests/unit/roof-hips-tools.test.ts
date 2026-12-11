import "../isolate.js";
import assert from "node:assert/strict";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { workshopTools } from "../../src/workshop/tools.js";
import { getItem } from "../../src/store/items.js";
import { makeRoofFrame, type RoofMade } from "../../src/workshop/roof-frame.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { contactOf } from "../../src/shared/drawing/joints.js";
import { frameWallsOf, makeShopDrawing } from "../../src/brain/shopTools.js";
import { makeFrameSet, FrameError } from "../../src/shared/drawing/frames.js";
import type { Item } from "../../src/shared/protocol.js";
import { MAX_ROOF_PARTS } from "../../src/store/model.js";

const turn = newTurn(), tools = workshopTools({ ...newTurnCtx(), turn });
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find(t => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
const points = [[0, 0], [12000, 0], [12000, 6000], [4000, 6000], [4000, 10000], [0, 10000]];
const roof = { tag: "H2", title: "Sample wing roof", kind: "hip-and-valley", outline: { points, edges: points.map(() => "eave") }, plate_height: 2700, plate_width: 90, pitch: 25, style: "Sample hip style" };
const style = { rafters: { size: [140, 45], spacing: 600 }, ridge: { size: [190, 45] }, hip: { size: [190, 45] }, valley: { size: [190, 45] }, eave_overhang: 450, tail_cut: "plumb" };
const saved = await call("save_wall_style", { name: roof.style, roof: style });
assert.equal(saved.error, undefined, saved.error);
assert.match(saved.style.roof, /hip: 190 x 45; valley: 190 x 45/);
await call("save_wall_style", { name: roof.style, roof: { hip: { size: [210, 50] } } });
assert.match((await call("wall_styles", { name: roof.style })).roof, /hip: 210 x 50; valley: 190 x 45/);
await call("save_wall_style", { name: roof.style, roof: { hip: style.hip } });
const checked = await call("check_roof", roof);
assert.equal(checked.refused, undefined, checked.refused); assert.equal(checked.missing, undefined);
const table = getItem(checked.item) as Extract<Item, { kind: "table" }>;
assert.ok(table.payload.rows.some(r => r[1] === "hip" && r[3] === `style ${roof.style}`));
assert.ok(table.payload.rows.some(r => r[1].startsWith("valley-") && /centre line/.test(r[2])));
const built = await call("make_roof_frame", roof);
assert.equal(built.error, undefined, built.error);
assert.equal(built.parts, 87); assert.equal(built.clashes, undefined);
assert.ok(built.cutting.every((c: { length_mm: number }) => c.length_mm > 0));
assert.equal(built.skeleton.lines.filter((l: { kind: string }) => l.kind === "valley").length, 1);
const item = getItem(built.item) as Extract<Item, { kind: "model" }>;
const recipe = item.payload.made_by!.params;
assert.deepEqual((makeRoofFrame(recipe) as RoofMade).payload, item.payload);
const changed = await call("change_roof_frame", { item: built.item, changes: [{ action: "set", roof: { pitch: 30 } }, { action: "override", override: { do: "move", member: "P1-r4200", by: 100 } }, { action: "override", override: { do: "add", plane: "P1", at: 3900 } }] });
assert.equal(changed.error, undefined, changed.error);
assert.deepEqual(changed.overrides.map((o: { result: string }) => o.result), ["done", "done"]);
assert.equal(changed.rafter_centres_mm["P1-r4200"], 4300);
const changedAgain = await call("change_roof_frame", { item: changed.item, changes: [{ action: "set", roof: { pitch: 27 } }] });
assert.equal(changedAgain.error, undefined, changedAgain.error);
assert.deepEqual(changedAgain.overrides.map((o: { result: string }) => o.result), ["done", "done"]);
assert.equal(changedAgain.rafter_centres_mm["P1-r4200"], 4300);
const resized = await call("change_roof_frame", { item: changedAgain.item, changes: [{ action: "set", roof: { rafters: { spacing: 500 } } }] });
assert.ok(resized.overrides[0].result.startsWith("no longer fits")); assert.equal(resized.overrides[1].result, "done");

// All missing members once, including an incomplete saved style; a caller's own section wins.
await call("save_wall_style", { name: "Sample empty roof", roof: {} });
const missing = await call("check_roof", { ...roof, style: "Sample empty roof" });
for (const text of ["the rafters' size", "the rafter spacing", "the ridge's size", "the hips' size", "the valleys' size"]) assert.equal(missing.missing.filter((m: string) => m === text).length, 1);
const own = await call("make_roof_frame", { ...roof, hip: { size: [200, 50] } });
assert.equal(own.error, undefined, own.error);
assert.ok((getItem(own.item) as Extract<Item, { kind: "model" }>).payload.parts.filter(p => p.name === "Hip").every(p => p.stock.type === "prism" && p.stock.depth === 50));
await call("save_wall_style", { name: roof.style, remove: ["roof.hip"] });
assert.deepEqual((await call("check_roof", roof)).missing, ["the hips' size"]);
await call("save_wall_style", { name: roof.style, roof: { hip: style.hip } });

// The wing end can be a gable. Its adjacent eaves keep their planes; no end plane or wing-end hips are invented.
const mixed = await call("make_roof_frame", { ...roof, title: "Sample gable wing", outline: { points, edges: ["eave", "eave", "eave", "eave", "gable", "eave"] } });
assert.equal(mixed.error, undefined, mixed.error);
assert.ok(!mixed.planes.some((p: { plane: string }) => p.plane === "P5"));
assert.equal(mixed.skeleton.lines.filter((l: { kind: string }) => l.kind === "hip").length, 4);
const mixedItem = getItem(mixed.item) as Extract<Item, { kind: "model" }>;
assert.deepEqual(checkModel(mixedItem.payload).errors, []);
assert.equal(mixed.members["End rafter"], 2);

// Every drawing entry point now draws a hip roof on its own sheets (hip-sheets.ts), alone and as a piece of an arrangement.
const fw = frameWallsOf(mixedItem);
assert.deepEqual(fw, { walls: [{ piece: null, params: mixedItem.payload.made_by!.params, kind: "roof" }], others: [] });
const hipSet = makeFrameSet({ model: mixedItem.payload, frames: [{ piece: null, params: mixedItem.payload.made_by!.params, kind: "roof" }], title: mixedItem.title, number: "SAMPLE-001", revision: "P1", status: "PRELIMINARY", revisions: [], project: "Sample", client: "Sample", drawn: "AB", date: "04.12.26", materials: { all: "Sample pine" } });
assert.deepEqual(hipSet.sheets.slice(0, 2).map(s => s.meta.frame?.kind), ["roof-plan", "roof-section"]);
assert.ok(hipSet.frames!.roofs[0].made.geom.skeleton, "drawn from the hip maker's own skeleton");
assert.match(String((await makeShopDrawing(turn, { model: mixed.item })).needs), /client/, "asks once for who it's for, as any drawing does");
const drawnMixed = await makeShopDrawing(turn, { model: mixed.item, project: "Sample", client: "Sample", asked: true });
assert.equal(drawnMixed.error, undefined, String(drawnMixed.error));
assert.match(String(drawnMixed.drew), /roof H2's plan with every plane's rafter centres along its eave.*cutting list/);
const drawnBuilt = await makeShopDrawing(turn, { model: built.item, project: "Sample", client: "Sample", asked: true });
assert.equal(drawnBuilt.error, undefined, String(drawnBuilt.error));
const arrangement = await call("arrange_models", { title: "Sample hip roof set", pieces: [{ item: mixed.item, name: "H2", at: [0, 0] }] });
assert.equal(arrangement.error, undefined, arrangement.error);
const drawnSet = await makeShopDrawing(turn, { model: arrangement.item, project: "Sample", client: "Sample", asked: true });
assert.equal(drawnSet.error, undefined, String(drawnSet.error));
assert.ok((drawnSet.sheets as string[]).includes("ROOF H2 PLAN"));
const rectangle = await call("change_roof_frame", { item: mixed.item, changes: [{ action: "set", roof: { kind: "hip", outline: { length: 9000, width: 6000 } } }] });
assert.equal(rectangle.error, undefined, rectangle.error); assert.equal(rectangle.parts, 51);

// A realistic L stays well below 400; a dense large L is refused before it can be saved over the model limit.
assert.ok(built.parts < MAX_ROOF_PARTS / 3);
const bigPoints = [[0, 0], [30000, 0], [30000, 14000], [14000, 14000], [14000, 30000], [0, 30000]];
const tooMany = makeRoofFrame({ ...roof, style: { name: "Sample", roof: style }, outline: { points: bigPoints, edges: bigPoints.map(() => "eave") }, rafters: { size: [240, 45], spacing: 200 }, hip: { size: [240, 45] }, valley: { size: [240, 45] }, ridge: { size: [240, 45] } });
assert.ok("error" in tooMany); assert.match((tooMany as { error: string }).error, /limit is 400/);
console.log(`hip tools: styles, table, make, change, saved overrides, mixed gable wing and its drawings; realistic L ${built.parts} of ${MAX_ROOF_PARTS} parts`);

// A plain add does not target an existing fixed end: 3900 is 300 from 3600 and 4200,
// leaving 300-45=255 mm clear at either side, and 9000-3900=5100 to the gable.
const gable = await call("make_roof_frame", { ...roof, title: "Sample fixed end", kind: "hip", outline: { length: 9000, width: 6000, edges: ["eave", "gable", "eave", "eave"] } });
assert.equal(gable.error, undefined, gable.error);
const added = await call("change_roof_frame", { item: gable.item, changes: [{ action: "override", override: { do: "add", plane: "P1", at: 3900 } }] });
assert.equal(added.error, undefined, added.error);
assert.equal(added.overrides[0].result, "done");
assert.ok((getItem(added.item) as Extract<Item, { kind: "model" }>).payload.parts.some(p => p.id === "P1-a3900"));

// Both T spans=6000, so the ridges meet at (5000,3000). An uncut crossing occupies
// 45*45*240=486000 mm3. Choosing the continuous ridge must precede making that joint.
const teePoints = [[0, 0], [10000, 0], [10000, 6000], [8000, 6000], [8000, 11000], [2000, 11000], [2000, 6000], [0, 6000]];
const teeSpec = { ...roof, title: "Sample explicit ridge joint", outline: { points: teePoints, edges: teePoints.map(() => "eave") }, rafters: { size: [190, 45], spacing: 600 }, ridge: { size: [240, 45] }, hip: { size: [240, 45] }, valley: { size: [240, 45] } };
const question = await call("check_roof", teeSpec);
assert.match(question.refused, /give ridge_junctions with through ridge-P1-P3 and incoming ridge-P4-P6/);
const explicit = { ...teeSpec, ridge_junctions: [{ through: "ridge-P1-P3", incoming: "ridge-P4-P6" }] };
const jointCheck = await call("check_roof", explicit);
assert.equal(jointCheck.refused, undefined, jointCheck.refused);
assert.ok((getItem(jointCheck.item) as Extract<Item, { kind: "table" }>).payload.rows.some(r => r[1] === "Ridge junction" && r[2] === "ridge-P1-P3 continues through; ridge-P4-P6 butts its face" && r[3] === "given"));
const jointMade = await call("make_roof_frame", explicit);
assert.equal(jointMade.error, undefined, jointMade.error);
const jointItem = getItem(jointMade.item) as Extract<Item, { kind: "model" }>;
assert.deepEqual(checkModel(jointItem.payload).errors, []);
assert.ok(Math.abs(jointMade.cutting.find((q: { id: string }) => q.id === "ridge-P4-P6").length_mm - 5000) < 0.001);
const jointChanged = await call("change_roof_frame", { item: jointMade.item, changes: [{ action: "set", roof: { pitch: 30 } }] });
assert.equal(jointChanged.error, undefined, jointChanged.error);
assert.deepEqual((getItem(jointChanged.item) as Extract<Item, { kind: "model" }>).payload.made_by!.params.ridge_junctions, explicit.ridge_junctions);
console.log("hip tool regressions: fixed-end add, explicit T ridge question, confirmation row, fitted joint and saved rebuild passed");

// Cross arms are 4000 wide; east piece=10022.5-6022.5=4000. No split assembly is available.
const crossPoints = [[4000, 0], [8000, 0], [8000, 4000], [12000, 4000], [12000, 8000], [8000, 8000], [8000, 12000], [4000, 12000], [4000, 8000], [0, 8000], [0, 4000], [4000, 4000]];
const crossing = { ...teeSpec, title: "Sample crossing", outline: { points: crossPoints, edges: crossPoints.map(() => "eave") } };
assert.match((await call("check_roof", crossing)).refused, /interior ridge crossing.*split ridge assembly/);
assert.match((await call("make_roof_frame", crossing)).error, /interior ridge crossing.*split ridge assembly/);

// Side slopes need 10000/2=5000 run; a stationary end at 3000 truncates the end face.
// The old 135 stock excess added 135/cos(25)=148.956019 to the rafter.
const truncated = { ...teeSpec, kind: "hip", title: "Sample truncated end", outline: { length: 3000, width: 10000, edges: ["eave", "gable", "eave", "eave"] } };
assert.match((await call("check_roof", truncated)).refused, /gable edge 2.*end framing isn't built/);
assert.match((await call("make_roof_frame", truncated)).error, /gable edge 2.*end framing isn't built/);

// Opposite square hips meet on (y-x)/sqrt(2)=0; old stock shortened one by
// 90/cos(atan(tan(25)/sqrt(2)))=94.766257. Verify the saved solids, not only facts.
const square = await call("make_roof_frame", { ...teeSpec, kind: "hip", title: "Sample apex", outline: { length: 6000, width: 6000 } });
assert.equal(square.error, undefined, square.error);
const squareModel = buildModel((getItem(square.item) as Extract<Item, { kind: "model" }>).payload);
assert.ok((contactOf(squareModel.parts.find(p => p.id === "hip-P3-P4")!.polys, squareModel.parts.find(p => p.id === "hip-P1-P2")!.polys)?.area ?? 0) > 1);
assert.ok(Math.abs(square.cutting.find((q: { id: string }) => q.id === "hip-P3-P4").length_mm - 5216.557861) < 0.001);

// (70-45)/2*tan(25)=5.828846 was above each end plane. New cap cuts remove it.
const capped = await call("make_roof_frame", { ...teeSpec, kind: "hip", title: "Sample fitted caps", outline: { length: 9000, width: 6000 }, rafters: { size: [190, 70], spacing: 600 } });
assert.equal(capped.error, undefined, capped.error);
const cappedModel = buildModel((getItem(capped.item) as Extract<Item, { kind: "model" }>).payload);
const tangent = Math.tan(25 * Math.PI / 180), topOffset = 190 / Math.cos(25 * Math.PI / 180) - 90 * tangent;
for (const v of cappedModel.parts.find(p => p.name === "Ridge")!.polys.flatMap(p => p.v)) {
  assert.ok(v[2] <= 2700 + topOffset + Math.min(v[0], 9000 - v[0], v[1], 6000 - v[1]) * tangent + 0.001);
}
assert.equal(capped.cutting.find((q: { kind: string }) => q.kind === "ridge").roof_plane_cuts.length, 2);
assert.equal(capped.check, "No member overlaps were found. The cutting facts describe finished geometry and plate seats. Say the lengths, counts and angles from these facts, never from your own sums.");
const capCheck = await call("check_roof", { ...teeSpec, kind: "hip", title: "Sample cap table", outline: { length: 9000, width: 6000 }, rafters: { size: [190, 70], spacing: 600 } });
assert.equal(capCheck.refused, undefined, capCheck.refused);
assert.ok((getItem(capCheck.item) as Extract<Item, { kind: "table" }>).payload.rows.some(row => row[1] === "ridge-P1-P3 roof plane cuts" && /low cap trimmed to P4.*high cap trimmed to P2/.test(row[2])));
console.log("review proofs: cross and truncated-end refusals, saved apex contact and ridge roof-plane cuts passed");

// At this compound node the old cap is 22.5 past y=4000; valley cheeks
// require 45/sqrt(2)=31.819805 before the centre, leaving 9.319805 gap.
// Explicitly choose a 100 extension: the square cap is y=3900. (Set out from each plane's corner, as P5-r6000 lands
// in line with the middle wing's ridge and butts its cap; set out from the ridge ends no rafter lands there.)
const combPoints = [[0, 0], [20000, 0], [20000, 12000], [16000, 12000], [16000, 6000], [12000, 6000], [12000, 12000], [8000, 12000], [8000, 6000], [4000, 6000], [4000, 12000], [0, 12000]];
const combSpec = { ...teeSpec, title: "Sample compound assembly", outline: { points: combPoints, edges: combPoints.map(() => "eave") }, rafters: { size: [190, 45], spacing: 600, set_out: "corner" }, ridge: { size: [240, 19] } };
const combDefault = await call("make_roof_frame", { ...combSpec, title: "Sample compound by ridge ends", rafters: { size: [190, 45], spacing: 600 } });
assert.equal(combDefault.error, undefined, combDefault.error);
assert.ok(!combDefault.cutting.some((q: { id: string }) => q.id === "P5-r6000"));
assert.match((await call("check_roof", combSpec)).refused, /give compound_cap_extension_mm/);
assert.match((await call("make_roof_frame", { ...combSpec, compound_cap_extension_mm: 1 })).error, /give compound_cap_extension_mm/);
const compound = await call("make_roof_frame", { ...combSpec, compound_cap_extension_mm: 100 });
assert.equal(compound.error, undefined, compound.error);
const compoundModel = buildModel((getItem(compound.item) as Extract<Item, { kind: "model" }>).payload);
const compoundRafter = compoundModel.parts.find(p => p.id === "P5-r6000")!;
assert.ok(Math.abs(compoundRafter.bbox.max[1] - 3900) < 0.001);
assert.ok((contactOf(compoundRafter.polys, compoundModel.parts.find(p => p.id === "ridge-P6-P8")!.polys)?.area ?? 0) > 1);
const compoundChanged = await call("change_roof_frame", { item: compound.item, changes: [{ action: "set", roof: { pitch: 30 } }] });
assert.equal(compoundChanged.error, undefined, compoundChanged.error);
assert.equal((getItem(compoundChanged.item) as Extract<Item, { kind: "model" }>).payload.made_by!.params.compound_cap_extension_mm, 100);
console.log("compound cap: explicit extension question, insufficient extension refusal, fitted end and saved rebuild passed");

// Flush valley x<=4000,y<=6000 meets the walls' plates x>=4000 or y>=6000 only on lines, but the walls close the
// inside corner: the square between their inside lines is plate too, and the valley's centre line crosses it on its
// diagonal, 90*sqrt(2)=127.279221 (it was refused while the plates stopped at the corner).
const flushSpec = { ...roof, eave_overhang: 0 };
const flushQuestion = await call("check_roof", flushSpec), flushMade = await call("make_roof_frame", flushSpec);
assert.equal(flushQuestion.refused, undefined, flushQuestion.refused);
assert.equal(flushMade.error, undefined, flushMade.error);
const flushValley = flushMade.cutting.find((q: { id: string }) => q.id === "valley-P3-P4");
assert.ok(Math.abs(flushValley.birdsmouth.bearing_mm - 90 * Math.SQRT2) < 0.001, `flush valley bearing ${flushValley.birdsmouth.bearing_mm}`);
assert.equal(flushValley.birdsmouth.bearing_faces_mm.length, 1);

// Each 2000 step places half a 45-wide crown in a perpendicular plate.
// At pitch 25, 22.5*integral[-450,0] clipped vertical overlap was
// 412511.748955 mm3 with a 190-deep crown; its finished overlap must be zero.
const steps = [[0, 0], [2000, 0], [2000, 2000], [4000, 2000], [4000, 4000], [6000, 4000], [6000, 6000], [8000, 6000], [8000, 8000], [10000, 8000], [10000, 10000], [0, 10000]];
const steppedSpec = { ...roof, title: "Sample stepped roof", outline: { points: steps, edges: steps.map(() => "eave") }, rafters: { size: [190, 45], spacing: 600 }, ridge: { size: [240, 45] }, hip: { size: [240, 45] }, valley: { size: [240, 45] } };
const seatQuestion = await call("check_roof", steppedSpec);
assert.equal(seatQuestion.refused, undefined, seatQuestion.refused);
assert.ok((getItem(seatQuestion.item) as Extract<Item, { kind: "table" }>).payload.rows.some(row => row[1] === "P3-crown-0 plate seat" && /finished seat polygons.*finite plate contact polygons.*mm centre-line bearing.*full face coordinates/.test(row[2])));
const steppedMade = await call("make_roof_frame", steppedSpec);
assert.equal(steppedMade.error, undefined, steppedMade.error);
const seatCut = steppedMade.cutting.find((q: { id: string }) => q.id === "P3-crown-0");
assert.ok(seatCut.birdsmouth.seat_faces_mm.length > 1);
assert.ok(seatCut.birdsmouth.bearing_faces_mm.length);
assert.match(seatCut.measured, /Bearing_mm is the union of plate contact intervals/);
assert.deepEqual((makeRoofFrame((getItem(steppedMade.item) as Extract<Item, { kind: "model" }>).payload.made_by!.params) as RoofMade).payload, (getItem(steppedMade.item) as Extract<Item, { kind: "model" }>).payload);

// Rotation preserves (20000*cos7,20000*sin7) dot
// (-20000*sin7,20000*cos7)=0, whatever the millimetre span.
const angle7 = 7 * Math.PI / 180, c7 = Math.cos(angle7), s7 = Math.sin(angle7);
const largePoints = [[0, 0], [20000, 0], [20000, 20000], [0, 20000]].map(([x, y]) => [x * c7 - y * s7, x * s7 + y * c7 - 3000]);
const rotatedSpec = { ...steppedSpec, outline: { points: largePoints, edges: Array(4).fill("eave") }, rafters: { size: [190, 45], spacing: 1500 } };
assert.equal((await call("check_roof", rotatedSpec)).refused, undefined);
const rotatedMade = await call("make_roof_frame", rotatedSpec);
assert.equal(rotatedMade.error, undefined, rotatedMade.error);
assert.equal(rotatedMade.parts, 56);
console.log("fourth review tools: finite bearing refusal, compound seat confirmation and cutting polygons, exact rebuild and large rotated check/make passed");

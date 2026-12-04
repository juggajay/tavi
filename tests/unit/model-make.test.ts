// Make… beside a 3D model (src/shared/model3d/make.ts): which of shop drawings, cut list, cutting layout, labels and the
// pulled-apart view each kind of model offers, checked against the real tools (an entry is offered exactly when its tool
// would take the model); the words sent to the bot for each, naming the exact item the way the line about the screen
// names it; the line shown after; and the maker read from the item's job. Made-up models from the real makers.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAKE_LABEL, MAKE_STOPPED, makeAsked, makeChoices, makeRequest, modelMaker, type MakeKind } from "../../src/shared/model3d/make.js";
import { MAX_LAYOUT_PIECES } from "../../src/shared/cutting/optimiser.js";
import { newTurn } from "../../src/brain/turn.js";
import { createItem, getItem } from "../../src/store/items.js";
import { arrangeModels } from "../../src/workshop/arrange.js";
import { makeWallFrame } from "../../src/workshop/wall-frame.js";
import { makeRoofFrame } from "../../src/workshop/roof-frame.js";
import { makeLattice } from "../../src/workshop/lattice.js";
import { layoutInputs, showAssembly, showPart } from "../../src/workshop/tools.js";
import { frameWallsOf, makeShopDrawing } from "../../src/brain/shopTools.js";
import { describeItem } from "../../src/gateway/surface.js";
import { cabinet } from "./cut-fixtures.js";
import type { Item, ModelPart, ModelPayload } from "../../src/shared/protocol.js";
import { typicalModels } from "./maker-fixtures.js";
import { newTurnCtx } from "../../src/brain/turn.js";
import { modelTools } from "../../src/brain/modelTools.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import { labelPages } from "../../src/workshop/labels.js";

type Model = Extract<Item, { kind: "model" }>;
const turn = newTurn(); // kept in the throwaway database, so the tools find the models
const save = (title: string, payload: ModelPayload, source?: string) => createItem(turn, { kind: "model", title, payload, ...(source ? { source } : {}) }) as Model;
const made = <T,>(r: T): Exclude<T, { error: string }> => { if (r && typeof r === "object" && "error" in r) assert.fail(String(r.error)); return r as Exclude<T, { error: string }>; };
const ALL: MakeKind[] = ["shop", "cut", "layout", "labels", "assembly"];
const labels = (m: Model) => makeChoices(m).map((k) => MAKE_LABEL[k]);
/** Whether make_shop_drawing takes the model (it may still ask for the client or the job: that is taking it). */
const shopTakes = async (m: Model) => !/one model at a time|Drawing sheets for .* aren't built yet/.test(String(((await makeShopDrawing(turn, { model: m.id })) as { error?: string }).error ?? ""));
const assemblyTakes = (m: Model) => { try { showAssembly(turn, m); return true; } catch { return false; } };
const layoutTakes = (m: Model) => { try { layoutInputs(turn, { item: m.id }); return true; } catch { return false; } };
/** Each entry is offered exactly when its tool takes the model. */
async function agrees(m: Model, what: string) {
  const offered = makeChoices(m);
  assert.equal(offered.includes("shop"), await shopTakes(m), `${what}: shop drawings`);
  assert.equal(offered.includes("assembly"), assemblyTakes(m), `${what}: pulled-apart view`);
  assert.equal(offered.includes("layout"), layoutTakes(m), `${what}: cutting layout`);
  assert.ok(offered.includes("cut") && offered.includes("labels"), `${what}: cut list and labels always`);
}

// ---- the menu's words, in order ----
assert.deepEqual(Object.values(MAKE_LABEL), ["Shop drawings", "Cut list", "Cutting layout", "Labels", "Pulled-apart view"]);

// ---- a model on its own: all five ----
const bench = save("Cloudfern cabinet", cabinet);
assert.deepEqual(makeChoices(bench), ALL);
await agrees(bench, "a cabinet");

// ---- a wall frame, a roof and a lattice on their own: all five (frame and slat drawings, every tool takes them) ----
const style = { name: "Sample", studs: [90, 45], spacing: 450, set_out_from: "start", bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { heights: [1350], size: [90, 45] }, corners: { through: 2, between: 1, free: 1, junction: 2 }, jamb_studs: 1, jack_studs: 1, sill_trimmer: { size: [90, 45], on: "flat" }, lintels: [{ up_to: 1200, size: [140, 45], pieces: 2, on: "edge" }, { up_to: 2400, size: [190, 45], pieces: 2, on: "edge" }] };
const wallOf = (tag: string, length: number) => save(`Wall ${tag}`, made(makeWallFrame({ tag, length, height: 2700, style, start: { meets: "free" }, end: { meets: "free" }, openings: [] })).payload);
const w1 = wallOf("W1", 3000), w2 = wallOf("W2", 2000);
assert.deepEqual(makeChoices(w1), ALL);
await agrees(w1, "a wall frame");
const roof = save("Roof R1", made(makeRoofFrame({ tag: "R1", kind: "gable", outline: { length: 3000, width: 2000 }, plate_height: 2700, plate_width: 90, pitch: 25, rafters: { size: [140, 45], spacing: 600, set_out_from: "start" }, ridge: { size: [190, 45] }, eave_overhang: 450, tail_cut: "plumb", verge: { overhang: 0 } })).payload);
assert.equal(roof.payload.made_by?.recipe, "roof_frame");
assert.deepEqual(makeChoices(roof), ALL);
await agrees(roof, "a roof frame");
const lattice = save("Lattice L1", made(makeLattice({ tag: "L1", opening: { width: 1000, height: 1000 }, run_in: 20, slat: { width: 30, thickness: 10 }, centres: 60, layers: 1, set_out: "corner_to_corner" })).payload);
assert.deepEqual(makeChoices(lattice), ALL);
await agrees(lattice, "a lattice");

// New recipes: compare all menu choices with real outputs, including both stair shapes.
const outputCtx = { ...newTurnCtx(), turn: { ...turn, persist: false } };
const outputTools = modelTools(outputCtx);
for (const { name, payload } of typicalModels()) {
  const m = save(`Sample ${name}`, payload);
  assert.deepEqual(makeChoices(m), payload.made_by?.recipe === "stair" ? ALL.filter(k => k !== "shop") : ALL, name);
  await agrees(m, name);
  for (const toolName of ["cut_list", "part_labels", "cutting_layout", "assembly_view"]) {
    const t = outputTools.find(t => t.name === toolName)!;
    const response = await t.handler({ item: m.id, size: "medium", use_stock: false }, {});
    const result = JSON.parse((response.content[0] as { text: string }).text);
    assert.equal(result.error, undefined, `${name}: ${toolName}: ${result.error}`);
    if (toolName === "cutting_layout") assert.ok(Array.isArray(result) && result.every(g => g.alternatives.length > 0));
  }
  const list = makeCutList(payload, m.title);
  assert.equal(list.pieces, payload.parts.length);
  assert.equal(labelPages(list, "medium", "2026-12-04").flatMap(p => p.labels).length, list.pieces);
}

// ---- an arrangement of ordinary models: cut list, cutting layout and labels only ----
const pair = getItem(arrangeModels(turn, { title: "Two cabinets", pieces: [{ item: bench.id, name: "Left", at: [0, 0] }, { item: bench.id, name: "Right", at: [1200, 0] }] }).item) as Model;
assert.deepEqual(labels(pair), ["Cut list", "Cutting layout", "Labels"]);
await agrees(pair, "an arrangement of cabinets");
// ---- walls on a base: their frame drawings too, still no pulled-apart view ----
const room = getItem(arrangeModels(turn, { title: "Two walls", base: { length: 3200, width: 2200 }, pieces: [{ item: w1.id, name: "W1", line: { from: [0, 0], to: [3000, 0], side: "left" } }, { item: w2.id, name: "W2", line: { from: [3000, 90], to: [3000, 2090], side: "left" } }] }).item) as Model;
assert.deepEqual(labels(room), ["Shop drawings", "Cut list", "Cutting layout", "Labels"]);
assert.equal(made(frameWallsOf(room)).walls.length, 2);
await agrees(room, "walls on a base");
// ---- a roof with a cabinet beside it: the roof is a frame, so shop drawings are offered ----
const roofSet = getItem(arrangeModels(turn, { title: "Roof and cabinet", pieces: [{ item: roof.id, name: "R1", at: [0, 0] }, { item: bench.id, name: "Cabinet", at: [0, 5000] }] }).item) as Model;
assert.deepEqual(labels(roofSet), ["Shop drawings", "Cut list", "Cutting layout", "Labels"]);
await agrees(roofSet, "a roof in an arrangement");

// ---- more pieces than a cutting layout takes at once: no cutting layout ----
const block = (n: number): ModelPart => ({ id: `p${n}`, name: `Block ${n}`, material: "pine", stock: { type: "box", size: [300, 90, 45] }, at: [0, 0, n * 45] });
const many = (count: number) => Array.from({ length: count }, (_, n) => block(n));
const tooMany = save("Big set", { parts: many(MAX_LAYOUT_PIECES + 1), arrangement: { pieces: [{ name: "A", item: bench.id, title: bench.title, at: [0, 0, 0], turn: 0, size: [300, 90, 45 * (MAX_LAYOUT_PIECES + 1)], parts: many(MAX_LAYOUT_PIECES + 1).map((p) => p.id) }] } });
assert.deepEqual(labels(tooMany), ["Cut list", "Labels"]);
assert.equal(layoutTakes(tooMany), false);
const justEnough = save("Set at the limit", { ...tooMany.payload, parts: many(MAX_LAYOUT_PIECES), arrangement: { pieces: [{ ...tooMany.payload.arrangement!.pieces[0], parts: many(MAX_LAYOUT_PIECES).map((p) => p.id) }] } });
assert.deepEqual(labels(justEnough), ["Cut list", "Cutting layout", "Labels"]);
assert.equal(layoutTakes(justEnough), true);
// (the base is the floor it stands on: not a piece to cut)
assert.deepEqual(makeChoices({ ...room, payload: { ...room.payload, parts: room.payload.parts.filter((p) => p.id === room.payload.arrangement!.base!.part) } }), []);

// ---- a part, piece or assembly view shows its model whole: it offers the same ----
const partView = getItem(showPart(turn, bench, "1").item) as Model, assembly = getItem(showAssembly(turn, bench).item) as Model;
const pieceView = getItem(showPart(turn, pair, "Left").item) as Model;
assert.deepEqual([partView.source, assembly.source, pieceView.source], ["Part view: 1", "Assembly view", "Piece view: Left"]);
assert.deepEqual(makeChoices(partView), makeChoices(bench));
assert.deepEqual(makeChoices(assembly), makeChoices(bench));
assert.deepEqual(makeChoices(pieceView), makeChoices(pair));

// ---- the words the bot receives: plain, and this exact item, written as the screen line writes it ----
const id = bench.id;
assert.deepEqual(ALL.map((k) => makeRequest(k, bench)), [
  `Make the shop drawing set for this model, "Cloudfern cabinet" [item ${id}].`,
  `Make the cut list for this model, "Cloudfern cabinet" [item ${id}].`,
  `Make the cutting layout for this model, "Cloudfern cabinet" [item ${id}].`,
  `Make the part labels for this model, "Cloudfern cabinet" [item ${id}].`,
  `Show the pulled-apart assembly view of this model, "Cloudfern cabinet" [item ${id}].`,
]);
// the desktop's build gives its screens "drawing sets" for "shop drawings" (ui/src/hq/build.ts); the bot's words must
// come through that unchanged, or "drawing sets" would read as drawings he has loaded
for (const k of ALL) assert.doesNotMatch(makeRequest(k, bench), /shop drawings/, "safe from the desktop's word swap");
for (const m of [bench, pair, room, partView]) assert.ok(describeItem(m).endsWith(`[item ${m.id}]`) && makeRequest("cut", m).includes(`[item ${m.id}]`), `${m.title}: named as the screen line names it`);
assert.match(makeRequest("cut", partView), new RegExp(`\\[item ${partView.id}\\]\\.$`), "a part view names its own item, the one on screen");
// a title with quotes and a line break stays one plain line; a long one is cut short
assert.equal(makeRequest("labels", { ...bench, title: 'Bench "B2"\nfor the deck' }), `Make the part labels for this model, "Bench \\"B2\\" for the deck" [item ${id}].`);
assert.equal(makeRequest("cut", { ...bench, title: "x".repeat(300) }).length, `Make the cut list for this model, "" [item ${id}].`.length + 120);
// no screen words the app keeps away from
for (const text of [...Object.values(MAKE_LABEL), ...ALL.map((k) => makeRequest(k, bench)), ...ALL.map((k) => makeAsked(k, "Scout")), MAKE_STOPPED]) assert.doesNotMatch(text, /workshop|carpent|joiner|tradie/i);

// ---- the line after ----
assert.deepEqual(ALL.map((k) => makeAsked(k, "Scout")), ["Asked Scout for the shop drawings.", "Asked Scout for the cut list.", "Asked Scout for the cutting layout.", "Asked Scout for the part labels.", "Asked Scout for the pulled-apart view."]);
assert.equal(makeAsked("cut"), "Asked for the cut list.");

// ---- the maker, from the item's job ----
assert.equal(modelMaker({ job_id: "lh-scout-0b4f7f6e-2c1d-4a8e-9b3f-5d6c7e8f9a0b" }), "scout");
assert.equal(modelMaker({ job_id: "lh-site-help-0b4f7f6e-2c1d-4a8e-9b3f-5d6c7e8f9a0b" }), "site-help");
for (const job of [null, undefined, "", "job_12ab", "lh-scout-not-a-job", "lh--0b4f7f6e-2c1d-4a8e-9b3f-5d6c7e8f9a0b"]) assert.equal(modelMaker({ job_id: job }), null, String(job));

// ---- the phone's team says the same plain line about the safety switch (written out there: it loads apart) ----
assert.ok(readFileSync("ui/src/shared/team/phone.ts", "utf8").includes(JSON.stringify(MAKE_STOPPED)), "the phone's words match");

console.log("Make… offers what each model's tools take (alone, wall, roof, lattice, arrangements with and without frames, the layout limit, part and assembly views), sends plain words naming the exact item, and reads the maker from its job.");

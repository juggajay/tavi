import "../isolate.js";
import assert from "node:assert/strict";
import test from "node:test";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { getItem, recentItems } from "../../src/store/items.js";
import { setSetting } from "../../src/store/proactive.js";
import type { Item } from "../../src/shared/protocol.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { makeWall, changeWall } from "../../src/workshop/wall-tools.js";
import { makeRoof } from "../../src/workshop/roof-tools.js";
import { arrangeModels, changeArrangement } from "../../src/workshop/arrange.js";
import { ceilingTools, ceilingSiteOf } from "../../src/workshop/ceiling-tools.js";
import { layoutInputs, planCutting } from "../../src/workshop/tools.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import { labelPages } from "../../src/workshop/labels.js";
import { intersect, volumeOf } from "../../src/shared/model3d/csg.js";
import { boxesOverlap } from "../../src/shared/model3d/math.js";
import { modelProblem } from "../../src/store/model.js";

type Model = Extract<Item, { kind: "model" }>;
const ctx = newTurnCtx(), turn = ctx.turn;
const tools = ceilingTools(ctx);
assert.deepEqual(tools.map(t => t.name), ["check_ceiling", "make_ceiling_frame", "change_ceiling_frame"]);
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find(t => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
const near = (a: number, b: number, label = "solid") => assert.ok(Math.abs(a - b) <= 0.1, `${label}: ${a} versus ${b}`);
const model = (id: string) => { const m = getItem(id); assert.ok(m?.kind === "model"); return m as Model; };
async function checkedMake(input: Record<string, unknown>) {
  const checked = await call("check_ceiling", input); assert.equal(checked.refused, undefined, checked.refused); assert.equal(checked.missing, undefined, JSON.stringify(checked.missing));
  const made = await call("make_ceiling_frame", { ...input, check_item: checked.item, confirmed: true }); assert.equal(made.error, undefined, made.error); return made;
}
async function checkedChange(item: string, changes: unknown[]) {
  const checked = await call("check_ceiling", { item, changes }); assert.equal(checked.refused, undefined, checked.refused);
  const changed = await call("change_ceiling_frame", { item, changes, check_item: checked.item, confirmed: true }); assert.equal(changed.error, undefined, changed.error); return changed;
}

// The check is compulsory, belongs to the same owner, binds the exact parameters,
// and is consumed when a model is saved. A yes can arrive on the next turn.
const plain = { tag: "C1", title: "Sample ceiling", outline: { length: 6000, width: 4000 }, plate_height: 2700, plate_width: 90, joists: { size: [140, 45], spacing: 450 }, from: "sample notes" };
assert.match((await call("make_ceiling_frame", plain)).error, /no confirmed check/);
const modelsBefore = recentItems(500).filter(i => i.kind === "model").length;
const missing = await call("check_ceiling", { tag: "C0" });
assert.equal(missing.missing.length, 5); assert.match(missing.ask, /all missing values together/);
assert.equal(recentItems(500).filter(i => i.kind === "model").length, modelsBefore);
const chk = await call("check_ceiling", plain);
assert.equal(chk.error, undefined, JSON.stringify(chk));
const table = getItem(chk.item) as Extract<Item, { kind: "table" }>;
assert.deepEqual(table.payload.columns, ["Ceiling", "What", "Understood", "From"]);
assert.ok(table.payload.rows.some(row => row[1] === "Joists size" && row[3] === "given (sample notes)"));
assert.ok(table.payload.rows.some(row => row[1] === "room1" && row[2].includes("short way")));
assert.match((await call("make_ceiling_frame", { ...plain, check_item: chk.item, confirmed: false })).error, /no confirmed check/);
assert.match((await call("make_ceiling_frame", { ...plain, joists: { ...plain.joists, spacing: 600 }, check_item: chk.item, confirmed: true })).error, /no confirmed check/);
const other = ceilingTools({ ...newTurnCtx(), turn: newTurn({ bot: "sample-other" }) });
const foreign = JSON.parse(((await other[1].handler({ ...plain, check_item: chk.item, confirmed: true }, {})) as { content: { text: string }[] }).content[0].text);
assert.match(foreign.error, /no confirmed check/);
const nextTools = ceilingTools({ ...newTurnCtx(), turn: newTurn({ job_id: "sample-next" }) });
const next = JSON.parse(((await nextTools[1].handler({ ...plain, check_item: chk.item, confirmed: true }, {})) as { content: { text: string }[] }).content[0].text);
assert.equal(next.error, undefined, next.error);
assert.equal(next.facts.members["Ceiling joist"], 15);
assert.match((await call("make_ceiling_frame", { ...plain, check_item: chk.item, confirmed: true })).error, /no confirmed check/);

// Proposed saved ceiling style group read without editing the existing writer.
setSetting("wall_style:sample style", JSON.stringify({ name: "Sample style", from: "sample schedule", studs: [90, 45], ceiling: { joists: { size: [190, 45], spacing: 450 }, battens: { size: [70, 35], spacing: 600 } } }));
const styled = { ...plain, tag: "CS", title: "Styled sample", joists: { spacing: 600 }, style: "Sample style" };
const styleCheck = await call("check_ceiling", styled);
assert.equal(styleCheck.refused, undefined, styleCheck.refused);
const styleRows = (getItem(styleCheck.item) as Extract<Item, { kind: "table" }>).payload.rows;
assert.ok(styleRows.some(row => row[1] === "Joists size" && row[3] === "style Sample style (sample schedule)"));
assert.ok(styleRows.some(row => row[1] === "Joists spacing" && row[3] === "given (sample notes)"));
const styleMade = await call("make_ceiling_frame", { ...styled, check_item: styleCheck.item, confirmed: true });
assert.equal(styleMade.error, undefined, styleMade.error);
assert.equal(model(styleMade.item).payload.parts.filter(p => p.name === "Ceiling joist")[0].stock.type, "box");
assert.ok(styleMade.members["Ceiling batten"] > 0);
assert.match((await call("check_ceiling", { ...plain, style: "missing sample" })).refused, /no saved framing style/);

// Wall models for a rectangle, placed by their real plan lines. Optional rotation
// and offset exercise the model's transforms independently from the maker.
function makeSet(title: string, angle = 0, offset: [number, number] = [0, 0], floor = 0, internal = false, planWidth = 4000) {
  const wallInputs = [
    { tag: "W1", length: 6000, from: [0, 0], to: [6000, 0] },
    { tag: "W2", length: planWidth - 180, from: [6000, 90], to: [6000, planWidth - 90] },
    { tag: "W3", length: 6000, from: [0, planWidth - 90], to: [6000, planWidth - 90] },
    { tag: "W4", length: planWidth - 180, from: [90, 90], to: [90, planWidth - 90] },
    ...(internal ? [{ tag: "I1", length: 5820, from: [90, 1955], to: [5910, 1955] }] : []),
  ];
  const c = Math.cos(angle * Math.PI / 180), s = Math.sin(angle * Math.PI / 180);
  const plan = (p: number[]) => [offset[0] + c * p[0] - s * p[1], offset[1] + s * p[0] + c * p[1]];
  const walls = wallInputs.map(({ from, to, ...w }) => {
    const made = makeWall(turn, { ...w, title: `${title} ${w.tag}`, height: 2700, studs: [90, 45], spacing: 600, bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { rows: 0 }, start: { studs: 1 }, end: { studs: 1 } });
    return { item: made.item, name: w.tag, line: { from: [...plan(from), floor], to: plan(to), side: "left" } };
  });
  const arr = arrangeModels(turn, { title, pieces: walls }); return { arr, walls };
}
const set = makeSet("Sample walls");
const site = ceilingSiteOf(turn, set.arr.item);
near(site.plate_height, 2700); assert.equal(site.walls.length, 4); assert.equal(site.internal_walls.length, 0);
assert.deepEqual(site.outline, [[0, 0], [6000, 0], [6000, 4000], [0, 4000]]);
const on = { tag: "CW", title: "Sample ceiling on walls", on: set.arr.item, joists: plain.joists };

// The real outside plates occupy 0..90. A hole at 45 leaves 90-45=45
// blocked width, or 45*600=27000 of blocked plan area, on each edge.
const opening = { tag: "O", at: [45, 1000], length: 600, width: 600, trimmer: { size: [140, 45] }, trimming_joist: { size: [140, 45] } };
for (const at of [[45, 1000], [5355, 1000], [1000, 45], [1000, 3355]]) {
  const input = { ...on, tag: "Blocked", openings: [{ ...opening, at }] };
  const countBefore = recentItems(500).filter(i => i.kind === "model").length;
  const checked = await call("check_ceiling", input);
  assert.match(checked.refused, /framing reaches a wall/);
  assert.match((await call("make_ceiling_frame", { ...input, check_item: checked.item, confirmed: true })).error, /no confirmed check/);
  assert.equal(recentItems(500).filter(i => i.kind === "model").length, countBefore);
}
// At the joist top: 2840-2700=140 clear. A requested 141 hits 1 of beam.
const overhead = { ...on, on: makeSet("Sample clearance walls").arr.item, tag: "Clear", title: "Sample clear opening", openings: [{ ...opening, at: [1000, 1000] }],
  hanging_beams: [{ tag: "B", from: [0, 1300], to: [6000, 1300], size: [240, 90] }] };
const needClearance = await call("check_ceiling", { ...overhead, openings: [{ tag: "O", at: [1000, 1000], length: 600, width: 600 }] });
assert.deepEqual(needClearance.missing, ["O's trimmer size", "O's trimming joist size", "O's clear height above the joist underside"]);
assert.match(needClearance.ask, /all missing values together/);
const blockedHeight = await call("check_ceiling", { ...overhead, openings: [{ ...overhead.openings[0], clear_height: 141 }] });
assert.match(blockedHeight.refused, /O.*clear height.*B/);
const clearInput = { ...overhead, openings: [{ ...overhead.openings[0], clear_height: 140 }] };
const clearModel = await checkedMake(clearInput);
assert.equal(model(clearModel.item).payload.made_by!.params.openings instanceof Array, true);
assert.deepEqual(model(clearModel.item).payload.made_by!.params.openings, clearInput.openings);
const clearanceRows = (getItem((await call("check_ceiling", clearInput)).item) as Extract<Item, { kind: "table" }>).payload.rows;
assert.ok(clearanceRows.some(row => row[1] === "Conventions" && row[2].includes("clear_height is above the joist underside")));
assert.match((await call("check_ceiling", { item: clearModel.item, changes: [{ action: "set", ceiling: { openings: [{ ...overhead.openings[0], clear_height: 141 }] } }] })).refused, /clear height.*B/);
const built = await checkedMake(on);
assert.equal(built.on_the_walls.overlaps, undefined, JSON.stringify(built.on_the_walls));
assert.equal(model(built.on_the_walls.item).payload.arrangement!.pieces.filter(p => p.name === "CW").length, 1);
const checkPlacement = (answer: typeof built) => {
  const ceiling = model(answer.item), arr = model(answer.on_the_walls.item);
  const own = buildModel(ceiling.payload), all = buildModel(arr.payload), pc = arr.payload.arrangement!.pieces.find(p => p.name === ceiling.payload.made_by!.params.tag)!;
  assert.equal(modelProblem(arr.payload), null);
  assert.equal(pc.parts.length, own.parts.length);
  pc.parts.forEach((id, i) => { const p = all.parts.find(p => p.id === id)!; for (const k of [0, 1, 2]) { near(p.bbox.min[k], own.parts[i].bbox.min[k], `${id} minimum`); near(p.bbox.max[k], own.parts[i].bbox.max[k], `${id} maximum`); } });
  // Exact CSG intersections, not just bounding boxes: joists touch plate tops.
  const ids = new Set(pc.parts);
  for (const a of all.parts.filter(p => ids.has(p.id))) for (const b of all.parts.filter(p => !ids.has(p.id))) if (boxesOverlap(a.bbox, b.bbox, 0.01)) near(volumeOf(intersect(a.polys, b.polys)), 0, `${a.id} against ${b.id}`);
};
checkPlacement(built);
const battenOnWalls = await checkedChange(built.item, [{ action: "set", ceiling: { battens: { size: [70, 35], spacing: 600 } } }]);
assert.equal(battenOnWalls.members["Ceiling batten"], 6);
checkPlacement(battenOnWalls);

// Changing dimensions and all four owner operations; kept changes run on every rebuild.
const change = await checkedChange(built.item, [
  { action: "override", override: { do: "move", member: "room1-J-s900", by: 100 } },
  { action: "override", override: { do: "double", member: "room1-J-s450", side: "end" } },
  { action: "override", override: { do: "remove", member: "room1-J-s1350" } },
  { action: "override", override: { do: "add", room: "room1", at: 1600 } },
]);
assert.ok(change.overrides.every((o: { result: string }) => o.result === "done")); checkPlacement(change);
assert.equal(change.joist_centres_mm.find((x: { member: string }) => x.member === "room1-J-s900").plan_centre_mm, 1000);
assert.equal(model(change.on_the_walls.item).payload.arrangement!.pieces.filter(p => p.name === "CW").length, 1);
const rebuilt = await checkedChange(change.item, [{ action: "set", ceiling: { joists: { size: [190, 45] } } }]);
assert.ok(rebuilt.overrides.every((o: { result: string }) => o.result === "done")); checkPlacement(rebuilt);
const reset = await checkedChange(rebuilt.item, [{ action: "set", ceiling: { joists: { size: [140, 45] } } }]);
assert.deepEqual(model(reset.item).payload.parts, model(change.item).payload.parts);
const dropped = await checkedChange(reset.item, [{ action: "drop_override", number: 1 }, { action: "set", ceiling: { joists: { spacing: 600 } } }]);
assert.match(dropped.overrides[0].result, /no longer fits/); // the former double target is gone
assert.equal(model(dropped.item).payload.made_by!.params.overrides instanceof Array, true);
assert.match((await call("check_ceiling", { item: dropped.item, changes: [{ action: "drop_override", number: 99 }] })).refused, /member changes/);
assert.match((await call("change_ceiling_frame", { item: dropped.item, changes: [{ action: "set", ceiling: { joists: { spacing: 450 } } }] })).error, /no confirmed check/);

// A translated and rotated model sits exactly on elevated plates; actual vertices
// prove that arrangement normalisation has not lost its absolute placement.
const turned = makeSet("Turned sample", 37, [123, 234], 100);
const turnedMade = await checkedMake({ ...on, tag: "CT", title: "Turned sample ceiling", on: turned.arr.item });
assert.equal(turnedMade.underside_joists_mm, 2800); checkPlacement(turnedMade);
const turnChange = await checkedChange(turnedMade.item, [{ action: "set", ceiling: { joists: { size: [190, 45] } } }]); checkPlacement(turnChange);
// The unchanged cut-list, label and layout inputs consume these solids with the real grain axes.
for (const answer of [built, turnedMade]) {
  const m = model(answer.item), list = makeCutList(m.payload, m.title);
  assert.equal(list.pieces, 15); assert.equal(list.rows[0].length, 4000);
  assert.equal(labelPages(list, "medium", "2026-01-03").flatMap(p => p.labels).length, 15);
  const input = layoutInputs(turn, { item: m.id, use_stock: false, lengths: [4800] });
  assert.equal(input.requests.flatMap(r => r.pieces).length, 15);
  const plans = planCutting(ctx, { item: m.id, use_stock: false, lengths: [4800] });
  assert.ok(Array.isArray(plans)); assert.equal(plans[0].buying[0].pieces, 15);
}

const partitioned = makeSet("Partitioned sample", 0, [0, 0], 0, true);
const partitionSite = ceilingSiteOf(turn, partitioned.arr.item);
assert.equal(partitionSite.internal_walls.length, 1); near(partitionSite.internal_walls[0].from[1], 2000);
const partitionMade = await checkedMake({ ...on, tag: "CP", title: "Partition ceiling", on: partitioned.arr.item, joists: { ...plain.joists, joins: { kind: "lap", lap_length: 600, walls: ["I1"] } } });
assert.ok(partitionMade.joins.length); assert.ok(partitionMade.joins.every((j: { wall: string }) => j.wall === "I1")); checkPlacement(partitionMade);

// A concave wall arrangement: the inside corner's through plate is read as built.
const lWalls = [
  { tag: "L1", length: 6000, from: [0, 0], to: [6000, 0] },
  { tag: "L2", length: 1820, from: [6000, 90], to: [6000, 1910] },
  { tag: "L3", length: 3090, from: [2910, 1910], to: [6000, 1910] },
  { tag: "L4", length: 1910, from: [3000, 2000], to: [3000, 3910] },
  { tag: "L5", length: 3000, from: [0, 3910], to: [3000, 3910] },
  { tag: "L6", length: 3820, from: [90, 90], to: [90, 3910] },
  { tag: "LI", length: 2820, from: [90, 1955], to: [2910, 1955] },
].map(({ from, to, ...w }) => {
  const m = makeWall(turn, { ...w, title: `L sample ${w.tag}`, height: 2700, studs: [90, 45], spacing: 600, bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { rows: 0 }, start: { studs: 1 }, end: { studs: 1 } });
  return { item: m.item, name: w.tag, line: { from, to, side: "left" } };
});
const lSet = arrangeModels(turn, { title: "L sample walls", pieces: lWalls });
const lSite = ceilingSiteOf(turn, lSet.item); assert.equal(lSite.outline.length, 6); assert.equal(lSite.internal_walls.length, 1);
const lCeiling = await checkedMake({ ...on, tag: "CL", title: "L sample ceiling", on: lSet.item, joists: { ...plain.joists, joins: { kind: "lap", lap_length: 600, walls: ["LI"] } } });
checkPlacement(lCeiling);
const insideCorner = model(lCeiling.item).payload.parts.find(p => p.id === "room2-J-end")!;
assert.ok(insideCorner); near(insideCorner.at![1], 1910, "inside-corner joist reaches across its through plate");

// No duplicate roof joists, including a roof added after the first ceiling check.
const roofSet = makeSet("Roof sample");
const roofInput = { tag: "R1", title: "Sample roof", kind: "gable", on: roofSet.arr.item, walls: { eaves: ["W1", "W3"] }, pitch: 25, rafters: { size: [140, 45], spacing: 600 }, ridge: { size: [190, 45] }, eave_overhang: 450, tail_cut: "plumb", verge: { overhang: 0 }, ceiling_joists: { size: [90, 45], beside_rafters: true } };
const beforeRoof = await call("check_ceiling", { ...on, on: roofSet.arr.item }); assert.equal(beforeRoof.refused, undefined);
const roof = makeRoof(turn, roofInput); assert.ok(roof.on_the_walls && "item" in roof.on_the_walls);
const conflict = await call("check_ceiling", { ...on, on: roofSet.arr.item });
assert.match(conflict.refused, /already have ceiling joists; say which set to keep/);
assert.match((await call("make_ceiling_frame", { ...on, on: roofSet.arr.item, check_item: beforeRoof.item, confirmed: true })).error, /already have ceiling joists/);
// Keep the full ceiling: the owner first removes the roof's simple joists through its own maker.
const { changeRoof } = await import("../../src/workshop/roof-tools.js");
const noJoists = changeRoof(turn, { item: roof.item, changes: [{ action: "set", roof: { ceiling_joists: false } }] });
const refreshed = changeArrangement(turn, { item: roof.on_the_walls.item, changes: [{ action: "refresh", piece: "R1" }] });
assert.equal(model(refreshed.item).payload.parts.filter(p => p.name === "Ceiling joist").length, 0);
assert.ok(noJoists.item);
assert.match((await call("check_ceiling", { ...on, tag: "CR", on: refreshed.item })).refused, /overlaps piece R1/);
// The actual end rafters occupy the flush joist positions. This supplied layout
// omits those rows and runs across the roof; the first row is 450 from the eave.
const withRoof = await checkedMake({ ...on, tag: "CR", title: "Ceiling below roof", on: refreshed.item,
  joists: { ...plain.joists, direction: "x" }, overrides: [{ do: "remove", member: "room1-J-start" }, { do: "remove", member: "room1-J-end" }, { do: "remove", member: "room1-J-s3600" }] });
assert.ok(withRoof.on_the_walls);
assert.equal(withRoof.parts, 7); assert.equal(withRoof.metres_by_section[0].total_mm, 7 * 6000);
checkPlacement(withRoof);

// Changed wall heights make a stale ceiling refuse; walls reads the current plates again.
for (const pc of set.walls) changeWall(turn, { item: pc.item, changes: [{ action: "set", wall: { height: 2800 } }] });
const currentArr = model(dropped.on_the_walls.item);
const higher = changeArrangement(turn, { item: currentArr.id, changes: [{ action: "refresh", piece: "W1" }, { action: "refresh", piece: "W2" }, { action: "refresh", piece: "W3" }, { action: "refresh", piece: "W4" }] });
assert.ok(higher.item);
const stale = await call("check_ceiling", { item: dropped.item, changes: [{ action: "set", ceiling: { joists: { size: [190, 45] } } }] });
assert.match(stale.refused, /saved wall plates have changed/);
const reread = await checkedChange(dropped.item, [{ action: "walls" }]); assert.equal(reread.underside_joists_mm, 2800); checkPlacement(reread);

// Open walls, unequal levels, unsupported input and nested unknown keys give a sentence.
const open = arrangeModels(turn, { title: "Open sample", pieces: set.walls.slice(0, 3) });
assert.match((await call("check_ceiling", { ...on, on: open.item })).refused, /do not enclose/);
const oneHigh = changeArrangement(turn, { item: turnedMade.on_the_walls.item, changes: [{ action: "move", piece: "W1", at: [0, 0, 200] }] });
assert.match((await call("check_ceiling", { ...on, on: oneHigh.item })).refused, /different heights/);
assert.match((await call("check_ceiling", { ...plain, outline: { points: [[0, 0], [6000, 0], [5000, 4000], [0, 4000]] } })).refused, /right-angled/);
assert.match((await call("check_ceiling", { ...plain, joists: { ...plain.joists, capacity: true } })).refused, /named values/);
assert.match((await call("check_ceiling", { item: set.walls[0].item, changes: [{ action: "set", ceiling: { plate_height: 2800 } }] })).refused, /not made by make_ceiling_frame/);
console.log("ceiling tools: confirmation, styles, all overrides, real plates, rotated placement, roof conflict, stale walls and unchanged shop outputs passed");

test("stock check refuses oversized opening side members before a change is saved", async () => {
  const input = { tag: "Stock", title: "Sample stock ceiling", outline: { length: 2400, width: 4200 }, plate_height: 2700, plate_width: 90,
    joists: { size: [140, 45], spacing: 600, direction: "y" } };
  const saved = await checkedMake(input), before = model(saved.item).payload;
  const changes = [{ action: "override", override: { do: "remove", member: "room1-J-start" } }, { action: "override", override: { do: "remove", member: "room1-J-end" } },
    { action: "set", ceiling: { joists: { max_length: 3000, joins: { kind: "butt" } }, openings: [{ tag: "O", at: [622.5, 1400], length: 1155, width: 600, trimmer: { size: [140, 45] }, trimming_joist: { size: [140, 45] } }] } }];
  // Tails 1355 and 2155 fit 3000; replacement sides 4200 exceed it by 1200.
  const check = await call("check_ceiling", { item: saved.item, changes });
  assert.match(check.refused, /O-TJ-near.*stock length/);
  assert.match((await call("change_ceiling_frame", { item: saved.item, changes, check_item: check.item, confirmed: true })).error, /no confirmed check/);
  assert.deepEqual(model(saved.item).payload, before);
  const validChanges = [...changes, { action: "set", ceiling: { joists: { max_length: 4200 } } }];
  const changed = await checkedChange(saved.item, validChanges);
  // 2*4200+2*1155+1355+2155=14220 of 140 x 45, six pieces.
  assert.equal(changed.parts, 6); assert.equal(changed.metres_by_section[0].total_mm, 14220);
});

test("an unresolved beam section asks for potential opening clearance in the same check", async () => {
  const opening = { tag: "O", at: [1000, 1400], length: 600, width: 600, trimmer: { size: [140, 45] }, trimming_joist: { size: [140, 45] } };
  for (const key of ["hanging_beams", "strutting_beams", "counter_beams"]) {
    const b = { tag: "B", from: [0, 1700], to: [6000, 1700], ...(key === "hanging_beams" ? {} : { underside: 3100 }) };
    const checked = await call("check_ceiling", { ...plain, [key]: [b], openings: [opening] });
    assert.deepEqual(checked.missing, ["B's beam size", "O's clear height above the joist underside"]);
    assert.match(checked.ask, /all missing values together/);
    // Centre line 1000-100=900 is outside the hole, but a possible
    // 300-wide section reaches 1050: 50 of overlap. No section is chosen.
    const nearby = await call("check_ceiling", { ...plain, [key]: [{ ...b, from: [0, 900], to: [6000, 900] }], openings: [{ ...opening, at: [1000, 1000] }] });
    assert.deepEqual(nearby.missing, ["B's beam size", "O's clear height above the joist underside"]);
  }
});

test("seeded real mixed walls keep their named internal spans and save valid laps", async () => {
  let seed = 0xcea32026, placements = 0;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  // (6420 long: the last common at 6300 stands 6375-6322.5=52.5 clear of the edge joist, more than a joist)
  const specs = [
    ["W1", 6420, 0, 0, 6420, 0], ["W2", 1910, 6420, 90, 6420, 2000],
    ["Through", 6330, 90, 2000, 6420, 2000], ["W4", 1910, 3300, 2090, 3300, 4000],
    ["W5", 3300, 0, 4000, 3300, 4000], ["W6", 3910, 90, 90, 90, 4000],
  ] as const;
  for (let n = 0; n < 12; n++) {
    const angle = n === 0 ? 0 : Math.floor(rand() * 360), phi = angle * Math.PI / 180;
    const plan = (x: number, y: number) => [x * Math.cos(phi) - y * Math.sin(phi), x * Math.sin(phi) + y * Math.cos(phi)];
    const pieces = specs.map(([tag, length, x0, y0, x1, y1]) => {
      const wall = makeWall(turn, { tag, title: `Mixed sample ${n} ${tag}`, length, height: 2700, studs: [90, 45], spacing: 600, bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { rows: 0 }, start: { studs: 1 }, end: { studs: 1 } });
      return { item: wall.item, name: tag, line: { from: plan(x0, y0), to: plan(x1, y1), side: "left" } };
    });
    const set = arrangeModels(turn, { title: `Mixed sample ${n}`, pieces }); assert.equal(set.overlaps, undefined);
    const site = ceilingSiteOf(turn, set.item);
    // Measured plate: x90..6420, y2000..2090. Upper return occupies
    // x3210..3300, so internal span ends at 3210: 3210-90=3120.
    const internal = site.internal_walls.filter(p => p.tag === "Through"), outside = site.walls.filter(p => p.tag === "Through");
    assert.equal(internal.length, 1); near(internal[0].from[0], 90); near(internal[0].to[0], 3210);
    assert.equal(outside.length, 1); near(outside[0].from[0], 3210); near(outside[0].to[0], 6420);
    near(internal[0].from[1], 2045); near(internal[0].width, 90);
    const made = await checkedMake({ tag: "Mixed", title: `Mixed ceiling ${n}`, on: set.item, joists: { size: [140, 45], spacing: 450, direction: "y", joins: { kind: "lap", lap_length: 600, walls: ["Through"] } } });
    // Seven through runs have cuts 2345+2345=4690 and share 600.
    // One flush edge at x22.5 misses the internal plate starting at x90
    // and stays 4090 long; nine other cuts are 2090.
    // 7*4690 + 4090 + 9*2090 = 55730; 14+1+9=24 pieces.
    assert.equal(made.parts, 24); assert.equal(made.joins.length, 7);
    assert.equal(made.metres_by_section[0].total_mm, 55730);
    checkPlacement(made); placements += made.parts;
    if (n === 0) {
      const rebuilt = await checkedChange(made.item, [{ action: "set", ceiling: { joists: { size: [190, 45] } } }]);
      assert.equal(rebuilt.joins.length, 7); assert.equal(rebuilt.parts, 24); checkPlacement(rebuilt);
    }
  }
  assert.equal(placements, 288);
  console.log(`ceiling mixed-wall seed 0xcea32026: 12 real arrangements, ${placements} placed solids`);
});

test("one measured plate can retain two internal spans around a perimeter span", async () => {
  const specs = [
    ["W1", 6600, 0, 0, 6600, 0], ["W2", 3910, 6600, 90, 6600, 4000],
    ["W3", 2100, 4500, 4000, 6600, 4000], ["W4", 1910, 4590, 2090, 4590, 4000],
    ["Through", 6420, 90, 2000, 6510, 2000], ["W5", 1910, 2100, 2090, 2100, 4000],
    ["W6", 2100, 0, 4000, 2100, 4000], ["W7", 3910, 90, 90, 90, 4000],
  ] as const;
  const pieces = specs.map(([tag, length, x0, y0, x1, y1]) => {
    const wall = makeWall(turn, { tag, title: `Two-wing sample ${tag}`, length, height: 2700, studs: [90, 45], spacing: 600, bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { rows: 0 }, start: { studs: 1 }, end: { studs: 1 } });
    return { item: wall.item, name: tag, line: { from: [x0, y0], to: [x1, y1], side: "left" } };
  });
  const set = arrangeModels(turn, { title: "Two-wing sample", pieces }); assert.equal(set.overlaps, undefined);
  const site = ceilingSiteOf(turn, set.item), spans = site.internal_walls.filter(w => w.tag === "Through");
  // Actual upper returns occupy 2010..2100 and 4500..4590.
  // Air on both sides remains at 90..2010 and 4590..6510: 1920 each.
  assert.deepEqual(spans.map(w => [w.from[0], w.to[0]]), [[90, 2010], [4590, 6510]]);
  assert.deepEqual(site.walls.filter(w => w.tag === "Through").map(w => [w.from[0], w.to[0]]), [[2010, 4590]]);
  // The supplied override removes the lower run at 4500 where its face
  // would meet the return's flush edge over the plate; no member is omitted implicitly.
  const made = await checkedMake({ tag: "TwoWing", title: "Two-wing ceiling", on: set.item,
    overrides: [{ do: "remove", member: "room1-J-s4500" }],
    joists: { size: [140, 45], spacing: 450, direction: "y", joins: { kind: "lap", lap_length: 600, walls: ["Through"] } } });
  // Four crossed stations per wing (450..1800 and 4950..6300): eight laps.
  // Each pair is 2345+2345=4690 and overlaps by 2345-1745=600.
  assert.equal(made.joins.length, 8);
  for (const join of made.joins) {
    const pair = made.positions.filter((p: { member: string }) => join.members.includes(p.member));
    assert.equal(pair.length, 2); assert.equal(pair[0].length_mm + pair[1].length_mm, 4690);
    assert.equal(join.length_mm, 600);
  }
  checkPlacement(made);
});

test("attached secondary beams cannot occupy real wall timber", async () => {
  for (const angle of [0, 37]) for (const key of ["counter_beams", "strutting_beams"]) {
    const set = makeSet(`Beam occupancy ${angle} ${key}`, angle);
    const beam = { tag: "B", from: [0, 2000], to: [6000, 2000], size: [90, 90], underside: 2600 };
    const input = { tag: "Beam", on: set.arr.item, joists: { size: [140, 45], spacing: 450, direction: "y" }, [key]: [beam] };
    // Plates z2610..2700 and beam z2600..2690 share 80 in height.
    // Two 90*90 footprints: 2*90*90*80=1296000 occupied twice.
    const check = await call("check_ceiling", input);
    assert.match(check.refused, /B.*overlaps.*wall/i);
    assert.match((await call("make_ceiling_frame", { ...input, check_item: check.item, confirmed: true })).error, /no confirmed check/);
    const good = await checkedMake({ ...input, [key]: [{ ...beam, underside: 2840 }] });
    assert.equal(good.metres_by_section.find((s: { section: string }) => s.section === "90 x 90").total_mm, 6000);
    checkPlacement(good);
  }
});

test("different ceiling tags cannot duplicate occupied solids, including after checking", async () => {
  const set = makeSet("Duplicate occupancy");
  const input = { tag: "First", title: "First occupancy ceiling", on: set.arr.item, joists: { size: [140, 45], spacing: 450 } };
  const second = { ...input, tag: "Second", title: "Second occupancy ceiling" };
  const early = await call("check_ceiling", second); assert.equal(early.refused, undefined);
  const first = await checkedMake(input);
  // 13 commons + 2 edges = 15*4000=60000. A second set duplicates
  // 15*4000*45*140=378000000 of occupied volume and doubles cuts to 120000.
  assert.equal(first.parts, 15); assert.equal(first.metres_by_section[0].total_mm, 60000);
  assert.match((await call("check_ceiling", { ...second, on: first.on_the_walls.item })).refused, /overlaps.*ceiling/i);
  assert.match((await call("check_ceiling", { ...input, on: first.on_the_walls.item })).refused, /already a ceiling.*change_ceiling_frame/);
  assert.match((await call("make_ceiling_frame", { ...second, check_item: early.item, confirmed: true })).error, /no confirmed check/);
  const rebuilt = await checkedChange(first.item, [{ action: "set", ceiling: { joists: { size: [190, 45] } } }]);
  assert.equal(rebuilt.parts, 15); checkPlacement(rebuilt);
});

test("fractional closed plates work and actual rounding gaps remain open", async () => {
  const closed = makeSet("Fractional closed walls", 0, [0, 0], 0, false, 4000.125);
  const input = { tag: "Fraction", title: "Fractional ceiling", on: closed.arr.item, joists: { size: [140, 45], spacing: 450 } };
  const m = await checkedMake(input); checkPlacement(m);
  // Exact fractional runs: 15*4000.125=60001.875, not a rounded 60000.
  assert.equal(m.metres_by_section[0].total_mm, 60001.875);
  const open = makeSet("Fractional open walls", 0, [0, 0], 0, false, 4000.0004);
  const b = buildModel(model(open.arr.item).payload), pcs = model(open.arr.item).payload.arrangement!.pieces;
  const upper = b.parts.find(p => p.id === pcs.find(p => p.name === "W3")!.parts.find(id => b.parts.find(p => p.id === id)!.name === "Top plate"))!;
  const side = b.parts.find(p => p.id === pcs.find(p => p.name === "W2")!.parts.find(id => b.parts.find(p => p.id === id)!.name === "Top plate"))!;
  // Side stock rounds to 3820: 90+3820=3910. Upper plate starts
  // at 4000.0004-90=3910.0004, so an actual 0.0004 gap remains.
  assert.ok(Math.abs(upper.bbox.min[1] - side.bbox.max[1] - 0.0004) < 1e-9);
  assert.match((await call("check_ceiling", { ...input, on: open.arr.item })).refused, /do not enclose/);
});

test("disjoint ceiling members can share a host and only the changed set is replaced", async () => {
  const set = makeSet("Disjoint ceiling walls");
  const first = await checkedMake({ tag: "A", title: "Disjoint first ceiling", on: set.arr.item, joists: { size: [140, 45], spacing: 900, set_out_from: "start" } });
  const second = await checkedMake({ tag: "B", title: "Disjoint second ceiling", on: first.on_the_walls.item,
    joists: { size: [140, 45], spacing: 900, set_out_from: "end" }, overrides: [{ do: "remove", member: "room1-J-start" }, { do: "remove", member: "room1-J-end" }] });
  // A: six commons 900..5400 plus two edges = 8*4000=32000.
  // B: six commons 600..5100, edges explicitly removed = 6*4000=24000.
  assert.equal(first.metres_by_section[0].total_mm, 32000);
  assert.equal(second.metres_by_section[0].total_mm, 24000); checkPlacement(second);
  const changed = await checkedChange(first.item, [{ action: "set", ceiling: { material: "hardwood" } }]);
  assert.equal(changed.parts, 8); checkPlacement(changed);
  assert.equal(model(changed.on_the_walls.item).payload.parts.filter(p => p.name === "Ceiling joist").length, 14);
  // Giving A the same end-origin set-out as B coincides at all six centres.
  const check = await call("check_ceiling", { item: changed.item, changes: [{ action: "set", ceiling: { joists: { set_out_from: "end" } } }] });
  assert.match(check.refused, /overlaps ceiling B/);
});

test("seeded host checks cover rotated beam heights and duplicate sets", async () => {
  let seed = 0xcea52026, savedSolids = 0;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  for (let n = 0; n < 12; n++) {
    const angle = Math.floor(rand() * 360), floor = Math.floor(rand() * 200), axis = rand() < 0.5 ? "x" : "y";
    const key = rand() < 0.5 ? "counter_beams" : "strutting_beams", height = 2700 + floor;
    const set = makeSet(`Host audit ${n}`, angle, [0, 0], floor);
    const beam = { tag: "B", from: axis === "y" ? [0, 2000] : [3000, 0], to: axis === "y" ? [6000, 2000] : [3000, 4000], size: [90, 90], underside: height - 100 };
    const raw = { tag: "A", title: `Host audit ceiling ${n}`, on: set.arr.item, joists: { size: [140, 45], spacing: 450, direction: axis }, [key]: [beam],
      ...(axis === "x" ? { overrides: [{ do: "remove", member: "room1-J-start" }, { do: "remove", member: "room1-J-end" }] } : {}) };
    // Each beam crosses two plates: (90*90)*(90-10)*2=1296000
    // duplicated volume. Translation in z and rotation preserve that volume.
    assert.match((await call("check_ceiling", raw)).refused, /B.*overlaps wall/);
    const good = await checkedMake({ ...raw, [key]: [{ ...beam, underside: height + 140 }] });
    checkPlacement(good); savedSolids += good.parts;
    // y: (13+2)*4000=60000; x: 8*6000=48000 (the two flush
    // rows that miss the perpendicular walls are explicitly removed).
    // Add the stated beam length (6000 or 4000) once.
    assert.equal(good.metres_by_section.reduce((s: number, r: { total_mm: number }) => s + r.total_mm, 0), axis === "y" ? 66000 : 52000);
    assert.match((await call("check_ceiling", { ...raw, tag: "Other", on: good.on_the_walls.item, [key]: [{ ...beam, underside: height + 140 }] })).refused, /overlaps ceiling A/);
  }
  console.log(`ceiling host seed 0xcea52026: 12 placed audits, 24 occupancy refusals, ${savedSolids} solids`);
});

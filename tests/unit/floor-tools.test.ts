import "../isolate.js";
import assert from "node:assert/strict";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { getItem, recentItems } from "../../src/store/items.js";
import { setSetting } from "../../src/store/proactive.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { makeWallFrame } from "../../src/workshop/wall-frame.js";
import { showModel } from "../../src/brain/modelTools.js";
import { arrangeModels, changeArrangement } from "../../src/workshop/arrange.js";
import { floorTools, checkFloor, makeFloor, changeFloor, floorChanges, floorRows, floorSiteOf, outlineOfWalls } from "../../src/workshop/floor-tools.js";
import { buildFloor, parseFloor, resolveFloor } from "../../src/workshop/floor-frame.js";
import { FLOOR_RECIPE } from "../../src/store/model.js";
import type { Item } from "../../src/shared/protocol.js";

type Model = Extract<Item, { kind: "model" }>;
const turn = newTurn(), tools = floorTools({ ...newTurnCtx(), turn });
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find(t => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
assert.deepEqual(tools.map(t => t.name), ["check_floor", "make_floor_frame", "change_floor_frame"]);
const input = { tag: "F1", title: "Sample studio floor", outline: { length: 6000, width: 4000 }, floor_height: 1000, bearer_direction: "x", bearers: { size: [190, 90], grid: { lines: [100, 2000, 3900] }, stock_length: 6000, ends: "outline" }, joists: { size: [140, 45], spacing: 450, set_out_from: "start", ends: "outline" }, supports: { grid: { lines: [100, 3000, 5900] }, size: [100, 100], height: 670 }, rim: { size: [140, 45] }, end_joists: { size: [140, 45] }, from: "sample drawing F-01" };
const modelsBefore = recentItems(500).filter(i => i.kind === "model").length;
const missing = await call("check_floor", { tag: "Empty" });
assert.ok(missing.missing.length >= 10); assert.match(missing.ask, /one question/);
assert.equal(recentItems(500).filter(i => i.kind === "model").length, modelsBefore);
assert.match((await call("make_floor_frame", input)).error, /no matching confirmed check/);
const checked = await call("check_floor", input); assert.ok(!checked.refused, checked.refused);
assert.ok(checked.rows.some((r: string[]) => r[3] === "given (sample drawing F-01)"));
assert.match(checked.next, /Wait for his yes/);
assert.equal(recentItems(500).filter(i => i.kind === "model").length, modelsBefore);
assert.match((await call("make_floor_frame", { ...input, checked: checked.item })).error, /no matching confirmed check/);
assert.match((await call("make_floor_frame", { ...input, joists: { ...input.joists, spacing: 600 }, checked: checked.item, confirmed: true })).error, /no matching confirmed check/);
const made = await call("make_floor_frame", { ...input, checked: checked.item, confirmed: true }); assert.ok(!made.error, made.error);
const own = getItem(made.item) as Model; assert.equal(own.payload.made_by!.recipe, FLOOR_RECIPE); assert.equal(made.facts.counts.joist, 13);
// Atomic outline forms both describe 6000*4000=24000000; no old union keys remain.
const polygonEdit = [{ action: "set", floor: { outline: { points: [[0, 0], [6000, 0], [6000, 4000], [0, 4000]] } } }];
const polygonCheck = await call("check_floor", { item: made.item, changes: polygonEdit }); assert.ok(!polygonCheck.refused, polygonCheck.refused);
const polygonMade = await call("change_floor_frame", { item: made.item, changes: polygonEdit, checked: polygonCheck.item, confirmed: true }); assert.ok(!polygonMade.error, polygonMade.error);
const rectangleCheck = await call("check_floor", { item: polygonMade.item, changes: [{ action: "set", floor: { outline: input.outline } }] }); assert.ok(!rectangleCheck.refused, rectangleCheck.refused);
// Three runs each split 3000+3000=6000: six pieces; every join value must be readable.
const joinsCheck = await call("check_floor", { ...input, bearers: { ...input.bearers, joins: [100, 2000, 3900].map(line => ({ line, at: [3000] })) }, wall_lines: [{ at: 2250, action: "double", side: "end" }], overrides: [{ do: "move", member: "j900", by: 10 }] });
assert.ok(!joinsCheck.refused, joinsCheck.refused); assert.equal(joinsCheck.facts.counts.bearer, 6);
assert.ok(!JSON.stringify(joinsCheck.rows).includes("[object Object]"));
const joinWords = joinsCheck.rows.find((row: string[]) => row[1] === "Bearers joins")[2];
for (const number of [100, 2000, 3900, 3000]) assert.ok(joinWords.includes(String(number)));
// One wall result plus one saved override means override 1, never override 2.
assert.deepEqual(joinsCheck.facts.overrides, [{ number: 1, result: "done" }]);
assert.deepEqual(joinsCheck.facts.wall_lines, [{ number: 1, result: "done" }]);
const numberedInput = { ...input, wall_lines: [{ at: 2250, action: "double", side: "end" }], overrides: [{ do: "move", member: "j900", by: 10 }] };
const numberedCheck = await call("check_floor", numberedInput); assert.ok(!numberedCheck.refused, numberedCheck.refused);
const numberedMade = await call("make_floor_frame", { ...numberedInput, checked: numberedCheck.item, confirmed: true }); assert.ok(!numberedMade.error, numberedMade.error);
const droppedCheck = await call("check_floor", { item: numberedMade.item, changes: [{ action: "drop_override", number: 1 }] }); assert.ok(!droppedCheck.refused, droppedCheck.refused);
assert.equal(droppedCheck.facts.overrides.length, 0); assert.equal(droppedCheck.facts.wall_lines.length, 1);
// Surviving doubles keep 1800+45+10=1855 when an unrelated action is removed.
// Legacy params have no saved identities; editing must assign them before removal.
for (const wallAction of [false, true]) {
  const actions = [{ do: "double", member: "j1800", side: "end" }, { do: "move", member: "j1800-d2", by: 10 }];
  const raw = { ...input, ...(wallAction ? { wall_lines: [{ at: 1125, action: "add" }], overrides: actions } : { overrides: [{ do: "move", member: "j900", by: 10 }, ...actions] }) };
  const original = buildFloor(resolveFloor(parseFloor(raw)));
  const legacy = structuredClone(original.payload);
  for (const action of legacy.made_by!.params.overrides as Record<string, unknown>[]) delete action.creation;
  const edited = floorChanges(turn, { ...own, payload: legacy }, wallAction ? [{ action: "set", floor: { wall_lines: [] } }] : [{ action: "drop_override", number: 1 }]);
  const after = buildFloor(resolveFloor(edited));
  assert.equal(after.geom.members.find(m => m.id === "j1800-d2")?.centre_mm, 1855);
  assert.ok(after.facts.overrides.every(o => o.result === "done"));
  assert.deepEqual(buildFloor(resolveFloor(parseFloor(after.payload.made_by!.params))).payload.parts, after.payload.parts);
}
// A wall-created double also keeps its identity when an earlier wall action goes.
const wallDouble = buildFloor(resolveFloor(parseFloor({ ...input, wall_lines: [{ at: 1125, action: "add" }, { at: 1800, action: "double", side: "end" }], overrides: [{ do: "move", member: "j1800-d2", by: 10 }] })));
const fewerWalls = floorChanges(turn, { ...own, payload: wallDouble.payload }, [{ action: "set", floor: { wall_lines: [{ at: 1800, action: "double", side: "end" }] } }]);
assert.equal(buildFloor(resolveFloor(fewerWalls)).geom.members.find(m => m.id === "j1800-d2")?.centre_mm, 1855);
const twoDoubles = buildFloor(resolveFloor(parseFloor({ ...input, overrides: [{ do: "double", member: "j900", side: "end" }, { do: "double", member: "j1800", side: "end" }, { do: "move", member: "j1800-d2", by: 10 }] })));
const oneDouble = floorChanges(turn, { ...own, payload: twoDoubles.payload }, [{ action: "drop_override", number: 1 }]);
assert.equal(buildFloor(resolveFloor(oneDouble)).geom.members.find(m => m.id === "j1800-d2")?.centre_mm, 1855);
// Seeded edit audit: n unrelated moves must not change 1800+45+delta.
// Vary action positions, drop number, displacement and saved/legacy identity forms.
let editSeed = 0x41ac09;
const editRandom = () => { editSeed = (Math.imul(editSeed, 1664525) + 1013904223) >>> 0; return editSeed / 2 ** 32; };
for (let n = 0; n < 48; n++) {
  const count = 1 + Math.floor(editRandom() * 3), delta = 1 + Math.floor(editRandom() * 20), drop = 1 + Math.floor(editRandom() * count);
  const raw = { ...input, overrides: [
    ...[900, 2700, 3600].slice(0, count).map(at => ({ do: "move", member: `j${at}`, by: delta })),
    { do: "double", member: "j1800", side: "end" }, { do: "move", member: `j1800-d${count + 1}`, by: delta },
  ] };
  const original = buildFloor(resolveFloor(parseFloor(raw)));
  if (n % 2 === 0) for (const action of original.payload.made_by!.params.overrides as Record<string, unknown>[]) delete action.creation;
  const edited = floorChanges(turn, { ...own, payload: original.payload }, [{ action: "drop_override", number: drop }]);
  const rebuilt = buildFloor(resolveFloor(edited));
  assert.equal(rebuilt.geom.members.find(m => m.id === `j1800-d${count + 1}`)?.centre_mm, 1800 + 45 + delta);
  assert.ok(rebuilt.facts.overrides.every(o => o.result === "done"));
  assert.deepEqual(buildFloor(resolveFloor(parseFloor(rebuilt.payload.made_by!.params))).payload.parts, rebuilt.payload.parts);
}
// The other strict union also switches atomically: 20 board rows (4000/200),
// each 6000, or sheets with 4 rows and 3 columns: 12 pieces, area 6000*4000.
const sheetsValue = { kind: "sheets", size: [2400, 1200], thickness: 18, joints: [2400, 4800], edge: "tongue_groove" };
const boardsValue = { kind: "boards", width: 200, stock_length: 6000, thickness: 18, joints: [] };
const sheetFrame = buildFloor(resolveFloor(parseFloor({ ...input, floor_height: 1018, joists: { ...input.joists, spacing: 600 }, flooring: sheetsValue })));
const boardInput = floorChanges(turn, { ...own, payload: sheetFrame.payload }, [{ action: "set", floor: { flooring: boardsValue } }]);
const boardFrame = buildFloor(resolveFloor(boardInput)); assert.equal(boardFrame.facts.flooring!.count, 20);
const sheetAgain = floorChanges(turn, { ...own, payload: boardFrame.payload }, [{ action: "set", floor: { flooring: sheetsValue } }]);
assert.equal(buildFloor(resolveFloor(sheetAgain)).facts.flooring!.count, 12);
// Object arrays retain opening, wall-line and override fields as well as join fields.
const objectRows = floorRows({ ...input, wall_lines: [{ at: 2250, action: "double", side: "end" }], overrides: [{ do: "move", member: "j900", by: 10 }], openings: [{ tag: "Gap", at: [1000, 400], length: 800, width: 600, trimmer: [140, 45], trimmer_pieces: 1, trimming_joist: [140, 45], trimming_pieces: 2 }] }).rows;
// The requested sharing policy is visible with the opening dimensions: 800*600 clear.
const sharingRows = floorRows({ ...input, openings: [400, 2400].map((y, n) => ({ tag: `Gap${n}`, at: [1000, y], length: 800, width: 600, trimmer: [140, 45], trimmer_pieces: 1, trimming_joist: [140, 45], trimming_pieces: 2, side_framing: "shared" })) });
assert.ok(sharingRows.rows.some(row => /side framing shared/.test(row[2])));
for (const field of ["wall lines", "overrides", "openings"]) {
  const row = objectRows.find(r => r[1] === field)!; assert.ok(row); assert.ok(!row[2].includes("[object Object]"));
  assert.match(row[2], field === "openings" ? /Gap.*1000.*400.*800.*600/ : field === "overrides" ? /move.*j900.*10/ : /2250.*double.*end/);
}
// Zero inner joists leaves zero blocking bays across 6000; the table must say so.
const omissionTable = floorRows({ ...input, end_joists: false, joists: { ...input.joists, spacing: 1500 }, overrides: [1500, 3000, 4500].map(at => ({ do: "remove", member: `j${at}` })), blocking: { size: [140, 45], rows: [1000] } });
assert.ok(omissionTable.rows.some(row => row[1] === "Omitted" && /blocking row 1000: no eligible bays/.test(row[2])));
assert.match(made.facts.measured, /square end face/); assert.match(made.facts.span_note, /span tables or an engineer/);
assert.equal(own.payload.made_by!.params.from, input.from);
// Changes require their own table, and a table for one old item cannot authorize another item's change.
const changes = [{ action: "override", override: { do: "move", member: "j900", by: 100 } }, { action: "override", override: { do: "double", member: "j1800", side: "end" } }, { action: "override", override: { do: "add", at: 2475 } }];
const changeCheck = await call("check_floor", { item: made.item, changes }); assert.ok(!changeCheck.refused, changeCheck.refused);
const changed = await call("change_floor_frame", { item: made.item, changes, checked: changeCheck.item, confirmed: true }); assert.ok(!changed.error, changed.error);
assert.deepEqual(changed.facts.overrides.map((r: { result: string }) => r.result), ["done", "done", "done"]);
assert.equal(changed.facts.members.find((m: { id: string }) => m.id === "j900").centre_mm, 1000);
assert.ok(changed.changed.added.includes("a2475 (joist)"));
const rebuildChanges = [{ action: "set", floor: { material: "hardwood" } }];
const rebuildCheck = checkFloor(turn, { item: changed.item, changes: rebuildChanges }); assert.ok("item" in rebuildCheck);
const rebuilt = changeFloor(turn, { item: changed.item, changes: rebuildChanges, checked: rebuildCheck.item, confirmed: true });
assert.deepEqual(rebuilt.facts.overrides.map(r => r.result), ["done", "done", "done"]);
const opposite = [{ action: "override", override: { do: "move", member: "j900", by: -100 } }];
const oppositeCheck = await call("check_floor", { item: rebuilt.item, changes: opposite });
const restored = await call("change_floor_frame", { item: rebuilt.item, changes: opposite, checked: oppositeCheck.item, confirmed: true });
assert.equal(restored.facts.members.find((m: { id: string }) => m.id === "j900").centre_mm, 900);
const absent = await call("check_floor", { item: made.item, changes: [{ action: "drop_override", number: 3 }] }); assert.match(absent.refused, /override number is absent/);
const drop = [{ action: "drop_override", number: 1 }, { action: "set", floor: { joists: { spacing: 600 } } }];
const dc = await call("check_floor", { item: changed.item, changes: drop });
const dr = await call("change_floor_frame", { item: changed.item, changes: drop, checked: dc.item, confirmed: true }); assert.ok(!dr.error, dr.error); assert.ok(dr.facts.overrides.length === 2);

// Saved floor styles can be read now; adding floor to save_wall_style is a merge-only shared change.
setSetting("wall_style:sample floor", JSON.stringify({ name: "Sample floor", from: "sample framing notes", floor: { bearers: { size: [190, 90], stock_length: 6000, ends: "outline" }, joists: { size: [140, 45], spacing: 450, set_out_from: "start", ends: "outline" } } }));
const styled = { ...input, tag: "F2", title: "Sample style floor", bearers: { grid: input.bearers.grid }, joists: { spacing: 600 }, style: "Sample floor" };
const sc = await call("check_floor", styled); assert.ok(!sc.refused, sc.refused);
assert.ok(sc.rows.some((r: string[]) => r[1] === "Joists size" && r[3] === "style Sample floor (sample framing notes)"));
const sm = await call("make_floor_frame", { ...styled, checked: sc.item, confirmed: true }); assert.ok(!sm.error, sm.error); assert.equal(sm.facts.counts.joist, 9);
assert.match((await call("check_floor", { ...input, style: "No such sample" })).refused, /no framing style/);

// Four wall models, placed by their lines with a base at ground; only direct existing helper calls.
function wall(length: number, name: string) {
  const made = makeWallFrame({ tag: name, length, height: 2400, studs: [90, 45], spacing: 450, set_out_from: "start", bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { rows: 0 }, start: { meets: "through", studs: 1 }, end: { meets: "through", studs: 1 } });
  assert.ok(!("error" in made), "error" in made ? made.error : "");
  const saved = showModel(turn, { title: `Sample wall ${name}`, payload: made.payload }); assert.ok(!("error" in saved), "error" in saved ? saved.error : ""); return saved.item;
}
const walls = [wall(6000, "WA"), wall(3820, "WB"), wall(6000, "WC"), wall(3820, "WD")];
const arr = arrangeModels(turn, { title: "Sample studio walls", base: { length: 6000, width: 4000, thickness: 100 }, pieces: [
  { item: walls[0].id, name: "WA", line: { from: [0, 0], to: [6000, 0], side: "left" } },
  { item: walls[1].id, name: "WB", line: { from: [6000, 90], to: [6000, 3910], side: "left" } },
  { item: walls[2].id, name: "WC", line: { from: [6000, 4000], to: [0, 4000], side: "left" } },
  { item: walls[3].id, name: "WD", line: { from: [0, 3910], to: [0, 90], side: "left" } },
] });
const site = floorSiteOf(turn, arr.item); assert.deepEqual(site.at, [0, 0]); assert.equal(site.outline.points.length, 4);
// Regression: 2*3000=6000 and 23+23=46 existing solids must not become
// a 6000 replacement plus a retained 3000 floor. Count pieces even without saved sites.
const half = buildFloor(resolveFloor(parseFloor({ ...input, outline: { length: 3000, width: 4000 }, joists: { ...input.joists, spacing: 400 }, supports: { ...input.supports, grid: { lines: [100, 1500, 2900] } }, bearers: { ...input.bearers, stock_length: 3000 } })));
assert.equal(half.facts.parts, 23); assert.equal(half.input.site, undefined);
const halfSaved = showModel(turn, { title: "Sample half floor", payload: half.payload }); assert.ok(!("error" in halfSaved));
for (const attachedCount of [0, 1, 2]) {
  const attachedPayload = structuredClone(half.payload);
  attachedPayload.made_by!.params.site = site.site;
  const saved = showModel(turn, { title: `Sample referenced half ${attachedCount}`, payload: attachedPayload }); assert.ok(!("error" in saved));
  const two = arrangeModels(turn, { title: `Sample multiple floors ${attachedCount}`, base: { length: 6000, width: 4000, thickness: 100 }, pieces: [
    { item: walls[0].id, name: "Wall", at: [0, 0, 0], turn: 0 },
    { item: attachedCount > 0 ? saved.item.id : halfSaved.item.id, name: "F1", at: [0, 0, 0], turn: 0 },
    { item: attachedCount > 1 ? saved.item.id : halfSaved.item.id, name: "Spare", at: [3000, 0, 0], turn: 0 },
  ] });
  const before = recentItems(500).filter(i => i.kind === "model").length;
  assert.throws(() => floorSiteOf(turn, two.item, input.outline), /more than one floor/);
  assert.match((await call("check_floor", { ...input, on: two.item })).refused, /more than one floor/);
  assert.match((await call("make_floor_frame", { ...input, on: two.item, checked: checked.item, confirmed: true })).error, /more than one floor/);
  assert.equal(recentItems(500).filter(i => i.kind === "model").length, before);
}
assert.deepEqual(new Set(site.outline.points.map(p => p.join(":"))), new Set([[0, 0], [6000, 0], [6000, 4000], [0, 4000]].map(p => p.join(":"))));
const { outline: _o, ...withoutOutline } = input;
const on = { ...withoutOutline, tag: "Under", title: "Sample floor under walls", on: arr.item };
const oc = await call("check_floor", on); assert.ok(!oc.refused, oc.refused); assert.ok(oc.rows.some((r: string[]) => /wall models/.test(r[3])));
const placed = await call("make_floor_frame", { ...on, checked: oc.item, confirmed: true }); assert.ok(!placed.error, placed.error); assert.ok(!placed.arrangement.error, placed.arrangement.error);
assert.equal(placed.arrangement.overlaps, undefined); assert.equal(placed.arrangement.walls_on_floor_top_mm, 1000);
const arranged = getItem(placed.arrangement.item) as Model, built = buildModel(arranged.payload), floor = arranged.payload.arrangement!.pieces.find(p => p.name === "Under")!;
for (const pc of arranged.payload.arrangement!.pieces.filter(p => p.name !== "Under")) {
  const bottom = Math.min(...pc.parts.map(id => built.parts.find(p => p.id === id)!.bbox.min[2])); assert.equal(bottom, 1000); assert.equal(pc.line!.from[2], 1000);
}
assert.equal(Math.max(...floor.parts.map(id => built.parts.find(p => p.id === id)!.bbox.max[2])), 1000);
const originalFloor = getItem(placed.item) as Model;
// East wall starts 5910; shrink to 3000 leaves 5910-3000=2910 outside.
const badEdits = [
  { outline: { points: [[0, 0], [3000, 0], [3000, 4000], [0, 4000]] }, supports: { grid: { lines: [100, 1500, 2900] } } },
  { at: [100, 0] }, // West wall 0..90 is 100-90=10 beyond the shifted floor.
];
for (const floorEdit of badEdits) {
  const before = recentItems(500).filter(i => i.kind === "model").length;
  const changes = [{ action: "set", floor: floorEdit }];
  assert.match((await call("check_floor", { item: placed.item, changes })).refused, /leaves a wall outside/);
  assert.match((await call("change_floor_frame", { item: placed.item, changes, checked: oc.item, confirmed: true })).error, /leaves a wall outside/);
  assert.equal(recentItems(500).filter(i => i.kind === "model").length, before);
}
// A valid shift still works: -100+6200=6100 and -100+4200=4100
// contain wall extents 0..6000 and 0..4000 with 100 beyond each face.
const expandedCheck = await call("check_floor", { item: placed.item, changes: [{ action: "set", floor: { at: [-100, -100], outline: { length: 6200, width: 4200 }, bearers: { stock_length: 6200 } } }] });
assert.ok(!expandedCheck.refused, expandedCheck.refused);
for (const [n, id] of floor.parts.entries()) assert.deepEqual(built.parts.find(p => p.id === id)!.bbox, buildModel(originalFloor.payload).parts[n].bbox);
// Repeated make replaces the same piece without lifting the walls twice.
const againCheck = await call("check_floor", on), again = await call("make_floor_frame", { ...on, checked: againCheck.item, confirmed: true }); assert.ok(!again.error, again.error); assert.equal(again.arrangement.walls_on_floor_top_mm, 1000);
// 1000-1000=0, repeated placement reports no movement.
assert.equal(again.arrangement.walls_raised_mm, 1000 - 1000);
assert.equal((getItem(again.arrangement.item) as Model).payload.arrangement!.pieces.filter(p => p.name === "Under").length, 1);
// A change alters floor top and stump height consistently, updates the arrangement, and keeps plan lines.
// Added after attachment: 1100-1000=100 lift is required for all five walls.
const partition = wall(2000, "Partition");
changeArrangement(turn, { item: again.arrangement.item, changes: [{ action: "add", name: "Partition", item: partition.id, at: [1000, 1000, 1000], turn: 0 }] });
const raise = [{ action: "set", floor: { floor_height: 1100, supports: { height: 770 } } }, { action: "override", override: { do: "double", member: "j900", side: "end" } }];
const rc = await call("check_floor", { item: again.item, changes: raise }); assert.ok(!rc.refused, rc.refused);
const raised = await call("change_floor_frame", { item: again.item, changes: raise, checked: rc.item, confirmed: true }); assert.ok(!raised.error, raised.error); assert.ok(!raised.arrangement.error, raised.arrangement.error); assert.equal(raised.arrangement.walls_on_floor_top_mm, 1100);
const raisedArrangement = getItem(raised.arrangement.item) as Model, raisedSolids = buildModel(raisedArrangement.payload);
assert.equal(raisedArrangement.payload.arrangement!.pieces.filter(p => p.name !== "Under").length, 5);
for (const pc of raisedArrangement.payload.arrangement!.pieces.filter(p => p.name !== "Under")) assert.equal(Math.min(...pc.parts.map(id => raisedSolids.parts.find(p => p.id === id)!.bbox.min[2])), 1100);
assert.equal(raised.arrangement.ground_mm, 0);
// 1100-1000=100, then 1100-1100=0 for rebuild, move, undo and wall reread.
assert.equal(raised.arrangement.walls_raised_mm, 1100 - 1000);
let unchanged = raised;
for (const changes of [
  [{ action: "set", floor: { material: "pine" } }],
  [{ action: "override", override: { do: "move", member: "j900", by: 10 } }],
  [{ action: "drop_override", number: 2 }],
  [{ action: "walls" }],
]) {
  const checked = await call("check_floor", { item: unchanged.item, changes }); assert.ok(!checked.refused, checked.refused);
  unchanged = await call("change_floor_frame", { item: unchanged.item, changes, checked: checked.item, confirmed: true }); assert.ok(!unchanged.error, unchanged.error);
  assert.equal(unchanged.arrangement.walls_raised_mm, 1100 - 1100);
}
// Seeded movement audit: each answer is new measured underside minus old underside;
// lowering is negative (1050-1100=-50), and rebuilding the same level gives zero.
let levelSeed = 0x3f100a, previousTop = 1100;
for (let n = 0; n < 24; n++) {
  levelSeed = (Math.imul(levelSeed, 1664525) + 1013904223) >>> 0;
  const nextTop = n === 23 ? 1100 : [950, 1000, 1050, 1100, 1150][levelSeed % 5];
  const changes = [{ action: "set", floor: { floor_height: nextTop, supports: { height: nextTop - 190 - 140 } } }];
  const checked = await call("check_floor", { item: unchanged.item, changes }); assert.ok(!checked.refused, checked.refused);
  unchanged = await call("change_floor_frame", { item: unchanged.item, changes, checked: checked.item, confirmed: true }); assert.ok(!unchanged.error, unchanged.error);
  assert.equal(unchanged.arrangement.walls_raised_mm, nextTop - previousTop);
  assert.equal(unchanged.arrangement.ground_mm, 0);
  const arrangement = getItem(unchanged.arrangement.item) as Model, solids = buildModel(arrangement.payload);
  for (const wall of arrangement.payload.arrangement!.pieces.filter(p => p.name !== "Under")) assert.equal(Math.min(...wall.parts.map(id => solids.parts.find(p => p.id === id)!.bbox.min[2])), nextTop);
  previousTop = nextTop;
}
const reread = await call("check_floor", { item: raised.item, changes: [{ action: "walls" }] }); assert.ok(!reread.refused, reread.refused); assert.equal(reread.facts.heights_mm.floor_top, 1100);
// A refresh still uses the current explicit placement; subsequent floor changes always re-place it.
const fresh = changeArrangement(turn, { item: raised.arrangement.item, changes: [{ action: "refresh", piece: "Under" }] }); assert.ok(fresh.item);
const noBase = arrangeModels(turn, { title: "Sample walls without base", pieces: (getItem(arr.item) as Model).payload.arrangement!.pieces.map(pc => ({ item: pc.item, name: pc.name, line: pc.line })) });
const noBaseInput = { ...withoutOutline, tag: "Below", title: "Sample floor without base", on: noBase.item };
const nc = await call("check_floor", noBaseInput), nm = await call("make_floor_frame", { ...noBaseInput, checked: nc.item, confirmed: true }); assert.ok(!nm.error, nm.error); assert.ok(!nm.arrangement.error, nm.arrangement.error);
assert.equal(nm.arrangement.walls_raised_mm, 330); assert.equal(nm.arrangement.stump_top_mm, 0); assert.equal(nm.arrangement.ground_mm, -670); assert.equal(nm.arrangement.walls_on_floor_top_mm, 330);
const nb = getItem(nm.arrangement.item) as Model, nbuild = buildModel(nb.payload), nf = nb.payload.arrangement!.pieces.find(p => p.name === "Below")!;
assert.equal(Math.max(...nf.parts.map(id => nbuild.parts.find(p => p.id === id)!.bbox.max[2])), 330);
for (const pc of nb.payload.arrangement!.pieces.filter(pc => pc.name !== "Below")) assert.equal(Math.min(...pc.parts.map(id => nbuild.parts.find(p => p.id === id)!.bbox.min[2])), 330);
// Without a base the original reference stays zero: -670+1050=380,
// so 380-330=50; restoring gives 330-380=-50, then the same level gives 0.
let noBaseCurrent = nm, noBaseBottom = 330;
for (const depth of [190, 140, 140]) {
  const changes = [{ action: "set", floor: { floor_height: 670 + 190 + depth, joists: { size: [depth, 45] } } }];
  const checked = await call("check_floor", { item: noBaseCurrent.item, changes }); assert.ok(!checked.refused, checked.refused);
  noBaseCurrent = await call("change_floor_frame", { item: noBaseCurrent.item, changes, checked: checked.item, confirmed: true }); assert.ok(!noBaseCurrent.error, noBaseCurrent.error);
  assert.equal(noBaseCurrent.arrangement.walls_raised_mm, 190 + depth - noBaseBottom);
  assert.equal(noBaseCurrent.arrangement.ground_mm, -670); assert.equal(noBaseCurrent.arrangement.stump_top_mm, 0);
  const arrangement = getItem(noBaseCurrent.arrangement.item) as Model, solids = buildModel(arrangement.payload);
  for (const pc of arrangement.payload.arrangement!.pieces.filter(p => p.name !== "Below")) assert.equal(Math.min(...pc.parts.map(id => solids.parts.find(p => p.id === id)!.bbox.min[2])), 190 + depth);
  noBaseBottom = 190 + depth;
}
assert.throws(() => floorSiteOf(turn, made.item), /arrangement of wall frames/);
assert.match((await call("check_floor", { ...input, on: arr.item, outline: { length: 5000, width: 4000 } })).refused, /leaves a wall outside/);
// A 3910-3810=100 gap encloses zero area; an explicit 6000*4000 outline resolves intent.
const shortEast = wall(3720, "ShortEast");
const gapped = arrangeModels(turn, { title: "Sample open wall loop", pieces: [
  { item: walls[0].id, name: "North", line: { from: [0, 0], to: [6000, 0], side: "left" } },
  { item: shortEast.id, name: "East", line: { from: [6000, 90], to: [6000, 3810], side: "left" } },
  { item: walls[2].id, name: "South", line: { from: [6000, 4000], to: [0, 4000], side: "left" } },
  { item: walls[3].id, name: "West", line: { from: [0, 3910], to: [0, 90], side: "left" } },
] });
assert.throws(() => floorSiteOf(turn, gapped.item), /enclose no floor region.*explicit floor outline/);
assert.match((await call("check_floor", { ...withoutOutline, tag: "Open", on: gapped.item })).refused, /explicit floor outline/);
const explicitGap = await call("check_floor", { ...input, tag: "Open", on: gapped.item });
assert.ok(!explicitGap.refused, explicitGap.refused);
assert.deepEqual(floorSiteOf(turn, gapped.item, input.outline).outline.points, [[0, 0], [6000, 0], [6000, 4000], [0, 4000]]);

// Independent outline cases: complete rectangular wall footprints around L, T and U loops.
function perimeter(points: [number, number][]): [number, number, number, number][] {
  return points.map((a, n) => { const b = points[(n + 1) % points.length]; return a[1] === b[1] ? [Math.min(a[0], b[0]), a[1] - 20, Math.max(a[0], b[0]), a[1] + 20] : [a[0] - 20, Math.min(a[1], b[1]), a[0] + 20, Math.max(a[1], b[1])]; });
}
for (const polygon of [
  [[0, 0], [6000, 0], [6000, 2000], [3000, 2000], [3000, 4000], [0, 4000]],
  [[0, 0], [6000, 0], [6000, 2000], [4000, 2000], [4000, 4000], [2000, 4000], [2000, 2000], [0, 2000]],
  [[0, 0], [6000, 0], [6000, 4000], [4000, 4000], [4000, 2000], [2000, 2000], [2000, 4000], [0, 4000]],
] as [number, number][][]) {
  const outline = outlineOfWalls(perimeter(polygon));
  const contains = (poly: [number, number][], x: number, y: number) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if ((poly[i][1] > y) !== (poly[j][1] > y) && x < (poly[j][0] - poly[i][0]) * (y - poly[i][1]) / (poly[j][1] - poly[i][1]) + poly[i][0]) inside = !inside;
    return inside;
  };
  // Sample far from the 20 mm wall faces: every leg is filled and every open notch stays outside.
  for (let x = 125; x < 6000; x += 250) for (let y = 125; y < 4000; y += 250) assert.equal(contains(outline, x, y), contains(polygon, x, y));
}
// Tool error wrappers keep a refusal in one returned text object.
assert.match((await call("make_floor_frame", { ...input, checked: "missing", confirmed: true })).error, /confirmed check/);
assert.ok("refused" in checkFloor(turn, { tag: "Bad", curved: true }));
assert.throws(() => makeFloor(turn, { ...input, checked: checked.item, confirmed: false }), /confirmed check/);
console.log(`floor tools: confirmed tables, saved styles, persistent overrides, wall outline, ${arranged.payload.parts.length}-part arrangement, repeated make and changed levels passed`);

// The roof tools a bot has (check_roof, make_roof_frame, change_roof_frame) and the roof part of a framing style
// (save_wall_style roof): on the made-up Set A's four walls on their slab, the table first with what's missing asked
// once, then the roof read from the walls' own plates, saved, and put into the arrangement where it sits, meeting the
// walls without running into them; changed by talking with his own changes kept; brought back onto its walls by a
// refresh; refused in a sentence where it can't be (an L-shaped building, a skillion between equal walls, walls named
// without the arrangement). Made-up names and sizes.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { createItem, getItem } from "../../src/store/items.js";
import { makeWallFrame } from "../../src/workshop/wall-frame.js";
import { makeRoofFrame, type RoofMember } from "../../src/workshop/roof-frame.js";
import { siteOf } from "../../src/workshop/roof-tools.js";
import { assemble, pieceParts } from "../../src/workshop/arrange.js";
import { apply } from "../../src/shared/model3d/math.js";
import { workshopTools } from "../../src/workshop/tools.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { describeItem } from "../../src/gateway/surface.js";
import type { Item } from "../../src/shared/protocol.js";
import { keyOf, styleFor, wallsFor } from "../fixtures/wall-drawings/keys.js";

type Model = Extract<Item, { kind: "model" }>;
const turn = newTurn();
const tools = workshopTools({ ...newTurnCtx(), turn });
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find((t) => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
const near = (a: number, b: number, what: string, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not ${b}`);
for (const name of ["check_roof", "make_roof_frame", "change_roof_frame"]) assert.ok(tools.some((t) => t.name === name), name);

// The wall direction is used to build, so retaining only three decimals moves the far rafter off its plate.
const theta = 37 * Math.PI / 180, ct = Math.cos(theta), st = Math.sin(theta);
const turnedWall = makeWallFrame({ tag: "W7", length: 6000, height: 2700, studs: [90, 45], spacing: 600, bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { rows: 0 }, start: { studs: 1 }, end: { studs: 1 } });
assert.ok(!("error" in turnedWall));
const wallItem = createItem(turn, { kind: "model", title: "Sample turned wall", payload: turnedWall.payload });
const turnedPieces = [0, 3910].map((y, i) => ({ name: i ? "back" : "front", title: wallItem.title, item: wallItem.id, at: [-st * (y + 90), ct * y, 0] as [number, number, number], turn: 37, ...pieceParts(turnedWall.payload, String(i + 1))! }));
const turnedSet = createItem(turn, { kind: "model", title: "Sample turned supports", payload: assemble(turnedPieces).payload });
const turnedSite = siteOf(turn, turnedSet.id, { eaves: ["front", "back"] }, "gable", "R7");
near(turnedSite.dir[0], ct, "full precision wall direction x", 1e-12);
near(turnedSite.dir[1], st, "full precision wall direction y", 1e-12);
near(Math.hypot(...turnedSite.dir), 1, "unit wall direction", 1e-12);
const turnedRoof = makeRoofFrame({ tag: "R7", kind: "gable", site: turnedSite, pitch: 25, rafters: { size: [140, 45], spacing: 600 }, ridge: { size: [190, 45] }, eave_overhang: 450, tail_cut: "plumb", verge: { overhang: 0 } });
assert.ok(!("error" in turnedRoof));
const turnedBuilt = buildModel(turnedRoof.payload);
for (const centre of [600, 5400]) for (const plane of ["P1", "P2"]) {
  const member: RoofMember = turnedRoof.geom.members.find(m => m.id === `${plane}-r${centre}`)!;
  const heel = member.profile!.birds[0].heel;
  const got = apply(turnedBuilt.parts.find(p => p.id === member.id)!.frame, [heel[0], 0, heel[1]]);
  const x = centre + (plane === "P1" ? 22.5 : -22.5), y = plane === "P1" ? 0 : 4000;
  assert.ok(Math.hypot(got[0] - (x * ct - y * st), got[1] - (x * st + y * ct)) <= 0.05, `${member.id}: heel on the exact turned support`);
  near(got[2], 2700, `${member.id}: plate height`);
}
const turnedRebuild = makeRoofFrame(turnedRoof.payload.made_by!.params);
assert.ok(!("error" in turnedRebuild));
assert.deepEqual(turnedRebuild.payload, turnedRoof.payload);

// Set A's walls on their slab, and its framing style with the roof members in it
const build = async (set: "a" | "b") => {
  const k = keyOf(set), tag = `Set ${set.toUpperCase()}`;
  await call("save_wall_style", styleFor(k, tag));
  const items: Record<string, string> = {};
  for (const { line: _l, ...w } of wallsFor(k, tag, tag)) items[w.tag] = (await call("make_wall_frame", { ...w, openings: w.openings.map((o) => (o.lintel ? o : { ...o, lintel: { size: [240, 45], pieces: 2, on: "edge" } })) })).item;
  const arr = await call("arrange_models", { title: `${tag} on its slab`, base: { length: k.slab.overall_x, width: k.slab.overall_y }, pieces: wallsFor(k, tag, tag).map((w) => ({ item: items[w.tag], name: w.tag, line: w.line })) });
  assert.equal(arr.error, undefined, arr.error);
  return { arr, items };
};
const a = await build("a");
const roofStyle = { rafters: { size: [140, 45], spacing: 600 }, ridge: { size: [190, 45] }, eave_overhang: 450, tail_cut: "plumb", verge: { overhang: 300, fly_rafter: { size: [140, 45] }, outriggers: { size: [70, 35], spacing: 600 } }, ceiling_joists: { size: [90, 45], beside_rafters: true }, gable_studs: { size: [90, 45], spacing: 600 } };
const saved = await call("save_wall_style", { name: "Set A", roof: roofStyle });
assert.equal(saved.replaced, true);
assert.match(saved.style.roof, /^rafters: 140 x 45 at 600 centres; ridge: 190 x 45; eave overhang: 450; tails: plumb; verge: 300 overhang, fly rafter 140 x 45, outriggers 70 x 35 at 600; ceiling joists: 90 x 45 beside every rafter; gable studs: 90 x 45 at 600$/);
assert.equal(saved.style.studs, "90 x 45", "the walls' values stay");
// saving more of the roof keeps what's there
assert.match((await call("save_wall_style", { name: "Set A", roof: { fascia: { size: [185, 25] } } })).style.roof, /ridge: 190 x 45; .*fascia: 185 x 25$/);
assert.ok(!/fascia/.test((await call("save_wall_style", { name: "Set A", remove: ["roof.fascia"] })).style.roof), "one roof member taken out");

// the table first: the pitch isn't in the style or said, so it's asked for, once; nothing is built
const roof = { tag: "R1", kind: "gable", title: "Set A roof", on: "Set A on its slab", walls: { eaves: ["W1", "W3"] }, style: "Set A", from: "Set A roof sheet A-06" };
const before = await call("check_roof", roof);
assert.deepEqual(before.missing, ["the pitch"]);
assert.match(before.ask, /all of these at once/);
const rows = (getItem(before.item) as Extract<Item, { kind: "table" }>).payload.rows;
assert.deepEqual(rows.map((r) => r[1]), ["Roof", "Pitch", "Plates", "Rafters", "Ridge", "Overhangs", "Birdsmouth", "Ceiling joists", "Gable studs", "Assumed"]);
assert.equal(rows[1][2], "?");
assert.match(rows[0][2], /^gable, 6000 along the eaves by 4000 across, to the outside of the wall frames, on the walls of Set A on its slab$/);
assert.equal(rows[3][3], "style Set A (Set A schedules and framing notes); set-out end assumed");
const checked = await call("check_roof", { ...roof, pitch: 25 });
assert.equal(checked.missing, undefined);
assert.match(checked.next, /^Wait for his yes before make_roof_frame/);
const table = (getItem(checked.item) as Extract<Item, { kind: "table" }>).payload.rows;
assert.deepEqual(table.find((r) => r[1] === "Plane P1"), ["R1", "Plane P1", "bears on W1's top plate at 2700 (90 wide); run 2000, rise 932.6", "walls Set A on its slab"]);
assert.match(table.find((r) => r[1] === "Rafters")![2], /^140 x 45 at 600 centres from the start: 11 a side counting the end rafters \(22 in all\), each 2743\.7 long, long point to long point$/);
assert.match(table.find((r) => r[1] === "Gable studs")![2], /on W4 and W2\)$/);

// made: read from the walls, saved, and put into the arrangement as one more piece where it sits
const made = await call("make_roof_frame", { ...roof, pitch: 25 });
assert.equal(made.error, undefined, made.error);
assert.equal(made.shown, "Set A roof");
assert.match(made.check, /^No members overlap/);
assert.deepEqual(made.planes.map((x: { bears_on: string }) => x.bears_on), ["W1's top plate at 2700 (90 wide)", "W3's top plate at 2700 (90 wide)"]);
assert.match(made.bears.join("; "), /the gable studs stand on W4 and W2/);
const on = made.on_the_walls;
assert.equal(on.arrangement, "Set A on its slab");
assert.equal(on.overlaps, undefined, JSON.stringify(on.overlaps));
assert.match(on.check, /^No pieces overlap and nothing hangs past the base\. Every wall meets cleanly/);
const set = getItem(on.item) as Model, roofItem = getItem(made.item) as Model;
assert.deepEqual(set.payload.arrangement!.pieces.map((p) => p.name), ["W1", "W2", "W3", "W4", "R1"]);
assert.equal(set.payload.parts.length, 135 + roofItem.payload.parts.length);
// every roof part sits in the arrangement exactly where the roof model has it (its own frame is the plan's)
const built = buildModel(set.payload), own = buildModel(roofItem.payload);
const R1 = set.payload.arrangement!.pieces.find((p) => p.name === "R1")!;
R1.parts.forEach((id, i) => {
  const q = built.parts.find((x) => x.id === id)!.bbox, o = own.parts[i].bbox;
  for (const k of [0, 1, 2]) (near(q.min[k], o.min[k], `${id} min`), near(q.max[k], o.max[k], `${id} max`));
});
// the rafters sit on W1's and W3's top plates: a common rafter's birdsmouth seat is at the plates' top, 2700
const raft = (id: string) => built.parts.find((x) => x.id === R1.parts[roofItem.payload.parts.findIndex((p) => p.id === id)])!;
const w1 = set.payload.arrangement!.pieces.find((p) => p.name === "W1")!, w1top = Math.max(...w1.parts.map((id) => built.parts.find((x) => x.id === id)!.bbox.max[2]));
assert.equal(w1top, 2700);
near(raft("ridge").bbox.max[2], 2700 + 140 / Math.cos((25 * Math.PI) / 180) - 90 * Math.tan((25 * Math.PI) / 180) + 1977.5 * Math.tan((25 * Math.PI) / 180), "the ridge's top over the floor", 0.01);
// the gable studs stand on W4's and W2's top plates
const gs = roofItem.payload.parts.filter((p) => p.name === "Gable stud").map((p) => raft(p.id).bbox.min[2]);
assert.ok(gs.length && gs.every((z) => Math.abs(z - 2700) < 1e-6), "gable studs on the end walls' plates");
assert.match(describeItem(roofItem), /^a roof frame: Set A roof, \d+ members, R1: gable roof 6000 x 4000 at 25°.* \(made by make_roof_frame; change it with change_roof_frame\)/);
// made again (the same tag), it takes its own place in the arrangement: still one roof piece
const again = await call("make_roof_frame", { ...roof, pitch: 25 });
assert.deepEqual((getItem(again.on_the_walls.item) as Model).payload.arrangement!.pieces.map((p) => p.name), ["W1", "W2", "W3", "W4", "R1"]);

// changed by talking: a steeper pitch, one rafter pair moved, a rafter added on one side; the arrangement is told
const ch = await call("change_roof_frame", { item: again.item, changes: [{ action: "set", roof: { pitch: 30 } }, { action: "override", override: { do: "move", member: "r1800", by: 150 } }, { action: "override", override: { do: "add", at: 2700, plane: "P1" } }] });
assert.equal(ch.error, undefined, ch.error);
assert.deepEqual(ch.overrides.map((x: { result: string }) => x.result), ["done", "done"]);
assert.equal(ch.rafter_centres_mm.r1800, 1950);
assert.equal(ch.rafter_centres_mm["P1-a2700"], 2700);
assert.deepEqual(ch.changed.added, ["P1-a2700 (Common rafter)"]);
assert.match(ch.arrangement_note, /change_arrangement with refresh on that piece/);
assert.ok(ch.in_arrangements.length && ch.in_arrangements.every((x: { piece: string }) => x.piece === "R1") && ch.in_arrangements.some((x: { item: string }) => x.item === again.on_the_walls.item));
// his changes stay: changing the rafters' spacing keeps the move and the added rafter (and the rafters' size)
const ch2 = await call("change_roof_frame", { item: ch.item, changes: [{ action: "set", roof: { rafters: { spacing: 500 } } }] });
assert.equal(ch2.rafter_centres_mm["P1-a2700"], 2700);
assert.deepEqual(ch2.overrides.map((x: { result: string }) => x.result), ["no longer fits: there's no rafter r1800 now", "done"], "at 500 centres there's no r1800 to move: said, not dropped");
assert.match(ch2.set_out, /^rafters 140 x 45 at 500 centres/);
const ch3 = await call("change_roof_frame", { item: ch2.item, changes: [{ action: "drop_override", number: 1 }, { action: "set", roof: { rafters: { spacing: 600 } } }] });
assert.deepEqual(ch3.overrides.map((x: { result: string }) => x.result), ["done"]);
assert.match((await call("change_roof_frame", { item: ch3.item, changes: [{ action: "drop_override", number: 4 }] })).error, /there are 1 of your own changes; say which by its number, 1 to 1/);
// brought in: the refreshed arrangement has the new roof back on its walls, its ridge where the new pitch puts it
const fresh = await call("change_arrangement", { item: again.on_the_walls.item, changes: [{ action: "refresh", piece: "R1" }] });
assert.equal(fresh.error, undefined, fresh.error);
assert.equal(fresh.overlaps, undefined, JSON.stringify(fresh.overlaps));
const fset = getItem(fresh.item) as Model, fb = buildModel(fset.payload), froof = getItem(ch3.item) as Model;
const fr = fset.payload.arrangement!.pieces.find((p) => p.name === "R1")!;
const ridgeAt = fr.parts[froof.payload.parts.findIndex((p) => p.id === "ridge")];
near(fb.parts.find((x) => x.id === ridgeAt)!.bbox.max[2], buildModel(froof.payload).parts.find((x) => x.id === "ridge")!.bbox.max[2], "the refreshed roof's ridge");
assert.ok(fb.parts.find((x) => x.id === ridgeAt)!.bbox.max[2] > 3734.6 + 100, "steeper, so higher");

// a wall changed under it: read the walls again, and a gable whose eaves no longer bear at one height is refused
const w1c = await call("change_wall_frame", { item: a.items.W1, changes: [{ action: "set", wall: { height: 2800 } }] });
assert.equal(w1c.error, undefined, w1c.error);
await call("change_arrangement", { item: fresh.item, changes: [{ action: "refresh", piece: "W1" }] });
assert.equal((await call("change_roof_frame", { item: ch3.item, changes: [{ action: "walls" }] })).error, "R1: W1 is at 2800 but W3 is at 2700; a gable's two eaves bear at one height.");

// refusals in a sentence
const b = await build("b");
void b;
assert.equal((await call("make_roof_frame", { tag: "R1", kind: "gable", on: "Set B on its slab", walls: { eaves: ["W1", "W3"] }, style: "Set A", pitch: 25 })).error, "R1: W1 and W3 don't line up end to end, so the roof's outline isn't a rectangle; use a hip or hip-and-valley roof with an outline polygon.");
// (a hip roof is made on walls now, reading them all round: named eave walls are refused, roof-hip-on-walls.test.ts)
assert.match((await call("make_roof_frame", { tag: "R1", kind: "hip", on: "Set A on its slab", walls: { eaves: ["W1", "W3"] }, style: "Set A", pitch: 25 })).error, /^R1: a hip roof bears on its walls all round, so it takes no eave, low or high walls/);
assert.equal((await call("make_roof_frame", { tag: "R1", kind: "gable", on: "Set A on its slab", walls: { eaves: ["W1", "W9"] }, style: "Set A", pitch: 25 })).error, "R1: there's no wall \"W9\" in Set A on its slab; its walls are W1, W2, W3, W4 and R1.".replace(", W4 and R1", " and W4"));
assert.match((await call("make_roof_frame", { tag: "R1", kind: "gable", on: "Set A on its slab", walls: { eaves: ["W1", "W2"] }, style: "Set A", pitch: 25 })).error, /^R1: W1 and W2 aren't parallel; use a hip or hip-and-valley roof with an outline polygon\.$/);
assert.equal((await call("make_roof_frame", { tag: "R1", kind: "gable", walls: { eaves: ["W1", "W3"] }, style: "Set A", pitch: 25 })).error, "R1: walls are named in an arrangement; give on (the arrangement's item or exact name) too.");
// a skillion between two walls of one height would be flat: said, with what it needs
const flat = await call("check_roof", { tag: "R2", kind: "skillion", on: "Set A on its slab", walls: { low: "W1", high: "W3" }, rafters: { size: [190, 45], spacing: 600 }, eave_overhang: 300, high_overhang: 300, tail_cut: "plumb", verge: { overhang: 0 } });
assert.equal(flat.refused, "R2: W3's top (2700) is no higher than W1's (2800), so a skillion between them would be flat or fall the wrong way; its high side has to be higher.");

// a skillion from his numbers: the high plate worked out from the pitch, and the table says so
const sk = await call("make_roof_frame", { tag: "R5", title: "Sample store roof", kind: "skillion", outline: { length: 4800, width: 3000 }, low_plate_height: 2400, plate_width: 90, pitch: 10, rafters: { size: [190, 45], spacing: 600 }, eave_overhang: 450, high_overhang: 300, tail_cut: "plumb", verge: { overhang: 0 } });
assert.equal(sk.error, undefined, sk.error);
assert.equal(sk.on_the_walls, undefined);
assert.equal(sk.heights_mm["top of the high plate"], 2913.1);
console.log(`roof tools: Set A with its roof ${set.payload.parts.length} parts, no overlaps; changed, refreshed and refused as it should be`);

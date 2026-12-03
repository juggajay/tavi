// Several saved models in one view (arrange_models, change_arrangement). Each piece is placed exactly by its handle, at
// and turn (every quarter turn, and 37 degrees, to a hundredth of a millimetre, with parts that have their own turn and
// cuts); part ids are made unique and names kept; the limits and refusals; every change; the facts the bot checks its
// placing against; a piece lit by its name; the 60-part rule for ordinary models; a piece whose saved model has gone.
// Four made-up panels on a base stand in for the owner's real use (wall frames on a floor slab).
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { buildModel } from "../../src/shared/model3d/build.js";
import { MAX_ARRANGED_PARTS, MAX_PARTS, MAX_PIECES, modelProblem } from "../../src/store/model.js";
import { arrangeModels, changeArrangement } from "../../src/workshop/arrange.js";
import { showAssembly, showPart, workshopTools } from "../../src/workshop/tools.js";
import { modelTools, showModel } from "../../src/brain/modelTools.js";
import { makeShopDrawing } from "../../src/brain/shopTools.js";
import { describeItem } from "../../src/gateway/surface.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { createItem, getItem } from "../../src/store/items.js";
import { db } from "../../src/store/db.js";
import type { Item, ModelPart, ModelPayload } from "../../src/shared/protocol.js";

type Model = Extract<Item, { kind: "model" }>;
type V3 = [number, number, number];
const near = (a: number, b: number, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);
/** A made-up panel: two rails, uprights about every gap mm, and a row of blocks between them. */
function panel(length: number, height: number, gap: number): ModelPayload {
  const parts: ModelPart[] = [{ id: "bottom", name: "Bottom rail", material: "pine", stock: { type: "box", size: [length, 90, 45] } }, { id: "top", name: "Top rail", material: "pine", stock: { type: "box", size: [length, 90, 45] }, at: [0, 0, height - 45] }];
  const xs: number[] = [];
  for (let x = 0; x < length - 45; x += gap) xs.push(x);
  xs.push(length - 45);
  xs.forEach((x, i) => parts.push({ id: `u${i}`, name: `Upright ${i + 1}`, material: "pine", stock: { type: "box", size: [45, 90, height - 90] }, at: [x, 0, 45] }));
  xs.slice(1).forEach((x, i) => parts.push({ id: `b${i}`, name: `Block ${i + 1}`, material: "pine", stock: { type: "box", size: [x - xs[i] - 45, 90, 45] }, at: [xs[i] + 45, 0, height / 2] }));
  return { parts };
}
const turn = newTurn(); // kept in the throwaway database, so models are found by name
const save = (title: string, payload: ModelPayload) => createItem(turn, { kind: "model", title, payload }) as Model;
const tools = workshopTools({ ...newTurnCtx(), turn });
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find((t) => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
const box = (m: ModelPayload) => buildModel(m).bbox;

// Placing: at is where the lowest corner of the piece's footprint goes once it is turned, and z its underside. A piece
// with parts of its own turned and cut, at every quarter turn and at 30 degrees, lands there to 0.01 mm, against hand
// sums for the quarter turns and against every corner of its solids turned by hand for all of them.
const odd = save("Odd stand", { parts: [
  { id: "post", name: "Post", material: "oak", stock: { type: "box", size: [90, 90, 1200] }, at: [500, -200, 30], cuts: [{ type: "box", size: [20, 100, 100], at: [-1, -5, 300] }] },
  { id: "arm", name: "Arm", material: "oak", stock: { type: "box", size: [700, 45, 90] }, at: [545, -177.5, 900], rot: [0, 0, 30], cuts: [{ type: "cyl", r: 10, h: 50, axis: "y", at: [600, -2, 45] }] },
  { id: "foot", name: "Foot", material: "oak", stock: { type: "box", size: [400, 90, 45] }, at: [745, -200, 30], rot: [0, 0, 90] },
  { id: "peg", name: "Peg", material: "steel", stock: { type: "cyl", r: 8, h: 120, axis: "z", at: [0, 0, 0] }, at: [520, -150, 0], rot: [90, 0, 0] },
] });
const own = box(odd.payload), s = own.max.map((v, k) => v - own.min[k]) as V3;
/** The piece's solids turned by hand: how far they reach each way from the lowest corner of their turned box. */
const reach = (deg: number): V3 => {
  const c = Math.cos((deg * Math.PI) / 180), n = Math.sin((deg * Math.PI) / 180), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of buildModel(odd.payload).parts) for (const f of p.polys) for (const v of f.v) {
    const q = [c * v[0] - n * v[1], n * v[0] + c * v[1], v[2]];
    for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], q[k]), hi[k] = Math.max(hi[k], q[k]));
  }
  return [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
};
const sums: Record<number, V3> = { 0: s, 90: [s[1], s[0], s[2]], 180: s, 270: [s[1], s[0], s[2]] };
for (const t of [0, 90, 180, 270, 30]) {
  const at: V3 = [1234.5, -678.25, 40];
  const r = arrangeModels(turn, { title: `Odd ${t}`, pieces: [{ item: odd.id, at, turn: t }] });
  const m = getItem(r.item) as Model, b = box(m.payload), far = reach(t);
  for (let k = 0; k < 3; k++) (near(b.min[k], at[k]), near(b.max[k], at[k] + far[k]));
  if (sums[t]) for (let k = 0; k < 3; k++) near(far[k], sums[t][k]);
  assert.deepEqual(r.pieces[0].covers_mm.x[0], 1234.5, "the lowest corner of the turned footprint is at");
  assert.deepEqual(m.payload.arrangement!.pieces[0].at, at, "the record keeps at as given");
  assert.deepEqual(m.payload.parts.map((p) => p.id), ["1/post", "1/arm", "1/foot", "1/peg"], "ids get the piece's number");
  assert.deepEqual(m.payload.parts.map((p) => p.name), odd.payload.parts.map((p) => p.name), "names stay readable");
  assert.deepEqual(m.payload.arrangement!.pieces[0].parts, ["1/post", "1/arm", "1/foot", "1/peg"]);
  assert.deepEqual(r.pieces[0].size_mm, s.map((v) => Math.round(v * 10) / 10));
}
// Rebuilt from the record alone (a change that moves something else), every piece lands in the same place.
{
  const r = arrangeModels(turn, { title: "Two odd", pieces: [{ item: odd.id, name: "One", at: [0, 0], turn: 30 }, { item: odd.id, name: "Two", at: [3000, 0], turn: 210 }] });
  const again = changeArrangement(turn, { item: r.item, changes: [{ action: "move", piece: "Two", at: [3000, 0] }] });
  assert.deepEqual(again.pieces.map((p) => p.covers_mm), r.pieces.map((p) => p.covers_mm));
  const b = box((getItem(again.item) as Model).payload);
  (near(b.min[0], 0), near(b.min[1], 0));
}
// A long id is shortened and stays unique.
{
  const long = save("Long names", { parts: [{ id: "x".repeat(40), name: "Long one", material: "plain", stock: { type: "box", size: [10, 10, 10] } }, { id: "1", name: "Short one", material: "plain", stock: { type: "box", size: [10, 10, 10] }, at: [10, 0, 0] }] });
  const ids = (getItem(arrangeModels(turn, { title: "Long", pieces: [{ item: long.id, at: [0, 0] }] }).item) as Model).payload.parts.map((p) => p.id);
  assert.equal(new Set(ids).size, 2);
  assert.ok(ids.every((id) => id.length <= 40 && id.startsWith("1/")), ids.join());
}

// Four panels on a base, each turned to its side, corners meeting.
const A = save("Panel A", panel(6000, 2400, 600)), B = save("Panel B", panel(3910, 2400, 400)), C = save("Panel C", panel(5910, 2400, 600)), D = save("Panel D", panel(3820, 2400, 400));
assert.deepEqual([A, B, C, D].map((m) => m.payload.parts.length), [23, 23, 23, 23]);
const four = [
  { item: "Panel A", name: "Front", at: [0, 0] },
  { item: B.id, name: "Left", at: [0, 90], turn: 90 },
  { item: "panel c", name: "Back", at: [90, 3910], turn: 180 },
  { item: "Panel D", name: "Right", at: [5910, 90], turn: -90 },
];
const made = await call("arrange_models", { title: "Four panels", base: { length: 6000, width: 4000 }, pieces: four });
assert.equal(made.error, undefined, made.error);
assert.equal(made.check, "No pieces overlap and nothing hangs past the base.");
assert.deepEqual(made.overall_size_mm, [6000, 4000, 2500]);
assert.equal(made.parts, 93);
assert.deepEqual(made.base.size_mm, [6000, 4000, 100]);
assert.deepEqual(made.pieces.map((p: { name: string; turn: number; covers_mm: unknown; parts: number }) => [p.name, p.turn, p.covers_mm, p.parts]), [
  ["Front", 0, { x: [0, 6000], y: [0, 90], z: [0, 2400] }, 23],
  ["Left", 90, { x: [0, 90], y: [90, 4000], z: [0, 2400] }, 23],
  ["Back", 180, { x: [90, 6000], y: [3910, 4000], z: [0, 2400] }, 23],
  ["Right", 270, { x: [5910, 6000], y: [90, 3910], z: [0, 2400] }, 23],
]);
assert.deepEqual(made.pieces[1].corners, [[90, 90], [90, 4000], [0, 4000], [0, 90]], "footprint corners after turning, from the model's own first corner along its length");
assert.deepEqual(made.pieces[3].corners, [[5910, 3910], [5910, 90], [6000, 90], [6000, 3910]], "turned the other way, its length runs the other way");
assert.deepEqual(made.pieces[1].size_mm, [3910, 90, 2400]);
assert.equal(made.pieces[1].item, B.id);
assert.equal(made.pieces[2].model, "Panel C");
const set = getItem(made.item) as Model;
assert.equal(set.source, "Arrangement of 4 models");
assert.equal(set.payload.parts.length, 93, "past an ordinary model's 60 parts");
assert.equal(set.payload.parts[0].id, "base");
assert.equal(set.payload.parts[0].material, "concrete");
assert.deepEqual(box({ parts: [set.payload.parts[0]] }).max, [6000, 4000, 0], "the base's top is at z 0");
assert.match(set.payload.note!, /^Front, Left, Back and Right on a 6000 × 4000 base$/);
assert.ok(set.payload.dims!.length >= 3 && set.payload.dims!.every((d) => d.show === "together" && !d.part), "overall sizes only");
// pulled apart, a whole piece moves out from the middle; the base stays put
const apartOf = (name: string) => {
  const ids = new Set(set.payload.arrangement!.pieces.find((p) => p.name === name)!.parts), all = set.payload.parts.filter((p) => ids.has(p.id)).map((p) => JSON.stringify(p.apart));
  assert.equal(new Set(all).size, 1, `${name}: every part moves together`);
  return JSON.parse(all[0]) as V3;
};
assert.equal(set.payload.parts[0].apart, undefined);
const [fa, la, ba, ra] = ["Front", "Left", "Back", "Right"].map(apartOf);
assert.ok(fa[1] < 0 && Math.abs(fa[0]) < 1e-6 && la[0] < 0 && ba[1] > 0 && ra[0] > 0, "out from the middle");
// what the bot is told about the screen
assert.match(describeItem(set), /^an arrangement of four saved models \(Front, Left, Back, Right\) on a 6000 × 4000 base: Four panels, 93 parts \[item itm_\w+\]$/);

// Lighting a piece by its name; a mark and a part name still work as before.
const lit = showPart(turn, set, "left");
assert.equal(lit.piece, "Left");
assert.deepEqual(lit.parts, set.payload.arrangement!.pieces[1].parts);
assert.equal((getItem(lit.item!) as Model).source, "Piece view: Left");
assert.match(lit.size!, /^3910 × 90 × 2400 mm/);
const mark = showPart(turn, set, "1");
assert.equal(mark.mark, "1");
assert.ok(mark.parts!.every((id) => id !== "base"), "the base has no mark");
assert.throws(() => showPart(turn, set, "Upright 3"), /used by several pieces/);
// One model at a time: assembly view and shop drawings say so, naming a piece's own model.
assert.throws(() => showAssembly(turn, set), /^Error: Assembly view works on one model at a time, so ask for that on one piece's own model, such as Front \(item itm_\w+\)\.$/);
const drawing = await makeShopDrawing(turn, { model: set.id, client: "A client", project: "A project" });
assert.match((drawing as { error: string }).error, /^Shop drawings work on one model at a time, so ask for that on one piece's own model, such as Front \(item itm_\w+\)\.$/);

// Every change, each returning the same facts.
const change = (changes: Record<string, unknown>[], item = set.id) => changeArrangement(turn, { item, changes });
let next = change([{ action: "move", piece: "Front", at: [0, 100] }]);
assert.deepEqual(next.overlaps, [{ a: "Front", b: "Left", by_mm: [90, 90, 2400] }, { a: "Front", b: "Right", by_mm: [90, 90, 2400] }]);
assert.match(next.check, /^Read these before you speak/);
assert.notEqual(next.item, set.id, "a new item takes the old one's place");
next = change([{ action: "move", piece: "Front", at: [-30, 0] }, { action: "move", piece: "Back", at: [90, 3960], turn: 180 }], next.item);
assert.equal(next.overlaps, undefined);
assert.deepEqual(next.past_the_base, [{ piece: "Front", side: "left", by_mm: 30 }, { piece: "Back", side: "back", by_mm: 50 }]);
next = change([{ action: "move", piece: "Front", at: [0, 0, -20] }, { action: "move", piece: "Back", at: [90, 3910] }], next.item);
assert.deepEqual(next.past_the_base, [{ piece: "Front", side: "down into the base", by_mm: 20 }]);
// a turn keeps the lowest corner of the footprint where it was
next = change([{ action: "move", piece: "Front", at: [0, 0] }, { action: "turn", piece: "Right", turn: 0 }], next.item);
assert.deepEqual(next.pieces[3].covers_mm, { x: [5910, 9730], y: [90, 180], z: [0, 2400] });
assert.deepEqual(next.pieces[3].at, [5910, 90, 0]);
assert.deepEqual(next.past_the_base, [{ piece: "Right", side: "right", by_mm: 3730 }]);
next = change([{ action: "turn", piece: "Right", turn: 270 }, { action: "swap", piece: "Left", item: "Panel D" }], next.item);
assert.deepEqual(next.pieces[3].covers_mm, { x: [5910, 6000], y: [90, 3910], z: [0, 2400] }, "turned back, in the same place");
assert.equal(next.check, "No pieces overlap and nothing hangs past the base.");
assert.deepEqual(next.pieces[1].covers_mm, { x: [0, 90], y: [90, 3910], z: [0, 2400] });
assert.equal(next.pieces[1].model, "Panel D");
assert.equal(next.pieces[1].name, "Left", "a swap keeps the piece's name and place");
next = change([{ action: "remove", piece: "Right" }], next.item);
assert.deepEqual(next.pieces.map((p: { name: string }) => p.name), ["Front", "Left", "Back"]);
assert.equal(next.parts, 70);
next = change([{ action: "add", item: "Panel D", at: [5910, 90], turn: 270 }], next.item);
assert.equal(next.check, "No pieces overlap and nothing hangs past the base.");
assert.equal(next.pieces[3].name, "Panel D", "a new piece is named after its model");
assert.equal(new Set((getItem(next.item) as Model).payload.parts.map((p) => p.id)).size, 93, "ids stay unique");
next = change([{ action: "add", item: "Panel D", at: [2000, 2000] }], next.item);
assert.equal(next.pieces[4].name, "Panel D 2", "a second copy gets its own name");
next = change([{ action: "remove", piece: "panel d 2" }, { action: "base", base: { length: 6100, width: 4000, thickness: 150 } }], next.item);
assert.deepEqual(next.overall_size_mm, [6100, 4000, 2550]);
assert.deepEqual(next.base?.size_mm, [6100, 4000, 150]);
next = change([{ action: "base" }], next.item);
assert.equal(next.base, undefined);
assert.equal(next.check, "No pieces overlap.");
assert.ok(!(getItem(next.item) as Model).payload.parts.some((p) => p.id === "base"));
next = change([{ action: "base", base: { length: 6000, width: 4000 } }], next.item);
// refresh: the newest saved model with the piece's model's title
const longer = save("Panel A", panel(5000, 2400, 600));
next = change([{ action: "refresh", piece: "Front" }], next.item);
assert.equal(next.pieces[0].item, longer.id);
assert.deepEqual(next.pieces[0].size_mm, [5000, 90, 2400]);
// a piece whose saved model has gone keeps the shape it had, and says so
const gone = save("Panel E", panel(2000, 2400, 600));
next = change([{ action: "add", item: gone.id, name: "Spare", at: [2000, 1000] }], next.item);
db.prepare("DELETE FROM items WHERE id = ?").run(gone.id);
const before = (getItem(next.item) as Model).payload.arrangement!.pieces.find((p) => p.name === "Spare")!;
next = change([{ action: "refresh" }, { action: "move", piece: "Spare", at: [2000, 1500] }], next.item);
assert.deepEqual(next.notes, ["Spare's model is no longer saved, so it keeps the shape it had."]);
const after = (getItem(next.item) as Model).payload.arrangement!.pieces.find((p) => p.name === "Spare")!;
assert.deepEqual(after.parts, before.parts);
assert.deepEqual(next.pieces.find((p) => p.name === "Spare")!.covers_mm.y, [1500, 1590], "and can still be moved");

// Plain refusals, each naming the piece.
const refused = (f: () => unknown, re: RegExp) => assert.throws(f, (e: Error) => re.test(e.message) && !/\n/.test(e.message), String(re));
refused(() => change([{ action: "move", piece: "Middle", at: [0, 0] }], next.item), /^There's no piece "Middle"\. The pieces are Front, Left, Back, Panel D and Spare\.$/);
refused(() => change([{ action: "move", piece: "Front", at: [0] }], next.item), /^Front: at must be two or three numbers/);
refused(() => change([{ action: "move", piece: "Front", at: [0, 70_000] }], next.item), /^Front: at must be two or three numbers/);
refused(() => change([{ action: "turn", piece: "Front", turn: "a lot" }], next.item), /^Front: turn must be a number of degrees/);
refused(() => change([{ action: "swap", piece: "Left", item: "Panel Z" }], next.item), /^Left: there's no saved model "Panel Z"\. Give its item or exact name\.$/);
refused(() => change([{ action: "add", item: set.id, name: "Nested", at: [0, 0] }], next.item), /^Nested: "Four panels" is already an arrangement\. Use the models in it instead\.$/);
refused(() => change([{ action: "add", item: "Panel B", name: "front", at: [0, 0] }], next.item), /^Two pieces are called "front"; give each its own name\.$/);
refused(() => change([{ action: "remove", piece: "Front" }, { action: "remove", piece: "Left" }, { action: "remove", piece: "Back" }, { action: "remove", piece: "Panel D" }, { action: "remove", piece: "Spare" }], next.item), /^Spare is the only piece, and an arrangement needs one at least\.$/);
refused(() => change([{ action: "spin", piece: "Front" }], next.item), /^"spin" isn't a change\. Use move, turn, swap, remove, add, base and refresh\.$/);
refused(() => change([{ action: "base", base: { length: 6000 } }], next.item), /^The base needs a length and a width/);
refused(() => change([{ action: "move", piece: "Front", at: [0, 0] }], A.id), /^"Panel A" isn't an arrangement\. Make one with arrange_models\.$/);
refused(() => arrangeModels(turn, { title: "Too many", pieces: Array.from({ length: MAX_PIECES + 1 }, () => ({ item: A.id, at: [0, 0] })) }), /^That's 25 pieces; an arrangement takes 24 at most\.$/);
refused(() => arrangeModels(turn, { title: "None", pieces: [] }), /^Give at least one piece/);
refused(() => arrangeModels(turn, { title: "No model", pieces: [{ name: "Lonely", at: [0, 0] }] }), /^Lonely: say which saved model it is/);
const many = save("Many", { parts: Array.from({ length: 51 }, (_, i) => ({ id: `p${i}`, name: `Block ${i + 1}`, material: "plain" as const, stock: { type: "box" as const, size: [10, 10, 10] as V3 }, at: [i * 10, 0, 0] as V3 })) });
refused(() => arrangeModels(turn, { title: "Heavy", base: { length: 1000, width: 1000 }, pieces: Array.from({ length: 24 }, (_, i) => ({ item: many.id, name: `Row ${i + 1}`, at: [0, i * 10] })) }), /^That's 1,?225 parts; an arrangement takes 1,?200 at most\. Leave a piece out or use simpler models\.$/);
assert.match((await call("arrange_models", { title: "x", pieces: [{ item: "Nothing here", at: [0, 0] }] })).error, /^Nothing here: there's no saved model "Nothing here"\./);
assert.ok(arrangeModels(turn, { title: "Twenty-three", base: { length: 1000, width: 1000 }, pieces: Array.from({ length: 23 }, (_, i) => ({ item: many.id, name: `Row ${i + 1}`, at: [0, i * 10] })) }).parts === 1174, "up to the limit is fine");

// The 60-part rule still holds for an ordinary model, and only the arrangement tools make an arrangement.
const okPart = (i: number): ModelPart => ({ id: `p${i}`, name: `Part ${i + 1}`, material: "plain", stock: { type: "box", size: [10, 10, 10] }, at: [i * 10, 0, 0] });
assert.equal(modelProblem({ parts: Array.from({ length: MAX_PARTS }, (_, i) => okPart(i)) }), null);
assert.match(modelProblem({ parts: Array.from({ length: MAX_PARTS + 1 }, (_, i) => okPart(i)) })!, /That's 61 parts; a model takes 60 at most/);
assert.throws(() => createItem(turn, { kind: "model", title: "Big", payload: { parts: Array.from({ length: 61 }, (_, i) => okPart(i)) } }), /a model takes 60 parts at most/);
assert.match(modelProblem({ parts: [{ ...okPart(0), place: { turn: 90, at: [0, 0, 0] } }] })!, /only in an arrangement/);
assert.match(modelProblem({ ...set.payload, parts: [...set.payload.parts, ...Array.from({ length: MAX_ARRANGED_PARTS }, (_, i) => okPart(i))] })!, /an arrangement takes 1,?200 at most/);
assert.match(modelProblem({ ...set.payload, arrangement: { ...set.payload.arrangement!, pieces: [...set.payload.arrangement!.pieces, { ...set.payload.arrangement!.pieces[0], name: "Ghost", parts: ["nope"] }] } })!, /no part "nope"/);
const passed = showModel(turn, { title: "Sneaky", payload: { ...set.payload } });
assert.match((passed as { error: string }).error, /^show_model makes one model at a time/);
const placed = JSON.parse(((await modelTools({ ...newTurnCtx(), turn }).find((t) => t.name === "show_model")!.handler({ title: "Sneaky", parts: [{ ...okPart(0), place: { turn: 0, at: [0, 0, 0] } }] }, {})) as { content: { text: string }[] }).content[0].text);
assert.match(placed.error, /^show_model makes one model at a time/);
const bigTool = JSON.parse(((await modelTools({ ...newTurnCtx(), turn }).find((t) => t.name === "show_model")!.handler({ title: "Big", parts: Array.from({ length: 61 }, (_, i) => okPart(i)), arrangement: set.payload.arrangement }, {})) as { content: { text: string }[] }).content[0].text);
assert.match(bigTool.error, /That's 61 parts; a model takes 60 at most/, "an arrangement field given to show_model is dropped, so the limit holds");
console.log("Arrangements: the lowest footprint corner on at to 0.01 mm at every quarter turn and 30 degrees, unique ids, four pieces on a base, facts, every change, a lit piece, a missing model, limits and refusals pass.");

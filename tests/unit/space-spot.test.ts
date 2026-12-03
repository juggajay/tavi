// Where a point picked in the project space is on a wall (src/shared/model3d/spot.ts): four made-up wall frames placed
// by their lines round a 6000 x 4000 base, each turned a different way. A point given in a wall's own millimetres
// (along it from its start, across from its first face, up from its underside), moved into the set the way the set
// moves that wall's parts, comes back as the same three numbers, to a tenth of a millimetre, for every wall and every
// face; the base and a model on its own keep the model's x, y and z. Also the size words the card and the bot use.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { newTurn } from "../../src/brain/turn.js";
import { createItem, getItem } from "../../src/store/items.js";
import { arrangeModels } from "../../src/workshop/arrange.js";
import { makeWallFrame } from "../../src/workshop/wall-frame.js";
import { apply, xf } from "../../src/shared/model3d/math.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { mm, pieceOfPart, sizeWords, spotOn } from "../../src/shared/model3d/spot.js";
import type { Item, Vec3 } from "../../src/shared/protocol.js";

type Model = Extract<Item, { kind: "model" }>;
const turn = newTurn({ persist: false, bot: "pebble" });
const style = { name: "Sample", studs: [90, 45], spacing: 450, set_out_from: "start", bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { heights: [1350], size: [90, 45] }, corners: { through: 2, between: 1, free: 1, junction: 2 }, jamb_studs: 1, jack_studs: 1, sill_trimmer: { size: [90, 45], on: "flat" }, lintels: [{ up_to: 2400, size: [190, 45], pieces: 2, on: "edge" }] };
const walls = [
  { tag: "W1", length: 6000, line: { from: [0, 0], to: [6000, 0], side: "left" }, ends: "through", openings: [{ tag: "D01", offset: 2600, width: 920, height: 2100, sill: 0 }] },
  { tag: "W2", length: 3820, line: { from: [6000, 90], to: [6000, 3910], side: "left" }, ends: "between", openings: [] },
  { tag: "W3", length: 6000, line: { from: [6000, 4000], to: [0, 4000], side: "left" }, ends: "through", openings: [] },
  { tag: "W4", length: 3820, line: { from: [0, 3910], to: [0, 90], side: "left" }, ends: "between", openings: [] },
];
const pieces = walls.map((w) => {
  const made = makeWallFrame({ tag: w.tag, length: w.length, height: 2700, style, start: { meets: w.ends }, end: { meets: w.ends }, openings: w.openings });
  if ("error" in made) throw new Error(made.error);
  return { item: createItem(turn, { kind: "model", title: `Wall ${w.tag}`, payload: made.payload }).id, name: w.tag, line: w.line };
});
const made = arrangeModels(turn, { title: "Garden room", base: { length: 6000, width: 4000 }, pieces });
assert.match(made.check, /^No pieces overlap and nothing hangs past the base\. Every wall meets cleanly/);
const set = getItem(made.item) as Model, payload = set.payload;
const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) <= 0.1, `${what}: ${a} is not ${b}`);

// every wall, both faces, three heights, along its whole length: there and back
for (const piece of payload.arrangement!.pieces) {
  const part = payload.parts.find((p) => p.id === piece.parts[0])!;
  assert.ok(part.place, `${piece.name}'s parts carry the set's place`);
  const into = (p: Vec3) => apply(xf([0, 0, part.place!.turn], part.place!.at), p);
  for (const along of [0, 450, 1350.5, piece.size[0]]) for (const across of [0, 90]) for (const up of [0, 1200, 2700]) {
    const s = spotOn(payload, part.id, into([along, across, up]));
    assert.equal(s.piece, piece.name);
    near(s.along, along, `${piece.name} along`); near(s.across, across, `${piece.name} across`); near(s.up, up, `${piece.name} up`);
  }
}
// the same against the plan, worked by hand: W4 runs from (0, 3910) down to (0, 90), its first face on x 0
const w4 = payload.arrangement!.pieces.find((p) => p.name === "W4")!;
let s = spotOn(payload, w4.parts[0], [0, 3910 - 1350, 1200]);
assert.deepEqual([s.along, s.across, s.up], [1350, 0, 1200]);
s = spotOn(payload, w4.parts[0], [90, 3910 - 1310, 1200]);
assert.deepEqual([s.along, s.across, s.up], [1310, 90, 1200], "its inner face is 90 across");
// W3 runs from (6000, 4000) back to (0, 4000): 2000 along it is x 4000
s = spotOn(payload, payload.arrangement!.pieces.find((p) => p.name === "W3")!.parts[5], [4000, 4000, 900]);
assert.deepEqual([s.along, s.across, s.up], [2000, 0, 900]);
// and a point on a part, found from the built model: W1's door jamb stud's face, 2100 up
const built = buildModel(payload), jamb = payload.parts.findIndex((p) => p.id.endsWith("/D01-jamb-s1"));
const jb = built.parts[jamb].bbox;
s = spotOn(payload, payload.parts[jamb].id, [(jb.min[0] + jb.max[0]) / 2, jb.min[1], 2100]);
assert.equal(s.piece, "W1"); near(s.up, 2100, "jamb up"); near(s.across, 0, "jamb across");
assert.ok(s.along > 2500 && s.along < 2600, `the door's start jamb sits just before 2600 along: ${s.along}`);
// the base and a model on its own: the model's own x, y and z
assert.equal(pieceOfPart(payload, "base"), null);
assert.deepEqual(spotOn(payload, "base", [2400.04, 1300, 0]), { along: 2400, across: 1300, up: 0 });
const lone = { parts: [{ id: "cube", name: "Cube", material: "plain" as const, stock: { type: "box" as const, size: [100, 100, 100] as Vec3 } }] };
assert.deepEqual(spotOn(lone, "cube", [10, 20, 30]), { along: 10, across: 20, up: 30 });
assert.equal(pieceOfPart(payload, w4.parts[3])?.n, 3);

// the size words
assert.equal(sizeWords([45, 90, 2565]), "90 x 45, 2565 long");
assert.equal(sizeWords([6000, 4000, 100]), "6000 x 4000 x 100");
assert.equal(sizeWords([300, 90, 45]), "90 x 45, 300 long");
assert.equal(sizeWords([120, 90, 45]), "120 x 90 x 45");
assert.equal(sizeWords([0, 0, 0]), "");
assert.equal(mm(1349.98), "1350");
assert.equal(mm(1350.5), "1350.5");
console.log(`A point on each of ${payload.arrangement!.pieces.length} walls, turned 0, 90, 180 and 270, comes back along, across and up to 0.1 mm; the base and a single model keep x, y and z.`);

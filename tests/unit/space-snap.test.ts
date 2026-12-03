// The project space's pure helpers (ui/src/hq/space): snapping a measurement to a corner, an end, an edge or the face;
// the true distance and its parts; where a label goes so it covers neither the point being aimed at nor another label;
// and the words: the Pieces list, a wall's parts by name, the card, the chip and the pick sent with the next message.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { CORNER_PX, EDGE_PX, chooseSnap, endsOf, labelSpot, measure, nearestOnSegment, type Candidate } from "../../ui/src/hq/space/snap.js";
import { cardFor, chipFor, groupsOf, pickFor, piecesOf, plural, type PartFacts } from "../../ui/src/hq/space/words.js";
import { makeWallFrame } from "../../src/workshop/wall-frame.js";
import { assemble, pieceParts } from "../../src/workshop/arrange.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import type { ModelPayload, Vec3 } from "../../src/shared/protocol.js";

const close = (a: number, b: number, what: string, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not ${b}`);

// the nearest point of an edge to the line of sight
let q = nearestOnSegment([0, -1000, 500], [0, 1, 0], [-100, 0, 0], [100, 0, 1000]);
close(q.p[0], 0, "x"); close(q.p[2], 500, "z"); close(q.gap, 0, "on the line");
q = nearestOnSegment([500, -1000, 0], [0, 1, 0], [0, 0, 0], [100, 0, 0]);
assert.deepEqual(q.p, [100, 0, 0], "past its end, the end"); close(q.gap, 400, "gap");
q = nearestOnSegment([0, 0, 0], [1, 0, 0], [5, 3, 0], [5, 3, 0]);
assert.deepEqual(q.p, [5, 3, 0], "a point for an edge"); close(q.gap, 3, "gap to a point");

// the snap: a corner near enough wins; an end counts as a corner; an edge only when no corner is; the face otherwise
const pointer = { x: 100, y: 100 }, face = { kind: "face" as const, p: [0, 0, 0] as Vec3, part: 0, screen: pointer };
const c = (kind: Candidate["kind"], x: number, y: number, part = 1): Candidate => ({ kind, p: [x, y, 0], part, screen: { x, y } });
assert.equal(chooseSnap(pointer, [c("corner", 108, 100), c("corner", 104, 100), c("edge", 100, 101)], face)?.screen.x, 104);
assert.equal(chooseSnap(pointer, [c("end", 103, 100), c("corner", 109, 100)], face)?.kind, "end");
assert.equal(chooseSnap(pointer, [c("corner", 100 + CORNER_PX + 1, 100), c("edge", 100, 100 + EDGE_PX)], face)?.kind, "edge");
assert.equal(chooseSnap(pointer, [c("corner", 100 + CORNER_PX + 1, 100), c("edge", 100, 100 + EDGE_PX + 1)], face), face);
assert.equal(chooseSnap(pointer, [], null), null, "nothing under the pointer: no snap");
// a corner out of sight (behind a part) never wins; the next one in sight does
assert.equal(chooseSnap(pointer, [c("corner", 101, 100, 7), c("corner", 106, 100, 8)], face, (x) => x.part !== 7)?.part, 8);
// a straight member's ends: the middle of each end, along its longest side
assert.deepEqual(endsOf([0, 0, 45], [45, 90, 2610]), [[22.5, 45, 45], [22.5, 45, 2610]]);

// the distance and its parts
let m = measure([427.5, 0, 45], [427.5, 0, 2610]);
assert.equal(m.d, 2565); assert.equal(m.skew, false);
m = measure([0, 0, 0], [300, 0, 400]);
assert.equal(m.d, 500); assert.equal(m.skew, true); assert.deepEqual([m.dx, m.dy, m.dz], [300, 0, 400]);

// a label stays clear of the pointer and of labels already placed, and inside the screen
const a = { x: 100, y: 300 }, b = { x: 500, y: 300 };
let at = labelSpot(a, b, 80, 26, null, 1000, 800);
assert.deepEqual(at, { x: 260, y: 300 + 13 + 6 - 13 }, "beside the middle when nothing is in the way");
at = labelSpot(a, b, 80, 26, { x: 300, y: 281 }, 1000, 800);
assert.ok(at.y > 300 || at.x + 80 + 24 <= 300 || at.x >= 300 + 24, `clear of the pointer: ${JSON.stringify(at)}`);
const first = labelSpot(a, b, 80, 26, null, 1000, 800), second = labelSpot(a, b, 80, 26, null, 1000, 800, [{ ...first, w: 80, h: 26 }]);
assert.ok(second.x >= first.x + 84 || second.x + 84 <= first.x || second.y >= first.y + 30 || second.y + 30 <= first.y, "a second label doesn't cover the first");
at = labelSpot({ x: 2, y: 10 }, { x: 60, y: 10 }, 80, 26, null, 1000, 800);
assert.ok(at.x >= 4 && at.y >= 4, "inside the screen");

// the words, on a made-up wall on its own and the same wall in a set
const style = { name: "Plain", studs: [90, 45], spacing: 600, set_out_from: "start", bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 1, thickness: 45 }, noggings: { heights: [1200], size: [90, 45] }, corners: { through: 2, between: 1, free: 1 } };
const wall = makeWallFrame({ tag: "W1", length: 3000, height: 2400, style, start: { meets: "free" }, end: { meets: "free" } });
if ("error" in wall) throw new Error(wall.error);
const shaped = pieceParts(wall.payload, "1")!;
const set: ModelPayload = assemble([{ name: "W1", item: "itm_wall", title: "Wall W1", at: [0, 0, 0], turn: 0, size: shaped.size, parts: shaped.parts, line: { from: [0, 0, 0], to: [3000, 0], side: "left" } }], [3000, 2000, 100]).payload;
const built = buildModel(set), facts = (id: string): PartFacts | undefined => { const n = set.parts.findIndex((p) => p.id === id); return n < 0 ? undefined : { size: built.parts[n].size, min: built.parts[n].bbox.min, max: built.parts[n].bbox.max }; };
assert.equal(plural("Stud", 7), "Studs"); assert.equal(plural("Bottom plate", 2), "Bottom plates"); assert.equal(plural("Lintel D01", 2), "Lintel D01"); assert.equal(plural("Stud", 1), "Stud"); assert.equal(plural("Brush", 2), "Brushes");
const list = piecesOf(set, "Shed");
assert.deepEqual(list.map((x) => [x.key, x.name, x.sub, x.ids.length, x.wall, x.base]), [["base", "Base", "Concrete", 1, false, true], ["piece:W1", "W1", "3000 long", set.parts.length - 1, true, false]]);
assert.deepEqual(piecesOf(wall.payload, "Wall W1").map((x) => [x.key, x.name, x.ids.length, x.wall]), [["model", "Wall W1", wall.payload.parts.length, true]]);
const groups = groupsOf(set, list[1].ids);
assert.deepEqual(groups.map((g) => g.name).slice(0, 3), ["Bottom plate", "Top plate", "End studs"]);
const studs = groups.find((g) => g.name === "Studs")!.ids;
assert.equal(studs.length, 4, "studs at 600, 1200, 1800 and 2400 from the start");
const s600 = studs[0];
assert.deepEqual(cardFor(set, facts, { kind: "part", ids: [s600], at: [600, 0, 1000] }, "Shed"), { title: "Stud", line: "Stud, 90 x 45, 2310 long. Wall W1, 600 from its start.", whole: "Whole wall W1" });
assert.deepEqual(cardFor(set, facts, { kind: "part", ids: studs }, "Shed"), { title: "Studs in W1", line: "Four studs, 90 x 45, 2310 long.", whole: "Whole wall W1" });
assert.equal(cardFor(set, facts, { kind: "piece", ids: [], piece: "W1" }, "Shed").title, "Wall W1");
assert.match(cardFor(set, facts, { kind: "piece", ids: [], piece: "W1" }, "Shed").line, /^\d+ parts, 3000 long and 2400 high\.$/);
assert.deepEqual(cardFor(set, facts, { kind: "spot", ids: [s600], at: [600, 0, 1310.4] }, "Shed"), { title: "A spot on W1", line: "600 along W1, 1310 up. On a stud.", whole: "Whole wall W1" });
assert.deepEqual(cardFor(set, facts, { kind: "part", ids: ["base"] }, "Shed"), { title: "Base", line: "Base, 3000 x 2000 x 100.", whole: "" });
assert.equal(chipFor(set, { kind: "part", ids: [s600] }), "Stud in W1");
assert.equal(chipFor(set, { kind: "part", ids: studs }), "Studs in W1 (4)");
assert.equal(chipFor(set, { kind: "piece", ids: [], piece: "W1" }), "Wall W1");
assert.equal(chipFor(set, { kind: "spot", ids: [s600], at: [600, 0, 1200] }), "a spot on W1, 600 along, 1200 up");
assert.equal(chipFor(set, { kind: "spot", ids: ["base"], at: [1000, 500, 0] }), "a spot on the base at x 1000, y 500");
assert.equal(chipFor(wall.payload, { kind: "spot", ids: [wall.payload.parts[5].id], at: [700, 0, 900] }), "a spot 700 along, 900 up", "a wall on its own: along and up");
assert.equal(chipFor(wall.payload, { kind: "piece", ids: [] }), "the whole model");
// the pick: a part clicked carries where it was clicked, to a tenth; a group doesn't
assert.deepEqual(pickFor("itm_set", "Shed", set, { kind: "part", ids: [s600], at: [600.04, 0, 1000.06] }), { item_id: "itm_set", kind: "part", text: "Stud in W1", where: "Shed, W1", model: { parts: [s600], piece: "W1", at: [600, 0, 1000.1] } });
assert.deepEqual(pickFor("itm_set", "Shed", set, { kind: "part", ids: studs, at: [1, 2, 3] }).model, { parts: studs, piece: "W1" });
assert.deepEqual(pickFor("itm_set", "Shed", set, { kind: "piece", ids: [], piece: "W1" }), { item_id: "itm_set", kind: "piece", text: "Wall W1", where: "Shed, W1", model: { parts: [], piece: "W1" } });
assert.deepEqual(pickFor("itm_w", "Wall W1", wall.payload, { kind: "piece", ids: [] }), { item_id: "itm_w", kind: "piece", text: "the whole model", where: "Wall W1", model: { parts: [] } });
console.log("Snapping, distances, label places, and the Pieces list, card, chip and pick words all hold.");

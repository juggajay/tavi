// Walls placed in an arrangement by their plan line (arrange_models and change_arrangement): the model's start lands on
// the line's start and its length runs along the line, on the side asked, at any angle; a length or thickness that
// doesn't match the line is refused; and the facts say how each pair of walls meets: a corner, a T, side by side, or an
// overlap, a gap, or only corners touching, by how much. Walls at 45 degrees aren't called overlapping because their
// square boxes are. Made-up walls.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { getItem } from "../../src/store/items.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { apply } from "../../src/shared/model3d/math.js";
import { workshopTools } from "../../src/workshop/tools.js";
import type { Item } from "../../src/shared/protocol.js";

type Model = Extract<Item, { kind: "model" }>;
type V3 = [number, number, number];
const turn = newTurn();
const tools = workshopTools({ ...newTurnCtx(), turn });
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find((t) => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
const style = { name: "Plain", studs: [90, 45], spacing: 600, set_out_from: "start", bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 1, thickness: 45 }, noggings: { rows: 0 }, corners: { through: 2, between: 1, free: 1 } };
const wall = async (tag: string, length: number) => {
  const r = await call("make_wall_frame", { tag, title: `Test ${tag}`, length, height: 2400, style, start: { meets: "free" }, end: { meets: "free" } });
  assert.equal(r.error, undefined, r.error);
  return r.item as string;
};
const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) <= 0.01, `${what}: ${a} is not ${b}`);
const A = await wall("A", 3000), A2 = await wall("A2", 2910), B = await wall("B", 2000), C = await wall("C", 3000);

// At any angle and on either side, the start corner lands on the line's start and the end on its end; the far face is
// on the side asked.
for (const deg of [0, 90, 180, 270, 30, 135, -60]) {
  for (const side of ["left", "right"]) {
    const P = [1000, 2000], th = (deg * Math.PI) / 180, Q = [P[0] + 3000 * Math.cos(th), P[1] + 3000 * Math.sin(th)];
    const r = await call("arrange_models", { title: `One at ${deg} ${side}`, pieces: [{ item: A, name: "A", line: { from: P, to: Q, side, thickness: 90 } }] });
    assert.equal(r.error, undefined, r.error);
    const m = getItem(r.item) as Model, bp = buildModel(m.payload).parts.find((p) => p.id === "1/bp1")!;
    const y = side === "left" ? 0 : 90, start = apply(bp.frame, [0, y, 0]), end = apply(bp.frame, [3000, y, 0]), far = apply(bp.frame, [0, 90 - y, 0]);
    near(start[0], P[0], `${deg} ${side} start x`); near(start[1], P[1], `${deg} ${side} start y`); near(start[2], 0, "on the floor");
    near(end[0], Q[0], `${deg} ${side} end x`); near(end[1], Q[1], `${deg} ${side} end y`);
    const cross = Math.cos(th) * (far[1] - P[1]) - Math.sin(th) * (far[0] - P[0]);
    assert.ok(side === "left" ? cross > 89 : cross < -89, `${deg} ${side}: the frame sits on its ${side}`);
    assert.deepEqual(r.pieces[0].line, { from: P, to: Q.map((v) => Math.round(v * 10) / 10), side });
    assert.equal(m.payload.arrangement!.pieces[0].line!.side, side, "the record keeps the line");
  }
}
// A line's from may carry the underside's height.
let r = await call("arrange_models", { title: "Raised", pieces: [{ item: A, name: "A", line: { from: [0, 0, 150], to: [3000, 0], side: "left" } }] });
assert.deepEqual(r.pieces[0].covers_mm.z, [150, 2550]);

// Refused plainly: a length that doesn't match, a thickness that doesn't, a line with at, a line with no side.
const refusal = async (pieces: unknown[], re: RegExp) => assert.match((await call("arrange_models", { title: "No", pieces })).error, re);
await refusal([{ item: A, name: "A", line: { from: [0, 0], to: [3010, 0], side: "left" } }], /^A: its model is 3000 long but its line is 3010 long, 10 longer\. Check the wall's length or the line's ends\.$/);
await refusal([{ item: A, name: "A", line: { from: [0, 0], to: [3001.5, 0], side: "left", thickness: 140 } }], /^A: its model is 90 thick but its line says 140\.$/);
await refusal([{ item: A, name: "A", at: [0, 0], line: { from: [0, 0], to: [3000, 0], side: "left" } }], /^A: give at and turn, or line, not both\.$/);
await refusal([{ item: A, name: "A", line: { from: [0, 0], to: [3000, 0] } }], /^A: line needs side: "left" or "right"/);
await refusal([{ item: A, name: "A", line: { from: [0, 0], to: [0, 0], side: "left" } }], /^A: its line's two ends are the same point\.$/);
// within 2 mm it is placed, from the line's start
r = await call("arrange_models", { title: "Close", pieces: [{ item: A, name: "A", line: { from: [0, 0], to: [3001.5, 0], side: "left" } }] });
assert.deepEqual(r.pieces[0].covers_mm.x, [0, 3000]);

// How walls meet.
const meet = async (pieces: unknown[]) => {
  const x = await call("arrange_models", { title: "Meet", pieces });
  assert.equal(x.error, undefined, x.error);
  return x;
};
const alongX = { item: A, name: "A", line: { from: [0, 0], to: [3000, 0], side: "left" } };
r = await meet([alongX, { item: B, name: "B", line: { from: [3000, 90], to: [3000, 2090], side: "left" } }]);
assert.deepEqual(r.meetings, [{ a: "A", b: "B", how: "corner", where: "A's end meets B's start", at: [2970, 90] }]);
assert.match(r.check, /^No pieces overlap\. Every wall meets cleanly: 1 corner and 0 T junctions\.$/);
r = await meet([alongX, { item: B, name: "B", line: { from: [1000, 90], to: [1000, 2090], side: "right" } }]);
assert.deepEqual(r.meetings, [{ a: "A", b: "B", how: "T", where: "B's start meets the side of A, 1000 to 1090 from A's start", at: [1045, 90] }]);
r = await meet([alongX, { item: B, name: "B", line: { from: [3000, 0], to: [3000, 2000], side: "left" } }]);
assert.deepEqual(r.meetings, [{ a: "A", b: "B", how: "overlap", by_mm: 90 }]);
assert.deepEqual(r.overlaps, [{ a: "A", b: "B", by_mm: [90, 90, 2400] }]);
assert.match(r.check, /^Read these before you speak: .*and walls that overlap, leave a gap, touch only at a corner or meet nothing/);
r = await meet([alongX, { item: B, name: "B", line: { from: [3000, 100], to: [3000, 2100], side: "left" } }]);
assert.deepEqual(r.meetings, [{ a: "A", b: "B", how: "gap", by_mm: 10 }]);
r = await meet([{ ...alongX, item: A2, line: { from: [0, 0], to: [2910, 0], side: "left" } }, { item: B, name: "B", line: { from: [3000, 90], to: [3000, 2090], side: "left" } }]);
assert.equal(r.meetings[0].how, "corners only");
assert.match(r.meetings[0].where, /the corner between them is empty$/);
r = await meet([alongX, { item: C, name: "C", line: { from: [0, 180], to: [3000, 180], side: "right" } }]);
assert.equal(r.meetings[0].how, "side by side");
r = await meet([alongX, { item: B, name: "B", line: { from: [6000, 0], to: [6000, 2000], side: "left" } }]);
assert.deepEqual(r.walls_meeting_nothing, ["A", "B"]);
// two walls at 45 degrees: their square boxes overlap, their footprints don't, so no overlap is reported
const d = 2000 / Math.SQRT2;
r = await meet([{ ...alongX, line: { from: [0, 0], to: [3100, 0], side: "left" }, item: await wall("A3", 3100) }, { item: B, name: "B", line: { from: [3150, -100], to: [3150 + d, -100 + d], side: "left" } }]);
assert.equal(r.overlaps, undefined, "square boxes overlap, the walls don't");
assert.equal(r.meetings[0].how, "gap");
near(r.meetings[0].by_mm, 16.1, "the gap at 45 degrees");

// Changing by line: move a piece onto a new line, and a refreshed wall stays on its line from its start.
const two = await meet([alongX, { item: B, name: "B", line: { from: [3000, 90], to: [3000, 2090], side: "left" } }]);
let c = await call("change_arrangement", { item: two.item, changes: [{ action: "move", piece: "B", line: { from: [0, 90], to: [0, 2090], side: "right" } }] });
assert.deepEqual(c.meetings.map((x: { where: string }) => x.where), ["A's start meets B's start"]);
assert.deepEqual(c.pieces[1].covers_mm.x, [0, 90]);
const longer = await call("change_wall_frame", { item: B, changes: [{ action: "set", wall: { length: 2500 } }] });
c = await call("change_arrangement", { item: c.item, changes: [{ action: "refresh", piece: "B" }] });
assert.deepEqual(c.notes, ["B: its model is 2500 long but its line is 2000 long, 500 shorter. It was placed from the line's start."]);
assert.deepEqual(c.pieces[1].covers_mm.y, [90, 2590], "from the line's start");
assert.equal(c.pieces[1].item, longer.item);
// moving by at takes the piece off its line
c = await call("change_arrangement", { item: c.item, changes: [{ action: "move", piece: "B", at: [500, 500], turn: 90 }] });
assert.equal(c.pieces[1].line, undefined);
assert.match((await call("change_arrangement", { item: c.item, changes: [{ action: "move", piece: "B", at: [0, 0], line: { from: [0, 0], to: [0, 2500], side: "left" } }] })).error, /^B: give at and turn, or line, not both\.$/);
console.log("plan lines: start on the line's start at 7 angles on both sides, refusals, corner, T, overlap, gap, corners only, side by side, nothing met, 45 degrees, move by line, refresh from the start.");

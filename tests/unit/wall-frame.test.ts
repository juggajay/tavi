// The wall maker (src/workshop/wall-frame.ts) on its own: studs on the set-out from either end, plates, noggings in
// rows, staggered or in line, each kind of opening framed (door, window, wide, near an end, two close together), the
// refusals in one sentence naming the wall or opening, ids that stay the same when the wall is made again, the owner's
// own changes and the plain report when one no longer fits, and the limits. Every wall made here passes the shape checks
// (nothing overlapping, nothing floating) and stays inside its own box. All sizes are made up.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { makeWallFrame, type WallMade } from "../../src/workshop/wall-frame.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import { MAX_PARTS, MAX_WALL_PARTS, modelProblem } from "../../src/store/model.js";
import type { ModelPart } from "../../src/shared/protocol.js";

const style = {
  name: "Test", studs: [90, 45], spacing: 450, set_out_from: "start", bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 },
  noggings: { heights: [1350], size: [90, 45] }, corners: { through: 2, between: 1, free: 1, junction: 2 }, jamb_studs: 1, jack_studs: 1,
  sill_trimmer: { size: [90, 45], on: "flat" }, lintels: [{ up_to: 1200, size: [140, 45], pieces: 2, on: "edge" }, { up_to: 2400, size: [190, 45], pieces: 2, on: "edge" }],
};
const wall = (extra: Record<string, unknown> = {}) => ({ tag: "W1", length: 3000, height: 2700, style, start: { meets: "free" }, end: { meets: "free" }, ...extra });
const door = { tag: "D01", offset: 1000, width: 820, height: 2100, sill: 0 };
const win = { tag: "WIN01", offset: 1000, width: 820, height: 1200, sill: 900 };
/** Made, and sound: no clash, nothing floating, no error, nothing outside the wall's own box. */
function make(w: Record<string, unknown>): WallMade {
  const r = makeWallFrame(w);
  if ("error" in r) throw new Error(r.error);
  const f = checkModel(r.payload);
  assert.deepEqual([f.clashes, f.floating, f.errors], [[], [], []], `${w.tag}: sound`);
  const b = buildModel(r.payload).bbox, L = w.length as number, H = w.height as number;
  assert.deepEqual([b.min, b.max].map((v) => v.map((x) => Math.round(x * 1000) / 1000)), [[0, 0, 0], [L, 90, H]], "inside its own box");
  assert.equal(modelProblem(r.payload), null);
  return r;
}
const refused = (w: Record<string, unknown>, re: RegExp) => {
  const r = makeWallFrame(w);
  assert.ok("error" in r, `refused: ${re}`);
  assert.match(r.error, re);
  assert.ok(!/\n/.test(r.error) && r.error.split(/\. (?=[A-Z])/).length <= 2, `short: ${r.error}`);
};
const part = (r: WallMade, id: string) => r.payload.parts.find((p) => p.id === id)!;
const at = (p: ModelPart) => p.at!;
const ids = (r: WallMade, name?: string) => r.payload.parts.filter((p) => !name || p.name === name).map((p) => p.id);

// A plain wall: free ends, one stud each; studs on 450 centres from the start; plates; one nogging row.
let r = make(wall());
assert.deepEqual(ids(r, "Stud"), ["s450", "s900", "s1350", "s1800", "s2250", "s2700"]);
assert.deepEqual(Object.values(r.facts.stud_centres_mm), [22.5, 450, 900, 1350, 1800, 2250, 2700, 2977.5]);
assert.deepEqual(r.facts.members, { "Bottom plate": 1, "Top plate": 2, "End stud": 2, Stud: 6, Nogging: 7 });
assert.deepEqual([at(part(r, "bp1"))[2], at(part(r, "tp1"))[2], at(part(r, "tp2"))[2]], [0, 2610, 2655]);
assert.deepEqual(part(r, "s450").stock, { type: "box", size: [45, 90, 2565] }, "a common stud is 2700 less 3 x 45");
assert.equal(part(r, "s450").grain, "z");
assert.match(r.facts.set_out, /^90 x 45 at 450 centres, set out from the start \(style Test\)/);
assert.match(r.facts.width_means, /clear hole between the jack studs under the lintel/);
assert.deepEqual(r.facts.ends, { start: "free end, 1 stud (style Test)", end: "free end, 1 stud (style Test)" });
assert.match(r.facts.noggings, /^1 row centred at 1350, 90 x 45 \(style Test\): 7 noggings$/);
assert.equal(r.payload.made_by!.recipe, "wall_frame");
assert.equal((r.payload.made_by!.params.style as { name: string }).name, "Test", "made_by keeps the style it used");
// set out from the end: the same ids, mirrored
r = make(wall({ set_out_from: "end" }));
assert.deepEqual(ids(r, "Stud").map((id) => [id, at(part(r, id))[0] + 22.5]), [["s2700", 300], ["s2250", 750], ["s1800", 1200], ["s1350", 1650], ["s900", 2100], ["s450", 2550]]);
assert.match(r.facts.set_out, /set out from the end \(given\)/);
// with no set-out end anywhere, the start is assumed, and said
r = make(wall({ style: { ...style, set_out_from: undefined } }));
assert.match(r.facts.set_out, /from the start \(assumed\)/);
assert.deepEqual(r.facts.assumed, ["the studs are set out from the wall's start", "the timber is shown as pine"]);
// noggings: two rows spaced evenly; staggered ones alternate up and down by half their depth
r = make(wall({ noggings: { rows: 2, size: [90, 45] } }));
assert.match(r.facts.noggings, /^2 rows centred at 900 and 1755/);
r = make(wall({ noggings: { heights: [1350], size: [90, 45], staggered: true } }));
assert.deepEqual(r.payload.parts.filter((p) => p.name === "Nogging").map((p) => at(p)[2]), [1305, 1350, 1305, 1350, 1305, 1350, 1305]);
r = make(wall({ noggings: { rows: 0 } }));
assert.equal(r.facts.noggings, "none (given)");
// Two real rows must not occupy the same space; exactly touching rows are valid, including staggered rows.
for (const staggered of [false, true]) {
  const overlap = makeWallFrame(wall({ tag: "Sample", noggings: { heights: [1160, 1180], size: [90, 45], staggered } }));
  assert.ok("error" in overlap);
  assert.equal(overlap.error, "Sample: the nogging rows at 1160 and 1180 overlap; move one row farther apart.");
  make(wall({ noggings: { heights: [1160, 1205], size: [90, 45], staggered } }));
}
refused(wall({ noggings: { heights: [1180, 1160], size: [90, 45] } }), /rows at 1160 and 1180 overlap/);
refused(wall({ noggings: { heights: [1160, 1160], size: [90, 45] } }), /rows at 1160 and 1160 overlap/);
// a style's corner make-up by what the end meets
r = make(wall({ start: { meets: "through" }, end: { meets: "between" } }));
assert.deepEqual(ids(r, "End stud"), ["start1", "start2", "end1"]);
assert.deepEqual(r.facts.ends, { start: "runs through, 2 studs (style Test)", end: "fits between, 1 stud (style Test)" });
// a junction in its side: its studs centred on the meeting wall's width
r = make(wall({ junctions: [{ at: 1330, wall: "W7" }] }));
assert.deepEqual(ids(r, "Junction stud"), ["j1330-1", "j1330-2"]);
assert.deepEqual([at(part(r, "j1330-1"))[0], at(part(r, "j1330-2"))[0]], [1330, 1375]);
assert.ok(!ids(r).includes("s1350") && ids(r).includes("s1800"), "a set-out stud on or right beside the junction is left out");
assert.deepEqual(r.facts.left_out, ["s1350 (centre 1350 from the start): it would sit on or right beside the junction stud"]);

// A door: jamb and jack studs each side, the lintel on the jacks and running to the jambs, short studs above it.
r = make(wall({ openings: [{ ...door, lintel: { size: [140, 45], pieces: 2, on: "edge" } }] }));
assert.deepEqual(r.facts.openings[0].members.sort(), ["D01-above1350", "D01-above1800", "D01-jack-e1", "D01-jack-s1", "D01-jamb-e1", "D01-jamb-s1", "D01-lintel1", "D01-lintel2"]);
assert.deepEqual([at(part(r, "D01-jamb-s1"))[0], at(part(r, "D01-jack-s1"))[0], at(part(r, "D01-jack-e1"))[0], at(part(r, "D01-jamb-e1"))[0]], [910, 955, 1820, 1865]);
assert.deepEqual(part(r, "D01-jack-s1").stock, { type: "box", size: [45, 90, 2055] }, "a jack stud runs from the bottom plate to the lintel");
assert.deepEqual([at(part(r, "D01-lintel1")), part(r, "D01-lintel1").stock], [[955, 0, 2100], { type: "box", size: [910, 45, 140] }], "on edge, from jamb to jamb");
assert.deepEqual(at(part(r, "D01-lintel2")), [955, 45, 2100]);
assert.deepEqual([at(part(r, "D01-above1350"))[2], part(r, "D01-above1350").stock], [2240, { type: "box", size: [45, 90, 370] }]);
assert.deepEqual(r.facts.openings[0].clear_hole_mm, [1000, 1820]);
assert.equal(r.facts.openings[0].lintel, "2/140 x 45 on edge, 910 long, 2100 to 2240 (given)");
assert.equal(r.facts.openings[0].framing, "1 jamb and 1 jack stud each side (style Test); 2 short studs above");
assert.deepEqual(r.facts.left_out, ["s900 (centre 900 from the start): it would sit on D01's jamb or jack studs"]);
assert.equal(r.payload.parts.filter((p) => p.name === "Nogging").length, 5, "none across the door");
// A window: a sill trimmer between the jacks with its top at the sill, short studs above and below.
r = make(wall({ openings: [win] }));
assert.deepEqual([at(part(r, "WIN01-sill1")), part(r, "WIN01-sill1").stock], [[1000, 0, 855], { type: "box", size: [820, 90, 45] }], "on flat, top at the sill");
assert.deepEqual(part(r, "WIN01-below1350").stock, { type: "box", size: [45, 90, 810] });
assert.match(r.facts.openings[0].framing, /sill trimmer 90 x 45 on flat \(style Test\); 2 short studs above, 1 below$/, "1800 sits too close to the jack stud under the sill, not over the lintel");
assert.match(r.facts.openings[0].lintel, /^2\/140 x 45 on edge, 910 long, 2100 to 2240 \(style Test\)$/, "from the style's lintel table by its width");
// width given between the jamb studs: the clear hole is that less the jacks
r = make(wall({ openings: [{ ...win, width: 910, offset: 955, width_is: "between_jambs" }] }));
assert.deepEqual(r.facts.openings[0].clear_hole_mm, [1000, 1820]);
assert.match(r.facts.openings[0].framing, /its width was given between the jamb studs \(910\)/);
// A wide opening: two jack studs each side from the style's table by width, and the bigger lintel.
const wide = { ...style, jack_studs: [{ up_to: 1900, count: 1 }, { up_to: 12000, count: 2 }] };
r = make(wall({ length: 4800, style: wide, openings: [{ tag: "D02", offset: 1200, width: 2000, height: 2100, sill: 0 }] }));
assert.deepEqual(ids(r, "Jack stud").sort(), ["D02-jack-e1", "D02-jack-e2", "D02-jack-s1", "D02-jack-s2"]);
assert.deepEqual([at(part(r, "D02-lintel1"))[0], part(r, "D02-lintel1").stock], [1110, { type: "box", size: [2180, 45, 190] }]);
assert.equal(r.facts.openings[0].framing, "1 jamb and 2 jack studs each side (style Test); 5 short studs above");
// Near an end: its jamb stud may touch the end stud; overlapping it is refused.
r = make(wall({ openings: [{ ...win, offset: 135 }] }));
assert.equal(at(part(r, "WIN01-jamb-s1"))[0], 45);
refused(wall({ openings: [{ ...win, offset: 100 }] }), /^W1: WIN01's jamb studs would overlap the studs at its start by 35; move it or say how that end is framed\.$/);
// Two openings close together: jambs touching is fine; overlapping jambs are refused, and so are overlapping holes.
r = make(wall({ length: 4000, openings: [{ ...win, offset: 500, width: 600 }, { ...door, offset: 1280, width: 600 }] }));
assert.equal(at(part(r, "WIN01-jamb-e1"))[0] + 45, at(part(r, "D01-jamb-s1"))[0]);
refused(wall({ length: 4000, openings: [{ ...win, offset: 500, width: 600 }, { ...door, offset: 1150, width: 600 }] }), /^W1: WIN01 and D01 are too close: their jamb studs would overlap by 130\.$/);
refused(wall({ length: 4000, openings: [{ ...win, offset: 500, width: 600 }, { ...door, offset: 900, width: 600 }] }), /^W1: WIN01 and D01 overlap\.$/);

// Refusals, each one sentence naming the wall or opening.
refused(wall({ openings: [{ ...door, offset: 2500 }] }), /^W1: D01's framing runs 410 past the wall's end \(it reaches 3410; the wall is 3000 long\)\.$/);
refused(wall({ style: { ...style, lintels: undefined }, openings: [door] }), /^W1 needs a lintel size for D01\. Give them on the wall or in its framing style, then try again\.$/);
refused(wall({ openings: [{ ...door, offset: 400, width: 2500 }] }), /^W1: D01 is 2500 wide, but the lintel table in style Test only goes up to 2400; give D01 its own lintel size\.$/);
refused(wall({ style: { ...wide, jack_studs: [{ up_to: 1900, count: 1 }] }, openings: [{ ...door, offset: 200, width: 2000 }] }), /^W1: D01 is 2000 wide, but the jack stud table in style Test only goes up to 1900; say how many jack studs go each side of D01\.$/);
// everything missing is listed at once
const bare = makeWallFrame({ tag: "W9", length: 3000, height: 2700, openings: [win] });
assert.equal((bare as { error: string }).error, "W9 needs the stud size, the stud spacing, the bottom plates (how many and how thick), the top plates (how many and how thick), the nogging rows (rows 0 if there are none), how the start is made up (it runs through, fits between or is free, and how many studs), how the end is made up (it runs through, fits between or is free, and how many studs), how many jamb studs go each side of WIN01, how many jack studs go each side of WIN01, a lintel size for WIN01 and a sill trimmer size for WIN01. Give them on the wall or in its framing style, then try again.");
assert.equal((bare as { missing: string[] }).missing.length, 11);
refused(wall({ start: { meets: "through" }, style: { ...style, corners: { free: 1 } } }), /^W1 needs how many studs make up the start \(it runs through\)\./);
refused(wall({ colour: "red" }), /^W1: "colour" isn't something a wall takes\. It takes tag, title, length/);
refused(wall({ openings: [{ ...door, hinge: "left" }] }), /^W1, opening D01: "hinge" isn't something an opening takes\./);
refused(wall({ spacing: 5 }), /^W1 \(spacing\): must be from 100 to 1,200 mm\.$/);
refused(wall({ openings: [{ ...door, width: "wide" }] }), /^W1, opening D01 \(width\): must be a number\.$/);
refused(wall({ openings: [door, { ...win, tag: "d01", offset: 2000 }] }), /^W1: two openings are called d01; give each its own tag\.$/);
refused(wall({ openings: [{ ...door, height: 2500 }] }), /^W1: D01's head at 2500 and its 140 lintel reach 2640, above the underside of the top plate at 2610\.$/);
refused(wall({ openings: [{ ...win, sill: 60 }] }), /^W1: WIN01's sill at 60 leaves no room for its 45 sill trimmer above the bottom plate \(the sill needs to be 90 at least\)\.$/);
refused(wall({ openings: [{ ...door, lintel: { size: [140, 45], pieces: 3, on: "edge" } }] }), /^W1: D01's lintel is 135 across the wall, wider than the 90 studs\.$/);
refused(wall({ noggings: { heights: [50], size: [90, 45] } }), /^W1: the nogging row at 50 would run into the bottom plate; it needs to be between 67\.5 and 2587\.5\.$/);
refused(wall({ studs: [90, 90], spacing: 100 }), /^W1: studs 90 thick at 100 centres would nearly touch; the spacing needs to be 110 at least\.$/);

// The same wall made again gives the same ids; a change in one place leaves the rest alone.
const six = (extra: Record<string, unknown> = {}) => wall({ length: 6000, openings: [{ ...door, offset: 3800, width: 920 }], ...extra });
const a1 = make(six()), a2 = make(six());
assert.deepEqual(a1.payload.parts, a2.payload.parts, "made again, exactly the same");
const a3 = make(six({ openings: [{ ...door, offset: 3800, width: 920 }, { ...win, offset: 800, width: 1810 }] }));
const away = (m: WallMade) => m.payload.parts.filter((p) => at(p)[0] >= 3000 && p.name !== "Nogging").map((p) => [p.id, at(p)[0]]);
assert.deepEqual(away(a3), away(a1), "members past the new window keep their ids and places");
const a4 = make(six({ length: 6600 }));
assert.deepEqual(ids(a4, "Stud").slice(0, 10), ids(a1, "Stud").slice(0, 10), "a longer wall, set out from the start, keeps its studs' ids");

// His own changes, done again every time the wall is made; one that no longer fits is said and the rest still go on.
const nog = ids(a1, "Nogging")[1];
const own = [
  { do: "move", member: "s450", by: 100 },
  { do: "double", member: "s2700", side: "start" },
  { do: "remove", member: "s5400" },
  { do: "remove", member: nog },
  { do: "add", at: 2475 },
  { do: "move", member: "s2250", by: 1700 },
  { do: "remove", member: "D01-jamb-s1" },
  { do: "move", member: "start1", by: 10 },
  { do: "move", member: "D01-above4050", by: 50 },
];
let o = make(six({ overrides: own }));
assert.deepEqual(o.facts.overrides!.map((x) => `${x.n} ${x.what}: ${x.result}`), [
  "1 move s450 100 toward the end: done",
  "2 double s2700 on its start side: done",
  "3 take out s5400: done",
  `4 take out ${nog}: done`,
  "5 add a stud at 2475: done",
  "6 move s2250 1700 toward the end: no longer fits: it would land in D01",
  "7 take out D01-jamb-s1: not done: D01-jamb-s1 frames D01; change the opening instead",
  "8 move start1 10 toward the end: not done: start1 is an end stud, which stays where the wall's make-up puts it",
  "9 move D01-above4050 50 toward the end: done",
]);
assert.equal(at(part(o, "s450"))[0], 527.5);
assert.equal(at(part(o, "s2700-dbl"))[0], 2632.5);
assert.ok(!ids(o).includes("s5400") && !ids(o).includes(nog) && ids(o).includes("a2475"));
assert.equal(at(part(o, "a2475"))[0], 2452.5);
// made again with the door moved: the changes on members the door has taken over no longer fit, and are said; the
// others still hold (the nogging after s450 keeps its id though s450 moved)
o = make(six({ overrides: own, openings: [{ ...door, offset: 4600, width: 920 }] }));
assert.deepEqual(o.facts.overrides!.map((x) => x.result).filter((x) => x !== "done" && !x.startsWith("not done")), ["no longer fits: there's no s5400 now", "no longer fits: there's no D01-above4050 now"]);
assert.deepEqual(o.facts.overrides!.slice(0, 2).map((x) => x.result), ["done", "done"]);
assert.ok(!ids(o).includes(nog), "the nogging taken out stays out");
assert.equal(at(part(o, "s450"))[0], 527.5);
// doubled on both sides: each new stud has its own id
o = make(six({ overrides: [{ do: "double", member: "s2700", side: "start" }, { do: "double", member: "s2700", side: "end" }] }));
assert.deepEqual([at(part(o, "s2700-dbl"))[0], at(part(o, "s2700-dbl2"))[0]], [2632.5, 2722.5]);
// a moved or added stud may not go into an opening or onto another stud
o = make(six({ overrides: [{ do: "add", at: 4000 }, { do: "add", at: 470 }, { do: "move", member: "s900", by: 5200 }] }));
assert.deepEqual(o.facts.overrides!.map((x) => x.result), ["no longer fits: it would land in D01", "no longer fits: it would overlap s450 (stud)", "no longer fits: it would go past the end of the wall"]);

// Outside on the left: a lintel narrower than the wall sits against that face.
r = make(wall({ outside: "left", openings: [{ ...door, lintel: { size: [140, 45], pieces: 1, on: "edge" } }] }));
assert.equal(at(part(r, "D01-lintel1"))[1], 45);
r = make(wall({ outside: "right", openings: [{ ...door, lintel: { size: [140, 45], pieces: 1, on: "edge" } }] }));
assert.equal(at(part(r, "D01-lintel1"))[1], 0);
// a head trimmer laid flat
r = make(wall({ openings: [{ ...door, lintel: { size: [90, 45], pieces: 1, on: "flat" } }] }));
assert.deepEqual([at(part(r, "D01-lintel1")), part(r, "D01-lintel1").stock], [[955, 0, 2100], { type: "box", size: [910, 90, 45] }]);

// Limits: a wall frame may have up to 200 members; a hand-described model still keeps to 60.
const long = makeWallFrame(wall({ length: 30000, spacing: 300, noggings: { rows: 2, size: [90, 45] } }));
assert.match((long as { error: string }).error, /^W1 would have \d+ members; a wall frame takes 200 at most\. Make it as two walls\.$/);
r = make(wall({ length: 9000, spacing: 300, noggings: { rows: 2, size: [90, 45] } }));
assert.ok(r.payload.parts.length > MAX_PARTS && r.payload.parts.length <= MAX_WALL_PARTS, `${r.payload.parts.length} members`);
const { made_by: _m, ...byHand } = r.payload;
assert.match(modelProblem(byHand)!, new RegExp(`^That's ${r.payload.parts.length} parts; a model takes 60 at most\\.`));
assert.match(modelProblem({ ...r.payload, parts: [...r.payload.parts, ...Array.from({ length: MAX_WALL_PARTS }, (_, i) => ({ ...r.payload.parts[0], id: `x${i}` }))] })!, /a wall frame takes 200 at most/);
const t0 = performance.now();
make(wall({ length: 12000, spacing: 300, noggings: { rows: 2, size: [90, 45] }, openings: [{ ...win, offset: 1000, width: 1800 }, { ...door, offset: 5000 }, { ...win, tag: "WIN02", offset: 8000, width: 2400 }] }));
console.log(`wall maker: set-out, plates, noggings, five kinds of opening, the refusals, stable ids, nine of his own changes, limits; a 12 m wall made and checked in ${Math.round(performance.now() - t0)} ms.`);

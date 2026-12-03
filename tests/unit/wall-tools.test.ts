// The wall tools a bot has (model group): framing styles saved and read (none ships with sizes), the table he confirms
// before anything is built, making a wall with its style (the wall's own values win), changing it by every action with
// what moved said back, his own changes kept across changes, and the word that a changed wall is in an arrangement.
// Made-up sizes and names throughout.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { modelTools } from "../../src/brain/modelTools.js";
import { getItem } from "../../src/store/items.js";
import { describeItem } from "../../src/gateway/surface.js";
import { styleNames } from "../../src/workshop/wall-tools.js";
import type { Item } from "../../src/shared/protocol.js";

type Model = Extract<Item, { kind: "model" }>;
const turn = newTurn();
const tools = modelTools({ ...newTurnCtx(), turn });
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find((t) => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
for (const name of ["check_walls", "make_wall_frame", "change_wall_frame", "save_wall_style", "wall_styles", "arrange_models"]) assert.ok(tools.some((t) => t.name === name), `${name} is in the 3D models group`);

// No style ships: a new one holds only what it is given.
assert.deepEqual(styleNames(), []);
assert.deepEqual(await call("wall_styles", {}), { styles: [] });
let s = await call("save_wall_style", { name: "Garden studio", from: "drawing A-04", studs: [90, 45], spacing: 450, set_out_from: "start", bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { heights: [1350], size: [90, 45] }, corners: { through: 2, between: 1, junction: 2 }, jamb_studs: 1, jack_studs: 1, sill_trimmer: { size: [90, 45], on: "flat" }, lintels: [{ up_to: 1200, size: [140, 45], pieces: 2, on: "edge" }, { up_to: 2400, size: [190, 45], pieces: 2, on: "edge" }] });
assert.equal(s.saved, "Garden studio");
assert.equal(s.replaced, false);
assert.equal(s.style.lintels, "up to 1200: 2/140 x 45 on edge; up to 2400: 2/190 x 45 on edge");
assert.equal(s.style.corners, "runs through: 2 studs; fits between: 1 studs; a junction in its side: 2 studs");
// saving again changes only what's given; remove takes a value out
s = await call("save_wall_style", { name: "garden studio", spacing: 600, remove: ["lintels"] });
assert.equal(s.replaced, true);
assert.equal(s.saved, "Garden studio", "its name keeps its first spelling");
const read = await call("wall_styles", { name: "GARDEN STUDIO" });
assert.equal(read.studs, "90 x 45 at 600 centres");
assert.equal(read.lintels, undefined);
assert.equal(read.from, "drawing A-04");
await call("save_wall_style", { name: "Garden studio", spacing: 450, lintels: [{ up_to: 1200, size: [140, 45], pieces: 2, on: "edge" }, { up_to: 2400, size: [190, 45], pieces: 2, on: "edge" }] });
await call("save_wall_style", { name: "Wide centres", studs: [90, 45], spacing: 600, set_out_from: "end", bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 1, thickness: 45 }, noggings: { rows: 0 }, corners: { free: 1 }, jamb_studs: 2, jack_studs: 1, lintels: [{ up_to: 3000, size: [240, 45], pieces: 2, on: "edge" }] });
assert.deepEqual((await call("wall_styles", {})).styles, ["Garden studio", "Wide centres"]);
assert.match((await call("wall_styles", { name: "Nope" })).error, /^There's no framing style "Nope"\. The styles are Garden studio and Wide centres\.$/);
assert.match((await call("save_wall_style", { studs: [90, 45] })).error, /^Give the style a name/);
assert.match((await call("save_wall_style", { name: "Odd", colour: "red" })).error, /^Odd: "colour" isn't something a framing style takes\./);

// The table first: every wall, its openings, the sizes and where each came from; anything missing listed once.
const w1 = { tag: "W1", title: "Studio W1", length: 6000, height: 2700, style: "Garden studio", from: "drawing A-02", start: { meets: "through" }, end: { meets: "through" }, openings: [{ tag: "WIN01", offset: 800, width: 1810, height: 1200, sill: 900, from: "drawing A-04" }, { tag: "D01", offset: 3800, width: 920, height: 2100, sill: 0 }] };
const w2 = { tag: "W2", title: "Studio W2", length: 3820, height: 2700, from: "you said", start: { meets: "between" }, end: { meets: "between" }, openings: [{ tag: "WIN02", offset: 1305, width: 2600, height: 1200, sill: 900 }] };
let t = await call("check_walls", { title: "Studio walls", style: "Garden studio", walls: [w1, w2] });
assert.equal(t.missing, undefined);
assert.deepEqual(t.refused, ["W2: WIN02 is 2600 wide, but the lintel table in style Garden studio only goes up to 2400; give WIN02 its own lintel size."]);
assert.match(t.next, /^Sort these out/);
const table = getItem(t.item) as Extract<Item, { kind: "table" }>;
assert.deepEqual(table.payload.columns, ["Wall", "What", "Offset", "Width", "Height", "Sill", "Head", "Members", "From"]);
assert.deepEqual(table.payload.rows.map((r) => r.slice(0, 7)), [
  ["W1", "Wall", "", "6000", "2700", "", ""],
  ["W1", "WIN01 window", "800", "1810 clear", "1200", "900", "2100"],
  ["W1", "D01 door", "3800", "920 clear", "2100", "0", "2100"],
  ["W2", "Wall", "", "3820", "2700", "", ""],
  ["W2", "WIN02 window", "1305", "2600 clear", "1200", "900", "2100"],
]);
assert.match(table.payload.rows[4][7], /^lintel \?; /, "the lintel the table can't give is a question mark");
assert.equal(table.payload.rows[0][7], "studs 90 x 45 at 450 from the start; plates 1 x 45 bottom, 2 x 45 top; noggings at 1350 (90 x 45); start: runs through, 2 studs; end: runs through, 2 studs");
assert.equal(table.payload.rows[0][8], "given (drawing A-02): length, height; style Garden studio (drawing A-04): stud size, spacing, set-out end, bottom plates, top plates, noggings, start make-up, end make-up; assumed: timber");
assert.equal(table.payload.rows[1][7], "lintel 2/190 x 45 on edge; 1 jamb + 1 jack each side; sill trimmer 90 x 45 on flat");
assert.equal(table.payload.rows[1][8], "given (drawing A-04): offset, size; style Garden studio (drawing A-04): lintel, jambs, jacks, sill trimmer; the usual meaning: what width means");
assert.equal(table.payload.rows[2][8], "given (drawing A-02): offset, size; style Garden studio (drawing A-04): lintel, jambs, jacks; the usual meaning: what width means");
assert.match(table.payload.note!, /^Not ready: W2: WIN02 is 2600 wide/);
// missing sizes are listed for one question; the cell shows a question mark
t = await call("check_walls", { walls: [{ ...w2, style: undefined, studs: [90, 45], openings: [{ tag: "WIN02", offset: 1305, width: 1210, height: 1200, sill: 900 }] }] });
assert.deepEqual(t.missing, ["W2 needs the stud spacing, the bottom plates (how many and how thick), the top plates (how many and how thick), the nogging rows (rows 0 if there are none), how many studs make up the start (it fits between), how many studs make up the end (it fits between), how many jamb studs go each side of WIN02, how many jack studs go each side of WIN02, a lintel size for WIN02 and a sill trimmer size for WIN02"]);
assert.match(t.ask, /^Ask him for all of these at once, in one question\. Never fill one in yourself\.$/);
assert.match((getItem(t.item) as Extract<Item, { kind: "table" }>).payload.rows[0][7], /^studs 90 x 45 at \? from the start; plates \? bottom, \? top; noggings \?; start: \?; end: \?$/);
assert.match((await call("check_walls", { walls: [{ ...w1, style: "Nope" }] })).refused[0], /^W1: There's no framing style "Nope"\./);
t = await call("check_walls", { style: "Garden studio", walls: [w1, { ...w2, openings: [{ tag: "WIN02", offset: 1305, width: 1210, height: 1200, sill: 900 }] }] });
assert.equal(t.next, "Wait for his yes before make_wall_frame. If he changes something, check again.");
assert.equal((getItem(t.item) as Extract<Item, { kind: "table" }>).payload.note, "Nothing is built until you say yes.");

// Making a wall: its style by name; the wall's own values win over the style's.
let m = await call("make_wall_frame", { ...w1, spacing: 600 });
assert.equal(m.error, undefined, m.error);
assert.equal(m.shown, "Studio W1");
assert.match(m.set_out, /^90 x 45 at 600 centres, set out from the start \(style Garden studio\)/);
assert.deepEqual(m.size_mm, { length: 6000, height: 2700, thickness: 90 });
assert.equal(m.check, "Every member touches the frame and nothing overlaps.");
assert.equal(typeof m.parts, "number", "a count, not a list of every part");
const first = getItem(m.item) as Model;
assert.equal(first.source, "3D model · wall frame");
assert.match(describeItem(first), /^a wall frame: Studio W1, \d+ members, W1: 6000 long, 2700 high, studs 90 x 45 at 600, 2 openings \(made by make_wall_frame; change it with change_wall_frame\) \[item itm_\w+\]$/);
assert.match((await call("make_wall_frame", { ...w1, style: "Nope" })).error, /^W1: There's no framing style "Nope"\. The styles are Garden studio and Wide centres\.$/);
assert.equal((await call("make_wall_frame", { ...w1, openings: [{ tag: "D9", offset: 300, width: 2900, height: 2100, sill: 0 }] })).error, "W1: D9 is 2900 wide, but the lintel table in style Garden studio only goes up to 2400; give D9 its own lintel size.");

// Changing it: every action, in order, made again in the old one's place, with what moved said back.
const change = (changes: Record<string, unknown>[], item = m.item) => call("change_wall_frame", { item, changes });
let c = await change([{ action: "set", wall: { spacing: 450 } }]);
assert.equal(c.error, undefined, c.error);
assert.notEqual(c.item, m.item);
assert.equal(c.shown, "Studio W1", "the same name, so an arrangement's refresh finds it");
assert.ok(c.changed.added.includes("s450 (Stud)") && c.changed.removed.includes("s600 (Stud)"), JSON.stringify(c.changed));
c = await change([{ action: "change_opening", tag: "d01", opening: { offset: 3900 } }], c.item);
assert.deepEqual(c.changed.moved.slice(0, 2), ["D01-jamb-s1 100 toward the end", "D01-jack-s1 100 toward the end"]);
c = await change([{ action: "change_opening", tag: "WIN01", opening: { width: 1200 } }], c.item);
assert.ok(c.changed.resized.includes("WIN01-lintel1 1900 x 45 x 190 to 1290 x 45 x 140"), "narrower, so the style's smaller lintel");
c = await change([{ action: "add_opening", opening: { tag: "WIN03", offset: 5000, width: 600, height: 600, sill: 1500 } }], c.item);
assert.deepEqual(c.openings.map((o: { tag: string }) => o.tag), ["WIN01", "D01", "WIN03"]);
c = await change([{ action: "remove_opening", tag: "WIN03" }, { action: "set", wall: { length: 6300 } }], c.item);
assert.deepEqual(c.size_mm.length, 6300);
assert.ok(c.changed.removed.some((x: string) => x.startsWith("WIN03-")));
// his own changes, kept across later changes
c = await change([{ action: "override", override: { do: "move", member: "s450", by: -100 } }, { action: "override", override: { do: "remove", member: "s5400" } }], c.item);
assert.deepEqual(c.overrides, [{ n: 1, what: "move s450 100 toward the start", result: "done" }, { n: 2, what: "take out s5400", result: "done" }]);
assert.ok(c.changed.moved.includes("s450 100 toward the start"), JSON.stringify(c.changed));
assert.ok(c.changed.removed.includes("s5400 (Stud)"));
c = await change([{ action: "set", wall: { length: 6000 } }], c.item);
assert.equal(c.overrides.length, 2, "still there after the wall changed");
assert.equal(c.stud_centres_mm.s450, 350);
c = await change([{ action: "drop_override", number: 1 }], c.item);
assert.deepEqual(c.overrides, [{ n: 1, what: "take out s5400", result: "done" }]);
assert.equal(c.stud_centres_mm.s450, 450);
// a style switch takes the other style as it is saved now
const switched = [{ action: "style", style: "Wide centres" }, { action: "set", wall: { start: { meets: "free" }, end: { meets: "free" } } }];
assert.equal((await change(switched, c.item)).error, "W1 needs a sill trimmer size for WIN01. Give them on the wall or in its framing style, then try again.", "the new style has no sill trimmer, and nothing is made up");
await call("save_wall_style", { name: "Wide centres", sill_trimmer: { size: [90, 45], on: "flat" } });
c = await change(switched, c.item);
assert.match(c.set_out, /^90 x 45 at 450 centres, set out from the end \(style Wide centres\)/, "its own 450 (set earlier) still wins over the style's 600");
assert.match(c.openings[0].framing, /^2 jamb and 1 jack studs each side/);
// refusals in one sentence
assert.match((await change([{ action: "spin" }], c.item)).error, /^"spin" isn't a change\. Use set, add_opening, change_opening, remove_opening, style, override and drop_override\.$/);
assert.match((await change([{ action: "remove_opening", tag: "D7" }], c.item)).error, /^W1: there's no opening "D7"\. Its openings are WIN01 and D01\.$/);
assert.match((await change([{ action: "drop_override", number: 4 }], c.item)).error, /^W1: there are 1 of your own changes; say which by its number, 1 to 1\.$/);
assert.match((await change([{ action: "style", style: "Nope" }], c.item)).error, /^W1: There's no framing style "Nope"/);
assert.match((await change([{ action: "set", wall: { length: 20 } }], c.item)).error, /^W1 \(length\): must be from 100 to 30,000 mm\.$/);
assert.match((await change([], c.item)).error, /^Say what to change/);
const plain = (await call("show_model", { title: "A box", parts: [{ id: "b", name: "Box", material: "pine", stock: { type: "box", size: [100, 100, 100] } }] })).item;
assert.match((await change([{ action: "set", wall: { length: 5000 } }], plain)).error, /^"A box" wasn't made by make_wall_frame/);

// A changed wall that is a piece in an arrangement: said, and the arrangement is left alone until refreshed.
const w2made = await call("make_wall_frame", { ...w2, style: "Garden studio", openings: [] });
const arr = await call("arrange_models", { title: "Studio", pieces: [{ item: c.item, name: "W1", line: { from: [0, 0], to: [6000, 0], side: "left" } }, { item: w2made.item, name: "W2", line: { from: [6000, 90], to: [6000, 3910], side: "left" } }] });
assert.equal(arr.error, undefined, arr.error);
assert.deepEqual(arr.meetings.map((x: { how: string; where: string }) => `${x.how}: ${x.where}`), ["corner: W1's end meets W2's start"]);
const before = (getItem(arr.item) as Model).payload.parts.length;
c = await change([{ action: "remove_opening", tag: "WIN01" }], c.item);
assert.deepEqual(c.in_arrangements, [{ arrangement: "Studio", item: arr.item, piece: "W1" }]);
assert.match(c.arrangement_note, /nothing in them was changed\. To bring this one in, use change_arrangement with refresh on that piece\.$/);
assert.equal((getItem(arr.item) as Model).payload.parts.length, before, "the arrangement itself is untouched");
const refreshed = await call("change_arrangement", { item: arr.item, changes: [{ action: "refresh", piece: "W1" }] });
assert.equal(refreshed.pieces[0].item, c.item);
assert.deepEqual(refreshed.pieces[0].covers_mm.x, [0, 6000], "still on its line");
console.log("wall tools: styles saved, merged, read and listed (none built in), the table with sources and missing sizes, make with a style, every change, his own changes kept, the arrangement note.");

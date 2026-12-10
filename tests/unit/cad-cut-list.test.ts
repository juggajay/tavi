// The cut list, the labels, the cutting layouts and show_part for a model that uses the CAD fields: each part at its
// finished size from the CAD engine (a rail 380 with two 40 tenons is cut 460), the dowels its joints added as a row of
// their own, counted, and no label or layout for them; all through the real worker. A model without the fields gives
// the list it always gave and never starts the engine; with the engine not to be had, the plain boards and a sentence
// that says so. Made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { modelTools } from "../../src/brain/modelTools.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { CAD_NOT_INSTALLED, cadEngineState, cadForTests, cadModel, stopCadEngine } from "../../src/cad/service.js";
import { getItem } from "../../src/store/items.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import { labelPages } from "../../src/workshop/labels.js";
import { cadSizes, layoutInputs, workshopTools } from "../../src/workshop/tools.js";
import { BOOKCASE, CASES, DOOR, TABLE } from "./cad-fixtures.js";

const ctx = { ...newTurnCtx(), turn: newTurn() };
ctx.turn.persist = false;
const tools = [...modelTools(ctx), ...workshopTools(ctx)];
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find((t) => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
const shown = async (title: string, m: ModelPayload) => {
  const r = await call("show_model", { title, parts: m.parts });
  assert.ok(r.item, JSON.stringify(r).slice(0, 300));
  return r.item as string;
};
type Row = { mark: string; quantity: number; name: string; thickness: number; width: number; length: number; material: string; note: string; made?: string };
const sizes = (rows: Row[]) => rows.map((r) => `${r.quantity} ${r.name} ${r.thickness} x ${r.width} x ${r.length}`);

// A model without the CAD fields: the list it always gave (worked out by hand), and the engine never starts.
const plain: ModelPayload = { parts: [{ id: "a", name: "Leg", material: "pine", stock: { type: "box", size: [90, 90, 600] } }, { id: "b", name: "Rail", material: "pine", stock: { type: "box", size: [400, 45, 90] }, at: [90, 20, 300] }] };
const plainItem = await shown("Two boards", plain);
const plainList = await call("cut_list", { item: plainItem });
assert.deepEqual(
  plainList.rows.map((r: Row) => [r.mark, r.quantity, r.name, r.thickness, r.width, r.length, r.material, r.note]),
  [["1", 1, "LEG", 90, 90, 600, "pine", ""], ["2", 1, "RAIL", 45, 90, 400, "pine", ""]],
);
assert.equal(plainList.pieces, 2);
assert.equal(plainList.sizes, undefined, "nothing said about the engine");
assert.equal(await cadSizes(getItem(plainItem) as never), null);
assert.deepEqual(makeCutList(plain, "Two boards"), makeCutList(plain, "Two boards", undefined, undefined));
assert.equal((await call("part_labels", { item: plainItem, size: "medium" })).error, undefined);
await call("show_part", { item: plainItem, part: "1" });
assert.equal(cadEngineState().started, false, "a plain model's cut list, labels and part view never start the engine");

// The door: each rail at its finished length with its tenons, through the tool.
const doorItem = await shown("Door frame", DOOR);
const door = await call("cut_list", { item: doorItem });
assert.deepEqual(sizes(door.rows), ["2 STILE 22 x 60 x 700", "1 BOTTOM RAIL 22 x 90 x 460", "1 TOP RAIL 22 x 70 x 460"]);
assert.equal(door.rows[2].note, "incl. 2 x blind tenon 7 x 44 x 40");
assert.equal(door.rows[0].note, "rounded front left edges 2");
assert.match(door.sizes, /^Sizes are finished sizes, with what the joints add/);
assert.equal(door.pieces, 4);
const doorInfo = await cadModel(DOOR);
assert.ok(doorInfo.ok);
// the list's volume is the engine's, part by part
const engineVolume = doorInfo.info.parts.reduce((v, p) => v + p.volume, 0);
assert.ok(Math.abs(door.volume - engineVolume) < 1e-6, `${door.volume} against ${engineVolume}`);
// the totals are cut lengths: two stiles at 700 and two rails at 460
assert.deepEqual(door.totals.map((t: { section: string; total: number }) => [t.section, Math.round(t.total * 1000) / 1000]), [["22 × 60 mm", 1.4], ["22 × 90 mm", 0.46], ["22 × 70 mm", 0.46]]);

// The bookcase: the housed top, bottom and fixed shelf at 776 (764 and two 6 deep housings); loose shelves as drawn.
const bookcase = await cadModel(BOOKCASE);
assert.ok(bookcase.ok);
const shelves = makeCutList(BOOKCASE, "Bookcase", undefined, bookcase.info);
assert.deepEqual(sizes(shelves.rows), ["1 BACK 9 x 782 x 1200", "2 SIDE 18 x 250 x 1200", "1 TOP 18 x 241 x 776", "1 BOTTOM 18 x 241 x 776", "1 FIXED SHELF 18 x 241 x 776", "2 LOOSE SHELF 18 x 230 x 762", "1 PLINTH 18 x 80 x 764"]);
assert.match(shelves.rows[1].note, /rebate 9 x 9/);
assert.match(shelves.rows[4].note, /^incl\. 2 x housed 6 deep, stopped 10 from the front$/);

// The table: arched aprons 930 + two tenons, side aprons 480 + two tenons shortened to clear each other.
const table = await cadModel(TABLE);
assert.ok(table.ok);
const tableList = makeCutList(TABLE, "Table", undefined, table.info);
assert.deepEqual(sizes(tableList.rows), ["1 TOP 28 x 650 x 1100", "4 LEG 55 x 55 x 692", "2 ARCHED APRON 22 x 100 x 1004", "2 SIDE APRON 22 x 100 x 544"]);
assert.match(tableList.rows[2].note, /arched bottom edge: span 930, rise 30/);
assert.match(tableList.rows[3].note, /2 x tenon into Leg shortened to 32 to clear the other tenon/);

// Dowels: their own row, counted, after the parts; no label and no layout piece for them; show_part lights the parts
// whose joints they are in.
const dowelItem = await shown("Dowelled rail", CASES.dowels);
const dowelled = await call("cut_list", { item: dowelItem });
const dowels = await cadModel(CASES.dowels);
assert.ok(dowels.ok);
const made = dowels.info.parts.filter((p) => p.made === "dowel").length;
assert.ok(made >= 2);
const dowelRow = dowelled.rows.at(-1) as Row & { joins: number[] };
assert.deepEqual([dowelRow.mark, dowelRow.quantity, dowelRow.name, dowelRow.thickness, dowelRow.width, dowelRow.length, dowelRow.material, dowelRow.made], ["3", made, "DOWEL 8 X 40", 8, 8, 40, "hardwood", "dowel"]);
assert.match(dowelRow.note, /^fluted, bought ready made; in the joints of /);
assert.equal(dowelled.pieces, 2 + made);
assert.equal(dowelled.rows.filter((r: Row) => r.made).length, 1, "alike dowels are one row");
const dowelList = makeCutList(CASES.dowels, "Dowelled rail", undefined, dowels.info);
assert.equal(labelPages(dowelList, "medium", "10/12/2026").flatMap((p) => p.labels).length, 2, "a label for each part, none for the dowels");
const layout = layoutInputs(ctx.turn, { item: dowelItem }, await cadSizes(getItem(dowelItem) as never));
assert.deepEqual(layout.requests.flatMap((r) => r.pieces.map((p) => `${p.mark} ${p.thickness} x ${p.width} x ${p.length}`)).sort(), ["1 35 x 45 x 700", "2 35 x 70 x 350"]);
const part = await call("show_part", { item: dowelItem, part: dowelRow.mark });
assert.equal(part.size, "8 × 8 × 40 mm");
assert.deepEqual(part.parts.sort(), CASES.dowels.parts.map((p) => p.id).sort());
assert.match(getItem(part.item)?.source ?? "", /^Part view: 3; parts \d+,\d+$/);
// a rail's part view: its finished size
const rail = await call("show_part", { item: doorItem, part: "3" });
assert.equal(rail.size, "22 × 70 × 460 mm");
assert.equal(getItem(rail.item)?.source, "Part view: 3", "numbered the same as the viewer numbers it");
// the labels say the finished length
const labels = await call("part_labels", { item: doorItem, size: "medium" });
assert.equal(labels.error, undefined, JSON.stringify(labels).slice(0, 200));
assert.match(labels.sizes, /^Sizes are finished sizes/);

// A part whose twin has no joinery is a number of its own (the viewer is told its parts outright).
const twin = structuredClone(DOOR);
twin.parts.push({ id: "spare", name: "Top rail", material: "oak", stock: { type: "box", size: [380, 22, 70] }, at: [1000, 0, 0] });
const twinItem = await shown("Door and a spare rail", twin);
const twinList = await call("cut_list", { item: twinItem });
assert.deepEqual(sizes(twinList.rows), ["2 STILE 22 x 60 x 700", "1 BOTTOM RAIL 22 x 90 x 460", "1 TOP RAIL A 22 x 70 x 460", "1 TOP RAIL B 22 x 70 x 380"]);
const spare = await call("show_part", { item: twinItem, part: "4" });
assert.deepEqual(spare.parts, ["spare"]);
assert.equal(getItem(spare.item)?.source, "Part view: 4; parts 5");

// The engine not to be had: the plain boards, and a sentence that says why.
cadForTests.setPackages({ oc: "replicad-opencascadejs-not-installed" });
cadForTests.clearCache();
const without = await call("cut_list", { item: doorItem });
assert.deepEqual(sizes(without.rows), ["2 STILE 22 x 60 x 700", "1 BOTTOM RAIL 22 x 90 x 380", "1 TOP RAIL 22 x 70 x 380"]);
assert.equal(without.sizes, `${CAD_NOT_INSTALLED} So these sizes are each part's plain board, without what its joints add, and no dowels are listed.`);
const plainDowels = await call("cut_list", { item: dowelItem });
assert.equal(plainDowels.rows.some((r: Row) => r.made), false);
cadForTests.setPackages();
cadForTests.clearCache();

await stopCadEngine();
console.log("cad-cut-list: ok");

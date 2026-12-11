// The cabinet maker's four reference cabinets through the CAD engine's real worker and everything made from it: a base
// with two doors and one adjustable shelf, a base with three drawers, a wall cabinet, and a tall cabinet with doors and
// a fixed shelf. Each part's lost (or added) volume worked out by hand to within 0.001 mm³, no clash and a real overlap
// caught, the cut list's rows, the labels, the layout on 2400 x 1200 sheets, the 3D file's sizes, the STEP file read
// back, each part's DXF with its holes as true circles, and a full set of shop drawings passing every drawing check.
// Made-up cabinets.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cadDrawnBuild, cadModel, cadStep, stopCadEngine } from "../../src/cad/service.js";
import { loadReplicad } from "../../src/cad/oc.js";
import { cadChecked, showModel } from "../../src/brain/modelTools.js";
import { newTurnCtx } from "../../src/brain/turn.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { modelFiles } from "../../src/shared/model3d/glb.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import type { CadFeat, CadModelInfo, CadPartInfo } from "../../src/shared/model3d/cadWire.js";
import { jointLine } from "../../src/cad/facts.js";
import { exactOutlines, shopSet } from "../../src/drawings/exact.js";
import { makeRevision } from "../../src/drawings/shop.js";
import type { SetInput } from "../../src/shared/drawing/sheets.js";
import { checkSet } from "../../src/shared/drawing/checks.js";
import { partDxf, readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import { labelPages } from "../../src/workshop/labels.js";
import { cadSizes, planCutting } from "../../src/workshop/tools.js";
import { optimise } from "../../src/shared/cutting/optimiser.js";
import { getItem } from "../../src/store/items.js";
import { makeCabinet } from "../../src/workshop/cabinet.js";
import type { Item, ModelPayload } from "../../src/shared/protocol.js";

const EXACT = 0.001; // mm³
const near = (got: number, want: number, what: string) => assert.ok(Math.abs(got - want) < EXACT, `${what}: got ${got}, want ${want}`);
const payload = (input: unknown): ModelPayload => {
  const r = makeCabinet(input);
  if ("error" in r) assert.fail(r.error);
  return r.payload;
};
const build = async (m: ModelPayload) => {
  const r = await cadModel(m);
  if (!r.ok) assert.fail(r.error);
  return r.info;
};
const part = (info: CadModelInfo, id: string) => {
  const p = info.parts.find((x) => x.id === id);
  assert.ok(p, id);
  return p;
};
const lost = (p: CadPartInfo) => p.stock_volume - p.volume;
const ctx = newTurnCtx();

// The holes, each a flat-bottomed cylinder: a 5 shelf pin 10 deep, an 8 carcass dowel 12 into each part (24 long), an
// 8 drawer dowel 10 into each (20 long), a 35 hinge cup 13 deep.
const PIN = Math.PI * 2.5 ** 2 * 10,
  DOWEL = Math.PI * 4 ** 2 * 12,
  BOX_DOWEL = Math.PI * 4 ** 2 * 10,
  CUP = Math.PI * 17.5 ** 2 * 13;
const NOTCH = 18 * 50 * 150; // the toe notch out of each side, 50 back and 150 up

const BASE = payload({ kind: "base" });
const DRAWERS = payload({ kind: "base", drawers: { count: 3 } });
const WALL = payload({ kind: "wall" });
const TALL = payload({ kind: "tall", shelves: { fixed: 1 } });

// ---- the base with two doors and a shelf: 600 x 870 x 560
{
  const info = await build(BASE);
  // a side: the toe notch, the back's groove 6 x 9 stopped at the bottom's underside (870 less the 150 below it: 720,
  // so none shows below the bottom or out of the side's foot), two rows of 18 pin holes, and dowel holes for the
  // bottom (5) and the two rails (2 each)
  near(lost(part(info, "side-l")), NOTCH + 6 * 9 * 720 + 36 * PIN + 9 * DOWEL, "a side");
  near(lost(part(info, "side-r")), NOTCH + 6 * 9 * 720 + 36 * PIN + 9 * DOWEL, "the other side");
  const groove = info.joints.find((j) => j.kind === "groove" && j.mate === "Side")!;
  assert.deepEqual(groove.sizes, { width: 6, depth: 9, clearance: 1, into: 8, length: 720, stopped: [150, 0], low_end: "bottom", high_end: "top" });
  assert.equal(jointLine(groove), "groove, Back into Side: a groove 6 wide and 9 deep, 720 long, stopped 150 short of Side's bottom end; Back goes 8 into it, 1 clear");
  assert.deepEqual(part(info, "side-l").notes, ["36 holes 5 across, 10 deep, at 32 centres in the right face", "groove 6 x 9, 720 long, stopped 150 short of its bottom end, for Back"]);
  // (the side's own frame: the groove's stops at its low and high end along its length, for its drawing)
  const sideGroove = part(info, "side-l").feats!.find((f) => f.k === "groove") as Extract<CadFeat, { k: "groove" }>;
  assert.deepEqual([sideGroove.width, sideGroove.depth, sideGroove.stopped], [6, 9, [150, 0]]);
  // with a plinth the sides stand on it and the bottom is at their foot: the groove runs their whole length as before
  {
    const plinth = await build(payload({ kind: "base", toe: { style: "plinth" } }));
    const g = plinth.joints.find((j) => j.kind === "groove")!;
    assert.deepEqual([g.sizes.length, g.sizes.stopped], [720, undefined]);
    assert.ok(part(plinth, "side-l").notes.includes("groove 6 x 9 its whole length, for Back"));
  }
  // the bottom: 5 dowel holes in each end and 5 in its underside for the toe board
  near(lost(part(info, "bottom")), 15 * DOWEL, "the bottom");
  near(lost(part(info, "rail-f")), 4 * DOWEL, "a rail");
  near(lost(part(info, "toe")), 5 * DOWEL, "the toe board");
  // the back grows 8 into each groove (9 deep, 1 clear): 580 x 720 from 564 x 720
  near(-lost(part(info, "back")), (580 - 564) * 720 * 6, "the back");
  assert.deepEqual(part(info, "back").size, [580, 6, 720]);
  near(lost(part(info, "shelf-a1")), 0, "the shelf, as cut");
  near(lost(part(info, "door-l")), 2 * CUP, "a door's two hinge cups");
  assert.equal(info.parts.filter((p) => p.made === "dowel").length, 23);
  assert.deepEqual(info.warnings, []);
  for (const c of info.checks) assert.ok(c.ok, `${c.check} got ${JSON.stringify(c.got)} want ${c.want}`);
  // no clash, before the engine and after
  assert.deepEqual(checkModel(BASE).clashes, []);
  const checked = checkModel(BASE, undefined, cadChecked({ ok: true, info, arrays: [] } as never));
  assert.deepEqual([checked.clashes, checked.errors], [[], []]);
  // a real overlap is still caught: the shelf slid 2 to the left, 1 into the side past the 1 it stands clear (its 542 x
  // 18 end; the pin hole under it only touches it)
  const slid = structuredClone(BASE);
  slid.parts.find((p) => p.id === "shelf-a1")!.at![0] = 17;
  const r = await cadModel(slid);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, new RegExp(`^Side and Shelf pass into each other by about ${1 * 542 * 18} mm³ once the joints are made\\.`));
  // the cut list: the back at its size in the grooves, the dowels counted and bought
  const cut = makeCutList(BASE, "Base", undefined, info);
  assert.deepEqual(
    cut.rows.map((x) => `${x.quantity} ${x.name} ${x.thickness} x ${x.width} x ${x.length} | ${x.note}`),
    [
      "2 SIDE 18 x 560 x 870 | shaped, see the drawing; 36 holes 5 across, 10 deep, at 32 centres in the right face; groove 6 x 9, 720 long, stopped 150 short of its bottom end, for Back",
      "1 BOTTOM 18 x 544 x 564 | ",
      "1 SHELF 18 x 542 x 562 | ",
      "2 DOOR 18 x 297 x 717 | 2 holes 35 across, 13 deep, at 517 centres in the back face",
      "1 BACK 6 x 580 x 720 | incl. 2 x 8 into a groove",
      "1 TOE BOARD 18 x 150 x 564 | ",
      "2 RAIL 18 x 100 x 564 | ",
      "23 DOWEL 8 X 24 8 x 8 x 24 | fluted, bought ready made; in the joints of Bottom and Side and Front rail and Back rail and Toe board",
    ],
  );
  assert.equal(cut.pieces, 33);
  // a label for each board, none for the dowels
  assert.equal(labelPages(cut, "medium", "10/12/2026").flatMap((p) => p.labels).length, 10);
}

// ---- the base with three drawers
{
  const info = await build(DRAWERS);
  near(lost(part(info, "side-l")), NOTCH + 6 * 9 * 720 + 9 * DOWEL, "a side: no pin holes with only drawers (the groove stopped at the bottom)");
  // each box: its sides 500 long and its front and back 506 between them, 16 thick, grooved 6 x 8 for the bottom, with
  // 3 dowels 8 x 20 at each corner; the bottom grows 7 into each groove: 520 x 482 from 506 x 468
  for (const n of [1, 2, 3]) {
    near(lost(part(info, `drawer${n}-side-l`)), 6 * 8 * 500 + 6 * BOX_DOWEL, `drawer ${n}'s side`);
    near(lost(part(info, `drawer${n}-box-f`)), 6 * 8 * 506 + 6 * BOX_DOWEL, `drawer ${n}'s box front`);
    near(-lost(part(info, `drawer${n}-bottom`)), (520 * 482 - 506 * 468) * 6, `drawer ${n}'s bottom`);
    assert.deepEqual(part(info, `drawer${n}-bottom`).size, [520, 482, 6]);
    near(lost(part(info, `drawer${n}-front`)), 0, `drawer ${n}'s front, as cut`);
  }
  assert.deepEqual(part(info, "drawer2-side-l").size, [16, 500, 205]);
  assert.equal(info.parts.filter((p) => p.made === "dowel").length, 23 + 36);
  assert.deepEqual(info.warnings, []);
  const checked = checkModel(DRAWERS, undefined, cadChecked({ ok: true, info, arrays: [] } as never));
  assert.deepEqual([checked.clashes, checked.errors], [[], []]);
  const cut = makeCutList(DRAWERS, "Drawers", undefined, info);
  assert.deepEqual(
    cut.rows.filter((x) => x.name.startsWith("DRAWER")).map((x) => `${x.quantity} ${x.name} ${x.thickness} x ${x.width} x ${x.length}`),
    [
      "3 DRAWER FRONT 18 x 237 x 597",
      "1 DRAWER BOX FRONT A 16 x 205 x 506",
      "1 DRAWER BOX BACK A 16 x 205 x 506",
      "2 DRAWER SIDE A 16 x 205 x 500",
      "2 DRAWER BOX FRONT B 16 x 185 x 506",
      "2 DRAWER BOX BACK B 16 x 185 x 506",
      "4 DRAWER SIDE B 16 x 185 x 500",
      "3 DRAWER BOTTOM 6 x 482 x 520",
    ],
  );
  assert.deepEqual(cut.rows.filter((x) => x.made).map((x) => `${x.quantity} ${x.name}`), ["23 DOWEL 8 X 24", "36 DOWEL 8 X 20"]);
  assert.equal(labelPages(cut, "medium", "10/12/2026").flatMap((p) => p.labels).length, 25);
}

// ---- the wall cabinet: 600 x 720 x 300, a full top
{
  const info = await build(WALL);
  // a side: the groove its whole 720, 36 pin holes, 3 dowel holes for the top and 3 for the bottom (284 deep: 3 at 105)
  near(lost(part(info, "side-l")), 6 * 9 * 720 + 36 * PIN + 6 * DOWEL, "a side");
  near(lost(part(info, "top")), 6 * DOWEL, "the top");
  near(lost(part(info, "bottom")), 6 * DOWEL, "the bottom");
  near(-lost(part(info, "back")), (580 - 564) * 720 * 6, "the back");
  near(lost(part(info, "door-r")), 2 * CUP, "a door");
  assert.equal(info.parts.filter((p) => p.made === "dowel").length, 12);
  const checked = checkModel(WALL, undefined, cadChecked({ ok: true, info, arrays: [] } as never));
  assert.deepEqual([checked.clashes, checked.errors], [[], []]);
}

// ---- the tall cabinet: 600 x 2100 x 560, a fixed shelf housed in the middle, four on pins, four hinges a door
{
  const info = await build(TALL);
  // a side: the notch, the groove from the bottom's underside to the top (2100 less the 150 below: 1950), two runs of
  // 26 pin holes in two rows, 10 dowel holes (top and bottom), and the fixed shelf's housing, 18 wide and 6 deep,
  // stopped 10 from the front of the 544 it runs
  near(lost(part(info, "side-l")), NOTCH + 6 * 9 * 1950 + 104 * PIN + 10 * DOWEL + 18 * 6 * (544 - 10), "a side");
  // the fixed shelf goes 6 into each housing, short of the front by the 10 it stops
  near(-lost(part(info, "shelf-f1")), 2 * 6 * 534 * 18, "the fixed shelf");
  assert.deepEqual(part(info, "shelf-f1").size, [576, 544, 18]);
  near(lost(part(info, "top")), 10 * DOWEL, "the top");
  near(lost(part(info, "bottom")), 15 * DOWEL, "the bottom");
  near(-lost(part(info, "back")), (580 - 564) * 1950 * 6, "the back, 1950 from the bottom's underside to the top");
  near(lost(part(info, "door-l")), 4 * CUP, "a door's four hinge cups");
  const checked = checkModel(TALL, undefined, cadChecked({ ok: true, info, arrays: [] } as never));
  assert.deepEqual([checked.clashes, checked.errors], [[], []]);
  const cut = makeCutList(TALL, "Tall", undefined, info);
  const fixed = cut.rows.find((x) => x.name === "FIXED SHELF")!;
  assert.deepEqual([fixed.thickness, fixed.width, fixed.length, fixed.note], [18, 544, 576, "incl. 2 x housed 6 deep, stopped 10 from the front"]);
  const door = cut.rows.find((x) => x.name === "DOOR")!;
  assert.deepEqual([door.quantity, door.length, door.note], [2, 1947, "4 holes 35 across, 13 deep, at 582.333 centres in the back face"]);
}

// ---- the layout on 2400 x 1200 sheets, through the usual layout. The base's 18 boards are 2.21 m² of a 2.88 m² sheet
// (sides 2 x 560 x 870, bottom 544 x 564, shelf 542 x 562, doors 2 x 297 x 717, toe board 150 x 564, rails 2 x 100 x
// 564: 2,209,118 mm²), so 23.3% is left; the 6 back on a sheet of its own leaves 85.5%. The wall: 1,495,218 mm², 48.1%.
for (const [m, title, want] of [
  [BASE, "Sample base", [[18, 9, 1, 23.3], [6, 1, 1, 85.5]]],
  [WALL, "Sample wall cabinet", [[18, 8, 1, 48.1], [6, 1, 1, 85.5]]],
] as const) {
  const r = await cadModel(m);
  assert.ok(r.ok);
  const shown = showModel(ctx.turn, { title, payload: m, cad: cadChecked(r) }, "make_cabinet");
  assert.ok(!("error" in shown));
  if ("error" in shown) continue;
  const plans = planCutting(ctx, { item: shown.item.id, use_stock: false }, optimise, await cadSizes(getItem(shown.item.id) as Extract<Item, { kind: "model" }>));
  assert.ok(Array.isArray(plans), JSON.stringify(plans).slice(0, 300));
  type Buying = { thickness_mm: number; pieces: number; bought_count: number; waste_percent: number; buy: { sheet_mm?: string }[] };
  const buying = plans.map((g) => ({ mode: g.mode, first: g.buying[0] as unknown as Buying, all: g.buying as unknown as Buying[] }));
  assert.deepEqual(
    buying.map(({ first }) => [first.thickness_mm, first.pieces, first.bought_count, first.waste_percent]),
    want.map((w) => [...w]),
  );
  assert.ok(buying.every((g) => g.mode === "sheets" && g.all.every((b) => b.buy.every((x) => x.sheet_mm === "2400 × 1200"))));
}

// ---- the 3D file: the back at its size in the grooves, the side as it is
{
  const shapes = await cadDrawnBuild(WALL, buildModel(WALL, { mesh: true, spread: true }));
  assert.ok(shapes.drawn, shapes.said ?? "");
  const glb = modelFiles(WALL, "Made up", shapes.built).glb;
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  type A = { min?: number[]; max?: number[] };
  const g = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + dv.getUint32(12, true)))) as { nodes: { mesh: number; extras: { part_id: string } }[]; meshes: { primitives: { attributes: { POSITION: number } }[] }[]; accessors: A[] };
  const size = (id: string) => {
    const n = g.nodes.find((x) => x.extras.part_id === id)!;
    const acc = g.meshes[n.mesh].primitives.map((p) => g.accessors[p.attributes.POSITION]);
    const s = [0, 1, 2].map((k) => Math.round((Math.max(...acc.map((a) => a.max![k])) - Math.min(...acc.map((a) => a.min![k]))) * 1e6) / 1000);
    return [s[0], s[2], s[1]];
  };
  assert.deepEqual(size("back"), [580, 6, 720]);
  assert.deepEqual(size("side-l"), [18, 300, 720]);
}

// ---- the STEP file: a solid for each part and each dowel, each volume the engine's
{
  const { R } = await loadReplicad();
  const quiet = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  console.log = console.warn = console.error = console.info = () => {};
  const r = await cadStep(WALL);
  Object.assign(console, quiet);
  assert.ok(r.ok, r.ok ? "" : r.error);
  const shape = await R.importSTEP(new Blob([new Uint8Array(r.bytes)]));
  const solids = (shape as unknown as { solids: { delete(): void }[] }).solids;
  const got = solids.map((s) => R.measureVolume(s as never)).sort((a, b) => a - b);
  const want = (await build(WALL)).parts.map((p) => p.volume).sort((a, b) => a - b);
  assert.equal(got.length, want.length);
  assert.equal(got.length, 9 + 12, "nine boards and twelve dowels");
  got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.01, `solid ${i}: ${v} against ${want[i]}`));
  shape.delete();
}

// ---- each part's DXF: holes as true circles, where the model put them
{
  const made = await makeRevision({ model: BASE, modelItem: null, title: "Sample base", project: "Sample job", client: "Sample client", persist: false });
  const by = (label: string) => readDxf(readFileSync(made.files.parts[made.set.marks.findIndex((mk) => mk.label === label)], "utf8"));
  const circles = (label: string) => by(label).entities.filter((e) => e.type === "CIRCLE");
  const side = circles("SIDE");
  assert.equal(side.filter((c) => c.r === 2.5).length, 36, "the pin holes, 5 across");
  assert.equal(side.filter((c) => c.r === 4).length, 9, "the dowel holes, 8 across");
  assert.ok(side.every((c) => c.layer === "FACE"), "stopped holes: on a face, not through");
  // the pin holes: 18 up each row from 232 to 776 above the floor, rows 37 and 507 from the front
  const pins = side.filter((c) => c.r === 2.5);
  const vals = (k: 0 | 1) => [...new Set(pins.map((c) => Math.round(c.pts[0][k] * 1000) / 1000))].sort((a, b) => a - b);
  const up = Array.from({ length: 18 }, (_, i) => 232 + 32 * i);
  const [a, b] = [vals(0), vals(1)];
  const rows = (xs: number[]) => JSON.stringify(xs) === JSON.stringify([37, 507]) || JSON.stringify(xs) === JSON.stringify([53, 523]);
  const heights = (xs: number[]) => JSON.stringify(xs) === JSON.stringify(up) || JSON.stringify(xs) === JSON.stringify(up.map((z) => 870 - z).sort((p, q) => p - q));
  assert.ok((heights(a) && rows(b)) || (heights(b) && rows(a)), `the pin holes at ${a} and ${b}`);
  assert.deepEqual(circles("DOOR").map((c) => c.r), [17.5, 17.5], "two hinge cups");
  assert.equal(circles("BOTTOM").filter((c) => c.r === 4).length, 5, "the toe board's dowel holes in its underside");
  assert.equal(circles("SHELF").length, 0);
}

// ---- the shop drawings: every check passes, the CAD engine drawing every view, for all four
const input = (model: ModelPayload, title: string): SetInput => ({ model, title, number: "TST-CAB-001", revision: "A", status: "PRELIMINARY", revisions: [{ rev: "A", date: "10.12.26", text: "Preliminary issue", by: "–" }], project: "Made up job", client: "Made up client", drawn: "–", date: "10.12.26" });
for (const [m, name, sheets] of [
  [BASE, "BASE CABINET, TWO DOORS", 5],
  // (the three-drawer base: 7 since its sides' grooves stop at the bottom, their note longer, so the side no longer
  // goes beside the schedule)
  [DRAWERS, "BASE CABINET, THREE DRAWERS", 7],
  [WALL, "WALL CABINET", 3],
  [TALL, "TALL CABINET", 6],
] as const) {
  const set = await shopSet(input(m, name));
  assert.ok(set.cad, `${name}: drawn from the exact shapes`);
  assert.deepEqual(set.cad!.plain, [], `${name}: every view from the engine`);
  const outlines = await exactOutlines(m, set);
  assert.ok(outlines);
  const failed = checkSet(set, { dxf: readDxf(setDxf(set)), partDxf: set.marks.map((mk) => ({ mark: mk.mark, dxf: readDxf(partDxf(set, mk.mark, outlines![mk.mark - 1])) })) }).filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => `${c.id}: ${c.why.slice(0, 3).join("; ")}`), [], `${name}: every drawing check passes`);
  assert.equal(set.sheets.length, sheets, `${name}: sheets`);
}

await stopCadEngine();
console.log("cad cabinet: four cabinets' volumes by hand, no clash, the cut list, labels, sheet layouts, the 3D file, STEP, part DXF circles and full drawing sets");

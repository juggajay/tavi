// The made-up roof drawings (tests/fixtures/wall-drawings: set-a-roof.pdf, sheet A-06, a gable on Test Building A's four
// walls; set-c-roof.pdf, sheet C-01, Test Building C's skillion store), their answer keys fed to the roof maker: on Set
// A's walls on their slab, and as plain numbers, the counts and lengths come out as the sums worked by hand below and as
// the sheets draw them. Where the drawings' Python reader is set up, the two sheets are also read the way a bot reads
// outside drawings, and what the keys say is on them. This proves the maker can express both roofs; it doesn't prove a
// bot reads the sheets right.
import { TEST_DIR } from "../isolate.js"; // first
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { workshopTools } from "../../src/workshop/tools.js";
import { makeRoofFrame, type RoofMade } from "../../src/workshop/roof-frame.js";
import { keyOf, styleFor, wallsFor } from "../fixtures/wall-drawings/keys.js";
import { plainOf, roofFor, roofKeyOf, roofPdfOf } from "../fixtures/wall-drawings/roof-keys.js";

process.env.LH_NO_VISION = "1";
const turn = newTurn();
const tools = workshopTools({ ...newTurnCtx(), turn });
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find((t) => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
const near = (a: number, b: number, what: string, tol = 0.11) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not ${b}`);
const RAD = Math.PI / 180;

// ---- Set A's gable, on its four walls ----
const a = roofKeyOf("a");
assert.equal(a.kind, "gable");
const k = keyOf("a");
await call("save_wall_style", styleFor(k, "Set A"));
const items: Record<string, string> = {};
for (const { line: _l, ...w } of wallsFor(k, "Set A", "Set A")) items[w.tag] = (await call("make_wall_frame", w)).item;
const arr = await call("arrange_models", { title: "Set A on its slab", base: { length: k.slab.overall_x, width: k.slab.overall_y }, pieces: wallsFor(k, "Set A", "Set A").map((w) => ({ item: items[w.tag], name: w.tag, line: w.line })) });
assert.equal(arr.error, undefined, arr.error);
const onWalls = await call("make_roof_frame", { ...roofFor(a), on: arr.item, walls: { eaves: a.bears_on } });
assert.equal(onWalls.error, undefined, onWalls.error);
assert.equal(onWalls.on_the_walls.overlaps, undefined, JSON.stringify(onWalls.on_the_walls.overlaps));
// its outline and plates are the walls' own, as the key's sheet says them
assert.deepEqual(onWalls.outline_mm, a.outline);
assert.deepEqual(onWalls.planes.map((p: { bears_on: string }) => p.bears_on), a.bears_on!.map((w) => `${w}'s top plate at ${a.plate_height} (${a.plate_width} wide)`));
assert.match(onWalls.bears.join("; "), new RegExp(`the gable studs stand on ${a.gable_end_walls![0]} and ${a.gable_end_walls![1]}`));
// by hand: run = width / 2 = 2000 to the ridge's centre, a 45 ridge, 25°, a 140 rafter on the plate's full 90 seat, a
// 450 eave with plumb tails: plumb cut to plumb cut along the slope, plus one plumb cut's run of the rafter's depth
{
  const p = a.pitch_deg, c = Math.cos(p * RAD), s = Math.sin(p * RAD), t = Math.tan(p * RAD), D = a.rafters.size[0];
  const run = a.outline.width / 2, eave = a.eave_overhang, seat = a.plate_width, ridge = a.ridge![1];
  const overall = (run - ridge / 2 + eave) / c + D * t;
  const heel = eave / c + seat * t * s;
  const top = a.plate_height! + D / c - seat * t + (run - ridge / 2) * t;
  const commons = onWalls.rafters.find((x: { kind: string }) => x.kind === "Common rafter");
  near(commons.overall_mm, overall, "Set A common rafter");
  near(commons.to_each_cut_mm["birdsmouth heel"], heel, "Set A tail to heel");
  // the sheet's rafter set-out, from the west end: 600 ... 5400, 9 a side; an end rafter each end; fly rafters at the verges
  assert.equal(commons.count, 2 * (a.drawn.commons_each_side as number));
  assert.deepEqual(Object.values(onWalls.rafter_centres_mm), a.drawn.rafter_centres_from_west_end);
  assert.equal(onWalls.rafters.find((x: { kind: string }) => x.kind === "End rafter").count, 2 * (a.drawn.end_rafters_each_side as number));
  assert.equal(onWalls.rafters.find((x: { kind: string }) => x.kind === "Fly rafter").count, 4);
  assert.match(onWalls.ridge, new RegExp(`^${a.ridge![0]} x ${a.ridge![1]}, ${a.drawn.ridge_length} long, its top at ${Math.round(top * 10) / 10}`));
  near(onWalls.heights_mm["top of the ridge"], top, "the ridge's top");
  // the collar ties at every second pair: pairs 1, 3, 5, 7, 9 of the nine; the joists beside every common pair
  assert.equal(onWalls.members["Collar tie"], 5);
  assert.equal(onWalls.members["Ceiling joist"], 9);
  // the outriggers at 600 up the slope from the heel's line, as many as fit below the ridge's face: 3 a side at each end
  const upSlope = (run - ridge / 2) / c; // heel line to the ridge's face, along the slope
  const perSide = Math.floor((upSlope - a.outriggers!.size[1] / 2) / a.outriggers!.spacing);
  assert.equal(onWalls.members.Outrigger, perSide * 2 * 2);
  assert.equal(onWalls.members.Fascia, 2);
}
// the same roof from the key's numbers alone has the same rafters
const plainA = makeRoofFrame({ ...roofFor(a), ...plainOf(a) }) as RoofMade;
assert.deepEqual(plainA.facts.rafters.map((x) => [x.kind, x.count, x.overall_mm]), onWalls.rafters.map((x: { kind: string; count: number; overall_mm: number }) => [x.kind, x.count, x.overall_mm]));

// ---- Set C's skillion store, from its numbers: both plates given with the pitch ----
const cKey = roofKeyOf("c");
assert.equal(cKey.kind, "skillion");
const sc = makeRoofFrame({ ...roofFor(cKey), ...plainOf(cKey) });
assert.ok(!("error" in sc), "error" in sc ? sc.error : "");
{
  const f = (sc as RoofMade).facts;
  const p = cKey.pitch_deg, c = Math.cos(p * RAD), s = Math.sin(p * RAD), t = Math.tan(p * RAD), D = cKey.rafters.size[0];
  const w = cKey.plate_width, B = cKey.outline.width;
  const low = cKey.eave_overhang, high = cKey.high_overhang!, rise = cKey.high_plate_height! - cKey.low_plate_height!;
  const overall = (low + B + high) / c + D * t; // plumb tail to plumb tail, plus one plumb cut's run of the depth
  const lowHeel = low / c + w * t * s;
  const highHeel = lowHeel + (B - w) * c + rise * s; // heel to heel: (B - w) level and the plates' difference up
  const highSeat = rise / t - (B - w - w); // the high plate's seat: where the underside rises to its top
  const r = f.rafters.find((x) => x.kind === "Common rafter")!;
  near(r.overall_mm, overall, "Set C rafter, long point to long point");
  near(r.to_each_cut_mm["birdsmouth heel (low plate)"], lowHeel, "Set C tail to the low heel");
  near(r.to_each_cut_mm["birdsmouth heel (high plate)"], highHeel, "Set C tail to the high heel");
  assert.match(r.birdsmouth, new RegExp(`high plate: seat ${Math.round(highSeat * 10) / 10} wide`));
  assert.equal(r.count, cKey.drawn.commons as number);
  assert.equal(f.rafters.find((x) => x.kind === "End rafter")!.count, cKey.drawn.end_rafters as number);
  assert.deepEqual(Object.values(f.rafter_centres_mm), cKey.drawn.rafter_centres_from_west_end);
  assert.deepEqual(f.heights_mm, { "top of the low plate": cKey.low_plate_height, "top of the high plate": cKey.high_plate_height });
  assert.equal(f.planes[0].pitch_deg, p);
  assert.deepEqual(f.members, { "End rafter": 2, "Common rafter": 7, Fascia: 2 });
}

// ---- the two sheets read the way a bot reads outside drawings (needs the drawings' Python reader) ----
if (existsSync(path.join(process.cwd(), ".venv", "Scripts", "python.exe"))) {
  const { processQueue, scanForNew } = await import("../../src/drawings/library.js");
  const { drawingTools } = await import("../../src/brain/drawingTools.js");
  const { stopRenderWorkers } = await import("../../src/drawings/engine.js");
  for (const set of ["a", "c"] as const) {
    const dir = path.join(TEST_DIR, "drawings", `Roof test ${set.toUpperCase()}`);
    mkdirSync(dir, { recursive: true });
    copyFileSync(roofPdfOf(set), path.join(dir, path.basename(roofPdfOf(set))));
  }
  assert.equal(await scanForNew(), 2);
  await processQueue();
  const dt = drawingTools({ ...newTurnCtx(), turn: newTurn() });
  const read = async (name: string, args: Record<string, unknown>) => JSON.parse(((await dt.find((t) => t.name === name)!.handler(args, {})) as { content: { type: string; text?: string }[] }).content.find((c) => c.type === "text")!.text!);
  for (const set of ["a", "c"] as const) {
    const key = roofKeyOf(set), project = `Roof test ${set.toUpperCase()}`;
    const reg = await read("list_sheets", { project });
    assert.deepEqual(reg.sheets.map((s: { sheet_no: string; title: string; revision: string }) => [s.sheet_no, s.title, s.revision]), [[key.sheet.number, key.sheet.title, key.revision]]);
    const sheetText = ((await read("read_sheet", { sheet: key.sheet.number, project })).text as string).replace(/\n/g, " ");
    for (const [item, spec] of key.member_notes) assert.ok(sheetText.includes(item) && sheetText.includes(spec), `${project}: "${item}: ${spec}"`);
    for (const v of [key.outline.length, key.outline.width, key.eave_overhang]) assert.ok(new RegExp(`\\b${v}\\b`).test(sheetText), `${project}: ${v} on the sheet`);
    assert.ok(sheetText.includes(`${key.pitch_deg} DEG`), `${project}: the pitch`);
  }
  stopRenderWorkers();
  console.log("the two roof sheets read from their text: sheet numbers, titles, revisions and every framing note");
} else console.log("(no Python here: the roof sheets weren't read as outside drawings)");
console.log(`roof buildings: Set A's gable on its walls (${onWalls.parts} members) and Set C's skillion from their keys, every count and length as worked by hand`);

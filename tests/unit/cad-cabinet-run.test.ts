// A run of cabinets (CAD follow-up 2): three base cabinets and two wall cabinets along one wall, each placed by
// hand-worked figures (x from the first cabinet's left side; every back on the wall's line; wall cabinets' undersides at
// the height given); every refusal word for word; the tools' table, his yes, a change and who owns it; and one drawing set
// for the whole run, every part numbered once and every check passing.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { toolsFor, argumentSchema } from "../../src/hq/toolbox/tools.js";
import { createBot } from "../../src/hq/bots.js";
import { getItem } from "../../src/store/items.js";
import { db } from "../../src/store/db.js";
import { workKind } from "../../src/shared/faces/work-kind.js";
import { TOOL_LABELS } from "../../src/brain/demoTools.js";
import { traceSummary } from "../../src/gateway/api-v2.js";
import { describeItem } from "../../src/gateway/surface.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { cadModel, stopCadEngine } from "../../src/cad/service.js";
import { exactOutlines, shopSet } from "../../src/drawings/exact.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import type { CadModelInfo } from "../../src/shared/model3d/cadWire.js";
import { checkSet } from "../../src/shared/drawing/checks.js";
import { partDxf, readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import type { Text } from "../../src/shared/drawing/prims.js";
import { makeCabinet } from "../../src/workshop/cabinet.js";
import { CABINET_RUN_RECIPE, makeRun } from "../../src/workshop/cabinet-run.js";
import type { ModelPayload, Vec3 } from "../../src/shared/protocol.js";

const B = (w: number, more: Record<string, unknown> = {}) => ({ cabinet: { width_mm: w, ...more } });
const INPUT = { title: "Laundry run", base: [B(600), B(450, { drawers: { count: 3 } }), B(600)], wall: [B(600), B(600)], wall_underside_mm: 1450, wall_start_mm: 225, length_mm: 1650 };

// ---- where each cabinet stands, by hand: the base row 600 + 450 + 600 = 1650 from x 0; the wall row from 225, two 600s
// to 1425; the wall's line at the deepest cabinet's 560, so the 300 deep wall cabinets' carcass fronts are at y 260; the
// overlay fronts 18 in front of each carcass; the wall cabinets' undersides at 1450, their tops at 1450 + 720 = 2170
const made = makeRun(INPUT);
assert.ok(!("error" in made), "error" in made ? made.error : "");
const run = made.payload;
assert.equal(run.made_by?.recipe, CABINET_RUN_RECIPE);
assert.deepEqual(Object.keys(run.made_by!.params).sort(), ["base", "length_mm", "wall", "wall_start_mm", "wall_underside_mm"], "the title is the item's, not the recipe's");
assert.deepEqual(made.facts.cabinets.map((c) => [c.name, c.x_mm, c.front_edge_y_mm, c.underside_mm, c.parts]), [
  ["Base 1", [0, 600], 0, 0, 10],
  ["Base 2", [600, 1050], 0, 0, 25],
  ["Base 3", [1050, 1650], 0, 0, 10],
  ["Wall 1", [225, 825], 260, 1450, 9],
  ["Wall 2", [825, 1425], 260, 1450, 9],
]);
assert.equal(made.facts.length_mm, 1650);
assert.equal(made.facts.base_row_mm, 1650);
assert.deepEqual(made.facts.wall_row_mm, [225, 1425]);
assert.equal(made.facts.wall_underside_mm, 1450);
assert.equal(made.facts.wall_line_y_mm, 560);
assert.equal(made.facts.parts, 10 + 25 + 10 + 9 + 9);
assert.equal(run.parts.length, 63);
assert.deepEqual(run.arrangement!.pieces.map((p) => [p.name, p.at]), [
  ["Base 1", [0, -18, 0]],
  ["Base 2", [600, -18, 0]],
  ["Base 3", [1050, -18, 0]],
  ["Wall 1", [225, 242, 1450]],
  ["Wall 2", [825, 242, 1450]],
]);
// every part where its cabinet makes it, moved by its cabinet's place, and each cabinet pulled apart as it is on its own
{
  const built = buildModel(run);
  const shift: Vec3[] = [[0, 0, 0], [600, 0, 0], [1050, 0, 0], [225, 260, 1450], [825, 260, 1450]];
  const values = [{ kind: "base", width_mm: 600 }, { kind: "base", width_mm: 450, drawers: { count: 3 } }, { kind: "base", width_mm: 600 }, { kind: "wall", width_mm: 600 }, { kind: "wall", width_mm: 600 }];
  let k = 0;
  values.forEach((v, n) => {
    const one = makeCabinet(v);
    assert.ok(!("error" in one));
    const b1 = buildModel(one.payload);
    const slide = run.parts[k].apart!.map((a, i) => a - (one.payload.parts[0].apart?.[i] ?? 0));
    one.payload.parts.forEach((p, i) => {
      const box = built.parts[k].bbox, own = b1.parts[i].bbox;
      for (const a of [0, 1, 2]) {
        assert.ok(Math.abs(box.min[a] - (own.min[a] + shift[n][a])) < 0.01 && Math.abs(box.max[a] - (own.max[a] + shift[n][a])) < 0.01, `${run.parts[k].id} on axis ${a}: ${box.min[a]}..${box.max[a]} against ${own.min[a] + shift[n][a]}..${own.max[a] + shift[n][a]}`);
        assert.ok(Math.abs(run.parts[k].apart![a] - ((p.apart?.[a] ?? 0) + slide[a])) < 0.051, `${run.parts[k].id} pulled apart with its cabinet`);
      }
      k++;
    });
  });
  assert.deepEqual([built.bbox.min, built.bbox.max], [[0, -18, 0], [1650, 560, 2170]]);
  // by hand: Base 2's left side from x 600 to 618, floor to 870; Wall 1's left side 225 to 243, y 260 to 560, 1450 to 2170
  const box = (id: string) => built.parts[run.parts.findIndex((p) => p.id === id)].bbox;
  assert.deepEqual([box("2/side-l").min, box("2/side-l").max], [[600, 0, 0], [618, 560, 870]]);
  assert.deepEqual([box("4/side-l").min, box("4/side-l").max], [[225, 260, 1450], [243, 560, 2170]]);
}
// the engine: each cabinet worked out on its own (Base 1 and Base 3 once between them), nothing standing in anything else
{
  const r = await cadModel(run);
  assert.ok(r.ok, r.ok ? "" : r.error);
  const info = r.info as CadModelInfo;
  assert.deepEqual(info.between, []);
  assert.ok(info.checks.every((c) => c.ok), JSON.stringify(info.checks.filter((c) => !c.ok)));
  const facts = checkModel(run, undefined, { info });
  assert.deepEqual(facts.errors, []);
  assert.deepEqual(facts.clashes, []);
}

// ---- each refusal word for word: why, and what works
const refused = (input: unknown) => {
  const r = makeRun(input);
  assert.ok("error" in r, `${JSON.stringify(input).slice(0, 80)} was made`);
  return r.error;
};
const ROW = [B(600), B(450), B(600)];
assert.equal(refused({ base: ROW, length_mm: 1800 }), "The base cabinets add up to 1650 wide, 150 short of the 1800 run. Fillers and end panels aren't made here, so widen one by 150 (Base 3 from 600 to 750), add a cabinet 150 wide, or say the run is 1650 long.");
assert.equal(refused({ base: ROW, length_mm: 1700 }), "The base cabinets add up to 1650 wide, 50 short of the 1700 run. Fillers and end panels aren't made here, so widen one by 50 (Base 3 from 600 to 650), or say the run is 1650 long.");
assert.equal(refused({ base: ROW, length_mm: 1600 }), "The base cabinets add up to 1650 wide, 50 more than the 1600 run. Make one 50 narrower (Base 3 from 600 to 550), or say the run is 1650 long.");
assert.equal(refused({ base: [B(600), B(600)], length_mm: 1200, wall: [B(600), B(600)], wall_underside_mm: 1450, wall_start_mm: 300 }), "The wall cabinets end at 1500, 300 past the end of the 1200 run; take 300 off their widths or start them sooner (wall_start_mm).");
assert.equal(refused({ base: [B(600, { kind: "tall" }), B(600)], wall: [B(600)], wall_underside_mm: 1450 }), "Wall 1 (x 0 to 600, from 1450 up) would stand in Tall 1 (x 0 to 600, 2100 high). Raise the wall cabinets to 2100 or more, or start them at 600 (wall_start_mm).");
assert.equal(refused({ base: [B(600), B(600, { kind: "tall" }), B(600)], wall: [B(600), B(600)], wall_underside_mm: 1450, wall_start_mm: 300 }), "Wall 1 (x 300 to 900, from 1450 up) would stand in Tall 1 (x 600 to 1200, 2100 high). Raise the wall cabinets to 2100 or more, or start them at 1200 (wall_start_mm), or end them by 600.");
assert.equal(refused({ base: [B(600, { kind: "wall" })] }), "Wall 1 is a wall cabinet; put wall cabinets in wall, with their underside height, and only base and tall cabinets in base.");
assert.equal(refused({ base: [B(600)], wall: [B(600, { kind: "base" })], wall_underside_mm: 1450 }), "Base 2 is a base cabinet; put it in base (cabinets along the floor), and only wall cabinets in wall.");
assert.equal(refused({ base: [B(600)], wall: [B(600)] }), "Give the wall cabinets' underside height above the floor (wall_underside_mm) before laying out the run.");
assert.equal(refused({}), "Give the base cabinets along the floor, left to right, each with its width (base) before laying out the run.");
assert.equal(refused({ base: [{ name: "Sink", ...B(600) }, { name: "sink", ...B(600) }] }), 'Two cabinets are called "sink"; give each its own name.');
const tooHigh = makeCabinet({ kind: "base", width_mm: 600, height_mm: 99999 });
assert.ok("error" in tooHigh);
assert.equal(refused({ base: [B(600), B(600, { height_mm: 99999 })] }), `Base 2: ${tooHigh.error}`);
assert.equal(refused({ base: Array.from({ length: 13 }, () => B(300)) }), "A run takes 12 base cabinets at most; make it as two runs.");
assert.equal(refused({ base: [B(600)], filler: 20 }), "filler isn't a value a run knows; give its named values (title, from, all, base, wall, wall_underside_mm, wall_start_mm, length_mm), and each cabinet as { name, cabinet }.");
// values every cabinet takes unless it says otherwise, and a run without an overall length
{
  const r = makeRun({ all: { board_mm: 16 }, base: [B(600), B(600, { board_mm: 18 })] });
  assert.ok(!("error" in r));
  assert.deepEqual(r.facts.cabinets.map((c) => c.cabinet), ["base cabinet, 600 wide, 870 high, 560 deep, 16 ply board", "base cabinet, 600 wide, 870 high, 560 deep, 18 ply board"]);
  assert.equal(r.facts.length_mm, 1200);
  // (an object value is merged all the way down: the shelves' count from all, a fixed one from the cabinet)
  const deep = makeRun({ all: { shelves: { adjustable: 2 } }, base: [B(600), B(600, { shelves: { fixed: 1 } })] });
  assert.ok(!("error" in deep), "error" in deep ? deep.error : "");
  assert.deepEqual(deep.cabinets.map((c) => [c.made.spec.shelves.adjustable, c.made.spec.shelves.fixed]), [[2, 0], [2, 1]]);
}

// ---- the tools: a table to check (each cabinet, the wall's line, the overall length), his yes, a change, who owns it,
// and nothing done on a test turn
fakeAccountProtection();
createBot({ id: "lead", name: "Lead" });
createBot({ id: "pebble", name: "Pebble" });
createBot({ id: "fern", name: "Fern" });
const context = (bot: string) => {
  const ctx = newTurnCtx();
  ctx.bot = bot;
  return ctx;
};
const ctx = context("pebble"),
  other = context("fern");
const raw = async (c: TurnCtx, name: string, args: Record<string, unknown>) => {
  const tool = toolsFor(c, "model").find((t) => t.name === name);
  assert.ok(tool, name);
  return (await tool.handler(argumentSchema(tool.inputSchema).parse(args), {})).content[0] as { type: string; text: string };
};
const call = async (c: TurnCtx, name: string, args: Record<string, unknown>) => {
  const r = await raw(c, name, args);
  return JSON.parse(r.text.slice(r.text.indexOf("{")));
};
for (const name of ["check_cabinet_run", "make_cabinet_run", "change_cabinet_run"]) {
  assert.ok(TOOL_LABELS[name], name);
  assert.equal(workKind(name), name.startsWith("check") ? "page" : "pencil");
  if (!name.startsWith("check")) assert.equal(traceSummary([{ name: `mcp__model__${name}` }]), "Built a 3D model");
}
const checked = await call(ctx, "check_cabinet_run", { run: INPUT });
assert.equal(checked.refused, undefined, JSON.stringify(checked));
const table = getItem(checked.item);
assert.ok(table?.kind === "table");
const rows = (table.payload as { rows: string[][] }).rows;
assert.deepEqual(rows.slice(0, 5).map((r) => r[0]), ["Base 1", "Base 2", "Base 3", "Wall 1", "Wall 2"]);
assert.deepEqual(rows[1], ["Base 2", "base cabinet, 450 wide, 870 high, 560 deep, 18 ply board; 3 drawers; x 600 to 1050", "given: width (outside), drawers; the rest the cabinet maker's defaults"]);
assert.deepEqual(rows[3], ["Wall 1", "wall cabinet, 600 wide, 720 high, 300 deep, 18 ply board; 2 doors, 2 adjustable shelves; x 225 to 825, underside 1450 up", "given: width (outside); the rest the cabinet maker's defaults"]);
assert.deepEqual(rows.find((r) => r[0] === "Overall length"), ["Overall length", "1650 (the base row 1650)", "given, and the cabinets come to it"]);
assert.match(rows.find((r) => r[0] === "Joints")![1], /worked out in the CAD engine.*no cabinet stands in another/);
// a refused check keeps no ticket and says why
const short = await call(ctx, "check_cabinet_run", { run: { ...INPUT, length_mm: 1800 } });
assert.equal(short.refused, "The base cabinets add up to 1650 wide, 150 short of the 1800 run. Fillers and end panels aren't made here, so widen one by 150 (Base 3 from 600 to 750), add a cabinet 150 wide, or say the run is 1650 long.");
assert.match((await raw(ctx, "make_cabinet_run", { check: short.item, confirmed: true })).text, /That run check is absent/);
assert.match((await raw(ctx, "make_cabinet_run", { check: checked.check, confirmed: false })).text, /no yes yet/);
const saved = await call(ctx, "make_cabinet_run", { check: checked.check, confirmed: true });
assert.equal(saved.error, undefined, JSON.stringify(saved));
const item = getItem(saved.item);
assert.ok(item?.kind === "model");
assert.equal(item.title, "Laundry run");
assert.equal((item.payload as ModelPayload).made_by?.recipe, CABINET_RUN_RECIPE);
assert.deepEqual(saved.clashes, []);
assert.match(describeItem(item), /^a run of cabinets: Laundry run, 5 cabinets in a run, 1650 long \(Base 1, Base 2, Base 3, Wall 1, Wall 2\), 63 parts \(made by make_cabinet_run; check changes first, then use change_cabinet_run\)/);
assert.match((await raw(ctx, "make_cabinet_run", { check: checked.check, confirmed: true })).text, /That run check is absent/, "a ticket is used once");
// a change: the wall cabinets up to 1500, checked then saved in the old one's place
const edit = { item: saved.item, changes: [{ action: "set", run: { wall_underside_mm: 1500 } }] };
assert.match((await raw(other, "check_cabinet_run", edit)).text, /made by Pebble|hand.*over/i, "another bot can't change his run");
const proposed = await call(ctx, "check_cabinet_run", edit);
assert.equal(proposed.refused, undefined, JSON.stringify(proposed));
assert.deepEqual(proposed.facts.cabinets.slice(3).map((c: { underside_mm: number }) => c.underside_mm), [1500, 1500]);
assert.match((await raw(ctx, "make_cabinet_run", { check: proposed.check, confirmed: true })).text, /That check is for a change; use change_cabinet_run/);
const changed = await call(ctx, "change_cabinet_run", { check: proposed.check, confirmed: true });
assert.equal(changed.error, undefined, JSON.stringify(changed));
assert.notEqual(changed.item, saved.item);
assert.equal(getItem(changed.item)?.title, "Laundry run");
assert.equal(changed.facts.wall_underside_mm, 1500);
// it stays a run: arrange_models' change doesn't take it
assert.equal((await call(ctx, "change_arrangement", { item: changed.item, changes: [{ action: "remove", piece: "Wall 2" }] })).error, '"Laundry run" is a run of cabinets; change it with check_cabinet_run (item and changes), then change_cabinet_run.');
// a test turn: make and change save nothing, and the check keeps nothing
{
  const testCtx = context("pebble");
  testCtx.test = true;
  const state = () => JSON.stringify({ settings: db.prepare("SELECT * FROM settings ORDER BY key").all(), items: db.prepare("SELECT * FROM items ORDER BY id").all() });
  const before = state();
  assert.match((await raw(testCtx, "make_cabinet_run", { check: "x", confirmed: true })).text, /test run: nothing was saved/);
  assert.match((await raw(testCtx, "change_cabinet_run", { check: "x", confirmed: true })).text, /test run: nothing was saved/);
  await raw(testCtx, "check_cabinet_run", { run: INPUT });
  assert.equal(state(), before, "nothing done on a test turn");
}

// ---- one drawing set for the run: its overall length and height, Base 1 and Base 3 pulled apart on one view, Base 2's
// carcass and drawers on two, the wall cabinets on one; their rails each a part of their own (not a slatted layer across
// the run); every drawing check passing
{
  const input = { model: run, title: "LAUNDRY RUN", number: "TST-SD-001", revision: "A", status: "PRELIMINARY" as const, revisions: [{ rev: "A", date: "11.12.26", text: "Preliminary issue", by: "–" }], project: "Made up project", client: "Made up client", drawn: "–", date: "11.12.26" };
  const set = await shopSet(input);
  assert.ok(set.cad && !set.exactNote, set.exactNote ?? "");
  assert.deepEqual(set.cad!.plain, []);
  const outlines = await exactOutlines(run, set);
  assert.ok(outlines);
  const failed = checkSet(set, { dxf: readDxf(setDxf(set)), partDxf: set.marks.map((mk) => ({ mark: mk.mark, dxf: readDxf(partDxf(set, mk.mark, outlines![mk.mark - 1])) })) }).filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => `${c.id}: ${c.why.slice(0, 3).join("; ")}`), []);
  const texts = set.sheets.flatMap((s) => s.prims.filter((p): p is Text => p.t === "text").map((p) => p.s));
  for (const s of ["1650", "2170", "EXPLODED VIEW, BASE 1 AND BASE 3", "EXPLODED VIEW, BASE 2, CARCASS", "EXPLODED VIEW, BASE 2, DRAWERS", "EXPLODED VIEW, WALL 1 AND WALL 2"]) assert.ok(texts.includes(s), s);
  assert.ok(!texts.some((t) => t.startsWith("SLAT SCHEDULE")), "no slat schedule");
}

await stopCadEngine();
console.log("A run of cabinets: each placed by hand-worked figures, the refusals word for word, the table, yes, change and ownership, and one drawing set for the run.");

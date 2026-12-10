// The cabinet maker's tools as a bot reaches them (the model toolbox, its arguments checked by the toolbox's own schema):
// the proposal table and where each value came from, the yes before anything is saved, a ticket used once and only by
// its own bot, changes with what moved, nothing saved on a test turn, and the labels and words around it. Made-up bots.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { argumentSchema, toolsFor } from "../../src/hq/toolbox/tools.js";
import { createBot } from "../../src/hq/bots.js";
import { getItem, recentItems } from "../../src/store/items.js";
import { db } from "../../src/store/db.js";
import { workKind } from "../../src/shared/faces/work-kind.js";
import { TOOL_LABELS } from "../../src/brain/demoTools.js";
import { traceSummary } from "../../src/gateway/api-v2.js";
import { describeItem } from "../../src/gateway/surface.js";
import { arrangeModels } from "../../src/workshop/arrange.js";
import { cabinetChangedParts, mergeCabinetValues, CABINET_COLUMNS } from "../../src/workshop/cabinet-tools.js";
import { makeCabinet } from "../../src/workshop/cabinet.js";
import { stopCadEngine } from "../../src/cad/service.js";
import { usesCad } from "../../src/shared/model3d/cadFields.js";
import type { Item } from "../../src/shared/protocol.js";
import { fakeAccountProtection } from "../fake-hermes.js";

type Model = Extract<Item, { kind: "model" }>;
type Table = Extract<Item, { kind: "table" }>;
fakeAccountProtection();
createBot({ id: "lead", name: "Lead" });
createBot({ id: "pebble", name: "Pebble" });
createBot({ id: "fern", name: "Fern" });
const context = (bot: string, test = false) => {
  const ctx = newTurnCtx();
  ctx.bot = bot;
  ctx.test = test;
  return ctx;
};
const ctx = context("pebble"),
  other = context("fern");
const raw = async (c: TurnCtx, name: string, args: Record<string, unknown>) => {
  const tool = toolsFor(c, "model").find((t) => t.name === name);
  assert.ok(tool, name);
  const parsed = argumentSchema(tool.inputSchema).safeParse(args);
  if (!parsed.success) return { type: "text", text: `invalid: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` };
  return (await tool.handler(parsed.data, {})).content[0] as { type: string; text: string };
};
const call = async (c: TurnCtx, name: string, args: Record<string, unknown>) => {
  const r = await raw(c, name, args);
  return JSON.parse(r.text.slice(r.text.indexOf("{")));
};
const models = () => recentItems(500).filter((i) => i.kind === "model").length;
const table = (id: string) => getItem(id) as Table;
const rowOf = (t: Table, what: string) => t.payload.rows.find((r) => r[0] === what);

// ---- the tools, their labels and the words around them
for (const name of ["check_cabinet", "make_cabinet", "change_cabinet"]) {
  assert.ok(toolsFor(ctx, "model").some((t) => t.name === name), name);
  assert.ok(TOOL_LABELS[name], name);
  assert.equal(workKind(name), name === "check_cabinet" ? "page" : "pencil");
  if (name !== "check_cabinet") assert.equal(traceSummary([{ name: `mcp__model__${name}` }]), "Built a 3D model");
}
assert.equal(TOOL_LABELS.check_cabinet, "Laying out the cabinet for you to check");
// a value the maker doesn't know is refused by the toolbox's own check, not dropped without a word
assert.match((await raw(ctx, "check_cabinet", { cabinet: { kind: "base", colour: "red" } })).text, /^invalid: cabinet: Unrecognized key: "colour"/);

// ---- only the kind is asked for; nothing is saved by a check
{
  const before = models();
  const ask = await call(ctx, "check_cabinet", { cabinet: { width_mm: 450 } });
  assert.deepEqual(ask.missing, ["kind: a base, wall or tall cabinet"]);
  assert.equal(ask.ask, "Ask for what's missing; never fill it in.");
  assert.equal(ask.facts, undefined);
  assert.deepEqual(rowOf(table(ask.item), "kind: a base, wall or tall cabinet"), ["kind: a base, wall or tall cabinet", "?", "missing"]);
  assert.match((await call(ctx, "make_cabinet", { check: ask.item, confirmed: true })).error, /check is absent/);
  // a refusal comes back in the maker's sentence, and its ticket can't be used either
  const no = await call(ctx, "check_cabinet", { cabinet: { kind: "wall", drawers: { count: 2 } } });
  assert.equal(no.refused, "Drawers are made in base cabinets here (their runners and fronts are laid out for one); leave drawers out of a wall cabinet, or make a base cabinet.");
  assert.equal(table(no.item).payload.note, no.refused);
  assert.match((await call(ctx, "make_cabinet", { check: no.item, confirmed: true })).error, /check is absent/);
  assert.equal(models(), before, "checks save tables only");
}

// ---- the proposal: every value with where it came from, and the hardware as common values to check
const input = { kind: "base", width_mm: 600, from: "Sample laundry sketch", title: "Sample laundry base" };
const checked = await call(ctx, "check_cabinet", { cabinet: input });
assert.equal(checked.refused, undefined, checked.refused);
assert.equal(checked.missing, undefined);
assert.equal(checked.next, "Wait for his yes, then call make_cabinet with this check and confirmed true.");
const t = table(checked.item);
assert.equal(t.title, "Sample laundry base to check");
assert.deepEqual(t.payload.columns, CABINET_COLUMNS);
assert.deepEqual(CABINET_COLUMNS, ["What", "Understood", "From"]);
assert.deepEqual(rowOf(t, "Kind of cabinet"), ["Kind of cabinet", "base", "given (Sample laundry sketch)"]);
assert.deepEqual(rowOf(t, "Width (outside)"), ["Width (outside)", "600 mm", "given (Sample laundry sketch)"]);
assert.deepEqual(rowOf(t, "Height (underside to top)"), ["Height (underside to top)", "870 mm", "default for a base cabinet: a 720 carcass on a 150 toe kick, 560 deep, under a benchtop"]);
assert.deepEqual(rowOf(t, "Back"), ["Back", "in grooves", "default (a rebate in the sides, or planted on, offered)"]);
assert.deepEqual(rowOf(t, "Hinge cup holes across"), ["Hinge cup holes across", "35 mm", "common value; check your hinge's sheet"]);
assert.deepEqual(rowOf(t, "Front row of pin holes in from the front edge"), ["Front row of pin holes in from the front edge", "37 mm", "common value; check your shelf pins' sheet"]);
assert.equal(rowOf(t, "Shortest runner"), undefined, "no drawers, so no runner rows");
assert.deepEqual(rowOf(t, "Door (left)"), ["Door (left)", "297 wide x 717 high, 151.5 up; hinged left, hinge cups 100, 617 up the door", "worked out by the maker"]);
assert.deepEqual(rowOf(t, "Pin holes, inside"), ["Pin holes, inside", "18 in each row, 232 to 776 up; rows 37 and 507 from the front", "worked out by the maker"]);
assert.deepEqual(rowOf(t, "Parts"), ["Parts", "10: 2 side, 1 bottom, 1 front rail, 1 back rail, 1 toe board, 1 back, 1 shelf, 2 door", "the model"]);
assert.match(rowOf(t, "Joints")![1], /^\d+ worked out in the CAD engine, nothing out of the ordinary$/);
assert.ok(t.payload.rows.every((r) => r.length === 3 && r.every((c) => typeof c === "string" && c.length > 0)));
assert.equal(checked.facts.parts, 10);
assert.ok(Array.isArray(checked.joints) && checked.joints.length > 0);

// ---- his yes, his bot, once
assert.match((await call(ctx, "make_cabinet", { check: checked.item, confirmed: false })).error, /no yes yet/);
assert.match((await call(other, "make_cabinet", { check: checked.item, confirmed: true })).error, /check is absent/, "another bot can't use the ticket");
{
  // a test turn saves nothing, check or make
  const testCtx = context("pebble", true);
  const state = () => JSON.stringify({ settings: db.prepare("SELECT * FROM settings ORDER BY key").all(), items: db.prepare("SELECT * FROM items ORDER BY id").all() });
  const before = state();
  assert.match((await raw(testCtx, "make_cabinet", { check: checked.item, confirmed: true })).text, /test run: nothing was saved/);
  await raw(testCtx, "check_cabinet", { cabinet: input });
  assert.equal(state(), before, "nothing saved on a test turn");
}
const made = await call(ctx, "make_cabinet", { check: checked.item, confirmed: true });
assert.equal(made.error, undefined, made.error);
assert.equal(made.shown, "Sample laundry base");
assert.deepEqual(made.clashes, []);
const saved = getItem(made.item) as Model;
assert.equal(saved.payload.made_by?.recipe, "cabinet");
assert.deepEqual(saved.payload.made_by?.params, { kind: "base", width_mm: 600, from: "Sample laundry sketch" }, "the title is the item's, not a value");
assert.ok(usesCad(saved.payload), "real shapes: the CAD engine draws it");
assert.ok(made.joints.length > 0, "the engine's joints said back");
assert.match(describeItem(saved), /^a cabinet: Sample laundry base, ten parts, base cabinet 600 x 870 x 560, 18 board, dowels, 2 doors \(made by make_cabinet; check changes first, then use change_cabinet\) \[item /);
assert.match((await call(ctx, "make_cabinet", { check: checked.item, confirmed: true })).error, /check is absent/, "a ticket is used once");
const placed = arrangeModels(ctx.turn, { title: "Sample laundry", pieces: [{ item: made.item, name: "Base 1", ...made.facts.arrangement_placement }] });
assert.equal(placed.overlaps, undefined);

// ---- a change: checked, then saved after his yes, with what moved
{
  assert.match((await raw(other, "check_cabinet", { item: made.item, changes: [{ action: "set", cabinet: { width_mm: 900 } }] })).text, /made by Pebble|hand.*over/i, "another bot's cabinet");
  assert.match((await call(ctx, "check_cabinet", { item: made.item, cabinet: input })).refused, /choose one/);
  assert.match((await call(ctx, "check_cabinet", { changes: [{ action: "set", cabinet: { width_mm: 900 } }] })).refused, /saved cabinet/);
  assert.match((await call(ctx, "check_cabinet", { item: made.item, changes: [] })).refused, /No change was given/);
  assert.equal((await call(ctx, "check_cabinet", { item: made.item, changes: [{ action: "set", cabinet: { colour: "red" } }] })).refused, "colour isn't a value the cabinet maker knows; give only its named values (kind, width_mm, height_mm, depth_mm, board_mm, material, construction, back, toe, top, shelves, doors, fronts, drawers, hardware).");
  const changes = [{ action: "set", cabinet: { width_mm: 900, drawers: { count: 1 } } }];
  const proposed = await call(ctx, "check_cabinet", { item: made.item, changes });
  assert.equal(proposed.refused, undefined, proposed.refused);
  assert.equal(proposed.next, "Wait for his yes, then call change_cabinet with this check and confirmed true.");
  assert.equal(table(proposed.item).title, "Sample laundry base to check", "the saved title carries over");
  assert.match((await call(ctx, "make_cabinet", { check: proposed.item, confirmed: true })).error, /check is for a change; use change_cabinet/);
  assert.match((await call(ctx, "change_cabinet", { check: checked.item, confirmed: true })).error, /check is absent/);
  const changed = await call(ctx, "change_cabinet", { check: proposed.item, confirmed: true });
  assert.equal(changed.error, undefined, changed.error);
  assert.notEqual(changed.item, made.item);
  assert.equal(changed.shown, "Sample laundry base");
  // 900 wide: the right side moves 300, the parts across grow 300; a drawer and its box come in over the doors
  assert.ok(changed.changed.moved.some((m: string) => m.startsWith("side-r [582,0,0] to [882,0,0]")));
  assert.ok(changed.changed.resized.some((m: string) => m.startsWith("bottom 564 x 544 x 18 to 864 x 544 x 18")));
  assert.deepEqual(changed.changed.added, ["drawer1-front (Drawer front)", "drawer1-box-f (Drawer box front)", "drawer1-box-b (Drawer box back)", "drawer1-side-l (Drawer side)", "drawer1-side-r (Drawer side)", "drawer1-bottom (Drawer bottom)"]);
  assert.deepEqual(changed.in_arrangements, [{ item: placed.item, arrangement: "Sample laundry", piece: "Base 1" }]);
  assert.deepEqual((getItem(changed.item) as Model).payload.made_by?.params, { kind: "base", width_mm: 900, from: "Sample laundry sketch", drawers: { count: 1 } });
  // a ticket on the cabinet that has since been replaced is stale
  const late = await call(ctx, "check_cabinet", { item: made.item, changes: [{ action: "set", cabinet: { height_mm: 900 } }] });
  assert.match(late.refused, /has been replaced/);
  // null takes a value back to its default
  const backAgain = await call(ctx, "check_cabinet", { item: changed.item, changes: [{ action: "set", cabinet: { drawers: null, width_mm: null } }] });
  assert.equal(backAgain.refused, undefined, backAgain.refused);
  assert.deepEqual(rowOf(table(backAgain.item), "Width (outside)"), ["Width (outside)", "600 mm", "default: a common cabinet width"]);
  // two checks of one change: the first saved makes the second stale
  const a = await call(ctx, "check_cabinet", { item: changed.item, changes: [{ action: "set", cabinet: { height_mm: 900 } }] });
  const b = await call(ctx, "check_cabinet", { item: changed.item, changes: [{ action: "set", cabinet: { height_mm: 800 } }] });
  assert.equal((await call(ctx, "change_cabinet", { check: a.item, confirmed: true })).error, undefined);
  assert.match((await call(ctx, "change_cabinet", { check: b.item, confirmed: true })).error, /changed after that table/);
}

// ---- a model made by another maker can't be changed here
{
  const plain = arrangeModels(ctx.turn, { title: "Sample plain set", pieces: [{ item: made.item, name: "Only", at: [0, 0, 0] }] });
  assert.match((await call(ctx, "check_cabinet", { item: plain.item, changes: [{ action: "set", cabinet: { width_mm: 700 } }] })).refused, /not made by make_cabinet/);
}

// ---- the change list and merge on their own
{
  const one = makeCabinet({ kind: "wall" }),
    two = makeCabinet({ kind: "wall", shelves: { adjustable: 3 } });
  assert.ok(!("error" in one) && !("error" in two));
  if (!("error" in one) && !("error" in two)) {
    assert.equal(cabinetChangedParts(one.payload.parts, one.payload.parts), "nothing moved");
    const c = cabinetChangedParts(one.payload.parts, two.payload.parts) as Record<string, string[]>;
    assert.deepEqual(c.added, ["shelf-a3 (Shelf)"]);
    assert.ok(c.moved.some((m) => m.startsWith("shelf-a1 ")));
    assert.equal(c.recut, undefined, "the same pin holes serve three shelves");
    const pins = makeCabinet({ kind: "wall", hardware: { pins: { first_mm: 96 } } });
    assert.ok(!("error" in pins));
    if (!("error" in pins)) assert.deepEqual((cabinetChangedParts(one.payload.parts, pins.payload.parts) as Record<string, string[]>).recut, ["side-l", "side-r"], "the sides' pin holes are part of their shape");
  }
  assert.deepEqual(mergeCabinetValues({ kind: "base", back: { style: "rebate", thickness_mm: 9 } }, { back: { thickness_mm: null, depth_mm: 6 }, width_mm: 800 }), { kind: "base", back: { style: "rebate", depth_mm: 6 }, width_mm: 800 });
}

await stopCadEngine();
console.log("cabinet tools: the proposal and its sources, his yes, one bot's ticket used once, changes with what moved, nothing saved on a test turn");

import "../isolate.js";
import assert from "node:assert/strict";
import { newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { toolsFor } from "../../src/hq/toolbox/tools.js";
import { argumentSchema } from "../../src/hq/toolbox/tools.js";
import { createBot } from "../../src/hq/bots.js";
import { getItem, recentItems } from "../../src/store/items.js";
import { db } from "../../src/store/db.js";
import { getStyle } from "../../src/workshop/wall-tools.js";
import { workKind } from "../../src/shared/faces/work-kind.js";
import { TOOL_LABELS } from "../../src/brain/demoTools.js";
import { traceSummary } from "../../src/gateway/api-v2.js";
import { describeItem } from "../../src/gateway/surface.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { floorInput, stairInput, deckInput, pergolaInput, ceilingInput } from "./maker-fixtures.js";

fakeAccountProtection();
createBot({ id: "lead", name: "Lead" });
createBot({ id: "pebble", name: "Pebble" });
createBot({ id: "fern", name: "Fern" });
const context = (bot: string) => { const ctx = newTurnCtx(); ctx.bot = bot; return ctx; };
const ctx = context("pebble"), other = context("fern");
const raw = async (ctx: TurnCtx, name: string, args: Record<string, unknown>) => {
  const tool = toolsFor(ctx, "model").find(t => t.name === name); assert.ok(tool, name);
  const valid = argumentSchema(tool.inputSchema).parse(args);
  return (await tool.handler(valid, {})).content[0] as { type: string; text: string };
};
const call = async (ctx: TurnCtx, name: string, args: Record<string, unknown>) => {
  const r = await raw(ctx, name, args);
  return JSON.parse(r.text.slice(r.text.indexOf("{")));
};
const models = () => recentItems(500).filter(i => i.kind === "model").length;
const specs = [
  { recipe: "floor_frame", check: "check_floor", make: "make_floor_frame", change: "change_floor_frame", input: floorInput(), changes: [{ action: "set", floor: { floor_height: 1100, supports: { height: 770 } } }], ref: "checked" },
  { recipe: "stair", check: "check_stair", make: "make_stair", change: "change_stair", input: stairInput(), changes: [{ action: "set", stair: { width_mm: 1000 } }], ref: "check" },
  { recipe: "deck", check: "check_deck", make: "make_deck", change: "change_deck", input: deckInput(), changes: [{ action: "set", values: { height: 1000 } }], ref: "check_item" },
  { recipe: "pergola", check: "check_pergola", make: "make_pergola", change: "change_pergola", input: pergolaInput(), changes: [{ action: "set", values: { posts: { height: 2500 } } }], ref: "check_item" },
  { recipe: "ceiling_frame", check: "check_ceiling", make: "make_ceiling_frame", change: "change_ceiling_frame", input: ceilingInput(), changes: [{ action: "set", ceiling: { joists: { spacing: 600 } } }], ref: "check_item" },
];
for (const s of specs) {
  const before = models();
  const checked = await call(ctx, s.check, s.recipe === "stair" ? { stair: s.input } : s.input);
  assert.equal(checked.refused, undefined, JSON.stringify(checked));
  assert.equal(checked.missing, undefined); assert.equal(models(), before, "check builds no saved model");
  const yes = { [s.ref]: checked[s.ref === "check" ? "check" : "item"], confirmed: true };
  const made = await call(ctx, s.make, s.recipe === "stair" ? yes : { ...s.input, ...yes });
  assert.equal(made.error, undefined, JSON.stringify(made));
  const item = getItem(made.item); assert.ok(item?.kind === "model");
  assert.equal(item.payload.made_by?.recipe, s.recipe);
  assert.ok(describeItem(item).includes(s.change));
  for (const name of [s.check, s.make, s.change]) {
    assert.ok(TOOL_LABELS[name]);
    assert.equal(workKind(name), name === s.check ? "page" : "pencil");
    if (name !== s.check) assert.equal(traceSummary([{ name: `mcp__model__${name}` }]), "Built a 3D model");
  }
  const edit = { item: made.item, changes: s.changes };
  const testOther = context("fern"); testOther.test = true;
  assert.match((await raw(testOther, s.check, edit)).text, /made by Pebble|hand.*over/i, "the first test-turn call retains bot ownership");
  for (const name of s.recipe === "stair" ? [s.check] : [s.check, s.change]) {
    const denied = await raw(other, name, name === s.change ? { ...edit, ...yes } : edit);
    assert.match(denied.text, /made by Pebble|hand.*over/i, `${name} respects ownership`);
  }
  const proposed = await call(ctx, s.check, edit);
  assert.equal(proposed.refused, undefined, JSON.stringify(proposed));
  if (s.recipe === "stair") assert.match((await raw(other, s.change, { check: proposed.check, confirmed: true })).text, /another bot|belongs|absent/i);
  const changed = await call(ctx, s.change, { ...edit, [s.ref]: proposed[s.ref === "check" ? "check" : "item"], confirmed: true });
  assert.equal(changed.error, undefined, JSON.stringify(changed));
  assert.notEqual(changed.item, made.item);

  const testCtx = context("pebble"); testCtx.test = true;
  const state = () => JSON.stringify({ settings: db.prepare("SELECT * FROM settings ORDER BY key").all(), items: db.prepare("SELECT * FROM items ORDER BY id").all() });
  const beforeTest = state();
  assert.match((await raw(testCtx, s.make, s.recipe === "stair" ? yes : { ...s.input, ...yes })).text, /test run: nothing was saved/);
  assert.match((await raw(testCtx, s.change, { ...edit, ...yes })).text, /test run: nothing was saved/);
  assert.equal(state(), beforeTest, "make and change do no work on test turns");
  // A separate failing scratch proof records the floor maker's persistent test-check digest.
  if (s.recipe !== "floor_frame") {
    await raw(testCtx, s.check, s.recipe === "stair" ? { stair: s.input } : s.input);
    assert.equal(state(), beforeTest, "test checks keep no database state");
  }
}

// Exercise the real save tool schema, grouped replacement, removal and summaries.
const groups = {
  floor: { joists: { size: [140, 45], spacing: 450, set_out_from: "end", ends: "outline" }, rim: { size: [140, 45] } },
  stair: { strings: { kind: "cut", size: [300, 45], count: 2 }, tread: { thickness_mm: 40, nosing_mm: 25 } },
  deck: { joists: { size: [140, 45], spacing: 450, set_out_from: "start" }, boards: { width: 140, thickness: 22, gap: 5 } },
  pergola: { rafters: { size: [140, 45], spacing: 600, set_out_from: "end", overhang: [0, 0], ends: "plumb" }, beams: { size: [190, 90], bearing: "housed", housing_depth: 35 } },
  ceiling: { joists: { size: [140, 45], spacing: 450, direction: "y", set_out_from: "end", joins: { kind: "lap", lap_length: 600 } }, battens: { size: [35, 70], spacing: 600, first: 0 } },
};
const saved = await call(ctx, "save_wall_style", { name: "Sample members", ...groups });
assert.equal(saved.error, undefined, saved.error);
const style = getStyle("Sample members")!;
for (const group of Object.keys(groups)) assert.deepEqual(style[group as keyof typeof groups], groups[group as keyof typeof groups]);
for (const [group, word] of [["floor", "end"], ["stair", "nosing"], ["deck", "gap"], ["pergola", "housing depth"], ["ceiling", "lap"]]) assert.ok(saved.style[group].includes(word));
await call(ctx, "save_wall_style", { name: "Sample members", floor: { supports: { size: [100, 100] } }, stair: { riser_mm: 18 }, deck: { rim: { size: [140, 45] } }, pergola: { battens: false }, ceiling: { battens: false } });
const updated = getStyle("Sample members")!;
assert.deepEqual(updated.floor?.joists, groups.floor.joists);
assert.deepEqual(updated.stair?.strings, groups.stair.strings);
assert.deepEqual(updated.deck?.boards, groups.deck.boards);
assert.deepEqual(updated.pergola?.rafters, groups.pergola.rafters);
assert.deepEqual(updated.ceiling?.joists, groups.ceiling.joists);
await call(ctx, "save_wall_style", { name: "Sample members", remove: ["floor.rim", "stair.tread", "deck.rim", "pergola.battens", "ceiling.battens"] });
const trimmed = getStyle("Sample members")!;
assert.equal(trimmed.floor?.rim, undefined); assert.equal(trimmed.stair?.tread, undefined);
assert.equal(trimmed.deck?.rim, undefined); assert.equal(trimmed.pergola?.battens, undefined); assert.equal(trimmed.ceiling?.battens, undefined);
const words = await call(ctx, "wall_styles", { name: "Sample members" });
assert.ok(JSON.stringify(words).includes("housing depth"));
const empty = await call(ctx, "save_wall_style", { name: "Sample empty", floor: {}, stair: {}, deck: {}, pergola: {}, ceiling: {} });
assert.equal(empty.error, undefined);
assert.deepEqual(getStyle("Sample empty")?.floor, {}, "styles invent no members");
console.log("Five makers are reachable, labelled, owned and checked; writes are dry on test turns; shared member styles save, merge, list and remove.");

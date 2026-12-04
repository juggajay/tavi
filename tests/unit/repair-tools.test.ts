import "../isolate.js";
import assert from "node:assert/strict";
import { jointModel, modelTools } from "../../src/brain/modelTools.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { REPAIR_NAMES } from "../../src/shared/model3d/recipes/index.js";
import { endJob, patchJob, repairCases, slipJob } from "../fixtures/repair-joints.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import { labelPages } from "../../src/workshop/labels.js";

const turn = newTurn({ persist: false });
const tools = modelTools({ ...newTurnCtx(), turn });
const call = async (name: string, args: Record<string, unknown>) => {
  const result = await tools.find((t) => t.name === name)!.handler(args, {}) as { content: { text: string }[] };
  return JSON.parse(result.content[0].text);
};
const list = await call("repair_joints", {});
assert.deepEqual(list.map((r: { name: string }) => r.name), REPAIR_NAMES);
for (const row of list) assert.ok(row.source && row.needs.length && /engineer/.test(row.caution));
for (const type of REPAIR_NAMES) {
  const c = repairCases.find((c) => c.name === type);
  const params = c ? { ...endJob, ...c.params } : type === "repair_piecing_in" ? patchJob : slipJob;
  const a = jointModel(turn, { type, title: "Sample repair", members: [[120, 80]], params, by: "assistant" });
  assert.ok("item" in a, JSON.stringify(a));
  assert.ok(a.facts.repair?.cuts.length);
  const changes: Record<string, [string, number]> = { repair_stop_splayed: ["nib", 25], repair_tabled: ["table_length", 70], repair_halved: ["lap_depth", 55], repair_bladed: ["blade_length", 50], repair_post_foot: ["nib", 25], repair_piecing_in: ["patch_length", 180], repair_slip_tenon: ["projection", 45], repair_tenoned_end: ["tenon_width", 44] };
  const [key, value] = changes[type];
  const b = jointModel(turn, { type, title: "Sample repair revised", replaces: a.item.id, params: { [key]: value } });
  assert.ok("item" in b, JSON.stringify(b));
  const old = a.item.payload.made_by!.params, changed = b.item.payload.made_by!.params;
  assert.equal(changed[key], value);
  for (const [k, v] of Object.entries(old)) if (k !== key) assert.equal(changed[k], v, `${type}: keeps ${k}`);
  assert.deepEqual(b.item.payload.parts.map((p) => p.id), a.item.payload.parts.map((p) => p.id));
  assert.equal(b.item.payload.design?.by, "assistant", "a size change preserves who chose the detail");
  assert.deepEqual([...b.rules].sort(), a.rules.filter((r) => !(key === "lap_depth" && r === "repair_half")).sort(), "unchanged source proportions are kept");
  const cut = makeCutList(a.item.payload, "Sample repair");
  assert.ok(cut);
  const newRow = cut.rows.find((r) => r.name === "NEW PIECE")!;
  assert.ok(newRow, "new timber has its own buying row");
  assert.equal(newRow.length, a.facts.repair!.new_timber_length_mm);
  const labels = labelPages(cut, "medium", "04.12.26");
  assert.ok(labels.length > 0);
}
const result = await call("joint_model", { type: "repair_stop_splayed", title: "Sample beam repair", members: [[120, 80]], params: { ...endJob, nib: 20 }, by: "assistant" });
assert.equal(result.repair.new_timber_length_mm, 560);
assert.equal(result.assumed.joint_length, 360);
assert.equal(result.sizes_note, "Sizes retained for rebuilding include inactive explicit options; repair gives the active cuts and sizes.");
assert.match(result.why.join(" "), /New Forest/);
const longer = await call("joint_model", { type: "repair_stop_splayed", title: "Sample changed blank", replaces: result.item, params: { new_length: 600 } });
assert.equal(longer.repair.new_timber_length_mm, 600);
assert.equal(longer.repair.sound_boundary_mm, 240);
assert.equal(longer.sizes_used.nib, 20);

for (const [type, detail, off, on, firstCut] of [
  ["repair_stop_splayed", { ...endJob, nib: 20, under_squinted: true, squint_ratio: 4 }, { under_squinted: false }, { under_squinted: true }, 205],
  ["repair_halved", { ...endJob, halving: "edge", ends: "under_squinted", squint_ratio: 4 }, { ends: "square" }, { ends: "under_squinted" }, 215],
] as const) {
  const original = jointModel(turn, { type, title: "Sample inclined ends", members: [[120, 80]], params: detail });
  assert.ok("item" in original, JSON.stringify(original));
  const disabled = jointModel(turn, { type, title: "Sample square ends", replaces: original.item.id, params: off });
  assert.ok("item" in disabled, JSON.stringify(disabled));
  assert.equal(disabled.item.payload.made_by!.params.squint_ratio, 4);
  assert.ok(!disabled.rules.includes("repair_squint"), "a dormant value is kept for rebuilding but does not label the active detail");
  const restored = jointModel(turn, { type, title: "Sample restored ends", replaces: disabled.item.id, params: on });
  assert.ok("item" in restored, JSON.stringify(restored));
  // Stop: 200+20/4=205. Lap: 200+(120/2)/4=215, rather than the default ratio 2 giving 230.
  assert.equal(restored.item.payload.made_by!.params.squint_ratio, 4);
  assert.equal(restored.facts.repair!.cuts[0].from_datum_mm, firstCut);
  assert.deepEqual(restored.item.payload.parts, original.item.payload.parts);
}
// The same preservation rule applies to dormant blade sizes and patch tapers.
for (const [type, detail, off, on] of [
  ["repair_halved", { ...endJob, halving: "edge", ends: "bridled", blade_length: 40, blade_thickness: 24 }, { ends: "square" }, { ends: "bridled" }],
  ["repair_piecing_in", { ...patchJob, ends: "dovetailed", end_ratio: 4 }, { ends: "square" }, { ends: "dovetailed" }],
] as const) {
  const original = jointModel(turn, { type, title: "Sample conditional sizes", members: [[120, 80]], params: detail });
  assert.ok("item" in original, JSON.stringify(original));
  const disabled = jointModel(turn, { type, title: "Sample square option", replaces: original.item.id, params: off });
  assert.ok("item" in disabled, JSON.stringify(disabled));
  const restored = jointModel(turn, { type, title: "Sample restored option", replaces: disabled.item.id, params: on });
  assert.ok("item" in restored, JSON.stringify(restored));
  // Blade cheeks (80-24)/2=28; patch taper 40/4=10. Restoring must reproduce all original cuts exactly.
  assert.deepEqual(restored.item.payload.parts, original.item.payload.parts);
}
for (const option of [
  { selector: "fixing", values: { fixing: "peg", fixing_diameter: 12, fixing_at: 300, fixing_across: 40, fixing_length: 120, fixing_count: 2, fixing_spacing: 140 } },
  { selector: "key", values: { key: "key", key_at: 370, key_length: 20, key_depth: 30, key_level: 45 } },
  { selector: "key", values: { key: "wedges", key_at: 370, key_length: 20, key_depth: 30, key_level: 45, wedge_ratio: 8 } },
]) {
  const plain = jointModel(turn, { type: "repair_stop_splayed", title: "Sample plain repair", members: [[120, 80]], params: { ...endJob, nib: 20 } });
  assert.ok("item" in plain);
  const original = jointModel(turn, { type: "repair_stop_splayed", title: "Sample accessory", members: [[120, 80]], params: { ...endJob, nib: 20, ...option.values } });
  assert.ok("item" in original, JSON.stringify(original));
  const removed = jointModel(turn, { type: "repair_stop_splayed", title: "Sample accessory removed", replaces: original.item.id, params: { [option.selector]: "none" } });
  assert.ok("item" in removed, JSON.stringify(removed));
  // Removing any accessory restores two original timber solids and the same 200+3*120=560 mm blank.
  assert.equal(removed.facts.repair!.new_timber_length_mm, 560);
  assert.deepEqual(removed.item.payload.parts, plain.item.payload.parts);
  const contradictory = jointModel(turn, { type: "repair_stop_splayed", title: "Sample conflicting sizes", replaces: original.item.id,
    params: { [option.selector]: "none", [option.selector === "fixing" ? "fixing_diameter" : "key_depth"]: 12 } });
  assert.ok("error" in contradictory);
  assert.match(contradictory.error, /request a fixing|request a key or wedges/);
}
// Seeded rebuild audit: vary the surveyed section, ratios and accessory sizes instead of only the selector.
{
  let seed = 0xdec412, roundTrips = 0, removals = 0;
  const rand = (lo: number, hi: number) => lo + ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % (hi - lo + 1));
  for (let i = 0; i < 16; i++) {
    const D = rand(80, 200), W = rand(50, 120), cut = rand(100, 300), ratio = rand(3, 8);
    const base = { member: "beam", end: i % 2 ? "start" : "end", cut_out: cut, sound_length: 2000 };
    for (const [type, detail, off, on] of [
      ["repair_stop_splayed", { ...base, nib: D / 5, under_squinted: true, squint_ratio: String(ratio) }, { under_squinted: false }, { under_squinted: true }],
      ["repair_halved", { ...base, halving: "edge", ends: "under_squinted", squint_ratio: ratio }, { ends: "square" }, { ends: "under_squinted" }],
      ["repair_halved", { ...base, halving: "edge", ends: "bridled", blade_length: D / 3, blade_thickness: W / 3 }, { ends: "square" }, { ends: "bridled" }],
      ["repair_piecing_in", { ...patchJob, patch_width: W / 2, patch_depth: D / 4, ends: "dovetailed", end_ratio: ratio }, { ends: "square" }, { ends: "dovetailed" }],
    ] as const) {
      const original = jointModel(turn, { type, title: "Sample seeded detail", members: [[D, W]], params: detail });
      assert.ok("item" in original, JSON.stringify(original));
      const disabled = jointModel(turn, { type, title: "Sample seeded square", replaces: original.item.id, params: off });
      assert.ok("item" in disabled, JSON.stringify(disabled));
      const restored = jointModel(turn, { type, title: "Sample seeded restored", replaces: disabled.item.id, params: on });
      assert.ok("item" in restored, JSON.stringify(restored));
      assert.deepEqual(restored.item.payload.parts, original.item.payload.parts);
      // Stop setback=(D/5)/ratio; halved setback=(D/2)/ratio. The patch's full blank stays 160.
      if ("squint_ratio" in detail) assert.equal(restored.facts.repair!.cuts[0].from_datum_mm,
        cut + (type === "repair_stop_splayed" ? D / 5 : D / 2) / ratio);
      assert.equal(restored.facts.repair!.new_timber_length_mm, type === "repair_piecing_in" ? 160 : cut + 3 * D);
      roundTrips++;
    }
    for (const option of [
      { selector: "fixing", values: { fixing: "peg", fixing_at: cut + D, fixing_diameter: W / 8, fixing_across: W / 2, fixing_length: D } },
      { selector: "key", values: { key: "wedges", key_at: cut + 1.5 * D - D / 20, key_length: D / 10, key_level: D * 0.3, key_depth: D * 0.4, wedge_ratio: 40 * W / D } },
    ]) {
      const original = jointModel(turn, { type: "repair_stop_splayed", title: "Sample seeded accessory", members: [[D, W]], params: { ...base, nib: D / 5, ...option.values } });
      assert.ok("item" in original, JSON.stringify(original));
      const removed = jointModel(turn, { type: "repair_stop_splayed", title: "Sample seeded removal", replaces: original.item.id, params: { [option.selector]: "none" } });
      assert.ok("item" in removed, JSON.stringify(removed));
      // Two timber parts, full new blank cut+3D; accessories and their cuts are gone.
      assert.equal(removed.item.payload.parts.length, 2);
      assert.equal(removed.facts.repair!.new_timber_length_mm, cut + 3 * D);
      assert.equal(removed.item.payload.parts[0].cuts!.length, 1);
      assert.equal(removed.item.payload.parts[1].cuts!.length, 1);
      removals++;
    }
  }
  console.log(`repair rebuild audit seed=0xdec412: ${roundTrips} round trips and ${removals} removals passed`);
}
console.log("repair tools: discovery, facts, replacement, cut lists and labels passed");

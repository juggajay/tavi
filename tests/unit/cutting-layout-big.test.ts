// A whole lattice in one cutting layout (4 December 2026): a 124-slat lattice had to be laid out a layer at a time,
// because a layout took 120 pieces at most, and the owner was told to "buy double". It now takes 400, the most a lattice
// model has, and stays quick and proved; and the answer says what to buy for each way to cut (each length and how many,
// the total, the waste, the usable offcuts) as plain fields, worked out here, so the bot never adds them up itself.
// Made-up lattice and pieces; job sizes are timed and printed.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { MAX_LAYOUT_PIECES, optimise } from "../../src/shared/cutting/optimiser.js";
import { checkLayout } from "../../src/shared/cutting/checker.js";
import type { CuttingInput, Piece, Stock } from "../../src/shared/cutting/types.js";
import { MAX_LATTICE_PARTS } from "../../src/store/model.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { getItem } from "../../src/store/items.js";
import { makeLatticeModel } from "../../src/workshop/lattice-tools.js";
import { layoutInputs, planCutting, workshopTools } from "../../src/workshop/tools.js";
import { showLayout } from "../../src/workshop/layout.js";

assert.equal(MAX_LAYOUT_PIECES, MAX_LATTICE_PARTS, "a whole lattice model goes in one layout");

// 1. big jobs: about 30 lengths, 4 to 8 of each, from the common lengths 2.4 to 6.0 m; quick, and every layout proved
const buy: Stock[] = [2400, 3000, 3600, 4200, 4800, 5400, 6000].map((length, n) => ({ id: `buy-${n + 1}`, material: "cedar", thickness: 12, length, width: 25, count: 1, offcut: false, grain: "length" }));
function job(total: number): Piece[] {
  const out: Piece[] = [];
  for (let k = 0; out.length < total; k++) {
    const n = Math.min(4 + (k * 3) % 5, total - out.length), length = 160 + ((k % 30) * 73) % 2240;
    for (let i = 0; i < n; i++) out.push({ id: `${(k % 30) + 1}:${out.length + 1}`, mark: String((k % 30) + 1), length, width: 25, thickness: 12, material: "cedar", grain: "length" });
  }
  return out;
}
const times: string[] = [];
for (const total of [124, 250, MAX_LAYOUT_PIECES]) {
  const a: CuttingInput = { mode: "lengths", pieces: job(total), onHand: [], buy, blade: 3, trim: 0, allowTurning: false };
  const t0 = performance.now();
  const layouts = optimise(a);
  const ms = performance.now() - t0;
  times.push(`${total} pieces ${Math.round(ms)} ms`);
  assert.ok(ms < 10_000, `${total} pieces took ${Math.round(ms)} ms`);
  for (const l of layouts) {
    const checked = checkLayout(a, l);
    assert.ok(checked.ok, checked.problems.join("; "));
    assert.equal(l.claim, "a good layout", "only a complete search of a small job may say fewest possible");
  }
  // (the card takes it: one item, every stock piece drawn)
  const turn = newTurn({ persist: false });
  showLayout(turn, a, layouts[0], "Sample lattice");
  const card = getItem(turn.items[0]);
  assert.ok(card?.kind === "layout" && card.payload.boards.length === layouts[0].boards.length);
}
assert.throws(() => optimise({ mode: "lengths", pieces: job(MAX_LAYOUT_PIECES + 1), onHand: [], buy, blade: 3, trim: 0, allowTurning: false }), /Use 1 to 400 pieces/);
// sheets too: 250 panels from 2400 x 1200
{
  const sheet: Stock = { id: "buy-1", material: "ply", thickness: 18, length: 2400, width: 1200, count: 1, offcut: false, grain: "length" };
  const a: CuttingInput = { mode: "sheets", pieces: job(250).map((p, i) => ({ ...p, material: "ply", thickness: 18, length: 200 + (p.length % 700), width: 150 + (i % 5) * 50 })), onHand: [], buy: [sheet], blade: 3, trim: 10, allowTurning: false };
  const t0 = performance.now();
  const layouts = optimise(a);
  times.push(`250 sheet pieces ${Math.round(performance.now() - t0)} ms`);
  for (const l of layouts) assert.ok(checkLayout(a, l).ok);
  const turn = newTurn({ persist: false });
  showLayout(turn, a, layouts[0], "Sample panels");
  assert.equal(turn.items.length, 1);
}

// 2. a lattice of more than 120 slats from its model: one request for all its slats (not a layer at a time), with
//    what to buy in plain fields that agree with the proved layout
const turn = newTurn();
const ctx = { ...newTurnCtx(), turn };
const lat = makeLatticeModel(turn, { tag: "L", opening: { width: 2300, height: 2000 }, run_in: 30, slat: { width: 25, thickness: 12 }, centres: 50, set_out: "corner_to_corner", layers: 2 });
const slats = (getItem(lat.item) as Extract<ReturnType<typeof getItem>, { kind: "model" }>).payload.parts.length;
assert.ok(slats > 120 && slats <= MAX_LAYOUT_PIECES, `${slats} slats`);
const inputs = layoutInputs(turn, { item: lat.item, use_stock: false });
assert.equal(inputs.requests.length, 1, "one material and section: one request");
assert.equal(inputs.requests[0].pieces.length, slats, "every slat of both layers");
const t0 = performance.now();
const plan = planCutting(ctx, { item: lat.item, use_stock: false });
times.push(`the ${slats}-slat lattice through the tool ${Math.round(performance.now() - t0)} ms`);
assert.ok(Array.isArray(plan), JSON.stringify(plan).slice(0, 300));
const group = plan[0];
assert.equal(group.buying.length, group.alternatives.length);
group.buying.forEach((b, i) => {
  const layout = group.alternatives[i];
  assert.equal(b.layout, layout.id);
  assert.equal(b.option, layout.aim);
  assert.equal(b.pieces, slats);
  const lengths = b.buy as { length_mm: number; count: number }[];
  const bought = layout.boards.filter((x) => x.source === "buy");
  assert.equal(b.bought_count, bought.length);
  assert.equal(lengths.reduce((n, x) => n + x.count, 0), bought.length, "each length and how many add up to what's bought");
  for (const x of lengths) assert.equal(x.count, bought.filter((s) => s.stock.length === x.length_mm).length);
  assert.equal(b.bought_total, `${bought.reduce((n, s) => n + s.stock.length, 0) / 1000} m`);
  assert.equal(b.waste_percent, Math.round(layout.wastePercent * 10) / 10);
  assert.equal((b.usable_offcuts as { count: number }[]).reduce((n, o) => n + o.count, 0), layout.offcuts.length);
  assert.equal("section_mm" in b ? b.section_mm : "", "12 × 25");
  assert.match(b.in_words, /^Buy \d+ × \d+(, \d+ × \d+)* \(\d+ lengths, [\d.]+ m\) of pine 12 × 25; [\d.]+% left as offcuts, trims and blade waste; (\d+ usable offcuts|no usable offcuts)\.$/);
});
// through the tool: the buying first, then a line per stock piece for each way (the cutting trees stay on the cards and
// in the kept layout), small enough to read; its layout ids are the kept ones
const tool = workshopTools(ctx).find((t) => t.name === "cutting_layout")!;
const text = ((await tool.handler({ item: lat.item, use_stock: false }, {})) as { content: { text: string }[] }).content[0].text;
const said = JSON.parse(text) as { buying: { layout: string; in_words: string }[]; alternatives: { id: string; stock: string[] }[] }[];
assert.deepEqual(Object.keys(said[0]).slice(0, 2), ["mode", "buying"]);
assert.ok(text.length < 20_000, `${Math.round(text.length / 1024)} KB`);
assert.deepEqual(said[0].buying.map((b) => b.layout), said[0].alternatives.map((l) => l.id));
const boards = said[0].alternatives[0].stock;
assert.equal(boards.reduce((n, l) => n + l.split(": ")[1].split(", ").length, 0), slats, "every slat on a stock line");
assert.match(boards[0], /^Stock 1, buy 12 × 25 × \d+: \d+ at [\d.]+(, \d+ at [\d.]+)*$/);
times.push(`its answer ${Math.round(text.length / 1024)} KB`);
// the tool says the totals come from the answer, never summed by the bot
const description = tool.description;
assert.match(description, /up to 400 pieces/);
assert.match(description, /never add them up yourself or with a command/);
console.log(`Big cutting layouts, proved: ${times.join("; ")}.`);

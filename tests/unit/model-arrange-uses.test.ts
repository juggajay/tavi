// The other tools that read a model, on an arrangement of 120 parts plus its base: a cut list across every piece (the
// base left out, alike parts sharing one mark), labels, a proved cutting layout, line drawings, the shape checks (only
// between pieces, naming them), the 3D file Blender reads; and how long building and checking take at about 100 and
// 400 parts. The panels are made up.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { buildModel } from "../../src/shared/model3d/build.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import { modelFiles } from "../../src/shared/model3d/glb.js";
import { modelLineViews } from "../../src/render/look.js";
import { arrangeModels } from "../../src/workshop/arrange.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import { labelPages } from "../../src/workshop/labels.js";
import { layoutInputs } from "../../src/workshop/tools.js";
import { provedLayouts } from "../../src/workshop/layout.js";
import { newTurn } from "../../src/brain/turn.js";
import { createItem, getItem } from "../../src/store/items.js";
import type { Item, ModelPart, ModelPayload } from "../../src/shared/protocol.js";

type Model = Extract<Item, { kind: "model" }>;
/** A made-up panel: two rails, n notched uprights spread evenly, and rows of blocks between them. */
function panel(length: number, n: number, rows: number): ModelPayload {
  const parts: ModelPart[] = [{ id: "bottom", name: "Bottom rail", material: "pine", stock: { type: "box", size: [length, 90, 45] } }, { id: "top", name: "Top rail", material: "pine", stock: { type: "box", size: [length, 90, 45] }, at: [0, 0, 2355] }];
  const xs = Array.from({ length: n }, (_, i) => (i * (length - 45)) / (n - 1));
  xs.forEach((x, i) => parts.push({ id: `u${i}`, name: `Upright ${i + 1}`, material: "pine", stock: { type: "box", size: [45, 90, 2310] }, at: [x, 0, 45], cuts: [{ type: "box", size: [47, 20, 30], at: [-1, -1, 300] }] }));
  for (let r = 0; r < rows; r++) xs.slice(1).forEach((x, i) => parts.push({ id: `b${r}-${i}`, name: `Block ${i + 1}`, material: "pine", stock: { type: "box", size: [x - xs[i] - 45, 90, 45] }, at: [xs[i] + 45, 0, 22.5 + ((r + 1) * 2310) / (rows + 1)] }));
  return { parts };
}
const ms = (t0: number) => Math.round(performance.now() - t0);
const turn = newTurn({ persist: false });
const save = (title: string, payload: ModelPayload) => createItem(turn, { kind: "model", title, payload }) as Model;
const sides = [["Front", 6000, [0, 0], 0], ["Left", 3910, [0, 90], 90], ["Back", 5910, [90, 3910], 180], ["Right", 3820, [5910, 90], 270]] as const;
const pieces = sides.map(([name, length, at, t]) => ({ item: save(`Panel ${name}`, panel(length, 10, 2)).id, name, at, turn: t }));
let t0 = performance.now();
const made = arrangeModels(turn, { title: "Four panels", base: { length: 6000, width: 4000 }, pieces });
const arrangeMs = ms(t0);
const set = getItem(made.item) as Model;
assert.equal(set.payload.parts.length, 121);
assert.equal(made.check, "No pieces overlap and nothing hangs past the base.");

// Cut list: every piece's parts, not the base; alike parts in different pieces share one mark.
t0 = performance.now();
const list = makeCutList(set.payload, set.title);
const cutMs = ms(t0);
assert.equal(list.pieces, 120);
assert.ok(!list.rows.some((r) => r.material === "concrete"), "the base is not in the cut list");
assert.equal(list.rows.find((r) => r.name === "UPRIGHT")!.quantity, 40, "the uprights of all four share one mark");
assert.equal(list.rows.reduce((n, r) => n + r.quantity, 0), 120);
// Labels: one for every piece, over as many sheets as it takes.
const pages = labelPages(list, "small", "2026-12-03");
assert.equal(pages.length, Math.ceil(120 / 21));
assert.equal(pages.reduce((n, p) => n + p.labels.length, 0), 120);
// A cutting layout from the whole arrangement, proved by the separate checker.
t0 = performance.now();
const { requests } = layoutInputs(turn, { item: set.id, use_stock: false });
const layouts = requests.map((input) => provedLayouts(input));
const layoutMs = ms(t0);
assert.equal(requests.reduce((n, r) => n + r.pieces.length, 0), 120);
assert.ok(layouts.every((l) => l.length > 0));
// Line drawings (what look_at_model draws without an app): every view has the pieces in it.
t0 = performance.now();
const drawn = modelLineViews(set.payload, ["front", "iso"]);
const lineMs = ms(t0);
assert.equal(drawn.length, 2);
for (const p of drawn) assert.doesNotMatch(p.svg, /NaN|Infinity|No solid parts/);
// The checks: nothing between the pieces here; the base and the pieces' own parts are not re-checked.
t0 = performance.now();
const facts = checkModel(set.payload);
const checkMs = ms(t0);
assert.deepEqual([facts.clashes, facts.floating, facts.errors], [[], [], []]);
assert.equal(facts.parts.length, 121);
// Two pieces pushed into each other: the clash names each part with its piece.
const pushed = getItem(arrangeModels(turn, { title: "Pushed", pieces: [pieces[0], { ...pieces[1], at: [0, 60] }] }).item) as Model;
const clash = checkModel(pushed.payload);
assert.ok(clash.clashes.length > 0);
assert.ok(clash.clashes.every((c) => / in (Front|Left)$/.test(c.a) && / in (Front|Left)$/.test(c.b) && c.a.endsWith("Front") !== c.b.endsWith("Front")), JSON.stringify(clash.clashes[0]));
assert.match(clash.errors.join(" "), /in Front and the .* in Left overlap|in Left and the .* in Front overlap/);
// Without an app, look_at_model draws an arrangement from the top and three-quarter, the two that show where pieces sit.
assert.deepEqual(modelLineViews(pushed.payload).map((p) => p.view), ["top", "iso"]);
// More than 99 different parts: a part number of three figures gets a wider circle in the line drawings.
const rows = [0, 1, 2, 3].map((k) => ({ item: save(`Row ${k + 1}`, { parts: Array.from({ length: 26 }, (_, i) => ({ id: `b${i}`, name: `Block ${k}-${i}`, material: "plain" as const, stock: { type: "box" as const, size: [100 + i * 4 + k, 80, 50] as [number, number, number] }, at: [i * 400, 0, 0] as [number, number, number] })) }).id, at: [0, k * 600] }));
const many = getItem(arrangeModels(turn, { title: "Many", pieces: rows }).item) as Model;
const svg = modelLineViews(many.payload, ["top"])[0].svg;
assert.match(svg, /<circle[^>]*r="16"[^>]*\/>\n<text[^>]*>1\d\d<\/text>/, "a three-figure number in a wider circle");
assert.match(svg, /<circle[^>]*r="12"[^>]*\/>\n<text[^>]*>\d\d?<\/text>/, "one or two figures as before");
// The 3D file Blender reads (renders, the blend and usdz files): every part, at its place.
t0 = performance.now();
const files = modelFiles(set.payload, set.title);
const fileMs = ms(t0);
assert.equal(files.json.parts.length, 121);
assert.ok(files.glb.byteLength > 100_000);
assert.deepEqual(files.json.bbox.max.map((v) => Math.round(v * 1000)), [6000, 4000, 2400], "metres, as glTF wants");

// How long: about 100 parts (four panels of 23 and the base) and 400 (sixteen of 25).
const timing = (payload: ModelPayload) => {
  let t = performance.now();
  buildModel(payload);
  const build = ms(t);
  t = performance.now();
  buildModel(payload, { mesh: true });
  const mesh = ms(t);
  t = performance.now();
  checkModel(payload);
  return { parts: payload.parts.length, build, mesh, check: ms(t) };
};
const small = sides.map(([name, length, at, t]) => ({ item: save(`Small ${name}`, panel(length, 8, 2)).id, name, at, turn: t }));
const hundred = timing((getItem(arrangeModels(turn, { title: "About 100", base: { length: 6000, width: 4000 }, pieces: small.map((p) => ({ ...p })) }).item) as Model).payload);
const tall = save("Tall", panel(2000, 3, 10));
t0 = performance.now();
const big = getItem(arrangeModels(turn, { title: "Sixteen", pieces: Array.from({ length: 16 }, (_, i) => ({ item: tall.id, name: `Panel ${i + 1}`, at: [(i % 4) * 2500, Math.floor(i / 4) * 1000] })) }).item) as Model;
const bigArrangeMs = ms(t0);
const four = timing(big.payload);
assert.equal(four.parts, 400);
// A cutting layout takes 400 pieces (it took 120 before 4 December): these 400 go in one request; past 400 it says, in
// one sentence, to ask on one piece's own model.
assert.equal(layoutInputs(turn, { item: big.id, use_stock: false }).requests.reduce((n, r) => n + r.pieces.length, 0), 400);
const bigger = getItem(arrangeModels(turn, { title: "Seventeen", pieces: Array.from({ length: 17 }, (_, i) => ({ item: tall.id, name: `Panel ${i + 1}`, at: [(i % 5) * 2500, Math.floor(i / 5) * 1000] })) }).item) as Model;
assert.throws(() => layoutInputs(turn, { item: bigger.id, use_stock: false }), /^Error: That arrangement has 425 pieces to cut and a cutting layout takes 400 at most, so ask for that on one piece's own model, such as Panel 1 \(item itm_\w+\)\.$/);
assert.equal(hundred.parts, 97);
assert.ok(four.check < 20_000 && four.build < 20_000, JSON.stringify(four));
console.log(`Arrangement uses: 121 parts: arranged ${arrangeMs} ms, cut list ${cutMs} ms, cutting layout ${layoutMs} ms, line drawings ${lineMs} ms, checks ${checkMs} ms, Blender file ${fileMs} ms. ` +
  `About 100 parts: build ${hundred.build} ms, with meshes ${hundred.mesh} ms, checks ${hundred.check} ms. 400 parts: arranged ${bigArrangeMs} ms, build ${four.build} ms, with meshes ${four.mesh} ms, checks ${four.check} ms.`);

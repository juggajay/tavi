import "../isolate.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeRevision } from "../../src/drawings/shop.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { analyseParts } from "../../src/shared/drawing/parts.js";
import { applyDesign, findAllJoints } from "../../src/shared/drawing/joints.js";
import { materialSaid } from "../../src/shared/drawing/sheets.js";
import { slatFamilies, slatSchedule } from "../../src/shared/drawing/slats.js";
import { recordJoint } from "../../src/brain/shopTools.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { createItem, getItem, updateItem } from "../../src/store/items.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import { labelPages } from "../../src/workshop/labels.js";
import { planCutting } from "../../src/workshop/tools.js";
import { makeLattice } from "../../src/workshop/lattice.js";
import { makeWallFrame } from "../../src/workshop/wall-frame.js";
import type { Item, ModelPart, ModelPayload, Solid, Vec3 } from "../../src/shared/protocol.js";

type Model = Extract<Item, { kind: "model" }>;
const rail = (id: string, name: string, y: number): ModelPart => ({ id, name, material: "pine", stock: { type: "box", size: [680, 24, 84] }, at: [0, y, 0] });
const issue = (model: ModelPayload, materials: Record<string, string> = { all: "Cedar" }, modelItem: string | null = null) =>
  makeRevision({ model, modelItem, title: "Sample screen", project: "Sample", client: "Sample", materials, persist: false });
const analyse = (model: ModelPayload) => analyseParts(model, buildModel(model));
const tableWords = (set: Awaited<ReturnType<typeof issue>>["set"]) => set.sheets.flatMap((s) => s.prims.flatMap((p) => p.t === "text" && p.layer === "TABLES" ? [p.s] : []));
const quantities = (parts: ModelPart[]) => analyse({ parts }).marks.map((m) => m.qty).sort((a, b) => a - b);

// Bake a signed axis permutation and offset into the solids, independently of part placement.
// All these fixtures use unrotated boxes; their copies also exercise part.rot separately.
function remap(s: Solid, axes: Vec3, signs: Vec3, offset: Vec3): Solid {
  const point = (p: Vec3): Vec3 => axes.map((a, i) => signs[i] * p[a] + offset[i]) as Vec3;
  const origin = s.at ?? [0, 0, 0];
  if (s.type === "box") {
    const a = point(origin), b = point(origin.map((x, i) => x + s.size[i]) as Vec3);
    return { type: "box", at: a.map((x, i) => Math.min(x, b[i])) as Vec3, size: a.map((x, i) => Math.abs(x - b[i])) as Vec3 };
  }
  if (s.type === "cyl") {
    const ai = "xyz".indexOf(s.axis), outputAxis = axes.indexOf(ai);
    const at = point(origin);
    if (signs[outputAxis] < 0) at[outputAxis] -= s.h;
    return { ...s, at, axis: "xyz"[outputAxis] as "x" | "y" | "z" };
  }
  const [u, v, e] = s.plane === "xy" ? [0, 1, 2] : s.plane === "xz" ? [0, 2, 1] : [1, 2, 0];
  const outE = axes.indexOf(e), plane = outE === 0 ? "yz" : outE === 1 ? "xz" : "xy";
  const planeAxes = [0, 1, 2].filter((a) => a !== outE);
  const at: Vec3 = [0, 0, 0];
  at[outE] = point(origin)[outE] - (signs[outE] < 0 ? s.depth : 0);
  const points = s.points.map(([a, b]): [number, number] => {
    const p = [...origin] as Vec3;
    p[u] += a; p[v] += b;
    const q = point(p);
    return [q[planeAxes[0]], q[planeAxes[1]]];
  });
  // Change the first corner and winding too (a concave cap then gets different triangles).
  return { ...s, plane, at, points: [...points.slice(2), ...points.slice(0, 2)].reverse() };
}
function copy(part: ModelPart, id: string, axes: Vec3 = [0, 1, 2], signs: Vec3 = [1, 1, 1], offset: Vec3 = [0, 0, 0]): ModelPart {
  return { ...part, id, stock: remap(part.stock, axes, signs, offset), cuts: part.cuts?.map((s) => remap(s, axes, signs, offset)).reverse() };
}

test("45 degree maker lattice keeps the HEAD quantities in a rectangular opening", () => {
  const made = makeLattice({ tag: "Sample", opening: { width: 2370, height: 2020 }, run_in: 20,
    slat: { width: 25, thickness: 12 }, centres: 50, angle: 45, set_out: "from_point",
    // Half a spacing measured along the bottom, to the right of the opening's centre.
    point: [2370 / 2 + 25 / Math.sin(Math.PI / 4), 2020 / 2], layers: 2 });
  assert.ok(!("error" in made));
  // Recorded by running git show HEAD's analyseParts in tests/.tmp beside the working version.
  const marks = analyse(made.payload).marks;
  assert.deepEqual(marks.map((m) => m.qty), [8, ...Array(29).fill(4)]);
  assert.deepEqual(marks.map((m) => m.first.L), [2938.28, 2924.524, ...Array.from({ length: 28 }, (_, i) => 2835.767 - i * 100)].map((n) => Math.round(n * 1000) / 1000));
});

test("maker wall has one mark for its thirteen plain studs and one for its two end studs", () => {
  const made = makeWallFrame({ tag: "Sample", length: 6000, height: 2700, start: { meets: "free" }, end: { meets: "free" },
    style: { name: "Sample", studs: [90, 45], spacing: 450, set_out_from: "start", bottom_plates: { count: 1, thickness: 45 },
      top_plates: { count: 2, thickness: 45 }, noggings: { rows: 0 }, corners: { free: 1 } } });
  assert.ok(!("error" in made));
  const studs = made.payload.parts.filter((p) => /stud/i.test(p.name));
  assert.equal(studs.length, 15);
  // (the two end studs carry their own name, so they keep their own number; the thirteen plain studs share one)
  assert.deepEqual(quantities(studs), [2, 13]);
});

test("legs placed by at or stock.at and turned copies have quantity four", () => {
  const leg: ModelPart = { id: "leg0", name: "Leg", material: "pine", stock: { type: "box", size: [42, 42, 730] },
    cuts: [{ type: "box", size: [10, 12, 24], at: [0, 7, 90] }, { type: "cyl", r: 4, h: 42, axis: "y", at: [24, 0, 630] }] };
  assert.deepEqual(quantities([
    { ...leg, at: [0, 0, 0] }, { ...leg, id: "leg1", at: [900, 0, 0], rot: [0, 0, 90] },
    copy(leg, "leg2", [0, 1, 2], [1, 1, 1], [100, 250, 40]),
    { ...copy(leg, "leg3", [0, 1, 2], [1, 1, 1], [-300, 450, 70]), rot: [180, 0, 0] },
  ]), [4]);
});

test("mirror pair, prism corner order, and cut order do not change identity", () => {
  const shaped: ModelPart = { id: "left", name: "Left bracket", material: "pine",
    stock: { type: "prism", plane: "xz", depth: 22, points: [[0, 0], [420, 0], [420, 85], [260, 85], [260, 60], [0, 60]] },
    cuts: [{ type: "cyl", axis: "y", at: [90, 0, 30], r: 5, h: 22 }, { type: "box", size: [20, 9, 18], at: [330, 0, 67] }] };
  const right = { ...copy(shaped, "right", [0, 1, 2], [-1, 1, 1], [420, 0, 0]), name: "Right bracket" };
  assert.deepEqual(quantities([shaped, right]), [2]);
  assert.deepEqual(quantities([shaped, copy(shaped, "reordered")]), [2]);
});

test("two reversed comb layers share their finished solid despite source offsets", () => {
  const board: ModelPart = { id: "layer0", name: "Layer", material: "ply", stock: { type: "box", size: [910, 12, 660] },
    cuts: Array.from({ length: 8 }, (_, i) => ({ type: "box", size: [28, 12, 520], at: [54 + i * 104, 0, 140] })) };
  assert.deepEqual(quantities([board, { ...copy(board, "layer1", [0, 1, 2], [-1, -1, 1], [1050, 12, 70]), rot: [0, 0, 180], at: [0, 24, 0] }]), [2]);
});

test("finished geometry ignores removed stock and irrelevant cuts, with rounded coordinates", () => {
  const plain = rail("plain", "Rail", 0);
  const longer: ModelPart = { ...plain, id: "trimmed", stock: { type: "box", size: [710, 24, 84] }, cuts: [
    { type: "box", size: [35, 30, 90], at: [680, -3, -3] }, { type: "box", size: [20, 10, 10], at: [900, 0, 0] }] };
  assert.deepEqual(quantities([plain, longer]), [2]);
  const tiny: ModelPart = { ...plain, id: "tiny", stock: { type: "box", size: [680.000001, 24.000001, 84.000001] } };
  assert.deepEqual(quantities([plain, tiny]), [2]);
  assert.deepEqual(quantities([plain, { ...plain, id: "named", name: "Beam" }]), [1, 1], "equal parts under different names keep their own numbers (they are drawn once, together)");
});

test("200 seeded boxes and prisms retain identity under placements, reversals, mirrors and axis swaps", () => {
  let seed = 0x71ab25;
  const rand = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  const axes: Vec3[] = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (let i = 0; i < 200; i++) {
    const L = 420 + rand(250), T = 18 + rand(14), W = i % 7 === 0 ? T : 70 + rand(30);
    const x = 65 + rand(30), z = Math.floor(W / 2);
    const original: ModelPart = { id: "original", name: "Sample member", material: "pine",
      stock: i % 2 ? { type: "prism", plane: "xz", depth: T, points: [[0, 0], [L, 0], [L, W], [L - 40, W], [L - 40, W - 7], [L - 75, W - 7], [L - 75, W], [0, W]] }
        : { type: "box", size: [L, T, W] },
      cuts: [{ type: "cyl", axis: "y", r: 3 + rand(3), h: T, at: [x, 0, z] },
        { type: "cyl", axis: "y", r: 3, h: T, at: [L - 130 - rand(30), 0, z - 3] },
        { type: "box", size: [17 + rand(15), T, 6], at: [L / 2, 0, W - 6] }] };
    const variants = [original,
      { ...original, id: "moved", at: [1234, -467, 89] as Vec3 },
      ...([ [90, 0, 0], [0, 90, 0], [0, 0, 90], [0, 180, 0] ] as Vec3[]).map((rot, k) => ({ ...original, id: `turn${k}`, rot, at: [400, 600, 100] as Vec3 })),
      ...axes.map((a, k) => ({ ...copy(original, `symmetry${k}`, a, [k % 2 ? -1 : 1, k % 3 ? 1 : -1, -1], [1400 + rand(50), -800, 220]), rot: [0, 0, 90] as Vec3 })),
      copy(original, "reverse", [0, 1, 2], [-1, 1, -1], [L, 0, W]),
      copy(original, "mirror", [0, 1, 2], [-1, 1, 1], [L, 0, 0]),
    ];
    const changed = structuredClone(original);
    changed.id = "shifted-hole";
    changed.cuts![0].at![0] += 10;
    const result = analyse({ parts: [...variants, changed] });
    assert.deepEqual(result.marks.map((m) => m.qty).sort((a, b) => a - b), [1, 14], `seeded part ${i}`);
    assert.ok(result.parts.slice(0, 14).every((p) => p.mark === result.parts[0].mark), `copies of ${i}`);
    assert.notEqual(result.parts[14].mark, result.parts[0].mark, `hole shifted in ${i}`);
  }
});

test("hole positions get separate marks and drawings; true reversals still share", async () => {
  const drilled = (xs: number[]): ModelPayload => ({ parts: xs.map((x, i) => ({ ...rail(`rail-${i}`, `${i ? "Back" : "Front"} rail`, i * 140),
    cuts: [{ type: "cyl", r: 5, h: 24, axis: "y", at: [x, 0, 42] }] })) });
  const { set } = await issue(drilled([110, 230]));
  assert.equal(set.marks.length, 2);
  assert.deepEqual(set.marks.map((m) => m.qty), [1, 1]);
  assert.equal(set.sheets.flatMap((s) => s.meta.views.filter((v) => v.kind === "part")).length, 4, "front and top views of both marks");
  assert.deepEqual(analyse(drilled([110, 570])).marks.map((m) => m.qty), [2], "equal end-for-end holes can share");

  const pockets: ModelPayload = { parts: [110, 230].map((x, i) => ({ ...rail(`pocket-${i}`, "Rail", i * 140), cuts: [{ type: "box", size: [32, 8, 22], at: [x, 0, 31] }] })) };
  assert.deepEqual(analyse(pockets).marks.map((m) => m.qty), [1, 1], "positions matter for other features too");
  const pairs = (second: number[]): ModelPayload => ({ parts: [[110, 260], second].map((xs, i) => ({ ...rail(`pair-${i}`, "Rail", i * 140),
    cuts: xs.map((x) => ({ type: "cyl", r: 5, h: 24, axis: "y", at: [x, 0, 42] })) })) });
  assert.deepEqual(analyse(pairs([570, 420])).marks.map((m) => m.qty), [2], "the whole pattern reverses together");
  assert.deepEqual(analyse(pairs([570, 260])).marks.map((m) => m.qty), [1, 1], "features cannot be reflected independently");
  const axes: ModelPayload = { parts: ["y", "z"].map((axis, i) => ({ ...rail(`axis-${i}`, "Rail", i * 140),
    cuts: [{ type: "cyl", r: 4, h: 8, axis: axis as "y" | "z", at: [130, 12, 42] }] })) };
  assert.equal(analyse(axes).marks.length, 2, "equal hole boxes with different axes stay distinct");
});

test("named materials stay with each mark in schedules, lists, labels and layouts", async () => {
  const model = { parts: [rail("near", "Front rail", 0), rail("far", "Back rail", 140)] };
  const materials = { "Front rail": "Western red cedar", "Back rail": "Spotted gum" };
  const turn = newTurn({ persist: false });
  const item = createItem(turn, { kind: "model", title: "Sample rails", payload: model });
  const { set } = await issue(model, materials, item.id);
  assert.equal(set.marks.length, 2);
  const schedule = set.sheets.flatMap((s) => s.meta.schedule ?? []);
  assert.deepEqual(schedule.map((r) => r.material).sort(), Object.values(materials).map((m) => m.toUpperCase()).sort());
  const list = makeCutList(model, "Sample rails", materials);
  for (const [i, p] of model.parts.entries()) {
    const row = list.rows.find((r) => r.parts.includes(i))!;
    assert.equal(row.material, materials[p.name as keyof typeof materials]);
    assert.equal(row.mark, String(set.parts[i].mark));
    assert.equal(row.quantity, 1);
  }
  const labels = labelPages(list, "medium", "2026-12-04").flatMap((p) => p.labels);
  assert.deepEqual(labels.map((l) => l.texts[0].s).sort(), list.rows.map((r) => r.mark).sort());
  for (const material of Object.values(materials)) assert.equal(labels.filter((l) => l.texts.some((t) => t.s === material.toUpperCase())).length, 1);
  const layout = planCutting({ ...newTurnCtx(), turn }, { item: item.id, lengths: [1400] });
  assert.ok(Array.isArray(layout), JSON.stringify(layout));
  assert.deepEqual(layout.map((g) => g.buying[0].material).sort(), Object.values(materials).sort());
  assert.ok(layout.every((g) => g.buying.every((b) => b.pieces === 1)));
});

test("each panel counts its own slats while the main schedule totals shared marks", async () => {
  const model: ModelPayload = { parts: [0, 130].flatMap((y, panel) => Array.from({ length: 7 }, (_, i) => ({
    id: `panel${panel}-slat${i}`, name: `Slat ${i + 1}`, material: "pine", stock: { type: "box", size: [340, 12, 22] }, at: [0, y, i * 55],
  }))) };
  const { set } = await issue(model);
  assert.equal(set.marks.length, 1);
  assert.equal(set.marks[0].qty, 14);
  const words = tableWords(set);
  const main = words.indexOf("PARTS SCHEDULE");
  assert.equal(Number(words[main + 11]), 14, "the printed quantity agrees with the physical pieces");
  const families = slatFamilies(set.parts, set.marks, set.built, () => false);
  assert.deepEqual(families.map((f) => f.parts.length), [7, 7]);
  for (const f of families) {
    const table = slatSchedule(set.parts, set.marks, f, 350);
    const cells = table.prims.flatMap((p) => p.t === "text" ? [p.s] : []);
    assert.equal(cells[6], "7", "each family row counts seven, never fourteen");
  }
});

test("material precedence is exact name, label or words, kind, then all", () => {
  const p = { name: "Front rail", label: "RAIL", material: "pine" as const };
  const entries: [string, string][] = [["rail", "Spotted gum"], ["Front rail", "Western red cedar"], ["pine", "Radiata pine"], ["all", "Oak"]];
  for (const es of [entries, [...entries].reverse()]) assert.equal(materialSaid(Object.fromEntries(es), p), "Western red cedar");
  assert.equal(materialSaid({ pine: "Radiata pine", all: "Oak", rail: "Spotted gum" }, p), "Spotted gum");
  assert.equal(materialSaid({ all: "Oak", front: "Western red cedar", pine: "Radiata pine" }, p), "Western red cedar");
  assert.equal(materialSaid({ all: "Oak", pine: "Radiata pine" }, p), "Radiata pine");
  assert.equal(materialSaid({ all: "Oak" }, p), "Oak");
  assert.equal(materialSaid({ all: "Oak" }, { ...p, material: "steel" }), "Steel");
});

test("a detail with repeated part names resolves by saved ids and refuses ambiguous names", async () => {
  const model: ModelPayload = { parts: [0, 1200].flatMap((x, i) => [
    { id: `cross${i}`, name: "Rail", material: "pine", stock: { type: "box", size: [430 + 120 * i, 36, 76] }, at: [x, 0, 0] },
    { id: `upright${i}`, name: "Stile", material: "pine", stock: { type: "box", size: [36, 36, 320 + 120 * i] }, at: [x, 0, 76] },
  ]) };
  const turn = newTurn({ persist: false });
  const item = createItem(turn, { kind: "model", title: "Sample joints", payload: model });
  const { set, drawing } = await issue(model, { all: "Cedar" }, item.id);
  assert.equal(set.joints.types.length, 2);
  const target = set.joints.types[1];
  const selectedIds = target.insts[0].parts.map((i) => model.parts[i].id).sort();
  const ambiguous = recordJoint(turn, { model: item.id, parts: ["rail", "stile"], name: "Unclear", by: "owner" });
  assert.ok("error" in ambiguous);
  // (refused, nothing recorded; each joint named by its letter so the bot can say which: December 2026)
  assert.match(ambiguous.error!, /meet in 2 joints: detail A \(butt, 1 place\) and detail B \(butt, 1 place\)\. Say which by its detail letter/);
  assert.equal((getItem(item.id) as Model).payload.design, undefined);
  // Reorder the live model and rename its parts after issue: only ids link it to the old detail.
  const renamed = { ...model, parts: [...model.parts].reverse().map((p) => ({ ...p, name: `New ${p.name}` })) };
  updateItem(item.id, { payload: renamed });
  const result = recordJoint(turn, { drawing: drawing.number, detail: target.letter!, name: "Selected joint", fixing: "pinned", by: "owner" });
  assert.ok(!("error" in result), JSON.stringify(result));
  const saved = (getItem(item.id) as Model).payload;
  const built = buildModel(saved), a = analyseParts(saved, built);
  const joints = findAllJoints(saved, built, a.parts, a.marks);
  applyDesign(joints, saved.design, saved, a.parts);
  const changed = joints.types.filter((t) => t.name === "SELECTED JOINT");
  assert.equal(changed.length, 1);
  assert.deepEqual(changed[0].insts[0].parts.map((i) => saved.parts[i].id).sort(), selectedIds);
  assert.equal(joints.types.filter((t) => t.name === "BUTT").length, 1);
  updateItem(item.id, { payload: { ...saved, parts: saved.parts.map((p) => ({ ...p, id: `replacement-${p.id}` })) } });
  const missing = recordJoint(turn, { drawing: drawing.number, detail: target.letter!, name: "Missing", by: "owner" });
  assert.ok("error" in missing);
  assert.match(missing.error!, /isn't in the model any more/);
});

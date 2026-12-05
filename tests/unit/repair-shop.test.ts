import "../isolate.js";
import assert from "node:assert/strict";
import { makeSet } from "../../src/shared/drawing/sheets.js";
import { checkSet, summary } from "../../src/shared/drawing/checks.js";
import { setDxf, readDxf, partDxf } from "../../src/shared/drawing/dxf.js";
import { setPdf } from "../../src/drawings/pdf.js";
import { jointModel } from "../../src/brain/modelTools.js";
import { makeShopDrawing } from "../../src/brain/shopTools.js";
import { newTurn } from "../../src/brain/turn.js";
import { REPAIR_NAMES, runRecipe } from "../../src/shared/model3d/recipes/index.js";
import type { DrawingSet } from "../../src/shared/drawing/sheets.js";
import type { Text } from "../../src/shared/drawing/prims.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { endJob, patchJob, repairCases, slipJob } from "../fixtures/repair-joints.js";

const turn = newTurn({ persist: false });
// Existing drawing limitations are pinned, not bypassed. Every kind passes every check (the post foot's detail sheet
// was thinly filled until its shoulders were sized on it).
const limitations: Record<string, { id: string; why: string[] }[]> = {};
// The sizes each joint detail gives, in the order drawn. A repair's halves are each cut as one profile, so its nibs,
// table and lap are set out from the faces where the halves meet: the nibs each at its own end of the splice (20 up
// from one face, 20 down from the other), the table's levels and its place along the splice, the lap, and for a bladed
// scarf a second section square to the lap through a blade (its length 40, its thickness 24 between 28 shoulders).
// The three kinds that issued before give exactly what they gave. A post foot's shoulders are not square: each nib
// across the depth at its own end (20 and 100 each way), the set-back of a shoulder along the post (5), the length.
const detailSizes: Record<string, number[]> = {
  repair_stop_splayed: [360, 20, 100, 100, 20],
  repair_tabled: [110, 60, 130, 45, 30, 45, 300],
  repair_halved: [360, 60, 60],
  repair_bladed: [480, 60, 60, 40, 28, 24, 28],
  repair_post_foot: [100, 20, 20, 100, 5, 360],
  repair_piecing_in: [10, 40, 30, 20],
  repair_tenoned_end: [180, 60, 60],
  repair_slip_tenon: [40, 40, 40, 80, 28, 24, 28],
};
for (const name of REPAIR_NAMES) {
  const c = repairCases.find((c) => c.name === name);
  const params = c ? { ...endJob, ...c.params } : name === "repair_piecing_in" ? { ...patchJob, ends: "dovetailed", end_ratio: 4 } : slipJob;
  const shown = jointModel(turn, { type: name, title: "Sample repair", members: [[120, 80]], params, by: "assistant" });
  assert.ok("item" in shown, JSON.stringify(shown));
  const set = makeSet({ model: shown.item.payload, title: "Sample repair", number: "SAM-SD-001", revision: "P1", status: "PRELIMINARY", revisions: [{ rev: "P1", date: "04.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample repairs", client: "Sample owner", drawn: "AB", date: "04.12.26", materials: { all: "Sample oak" }, finish: "TBC" });
  const checks = checkSet(set, { pdf: setPdf(set.sheets, { title: "Sample repair" }), dxf: readDxf(setDxf(set)), partDxf: set.marks.map((m) => ({ mark: m.mark, dxf: readDxf(partDxf(set, m.mark)) })) });
  assert.deepEqual(checks.filter((c) => !c.ok).map(({ id, why }) => ({ id, why })), limitations[name] ?? [], `${name}: ${summary(checks)}`);
  const views = new Set(set.details.flatMap((d) => d.views.map((v) => v.id)));
  const given = set.sheets.flatMap((s) => s.meta.dims.filter((d) => views.has(d.view)));
  assert.deepEqual(given.map((d) => Math.round(d.value * 10) / 10), detailSizes[name], `${name}: the sizes on its joint detail`);
  assert.ok(given.every((d) => !d.ref), `${name}: each given once, none in brackets`);
  if (name === "repair_bladed") assert.deepEqual(set.details[0].views.map((v) => v.caption), ["SECTION THROUGH JOINT", "SECTION THROUGH BLADE, OTHER END ALIKE"]);
  const text = set.sheets.flatMap((s) => s.prims.flatMap((p) => p.t === "text" ? [p.s] : []));
  assert.ok(text.some((s) => s.includes("NEW PIECE")));
  if (shown.rules.length) assert.match(text.join(" "), /NEW FOREST|FEILDEN|FAIRHAM|SOBON/, `${name}: source on suggestion`);
  const made = await makeShopDrawing(turn, { model: shown.item.id, title: "Sample repair", project: "Sample repairs", client: "Sample owner", materials: { all: "Sample oak" }, finish: "TBC", asked: true });
  assert.ok(!made.error, JSON.stringify(made));
  assert.ok(made.number, `${name}: issued through make_shop_drawing`);
  console.log(`${name}: ${set.sheets.length} sheets; ${checks.filter((c) => c.ok).length}/${checks.length} checks pass; test-turn set made`);
}
// The size-check gate is still enforced: a detail that leaves a joint's size out is refused, as these were before.
{
  const shown = jointModel(turn, { type: "repair_halved", title: "Sample repair", members: [[120, 80]], params: { ...endJob, halving: "edge" }, by: "assistant" });
  assert.ok("item" in shown);
  const set = makeSet({ model: shown.item.payload, title: "Sample repair", number: "SAM-SD-001", revision: "P1", status: "PRELIMINARY", revisions: [{ rev: "P1", date: "04.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample repairs", client: "Sample owner", drawn: "AB", date: "04.12.26", materials: { all: "Sample oak" }, finish: "TBC" });
  const views = new Set(set.details.flatMap((d) => d.views.map((v) => v.id)));
  // (the lap's two sizes taken off the sheets: what the check then says)
  for (const s of set.sheets) s.meta.dims = s.meta.dims.filter((d) => !(views.has(d.view) && Math.abs(d.value - 60) < 0.06));
  assert.deepEqual(checkSet(set).filter((c) => c.id === "A23").map((c) => c.why), [["detail A: the lap (60) isn't dimensioned"]]);
}

// ================= ends that are not square: under-squinted scarves, and a post foot either way round =================
const setOf = (payload: ModelPayload) => makeSet({ model: payload, title: "Sample repair", number: "SAM-SD-001", revision: "P1", status: "PRELIMINARY", revisions: [{ rev: "P1", date: "04.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample repairs", client: "Sample owner", drawn: "AB", date: "04.12.26", materials: { all: "Sample oak" }, finish: "TBC" });
const allChecks = (set: DrawingSet) => checkSet(set, { pdf: setPdf(set.sheets, { title: "Sample repair" }), dxf: readDxf(setDxf(set)), partDxf: set.marks.map((m) => ({ mark: m.mark, dxf: readDxf(partDxf(set, m.mark)) })) });
const detailDims = (set: DrawingSet) => { const views = new Set(set.details.flatMap((d) => d.views.map((v) => v.id))); return set.sheets.flatMap((s) => s.meta.dims.filter((d) => views.has(d.view))); };
const detailTexts = (set: DrawingSet) => { const views = new Set(set.details.flatMap((d) => d.views.map((v) => v.id))); return set.sheets.flatMap((s) => s.prims.filter((p): p is Text => p.t === "text" && p.view !== undefined && views.has(p.view)).map((p) => p.s)); };
const r1 = (v: number) => Math.round(v * 10) / 10;
// Each case's hand answer gives the profile's corners (along the member from the removed end, then across the depth):
// the first two are the end's face at the start of the splice. Its nib is how far apart they are across the depth, its
// set-back how far apart along the member, its angle off square the one those two make. The sheet must say the same.
for (const [at, name, undercut] of [[1, "under-squinted stop-splayed scarf", true], [8, "under-squinted halved splice", true], [11, "post foot, weather face at the front", false], [12, "post foot, weather face at the back", true]] as const) {
  const c = repairCases[at], [p0, p1] = c.corners;
  const nib = Math.abs(p1[1] - p0[1]), back = Math.abs(p1[0] - p0[0]), angle = (Math.atan2(back, nib) * 180) / Math.PI;
  const shown = jointModel(turn, { type: c.name, title: "Sample repair", members: [[120, 80]], params: { ...endJob, ...c.params }, by: "assistant" });
  assert.ok("item" in shown, JSON.stringify(shown));
  const set = setOf(shown.item.payload), checks = allChecks(set), inst = set.details[0].inst;
  // every check passes: a post foot with its weather face at the back used to fail A23 on the splice's length, its one
  // section looking along the splice (its halves only come apart along the post, and the section followed that)
  assert.deepEqual(checks.filter((x) => !x.ok).map(({ id, why }) => ({ id, why })), [], `${name}: ${summary(checks)}`);
  const made = await makeShopDrawing(turn, { model: shown.item.id, title: "Sample repair", project: "Sample repairs", client: "Sample owner", materials: { all: "Sample oak" }, finish: "TBC", asked: true });
  assert.ok(!made.error && made.number, `${name}: issued through make_shop_drawing (${JSON.stringify(made).slice(0, 200)})`);
  // measured from the faces where the halves meet: the nib's depth, the set-back, the angle, which way it leans
  assert.equal(inst.squint?.length, 2, `${name}: both ends`);
  for (const q of inst.squint!) {
    assert.ok(Math.abs(q.depth - nib) < 0.01 && Math.abs(q.back - back) < 0.01 && Math.abs(q.angle - angle) < 0.01, `${name}: nib ${q.depth}, set-back ${q.back}, ${q.angle} degrees; by hand ${nib}, ${back}, ${angle}`);
    assert.equal(q.undercut, undercut, `${name}: undercut`);
  }
  // on the detail: one section that shows the splice's length and its depth together, with the nib's depth across the
  // depth, the set-back along the member, the length, and the angle in words
  assert.equal(set.details[0].views.length, 1, name);
  const dims = detailDims(set), values = dims.map((d) => r1(d.value));
  const lap = at === 8;
  assert.deepEqual([...values].sort((a, b) => a - b), (lap ? [back, 60, 60, c.L] : [back, nib, nib, 120 - nib, 120 - nib, c.L]).map(r1).sort((a, b) => a - b), `${name}: the sizes on its detail`);
  assert.ok(dims.every((d) => !d.ref), name);
  const words = detailTexts(set);
  assert.ok(words.includes(`${undercut ? "UNDERCUT" : "BEVELLED"} ${r1(angle)}° OFF SQUARE,`) && words.includes("BOTH ENDS"), `${name}: ${words.filter((s) => /OFF SQUARE/.test(s)).join(" | ")}`);
  assert.ok(set.joints.types[0].sizesText.endsWith(`, ENDS ${undercut ? "UNDERCUT" : "BEVELLED"} ${r1(angle)}°`), `${name}: ${set.joints.types[0].sizesText}`);
  assert.equal(r1(angle), at < 11 ? 26.6 : 14);
  // A23 refuses a detail with the set-back taken off, the angle taken off, or an angle that is not the faces'
  const wrong = (how: (s: DrawingSet) => void) => { const w = setOf(shown.item.payload); how(w); return checkSet(w).find((x) => x.id === "A23")!.why; };
  const viewIds = new Set(set.details.flatMap((d) => d.views.map((v) => v.id)));
  assert.deepEqual(wrong((w) => { for (const s of w.sheets) s.meta.dims = s.meta.dims.filter((d) => !(viewIds.has(d.view) && Math.abs(d.value - back) < 0.06)); }), [`detail A: the ends' set-back (${r1(back)}) isn't dimensioned`], name);
  assert.deepEqual(wrong((w) => { for (const s of w.sheets) s.prims = s.prims.filter((p) => !(p.t === "text" && /OFF SQUARE/.test(p.s))); }), [`detail A: the ends' angle (${r1(angle)}° off square) isn't written`], name);
  assert.deepEqual(wrong((w) => { for (const s of w.sheets) for (const p of s.prims) if (p.t === "text" && /OFF SQUARE/.test(p.s)) p.s = p.s.replace(/[\d.]+°/, "33°"); }), [`detail A: the ends are written 33° off square, the model's are ${r1(angle)}°`], name);
  console.log(`${name}: ${set.sheets.length} sheets; ${checks.filter((x) => x.ok).length}/${checks.length} checks pass; issued`);
}
// What each detail is called when the model has no record of its own name (as drawn straight from a recipe's solids):
// a bladed scarf is not a plain halved splice, a halved one made with bridled ends says so, and the others as before.
{
  const nameOf = (type: string, params: Record<string, unknown>) => { const r = runRecipe(type, { members: [[120, 80]], params: { ...endJob, ...params } } as never); assert.ok(!("error" in r), JSON.stringify(r)); return setOf((r as { payload: ModelPayload }).payload).details[0].inst.name; };
  assert.equal(nameOf("repair_bladed", { blade_length: 40, blade_thickness: 24 }), "BLADED SCARF");
  assert.equal(nameOf("repair_halved", { halving: "edge", ends: "bridled", blade_length: 40, blade_thickness: 24 }), "HALVED SPLICE, BRIDLED ENDS");
  assert.equal(nameOf("repair_halved", { halving: "face", joint_length: 280, ends: "bridled", blade_length: 40, blade_thickness: 24 }), "HALVED SPLICE, BRIDLED ENDS");
  assert.equal(nameOf("repair_halved", { halving: "edge" }), "HALVED SPLICE");
  assert.equal(nameOf("repair_tenoned_end", { member: "rail", joint_length: 180, lap_depth: 60, tenon_length: 40, tenon_width: 40, tenon_thickness: 24 }), "HALVED SPLICE");
  assert.equal(nameOf("repair_halved", { halving: "edge", ends: "under_squinted" }), "HALVED SPLICE, UNDER-SQUINTED");
  assert.equal(nameOf("repair_stop_splayed", { nib: 20, under_squinted: true, squint_ratio: 2 }), "STOP-SPLAYED SCARF, UNDER-SQUINTED");
  assert.equal(nameOf("repair_stop_splayed", { nib: 20 }), "STOP-SPLAYED SCARF");
  assert.equal(nameOf("repair_post_foot", { member: "post", joint_length: 360, nib: 20, weather_face: "front", weather_angle: 14 }), "STOP-SPLAYED SCARF, BEVELLED SHOULDERS");
  // the ordinary scarf recipe's kinds keep their names
  const plain = (params: Record<string, unknown>) => { const r = runRecipe("scarf", { members: [[90, 90], [90, 90]], params } as never); assert.ok(!("error" in r)); return setOf((r as { payload: ModelPayload }).payload).details[0].inst.name; };
  assert.deepEqual([plain({ kind: "halved" }), plain({ kind: "stop_splayed" }), plain({ kind: "plain" }), plain({ kind: "tabled", key: "none" })], ["HALVED SPLICE", "STOP-SPLAYED SCARF", "SCARF", "TABLED SCARF"]);
}
// A post foot facing each of the four ways is issued, its shoulders sized (the weather face to the left or right turns
// the splice across the post's width).
for (const face of ["front", "back", "left", "right"]) {
  const shown = jointModel(turn, { type: "repair_post_foot", title: "Sample repair", members: [[120, 80]], params: { ...endJob, member: "post", joint_length: 360, nib: 20, weather_face: face, weather_angle: 12 }, by: "assistant" });
  assert.ok("item" in shown, `${face}: ${JSON.stringify(shown)}`);
  const set = setOf(shown.item.payload), checks = allChecks(set);
  assert.deepEqual(checks.filter((x) => !x.ok).map(({ id, why }) => ({ id, why })), [], `post foot, weather face ${face}: ${summary(checks)}`);
  const values = detailDims(set).map((d) => r1(d.value));
  assert.ok(values.includes(360) && values.includes(20) && values.includes(r1(20 * Math.tan((12 * Math.PI) / 180))), `post foot, weather face ${face}: ${values.join(", ")}`);
  assert.ok(detailTexts(set).some((s) => /^(UNDERCUT|BEVELLED) 12° OFF SQUARE,$/.test(s)), `post foot, weather face ${face}`);
}

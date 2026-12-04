import "../isolate.js";
import assert from "node:assert/strict";
import { makeSet } from "../../src/shared/drawing/sheets.js";
import { checkSet, summary } from "../../src/shared/drawing/checks.js";
import { setDxf, readDxf, partDxf } from "../../src/shared/drawing/dxf.js";
import { setPdf } from "../../src/drawings/pdf.js";
import { jointModel } from "../../src/brain/modelTools.js";
import { makeShopDrawing } from "../../src/brain/shopTools.js";
import { newTurn } from "../../src/brain/turn.js";
import { REPAIR_NAMES } from "../../src/shared/model3d/recipes/index.js";
import { endJob, patchJob, repairCases, slipJob } from "../fixtures/repair-joints.js";

const turn = newTurn({ persist: false });
// Existing drawing limitations are pinned, not bypassed. Every kind passes the issue gate; one sheet is thinly filled.
const limitations: Record<string, { id: string; why: string[] }[]> = {
  repair_post_foot: [{ id: "A17", why: ["sheet 3: 38% used"] }],
};
// The sizes each joint detail gives, in the order drawn. A repair's halves are each cut as one profile, so its nibs,
// table and lap are set out from the faces where the halves meet: the nibs each at its own end of the splice (20 up
// from one face, 20 down from the other), the table's levels and its place along the splice, the lap, and for a bladed
// scarf a second section square to the lap through a blade (its length 40, its thickness 24 between 28 shoulders).
// The three kinds that issued before give exactly what they gave.
const detailSizes: Record<string, number[]> = {
  repair_stop_splayed: [360, 20, 100, 100, 20],
  repair_tabled: [110, 60, 130, 45, 30, 45, 300],
  repair_halved: [360, 60, 60],
  repair_bladed: [480, 60, 60, 40, 28, 24, 28],
  repair_post_foot: [120, 360],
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
  else if (name !== "repair_slip_tenon") assert.equal(set.details[0].views.length, 1, `${name}: one section says it`);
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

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
// Existing drawing limitations are pinned, not bypassed. Five details fail the issue gate and must not be issued.
const limitations: Record<string, { id: string; why: string[] }[]> = {
  repair_stop_splayed: [{ id: "A23", why: ["detail A: the nibs (20) isn't dimensioned"] }],
  repair_tabled: [{ id: "A23", why: ["detail A: the table (30) isn't dimensioned"] }],
  repair_halved: [{ id: "A23", why: ["detail A: the lap (60) isn't dimensioned"] }],
  repair_bladed: [{ id: "A23", why: ["detail A: the lap (60) isn't dimensioned"] }],
  repair_tenoned_end: [{ id: "A23", why: ["detail A: the lap (60) isn't dimensioned"] }],
  repair_post_foot: [{ id: "A17", why: ["sheet 3: 38% used"] }],
};
for (const name of REPAIR_NAMES) {
  const c = repairCases.find((c) => c.name === name);
  const params = c ? { ...endJob, ...c.params } : name === "repair_piecing_in" ? { ...patchJob, ends: "dovetailed", end_ratio: 4 } : slipJob;
  const shown = jointModel(turn, { type: name, title: "Sample repair", members: [[120, 80]], params, by: "assistant" });
  assert.ok("item" in shown, JSON.stringify(shown));
  const set = makeSet({ model: shown.item.payload, title: "Sample repair", number: "SAM-SD-001", revision: "P1", status: "PRELIMINARY", revisions: [{ rev: "P1", date: "04.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample repairs", client: "Sample owner", drawn: "AB", date: "04.12.26", materials: { all: "Sample oak" }, finish: "TBC" });
  const checks = checkSet(set, { pdf: setPdf(set.sheets, { title: "Sample repair" }), dxf: readDxf(setDxf(set)), partDxf: set.marks.map((m) => ({ mark: m.mark, dxf: readDxf(partDxf(set, m.mark)) })) });
  assert.deepEqual(checks.filter((c) => !c.ok).map(({ id, why }) => ({ id, why })), limitations[name] ?? [], `${name}: ${summary(checks)}`);
  const text = set.sheets.flatMap((s) => s.prims.flatMap((p) => p.t === "text" ? [p.s] : []));
  assert.ok(text.some((s) => s.includes("NEW PIECE")));
  if (shown.rules.length) assert.match(text.join(" "), /NEW FOREST|FEILDEN|FAIRHAM|SOBON/, `${name}: source on suggestion`);
  const made = await makeShopDrawing(turn, { model: shown.item.id, title: "Sample repair", project: "Sample repairs", client: "Sample owner", materials: { all: "Sample oak" }, finish: "TBC", asked: true });
  if (limitations[name]?.some((c) => c.id === "A23")) {
    assert.match(String(made.error), /weren't issued.*size on a joint detail.*isn't dimensioned.*Nothing was kept/);
    assert.equal(made.number, undefined, "the existing size-check gate remains enforced");
  } else { assert.ok(!made.error, JSON.stringify(made)); assert.ok(made.number); }
  console.log(`${name}: ${set.sheets.length} sheets; ${checks.filter((c) => c.ok).length}/${checks.length} checks pass; ${made.error ? "issue refused as pinned above" : "test-turn set made"}`);
}

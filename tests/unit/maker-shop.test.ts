import "../isolate.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { newTurn } from "../../src/brain/turn.js";
import { makeShopDrawing, previewShopDrawing } from "../../src/brain/shopTools.js";
import { makeRevision, previewSet } from "../../src/drawings/shop.js";
import { createItem } from "../../src/store/items.js";
import { allDrawings, getRevision } from "../../src/store/shopdrawings.js";
import { makeSet } from "../../src/shared/drawing/sheets.js";
import { checkSet, ISSUE_CHECKS } from "../../src/shared/drawing/checks.js";
import { readDxf } from "../../src/shared/drawing/dxf.js";
import { shopDrawingRefusal } from "../../src/shared/model3d/drawing-support.js";
// The preview's pictures need the drawings' reader; where it is not set up, the rest of each preview is still tried.
const noPictures = existsSync(".venv/Scripts/python.exe") ? {} : { sheets: [] as number[] };
import { db } from "../../src/store/db.js";
import { typicalModels } from "./maker-fixtures.js";

const turn = newTurn();
for (const { name, payload } of typicalModels()) {
  const item = createItem(turn, { kind: "model", title: `Sample ${name}`, payload });
  const fields = { title: item.title, project: "Sample court", client: "Sample owner", materials: { all: "Sample timber" } };
  if (payload.made_by?.recipe === "stair") {
    // A stair goes on its own sheets (stair-sheets.ts), through the tool, a preview, and a revision made directly.
    assert.equal(shopDrawingRefusal(payload), null);
    const preview = await previewShopDrawing(turn, { model: item.id, ...fields, ...noPictures });
    assert.equal((preview as { error?: string }).error, undefined, JSON.stringify(preview).slice(0, 300));
    assert.equal((preview as { would_issue?: string }).would_issue, "Yes.", name);
    assert.equal(allDrawings().filter(d => d.model_item === item.id).length, 0, "a preview keeps nothing");
    const start = performance.now();
    const made = await makeShopDrawing(turn, { model: item.id, ...fields, asked: true });
    const elapsed = performance.now() - start;
    assert.equal(made.error, undefined, JSON.stringify(made));
    assert.ok(made.shown && /^stair S\d's plan/.test(String(made.drew).replace(/^\d+ sheets: /, "")), JSON.stringify(made.drew));
    assert.ok(elapsed < 30000, `${name} took ${Math.round(elapsed)} ms`);
    const drawing = allDrawings().find(d => d.model_item === item.id)!;
    const rev = getRevision(drawing.id, made.revision!)!;
    assert.deepEqual(rev.input.frames, [{ piece: null, params: payload.made_by.params, kind: "stair" }], "kept with the revision, so a reissue draws the same stair");
    // made directly (no frames given), it is still never drawn on the general sheets
    const direct = await makeRevision({ ...fields, model: payload, modelItem: item.id, persist: false });
    assert.ok(direct.set.frames?.stairs.length === 1 && direct.set.sheets.every(s => s.meta.frame?.stair), name);
    assert.ok((await previewSet({ ...fields, model: payload, ...noPictures })).refused === null, name);
    // The general set still fails the issue check that is why a stair has sheets of its own.
    const generic = makeSet({ ...fields, model: payload, number: "SAM-SD-001", revision: "P1", status: "PRELIMINARY", revisions: [], date: "2026-12-04", drawn: "AB" });
    assert.ok(checkSet(generic, {}, ISSUE_CHECKS).some(c => c.id === "A23" && !c.ok), name);
    console.log(`${name}: issued ${direct.set.sheets.length} stair sheets in ${Math.round(elapsed)} ms`);
    continue;
  }
  assert.equal(shopDrawingRefusal(payload), null);
  const start = performance.now();
  const made = await makeShopDrawing(turn, { model: item.id, ...fields, asked: true });
  const elapsed = performance.now() - start;
  assert.equal(made.error, undefined, JSON.stringify(made));
  assert.ok(made.shown, JSON.stringify(made));
  assert.ok(elapsed < 30000, `${name} took ${Math.round(elapsed)} ms`);
  const drawing = allDrawings().find(d => d.model_item === item.id)!;
  const rev = getRevision(drawing.id, made.revision!)!;
  const set = makeSet({ ...rev.input, model: payload, number: drawing.number, revision: rev.rev, status: rev.status, revisions: [{ rev: rev.rev, date: rev.date, text: rev.text, by: rev.input.by ?? "–" }], date: rev.date, drawn: rev.input.by ?? "–", project: drawing.project, client: drawing.client });
  const checks = checkSet(set, { pdf: new Uint8Array(readFileSync(rev.pdf)), dxf: readDxf(readFileSync(rev.dxf, "utf8")) });
  assert.deepEqual(checks.filter(c => ISSUE_CHECKS.includes(c.id) && !c.ok), [], name);
  console.log(`${name}: issued ${set.sheets.length} general sheets in ${Math.round(elapsed)} ms; advisory checks ${checks.filter(c => !c.ok).map(c => c.id).join(", ")}`);
}

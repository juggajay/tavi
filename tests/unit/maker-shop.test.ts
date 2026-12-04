import "../isolate.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { newTurn } from "../../src/brain/turn.js";
import { makeShopDrawing, previewShopDrawing } from "../../src/brain/shopTools.js";
import { makeRevision, previewSet } from "../../src/drawings/shop.js";
import { createItem } from "../../src/store/items.js";
import { allDrawings, getRevision } from "../../src/store/shopdrawings.js";
import { makeSet } from "../../src/shared/drawing/sheets.js";
import { checkSet, ISSUE_CHECKS } from "../../src/shared/drawing/checks.js";
import { readDxf } from "../../src/shared/drawing/dxf.js";
import { shopDrawingRefusal } from "../../src/shared/model3d/drawing-support.js";
import { db } from "../../src/store/db.js";
import { typicalModels } from "./maker-fixtures.js";

const turn = newTurn();
for (const { name, payload } of typicalModels()) {
  const item = createItem(turn, { kind: "model", title: `Sample ${name}`, payload });
  const fields = { title: item.title, project: "Sample court", client: "Sample owner", materials: { all: "Sample timber" } };
  if (payload.made_by?.recipe === "stair") {
    const message = "Drawing sheets for a stair aren't built yet. The cut list, labels and cutting layout work on it.";
    const before = JSON.stringify({ settings: db.prepare("SELECT * FROM settings ORDER BY key").all(), items: db.prepare("SELECT * FROM items ORDER BY id").all(), drawings: allDrawings() });
    assert.deepEqual(await makeShopDrawing(turn, { model: item.id }), { error: message });
    assert.deepEqual(await previewShopDrawing(turn, { model: item.id }), { error: message });
    await assert.rejects(makeRevision({ ...fields, model: payload, modelItem: item.id, persist: true }), { message });
    await assert.rejects(previewSet({ ...fields, model: payload }), { message });
    assert.equal(JSON.stringify({ settings: db.prepare("SELECT * FROM settings ORDER BY key").all(), items: db.prepare("SELECT * FROM items ORDER BY id").all(), drawings: allDrawings() }), before, "refusal precedes drawing work");
    // The unchanged general set still demonstrates the issue-blocking failure that prompted the refusal.
    const generic = makeSet({ ...fields, model: payload, number: "SAM-SD-001", revision: "P1", status: "PRELIMINARY", revisions: [], date: "2026-12-04", drawn: "AB" });
    assert.ok(checkSet(generic, {}, ISSUE_CHECKS).some(c => c.id === "A23" && !c.ok), name);
    console.log(`${name}: refused before work; general sheets fail A23`);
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

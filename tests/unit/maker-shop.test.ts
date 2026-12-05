import "../isolate.js";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { newTurn } from "../../src/brain/turn.js";
import { addDrawingView, makeShopDrawing, previewShopDrawing } from "../../src/brain/shopTools.js";
import { makeRevision, previewSet } from "../../src/drawings/shop.js";
import { createItem } from "../../src/store/items.js";
import { allDrawings, getRevision } from "../../src/store/shopdrawings.js";
import { makeSet } from "../../src/shared/drawing/sheets.js";
import { checkSet, ISSUE_CHECKS } from "../../src/shared/drawing/checks.js";
import { shopDrawingRefusal } from "../../src/shared/model3d/drawing-support.js";
// The preview's pictures need the drawings' reader; where it is not set up, the rest of each preview is still tried.
const noPictures = existsSync(".venv/Scripts/python.exe") ? {} : { sheets: [] as number[] };
import { db } from "../../src/store/db.js";
import { typicalModels } from "./maker-fixtures.js";

// The kinds with drawing sheets of their own, each by its recipe: what the frame drawings call it, and how the tool's
// answer starts.
const OWN: Record<string, { kind: "stair" | "floor" | "deck" | "ceiling" | "pergola"; drew: RegExp; fixed?: RegExp }> = {
  stair: { kind: "stair", drew: /^stair S\d's plan/ },
  floor_frame: { kind: "floor", drew: /^floor frame F1's stumps and bearers plan and its joist plan/, fixed: /drawn straight from the floor frame's own values.*change_floor_frame/ },
  deck: { kind: "deck", drew: /^deck D1's posts and bearers plan and its joist plan.* its decking plan with a table of every row/, fixed: /drawn straight from the deck's own values.*change_deck/ },
  pergola: { kind: "pergola", drew: /^pergola P1's posts and beams plan and its rafter plan.* two elevations with the levels above the ground, a close-up of each different joint/, fixed: /drawn straight from the pergola's own values.*change_pergola/ },
  ceiling_frame: { kind: "ceiling", drew: /^ceiling frame C1's joist plan over the walls in outline.* a section along a joist with the levels above the wall plates/, fixed: /drawn straight from the ceiling frame's own values.*change_ceiling_frame/ },
};
const turn = newTurn();
for (const { name, payload } of typicalModels()) {
  const item = createItem(turn, { kind: "model", title: `Sample ${name}`, payload });
  const fields = { title: item.title, project: "Sample court", client: "Sample owner", materials: { all: "Sample timber" } };
  const own = OWN[payload.made_by?.recipe ?? ""];
  // every maker's model has sheets of its own now: none is drawn as a pile of parts on the general sheets
  assert.ok(own && payload.made_by, `${name} has drawing sheets of its own`);
  {
    // A stair, a floor frame, a deck, a pergola and a ceiling frame each go on sheets of their own (stair-sheets.ts,
    // platform-sheets.ts, pergola-sheets.ts, ceiling-sheets.ts), through the tool, a preview, and a revision made directly.
    assert.equal(shopDrawingRefusal(payload), null);
    const preview = await previewShopDrawing(turn, { model: item.id, ...fields, ...noPictures });
    assert.equal((preview as { error?: string }).error, undefined, JSON.stringify(preview).slice(0, 300));
    assert.equal((preview as { would_issue?: string }).would_issue, "Yes.", name);
    assert.equal(allDrawings().filter(d => d.model_item === item.id).length, 0, "a preview keeps nothing");
    const start = performance.now();
    const made = await makeShopDrawing(turn, { model: item.id, ...fields, asked: true });
    const elapsed = performance.now() - start;
    assert.equal(made.error, undefined, JSON.stringify(made));
    assert.ok(made.shown && own.drew.test(String(made.drew).replace(/^\d+ sheets: /, "")), JSON.stringify(made.drew));
    assert.match(String((made as { checks?: string }).checks), own.kind === "stair" ? /the stair's schedule counts and lengths/ : /schedule and cutting list count and measure the model, every mark is on a plan/);
    assert.ok(elapsed < 30000, `${name} took ${Math.round(elapsed)} ms`);
    const drawing = allDrawings().find(d => d.model_item === item.id)!;
    const rev = getRevision(drawing.id, made.revision!)!;
    assert.deepEqual(rev.input.frames, [{ piece: null, params: payload.made_by.params, kind: own.kind }], "kept with the revision, so a reissue draws the same sheets");
    // a view can't be added to it: for all but a stair the refusal names what to change instead
    if (own.fixed) assert.match(String((await addDrawingView(turn, { drawing: drawing.number, kind: "3d" })).error), own.fixed);
    // (a ceiling frame's and a pergola's cuts and joins are checked too)
    if (own.kind === "ceiling" || own.kind === "pergola") assert.match(String((made as { checks?: string }).checks), /its cuts and joins are measured again from the model's solids/);
    // made directly (no frames given), it is still never drawn on the general sheets
    const direct = await makeRevision({ ...fields, model: payload, modelItem: item.id, persist: false });
    assert.ok(direct.set.frames && direct.set.frames[`${own.kind}s`].length === 1 && direct.set.sheets.every(s => s.meta.frame?.[own.kind]), name);
    assert.ok((await previewSet({ ...fields, model: payload, ...noPictures })).refused === null, name);
    if (own.kind === "stair") {
      // The general set still fails the issue check that is why a stair has sheets of its own.
      const generic = makeSet({ ...fields, model: payload, number: "SAM-SD-001", revision: "P1", status: "PRELIMINARY", revisions: [], date: "2026-12-04", drawn: "AB" });
      assert.ok(checkSet(generic, {}, ISSUE_CHECKS).some(c => c.id === "A23" && !c.ok), name);
    }
    console.log(`${name}: issued ${direct.set.sheets.length} ${own.kind} sheets in ${Math.round(elapsed)} ms`);
  }
}

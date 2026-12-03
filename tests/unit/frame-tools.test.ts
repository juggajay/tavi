// Frame drawings through the tools a bot has: make_shop_drawing on an arrangement of wall frames asks once for who it's
// for, the job and the timber (no finish for a frame), then issues the set (plan, each wall, the schedule) with its
// PDF, DXF and a DXF per member; show, export and look work on it; added views and sizes are refused in a sentence; a
// wall changed but not brought into the arrangement is refused; once refreshed, the reissue is the next revision and
// the first is kept; a status change keeps the walls; one wall on its own is one sheet; a piece that isn't a wall frame
// is an outline on the plan only; an arrangement with no wall frames still says to ask on one piece. Made-up names.
import { TEST_DIR } from "../isolate.js"; // first
import assert from "node:assert/strict";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { getItem } from "../../src/store/items.js";
import { workshopTools } from "../../src/workshop/tools.js";
import { showModel } from "../../src/brain/modelTools.js";
import { addDimension, addDrawingView, exportShopDrawing, makeShopDrawing, setDrawingStatus, shopTools, showShopDrawing } from "../../src/brain/shopTools.js";
import { drawingByNumber, revisionsOf } from "../../src/store/shopdrawings.js";
import { SHOP_DIR } from "../../src/drawings/shop.js";
import { stopRenderWorkers } from "../../src/drawings/engine.js";
import { tablePiece } from "../../src/shared/drawing/testpieces.js";
import { db } from "../../src/store/db.js";
import type { Item } from "../../src/shared/protocol.js";
import { keyOf, styleFor, wallsFor } from "../fixtures/wall-drawings/keys.js";

type Model = Extract<Item, { kind: "model" }>;
const turn = newTurn();
const ctx = { ...newTurnCtx(), turn };
const tools = workshopTools(ctx);
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find((t) => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);

// Set B, built from its answer key and put on its slab
const k = keyOf("b");
await call("save_wall_style", styleFor(k, "Set B"));
const walls = wallsFor(k, "Set B", "Set B");
const items: Record<string, string> = {};
for (const { line: _l, ...w } of walls) items[w.tag] = (await call("make_wall_frame", { ...w, openings: w.openings.map((o) => (o.lintel ? o : { ...o, lintel: { size: [240, 45], pieces: 2, on: "edge" } })) })).item;
const arr = await call("arrange_models", { title: "Set B on its slab", base: { length: k.slab.overall_x, width: k.slab.overall_y }, pieces: walls.map((w) => ({ item: items[w.tag], name: w.tag, line: w.line })) });
assert.equal(arr.error, undefined, String(arr.error));

// it asks once, together, for who it's for, the job and the timber; a frame has no finish to ask about
const needs = await makeShopDrawing(turn, { model: arr.item });
assert.deepEqual(needs.needs!.slice(0, 2), ["who it's for (the client)", "the job or project name"]);
assert.match(needs.needs![2], /what it's made of, as they'd order it .*the model only says pine/);
assert.equal(needs.needs!.length, 3);
const t0 = performance.now();
const made = await makeShopDrawing(turn, { model: arr.item, client: "Sample client", project: "Sample pavilion", materials: { all: "MGP10 pine" } });
const ms = performance.now() - t0;
assert.equal(made.error, undefined, String(made.error));
assert.equal(made.number, "SAM-SD-001");
assert.equal(made.revision, "P1");
assert.deepEqual(made.sheets, ["FRAME PLAN AND SHEET LIST", ...k.walls.map((w) => `WALL ${w.tag} FRAME`), "MEMBER SCHEDULE"]);
assert.match(String(made.drew), /^9 sheets: the frame plan at 1:50 with the sheet list, 7 walls seen from outside with every member marked and sized \(W1 at 1:\d+, .*W7 at 1:\d+\), and the member schedule for the whole set$/);
assert.match(String(made.say), /the drawings and the 3D model come from the same wall values/);
assert.match(String((made as { checks?: string }).checks), /^Every check on the sheets passed/);
assert.ok((made.assumed as string[]).includes("bracing, tie-downs and fixings aren't drawn"));
// kept: the revision with the walls' values, its files in the managed folder (a DXF a member)
const d = drawingByNumber("SAM-SD-001")!;
const r1 = revisionsOf(d.id)[0];
assert.equal(r1.input.frames!.length, 7);
assert.ok(existsSync(r1.pdf) && existsSync(r1.dxf) && r1.pdf.startsWith(SHOP_DIR) && SHOP_DIR.startsWith(TEST_DIR));
assert.ok(statSync(r1.pdf).size > 25_000 && statSync(r1.dxf).size > 100_000, "the PDF and DXF have the drawing");
assert.equal(readdirSync(r1.parts_dir).length, 52, "a DXF for each of the 52 member marks");
assert.deepEqual((made as { files?: unknown }).files, { pdf: "SAM-SD-001 P1 Set B on its slab.pdf", dxf: "SAM-SD-001 P1 Set B on its slab.dxf", parts: 52, folder: "models/shop-drawings in the folder the app manages" });
const shown = getItem(made.shown!) as Extract<Item, { kind: "shopdrawing" }>;
assert.equal(shown.payload.sheets.length, 9);
assert.equal(shown.payload.rev, "P1");

// show, export (PDF, DXF, the members) and look work on it
assert.equal((showShopDrawing(turn, { query: "SAM-SD-001" }) as { revision: string }).revision, "P1");
for (const as of ["pdf", "dxf", "parts"] as const) {
  const e = exportShopDrawing(turn, { drawing: "SAM-SD-001", as });
  assert.ok("path" in e && existsSync(e.path!), as);
}
if (existsSync(path.join(process.cwd(), ".venv", "Scripts", "python.exe"))) {
  const look = (await shopTools(ctx).find((t) => t.name === "look_at_drawing")!.handler({ drawing: "SAM-SD-001", sheets: [1, 2] }, {})) as { content: { type: string; text?: string }[] };
  assert.match(look.content[0].text!, /sheet 1 of 9: Set B on its slab – FRAME PLAN AND SHEET LIST\. Views: P FRAME PLAN/);
  assert.equal(look.content.filter((c) => c.type === "image").length, 2, "both sheets drawn as pictures");
  stopRenderWorkers();
} else console.log("(no Python here: look_at_drawing's pictures weren't tried)");

// added views and sizes are for a piece's shop drawing, not a frame drawing: refused in a sentence, nothing made
assert.match(String((await addDrawingView(turn, { drawing: "SAM-SD-001", kind: "3d" })).error), /^This is a frame drawing, drawn straight from the walls' values/);
assert.match(String(((await addDimension(turn, { drawing: "SAM-SD-001", sheet: 2, view: "E1", from: { part: 1, feature: "left" }, to: { part: 1, feature: "right" } })) as { error?: string }).error), /^This is a frame drawing/);
assert.equal(revisionsOf(d.id).length, 1);

// W2 changed (studs at 600) but not brought into the arrangement: refused, saying how to bring it in
const w2 = await call("change_wall_frame", { item: items.W2, changes: [{ action: "set", wall: { spacing: 600 } }] });
assert.equal(w2.error, undefined, String(w2.error));
assert.match(w2.arrangement_note, /change_arrangement with refresh/);
const stale = await makeShopDrawing(turn, { drawing: "SAM-SD-001", change: "W2 studs at 600" });
assert.equal(stale.error, "W2 has been changed since it was put on the base. Bring the change in first (change_arrangement with refresh on W2), then make the drawings again, so they agree with the model.");
// refreshed, the reissue is P2 with the change in the revisions, drawn from the new arrangement; P1 kept
const fresh = await call("change_arrangement", { item: arr.item, changes: [{ action: "refresh", piece: "W2" }] });
assert.equal(fresh.error, undefined, String(fresh.error));
const p2 = await makeShopDrawing(turn, { drawing: "SAM-SD-001", change: "W2 studs at 600" });
assert.equal(p2.error, undefined, String(p2.error));
assert.equal(p2.revision, "P2");
const revs = revisionsOf(d.id);
assert.deepEqual(revs.map((r) => [r.rev, r.text]), [["P1", "Preliminary issue"], ["P2", "W2 studs at 600"]]);
assert.ok(existsSync(revs[0].pdf), "P1's PDF is kept");
assert.equal(drawingByNumber("SAM-SD-001")!.model_item, fresh.item, "drawn from the refreshed arrangement");
assert.equal((revs[1].input.frames!.find((f) => f.piece === "W2")!.params as { spacing: number }).spacing, 600);
// issued for approval: revision A, the same walls
const issued = await setDrawingStatus(turn, { drawing: "SAM-SD-001", status: "FOR APPROVAL" });
assert.equal((issued as { revision: string }).revision, "A");
assert.deepEqual(revisionsOf(d.id).at(-1)!.input.frames, revs[1].input.frames);
assert.equal(revisionsOf(d.id).at(-1)!.sheets.length, 9);

// one wall on its own: one sheet, its member table on it
const one = await makeShopDrawing(turn, { model: items.W7, client: "Sample client", project: "Sample pavilion", asked: true });
assert.equal(one.error, undefined, String(one.error));
assert.deepEqual(one.sheets, ["WALL W7 FRAME"]);
assert.match(String(one.drew), /^1 sheet: the wall seen from outside with every member marked and sized \(W7 at 1:\d+\), with its member table$/);
assert.ok((one.assumed as string[]).includes("timber not given (to be confirmed, on the sheets)"));

// a piece that isn't a wall frame: an outline on the plan, no elevation, and the result says so
const bench = showModel(turn, { title: "Sample table", payload: tablePiece() });
assert.ok("item" in bench);
const mixed = await call("arrange_models", { title: "Wall and table", base: { length: 7000, width: 4000 }, pieces: [{ item: items.W1, name: "W1", at: [0, 0] }, { item: bench.item.id, name: "Table", at: [3000, 1500] }] });
assert.equal(mixed.error, undefined, String(mixed.error));
const m = await makeShopDrawing(turn, { model: mixed.item, client: "Sample client", project: "Sample pavilion", asked: true });
assert.equal(m.error, undefined, String(m.error));
assert.deepEqual(m.sheets, ["FRAME PLAN AND SHEET LIST", "WALL W1 FRAME", "MEMBER SCHEDULE"]);
assert.equal((m as { not_drawn?: string }).not_drawn, "Table is on the plan as an outline only: not a wall frame, so no elevation");
const mr = revisionsOf(drawingByNumber(m.number!)!.id)[0];
assert.match(mr.sheets[0].title, /FRAME PLAN/);
// an arrangement with no wall frames at all: as before, ask on one piece's own model
const tables = await call("arrange_models", { title: "Two tables", pieces: [{ item: bench.item.id, name: "A", at: [0, 0] }, { item: bench.item.id, name: "B", at: [2000, 0] }] });
assert.match(String((await makeShopDrawing(turn, { model: tables.item, client: "C", project: "P", asked: true })).error), /^Shop drawings work on one model at a time, so ask for that on one piece's own model/);
// a wall whose own saved model is gone (the store keeps the newest 500) is said, never drawn as an outline
db.prepare("DELETE FROM items WHERE id = ?").run(items.W1);
assert.match(String((await makeShopDrawing(turn, { model: mixed.item, client: "C", project: "P", asked: true })).error), /^W1's own wall model is no longer kept, so its sizes can't be read for the drawings\./);
console.log(`frame tools: Set B (${(getItem(arr.item) as Model).payload.parts.length} parts) made, checked and its files written in ${Math.round(ms)} ms`);

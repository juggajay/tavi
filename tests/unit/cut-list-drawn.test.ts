// The cut list, labels and cutting layout name each part's material as its shop drawing does (4 December 2026): a real
// set was issued "Western red cedar" with its rods steel, and the cut list still said pine, the model's own material
// (only a colour in the viewer). Once a drawing has been issued from the model, the newest revision's materials name each
// part, the answer says which drawing and revision, and a steel rod stays steel under an "all" material. With no
// drawing, nothing changes. Stock on hand matches a named material whatever its capitals. Made-up model and job.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { createItem, getItem } from "../../src/store/items.js";
import { makeShopDrawing } from "../../src/brain/shopTools.js";
import { cutListOf, planCutting, workshopTools } from "../../src/workshop/tools.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import { labelPages } from "../../src/workshop/labels.js";
import { getDoc } from "../../src/files/library.js";
import { PYTHON } from "../../src/files/python.js";
import { db } from "../../src/store/db.js";
import { stopRenderWorkers } from "../../src/drawings/engine.js";
import type { Item, ModelPayload } from "../../src/shared/protocol.js";

type Model = Extract<Item, { kind: "model" }>;
const reader = existsSync(path.join(process.cwd(), ".venv", "Scripts", "python.exe"));
// two boards with a hole each and a steel rod through both: the boards are pine in the model, the rod steel
const hole = { type: "cyl" as const, r: 6, h: 35, axis: "y" as const, at: [150, 0, 45] as [number, number, number] };
const payload: ModelPayload = { parts: [
  { id: "a", name: "Front board", material: "pine", stock: { type: "box", size: [300, 35, 90] }, cuts: [hole], at: [0, 0, 0] },
  { id: "b", name: "Back board", material: "pine", stock: { type: "box", size: [300, 35, 90] }, cuts: [hole], at: [0, 35, 0] },
  { id: "r", name: "Rod", material: "steel", stock: { type: "cyl", r: 6, h: 70, axis: "y", at: [0, 0, 0] }, at: [150, 0, 45] },
] };
const turn = newTurn();
const ctx = { ...newTurnCtx(), turn };
const tool = (name: string) => workshopTools(ctx).find((t) => t.name === name)!;
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tool(name).handler(args, {})) as { content: { text: string }[] }).content[0].text);
const byName = (rows: { name: string; material: string }[]) => Object.fromEntries(rows.map((r) => [r.name, r.material]));

try {
  const model = createItem(turn, { kind: "model", title: "Sample rod bench", payload }) as Model;
  const other = createItem(turn, { kind: "model", title: "Sample rod bench, not drawn", payload }) as Model;
  // 1. no drawing yet: the model's own materials, as before, and nothing said about a drawing
  const before = await call("cut_list", { item: model.id });
  assert.deepEqual(byName(before.rows), { BOARD: "pine", ROD: "steel" }, JSON.stringify(before.rows.map((r: { name: string }) => r.name)));
  assert.equal(before.materials_from, undefined);
  assert.deepEqual(makeCutList(payload, "x").rows.map((r) => r.material), before.rows.map((r: { material: string }) => r.material), "the same list as before this change");

  // 2. issued with everything "Western red cedar": the boards are cedar, the rod stays steel, said with the drawing
  const made = (await makeShopDrawing(turn, { model: model.id, project: "Sample job", client: "Sample client", materials: { all: "Western red cedar" }, finish: "Oiled", asked: true })) as { number: string; revision: string; error?: string };
  assert.equal(made.error, undefined, String(made.error));
  const after = await call("cut_list", { item: model.id });
  assert.deepEqual(byName(after.rows), { BOARD: "Western red cedar", ROD: "Steel" });
  assert.equal(after.materials_from, `Materials as named on shop drawing ${made.number} revision ${made.revision}. The model's own material is only its colour.`);
  assert.ok(after.rows.every((r: { kind: string }) => ["pine", "steel"].includes(r.kind)), "the model's own material is kept beside it");
  assert.deepEqual(after.totals.map((t: { material: string; section: string }) => `${t.material} ${t.section}`).sort(), ["Steel 12 × 12 mm", "Western red cedar 35 × 90 mm"].sort(), JSON.stringify(after.totals));
  // the screen's table says it too
  const shown = turn.items.map((id) => getItem(id)!).filter((it) => it.kind === "table" && it.title.endsWith("cut list")).at(-1)!;
  assert.ok(shown.kind === "table" && shown.payload.note?.includes(`shop drawing ${made.number} revision ${made.revision}`));
  assert.equal((await call("cut_list", { item: other.id })).materials_from, undefined, "another model, never drawn, is unchanged");
  assert.equal(byName((await call("cut_list", { item: other.id })).rows).BOARD, "pine");

  // 3. labels name them the same way
  const { list } = cutListOf(turn, model);
  const words = labelPages(list, "medium", "2026-12-04").flatMap((p) => p.labels.flatMap((l) => l.texts.map((t) => t.s)));
  assert.equal(words.filter((w) => w === "WESTERN RED CEDAR").length, 2);
  assert.equal(words.filter((w) => w === "STEEL").length, 1);
  assert.ok(!words.includes("PINE"));
  const labels = await call("part_labels", { item: model.id, size: "small" });
  assert.equal(labels.materials_from, after.materials_from);

  // 4. the cutting layout groups and buys by the drawing's names; stock on hand named in other capitals is used
  db.prepare("INSERT INTO workshop_stock (id,line_json) VALUES (?,?)").run("stock-sample", JSON.stringify({ id: "stock-sample", mode: "lengths", material: "western red cedar", thickness: 35, width: 90, length: 1200, count: 1, offcut: false, grain: "length" }));
  const plan = planCutting(ctx, { item: model.id }) as { mode: string; materials_from?: string; buying: { material: string; from_stock_on_hand: unknown[]; buy: unknown[] }[] }[];
  assert.ok(Array.isArray(plan), JSON.stringify(plan));
  assert.deepEqual(plan.map((g) => g.buying[0].material).sort(), ["Steel", "Western red cedar"]);
  const cedar = plan.find((g) => g.buying[0].material === "Western red cedar")!;
  assert.equal(cedar.materials_from, after.materials_from);
  assert.deepEqual(cedar.buying[0].from_stock_on_hand, [{ length_mm: 1200, count: 1, offcut: false }], "both boards from the length on hand");
  assert.deepEqual(cedar.buying[0].buy, []);
  db.prepare("DELETE FROM workshop_stock WHERE id=?").run("stock-sample");

  // 5. reissued with other words: the newest revision names them; an entry naming the rod changes it
  const again = (await makeShopDrawing(turn, { drawing: made.number, materials: { all: "Spotted gum", rod: "M12 galvanised rod" }, change: "Timber changed" })) as { revision: string; error?: string };
  assert.equal(again.error, undefined, String(again.error));
  const third = await call("cut_list", { item: model.id });
  assert.deepEqual(byName(third.rows), { BOARD: "Spotted gum", ROD: "M12 galvanised rod" });
  assert.match(third.materials_from, new RegExp(`revision ${again.revision}\\.`));

  // 6. the workbook: its rows and its totals sheet name the drawing (the office files need the Python reader)
  if (!reader) console.log("(no Python here: the cut list's workbook wasn't tried)");
  else {
    const book = await call("cut_list", { item: model.id, file: true });
    const doc = getDoc(book.file.file)!;
    const read = JSON.parse(execFileSync(PYTHON, ["-I", "-c", "import openpyxl,sys,json;w=openpyxl.load_workbook(sys.argv[1]);print(json.dumps({'rows':list(w['Parts'].values)[2:],'totals':w['Totals']['A1'].value}));w.close()", doc.path], { encoding: "utf8" }));
    assert.deepEqual(read.rows.map((r: unknown[]) => r[6]), third.rows.map((r: { material: string }) => r.material));
    assert.match(read.totals, new RegExp(`materials as on shop drawing ${made.number} revision ${again.revision}`));
  }
  console.log("cut list, labels and cutting layout: materials as the newest issued drawing names them, the rod kept steel, stock matched whatever its capitals");
} finally {
  stopRenderWorkers();
}

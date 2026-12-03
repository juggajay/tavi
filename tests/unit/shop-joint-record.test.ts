// A bot names a joint and records how it's fixed and whose it is, on the model as it is (December 2026): a drawing had
// called corner half laps "tenons" and a lattice in its rebate "tenons and notches", and the bot couldn't put it right
// without rebuilding the model. record_joint does it by the detail's letter or by the two parts; the drawing then says
// it everywhere. And preview_shop_drawing shows what a drawing would come out as, its sheets and checks, without issuing
// anything: no revision, no files kept, the drawing's revision unchanged. Made-up frame.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { newTurn, newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { makeShopDrawing, previewShopDrawing, recordJoint, shopTools } from "../../src/brain/shopTools.js";
import { showModel } from "../../src/brain/modelTools.js";
import { getItem } from "../../src/store/items.js";
import { revisionsOf } from "../../src/store/shopdrawings.js";
import { db } from "../../src/store/db.js";
import { SHOP_DIR } from "../../src/drawings/shop.js";
import { stopRenderWorkers } from "../../src/drawings/engine.js";
import { makeSet } from "../../src/shared/drawing/sheets.js";
import { createBot } from "../../src/hq/bots.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import type { Item, ModelPart } from "../../src/shared/protocol.js";

fakeAccountProtection();
createBot({ id: "lead", name: "Main" });
const owner = createBot({ id: "maker", name: "Maker" });
const turn = newTurn({ bot: owner.id, job_id: `lh-${owner.id}-${randomUUID()}` });
const ctx: TurnCtx = { ...newTurnCtx(), bot: owner.id, turn };
const call = async (name: string, args: Record<string, unknown>) => {
  const tool = shopTools(ctx).find((t) => t.name === name);
  assert.ok(tool, name);
  return (await tool.handler(args, {})) as { content: { type: string; text?: string; data?: string }[] };
};
type Model = Extract<Item, { kind: "model" }>;

// a frame of four members with corner half laps, 70 x 30, each half 15 deep
const lapped = (id: string, name: string, size: [number, number, number], cuts: [number, number, number][], at: [number, number, number]): ModelPart => ({ id, name, material: "pine", stock: { type: "box", size }, cuts: cuts.map((c) => ({ type: "box" as const, size: [70, 15, 70] as [number, number, number], at: c })), at });
const parts = [
  lapped("rb", "Bottom rail", [600, 30, 70], [[0, 15, 0], [530, 15, 0]], [0, 0, 0]),
  lapped("rt", "Top rail", [600, 30, 70], [[0, 15, 0], [530, 15, 0]], [0, 0, 330]),
  lapped("sl", "Stile", [70, 30, 400], [[0, 0, 0], [0, 0, 330]], [0, 0, 0]),
  lapped("sr", "Stile", [70, 30, 400], [[0, 0, 0], [0, 0, 330]], [530, 0, 0]),
];

try {
  const shown = showModel(turn, { title: "Sample frame", payload: { parts } });
  assert.ok("item" in shown);
  const made = await makeShopDrawing(turn, { model: shown.item.id, project: "Sample job", client: "Sample client", asked: true });
  assert.ok(made.number);
  const number = made.number;
  const row = db.prepare("SELECT id FROM shop_drawings WHERE number = ?").get(number) as { id: string };

  // 1. by its letter on the drawing: name, words, fixing, whose. Nothing rebuilt: the parts are as they were.
  const r = recordJoint(turn, { drawing: number, detail: "A", name: "corner halving", kind: "each half 15 deep", fixing: "glued", by: "owner" });
  assert.ok(!("error" in r), JSON.stringify(r));
  assert.deepEqual((r as { drawing_will_say: unknown }).drawing_will_say, { name: "CORNER HALVING", fixing: "GLUED", joint_by: "as directed (his)" });
  const m = getItem(shown.item.id) as Model;
  assert.deepEqual(m.payload.parts, parts, "the model's parts are unchanged");
  assert.deepEqual(m.payload.design, { by: "owner", joints: [{ parts: ["Stile", "Bottom rail"], kind: "each half 15 deep", name: "corner halving", fixing: "glued", by: "owner" }] });
  // the drawing made from it now says it
  const t = makeSet({ model: m.payload, title: "T", number: "S-1", revision: "P1", status: "PRELIMINARY", revisions: [{ rev: "P1", date: "04.12.26", text: "P", by: "LH" }], project: "S", client: "S", drawn: "LH", date: "04.12.26" }).joints.types[0];
  assert.deepEqual([t.name, t.words, t.fixNote, t.by], ["CORNER HALVING", "EACH HALF 15 DEEP", "GLUED", "owner"]);

  // 2. by its parts: a change to who chose it keeps the name; leaving the fixing out keeps it; an empty one clears it
  const again = recordJoint(turn, { model: shown.item.id, parts: ["stile", "top rail"], by: "assistant" });
  assert.ok(!("error" in again));
  const d2 = (getItem(shown.item.id) as Model).payload.design!;
  assert.equal(d2.by, "mixed");
  assert.deepEqual(d2.joints, [{ parts: ["Stile", "Bottom rail"], kind: "each half 15 deep", name: "corner halving", fixing: "glued", by: "assistant" }]);
  const cleared = recordJoint(turn, { model: shown.item.id, parts: ["stile", "bottom rail"], fixing: "", by: "owner" }) as { drawing_will_say: { fixing: string } };
  assert.equal(cleared.drawing_will_say.fixing, "TO BE CONFIRMED", "no fixing said: to be confirmed, never a guess");

  // 3. what it can't tell: a letter there isn't, parts that don't meet, one word for two kinds of part
  const noLetter = recordJoint(turn, { drawing: number, detail: "Z", name: "x", by: "owner" });
  assert.match((noLetter as { error: string }).error, /There's no detail Z on .*Its details are A/);
  const ask = recordJoint(turn, { model: shown.item.id, parts: ["rail", "stile"], by: "owner" });
  assert.ok("ask" in ask, JSON.stringify(ask));
  assert.deepEqual((ask as { candidates: string[] }).candidates.sort(), ["bottom rail", "top rail"]);
  const apart = recordJoint(turn, { model: shown.item.id, parts: ["bottom rail", "top rail"], by: "owner" });
  assert.match((apart as { error: string }).error, /don't meet anywhere/);
  // through the tool, the same
  const viaTool = JSON.parse((await call("record_joint", { drawing: number, detail: "A", name: "corner halving", fixing: "glued", by: "owner" })).content[0].text!);
  assert.equal(viaTool.drawing_will_say.name, "CORNER HALVING");

  // 4. the preview: its sheets as pictures and every check, nothing issued or kept
  const revsBefore = revisionsOf(row.id).length;
  const filesBefore = readdirSync(SHOP_DIR, { recursive: true });
  const itemsBefore = (db.prepare("SELECT count(*) AS n FROM items").get() as { n: number }).n;
  // (the pictures need the drawings' reader; where it isn't set up, the rest of the preview is still tried)
  const reader = existsSync(path.join(process.cwd(), ".venv", "Scripts", "python.exe"));
  if (!reader) console.log("(no Python here: the preview's pictures weren't tried)");
  const p = await previewShopDrawing(turn, { drawing: number, sheets: reader ? [1, 2] : [] });
  assert.ok(!("error" in p), JSON.stringify(p));
  if ("error" in p) throw new Error();
  assert.equal(p.pictures.length, reader ? 2 : 0);
  for (const pic of p.pictures) assert.equal(pic.png.subarray(1, 4).toString(), "PNG");
  assert.equal(p.checks, "Every check passed.");
  assert.equal(p.would_issue, "Yes.");
  assert.match(p.note, /Nothing was issued or kept and no revision was used; .* is still at P1/);
  assert.equal(revisionsOf(row.id).length, revsBefore, "no revision made");
  assert.deepEqual(readdirSync(SHOP_DIR, { recursive: true }), filesBefore, "no drawing files written");
  assert.equal((db.prepare("SELECT count(*) AS n FROM items").get() as { n: number }).n, itemsBefore, "nothing shown or kept");
  // through the tool: its words, then up to four pictures
  if (reader) {
    const viaPreview = await call("preview_shop_drawing", { drawing: number });
    assert.equal(viaPreview.content[0].type, "text");
    assert.ok(viaPreview.content.slice(1).every((c) => c.type === "image"));
    assert.ok(viaPreview.content.length >= 2 && viaPreview.content.length <= 5);
    assert.match(viaPreview.content[0].text!, /"would_issue": "Yes\."/);
  }
  assert.equal(revisionsOf(row.id).length, revsBefore);
  // and the real issue afterwards takes the next revision as usual
  const reissued = await makeShopDrawing(turn, { drawing: number, change: "Corner joints named" });
  assert.equal(reissued.revision, "P2");
  console.log("joint records and previews: ok");
} finally {
  stopRenderWorkers();
}

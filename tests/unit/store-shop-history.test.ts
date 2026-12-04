import "../isolate.js";
import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import path from "node:path";
import { saveRevision, revisionsOf, getRevision, type Drawing, type DrawingRev } from "../../src/store/shopdrawings.js";
import { previewOf, itemForEntry } from "../../src/files/everything.js";
import { payloadFor } from "../../src/drawings/shop.js";
import { SHOPDRAWING } from "../../src/store/shopdrawings.js";

const drawing: Drawing = { id: "sd_0000abcd", number: "MAD-SD-001", job: "MAD", project: "Made-up garden", client: "Nemi Venn", title: "Made-up panel", status: "PRELIMINARY", rev: "P1", model_item: null, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" };
for (let i = 1; i <= 65; i++) {
  const rev = `P${i}`, at = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
  const record: DrawingRev = { drawing_id: drawing.id, rev, status: drawing.status, text: "Made-up change", date: "01.01.26", model: { parts: [{ id: "top", name: "Top", material: "pine", stock: { type: "box", size: [100, 20, 50] } }] }, input: { title: drawing.title }, sheets: [{ title: "General arrangement", aspect: 420 / 297 }], pdf: path.join(TEST_DIR, `${rev}.pdf`), dxf: path.join(TEST_DIR, `${rev}.dxf`), parts_dir: TEST_DIR, item_id: null, made_at: at };
  saveRevision({ ...drawing, rev, updated_at: at }, record, true);
}
assert.equal(revisionsOf(drawing.id).length, 65);
const latest = await previewOf(drawing.id);
assert.equal(latest?.rev, "P65");
assert.equal(latest?.revisions?.length, 65, "the Files revision selector keeps all history");
const payload = payloadFor(drawing, getRevision(drawing.id, "P65")!);
assert.ok(SHOPDRAWING.safeParse(payload).success);
assert.equal(payload.revisions.length, 60);
assert.equal(payload.revisions[0].rev, "P6");
assert.equal(payload.revisions.at(-1)!.rev, "P65");
assert.equal((await itemForEntry(drawing.id))?.kind, "shopdrawing");
for (const rev of ["P1", "P60", "P61"]) assert.equal((await previewOf(drawing.id, { rev }))?.rev, rev);
console.log("shop history: newest item has 60 entries, all 65 revisions stay stored and selectable");

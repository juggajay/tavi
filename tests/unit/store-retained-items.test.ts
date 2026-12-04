import "../isolate.js";
import assert from "node:assert/strict";
import { db } from "../../src/store/db.js";
import { createItem, findItems, getItem, pinItem } from "../../src/store/items.js";
import { listEverything } from "../../src/files/everything.js";

const model = createItem(null, { kind: "model", title: "Made-up garden seat", payload: {
  parts: [{ id: "top", name: "Top", stock: { type: "box", size: [100, 20, 50] }, at: [0, 0, 0], material: "pine" }],
} });
const sketch = createItem(null, { kind: "sketch", title: "Made-up seat plan", payload: {
  shapes: [{ type: "line", a: [0, 0], b: [100, 0] }],
} });
const pinned = createItem(null, { kind: "note", title: "Made-up zephyr receipt", payload: { rows: [] } });
pinItem(pinned.id, true);
const ordinary = createItem(null, { kind: "note", title: "Made-up old answer", payload: { rows: [] } });
for (const item of [model, sketch, pinned, ordinary]) db.prepare("UPDATE items SET shown_at=? WHERE id=?").run("2026-01-01T00:00:00.000Z", item.id);
for (let i = 0; i < 500; i++) createItem(null, { kind: "note", title: `Made-up answer ${i}`, payload: { rows: [] } });
assert.ok(getItem(model.id), "models survive answer retention");
assert.ok(getItem(sketch.id), "sketches survive answer retention");
assert.equal(listEverything({ group: "models" }).total, 1);
assert.equal(listEverything({ group: "sketches" }).total, 1);
assert.equal(getItem(ordinary.id), null, "the ordinary answer limit still applies");
assert.equal(db.prepare("SELECT COUNT(*) n FROM items WHERE pinned_at IS NULL AND kind NOT IN ('model','sketch')").get()!.n, 500);
assert.equal(findItems("zephyr")[0]?.id, pinned.id, "old retained pins are searchable");
// Ranking must also work beyond 3,000 retained records, without recency cancelling a match.
db.prepare("UPDATE items SET shown_at=? WHERE id=?").run("2025-01-01T00:00:00.000Z", pinned.id);
const insert = db.prepare("INSERT INTO items SELECT ?, kind, 'Made-up filler', source, payload_json, origin, job_id, seq, created_at, shown_at, pinned_at FROM items WHERE id=?");
for (let i = 0; i < 3100; i++) insert.run(`itm_retained${i}`, model.id);
assert.equal(findItems("zephyr", 1)[0]?.id, pinned.id);
assert.equal(findItems("no-such-made-up-word").length, 0);
console.log("retained items: models, sketches, pins, answer limit and search ranking pass");

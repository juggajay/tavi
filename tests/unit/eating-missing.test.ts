// A fresh install without the Australian food data: every food entry point says so plainly, with the one command that
// fetches it (the Food routes the apps read, log_food's answer, find_food's note), and the log still works with his own
// foods, labels and barcodes. No food table is written here; made-up products only; no network.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { createBot } from "../../src/hq/bots.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { eatingTools } from "../../src/hq/toolbox/eating.js";
import { db } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";
import { REFERENCE_MISSING, referenceStatus } from "../../src/eating/reference.js";
import { rig } from "./hq-api-fixture.test.js";

fakeAccountProtection();
setSetting("time.zone", "Australia/Sydney");
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => /^https?:\/\/(127\.0\.0\.1|localhost)/.test(String(input)) ? realFetch(input, init) : Promise.reject(new Error(`no network in tests: ${input}`));
assert.equal(referenceStatus().ready, false);
assert.match(REFERENCE_MISSING, /node scripts\/eating\/fetch-food-data\.mjs$/, "the one command that fetches it");
assert.match(REFERENCE_MISSING, /your own foods, labels and barcodes are found/);
const lead = createBot({ id: "main", name: "Main", servers: ["calc"] });
let job = 0;
const turn = (): TurnCtx => { const ctx = newTurnCtx(); ctx.bot = lead.id; ctx.turn.bot = lead.id; ctx.turn.job_id = `job-${++job}`; noteRequester(ctx.turn.job_id, true); return ctx; };
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await eatingTools(turn()).find(t => t.name === name)!.handler(args as never, {})).content[0] as { text: string }).text);

// Words nothing of his matches: not saved, and the answer says plainly why, with the command.
const banana = await call("log_food", { items: [{ words: "a medium banana" }] });
assert.equal(banana.saved.length, 0); assert.equal(banana.not_saved.length, 1);
assert.equal(banana.food_data, REFERENCE_MISSING);
assert.equal((await call("find_food", { words: "banana" })).note, REFERENCE_MISSING);
// His own label still works: saved, then logged by its food_ref.
const label = await call("save_food_label", { name: "Oat bar", brand: "Made-up Mills", serve_g: 40, serve_name: "bar", per_100g: { kj: 1800, protein_g: 8, fat_g: 15, carb_g: 60, sugars_g: 20, fibre_g: 6, sodium_mg: 150 } });
assert.equal(label.saved, true, JSON.stringify(label));
const bar = await call("log_food", { items: [{ words: "an oat bar", food_ref: label.food_ref, count: 1 }] });
assert.equal(bar.saved.length, 1, JSON.stringify(bar)); assert.equal(bar.food_data, undefined, "nothing missing in this answer");
// A barcode: answered from the kept product (never the network here).
const CODE = "9300000000019";
db.prepare("INSERT INTO eating_product_cache(barcode,status,fetched_at,body_json) VALUES (?,?,?,?)").run(CODE, "found", new Date().toISOString(), JSON.stringify({ barcode: CODE, name: "Toasty Oat Clusters", brand: "Made-up Mills", basis: "g", quantity: "500 g", serve_g: 45, serve_name: "45 g",
  per100: { kj: 1650, protein_g: 10, fat_g: 9, sat_fat_g: 1.5, carb_g: 65, sugars_g: 18, fibre_g: 8, sodium_mg: 200, alcohol_g: null } }));
const scanned = await call("log_food", { items: [{ words: "toasty oat clusters", barcode: CODE, grams: 45 }] });
assert.equal(scanned.saved.length, 1, JSON.stringify(scanned));
// The routes the phone's Add food and the desktop's Food read carry the same words.
const r = await rig();
try {
  const food = await r.request("/body/food");
  assert.equal(food.status, 200, food.text);
  assert.deepEqual(food.data.reference, { ready: false, words: REFERENCE_MISSING });
  const found = await r.request("/body/food/find?q=oat");
  assert.ok(found.data.foods.some((f: { name: string }) => f.name === "Oat bar"), "his own foods are found");
} finally { await r.close(); globalThis.fetch = realFetch; }
console.log("No food data yet: said plainly with the command, everywhere; his own foods, labels and barcodes still work.");

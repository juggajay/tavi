// The food log's tools in the Health group: savers only on a turn he asked for (never background), a test turn saving
// nothing, readers on any turn; an unmatched item saves nothing and gives choices; the bot's own estimate kept as rough
// and marked; a label that doesn't add up not saved; meals, undo, targets; the house food record changed through the
// Home code only when the bot also has the Home tools, otherwise handed back. A made-up food table and products only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { createBot } from "../../src/hq/bots.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { eatingTools } from "../../src/hq/toolbox/eating.js";
import { listedTools } from "../../src/hq/toolbox/tools.js";
import { db } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";
import { changePantry, pantry } from "../../src/home/store.js";
import { madeUpReference } from "./eating-fixture.js";
import { bodyTools } from "../../src/hq/toolbox/body.js";
import { oneCoffee } from "../../src/eating/log.js";
import { bus } from "../../src/events.js";

fakeAccountProtection();
setSetting("time.zone", "Australia/Sydney");
madeUpReference();
const names = listedTools("body").map(t => t.name);
for (const n of ["log_food", "log_meal_estimate", "save_food_label", "save_meal", "undo_food", "set_food_targets", "find_food", "read_food"]) assert.ok(names.includes(n), n);
const lead = createBot({ id: "main", name: "Main", servers: ["calc"] });
const keeper = createBot({ id: "moss", name: "Moss", servers: ["calc", "body"] });
const other = createBot({ id: "fern", name: "Fern", servers: ["calc"] });
const both = createBot({ id: "sage", name: "Sage", servers: ["body", "home"] });
let job = 0;
const turn = (bot: string, o: { asked?: boolean; background?: boolean; test?: boolean } = {}): TurnCtx => {
  const ctx = newTurnCtx(); ctx.bot = bot; ctx.turn.bot = bot; ctx.turn.job_id = `job-${++job}`;
  if (o.asked !== undefined) noteRequester(ctx.turn.job_id, o.asked);
  if (o.background) { ctx.background = true; ctx.turn.background = true; }
  if (o.test) ctx.test = true;
  return ctx;
};
const call = async (ctx: TurnCtx, name: string, args: Record<string, unknown> = {}) => {
  const result = await eatingTools(ctx).find(t => t.name === name)!.handler(args as never, {});
  const text = (result.content[0] as { text: string }).text;
  return { error: result.isError === true, value: text.startsWith("(test run") ? { practice: text } : JSON.parse(text) };
};
const entries = () => (db.prepare("SELECT COUNT(*) n FROM eating_log").get() as { n: number }).n;

/* ---------- who, and on which turns ---------- */
const items = [{ words: "2 weetbix" }, { words: "250 mL full cream milk" }];
assert.match((await call(turn(other.id, { asked: true }), "log_food", { items })).value.error, /does not grant the body checks/);
assert.match((await call(turn(lead.id), "log_food", { items })).value.error, /only when the owner asks/);
assert.match((await call(turn(lead.id, { asked: true, background: true }), "log_food", { items })).value.error, /only when the owner asks/, "a background turn saves nothing");
const practice = await call(turn(lead.id, { asked: true, test: true }), "log_food", { items });
assert.ok(!practice.error && /test|practice|nothing/i.test(JSON.stringify(practice.value)), JSON.stringify(practice.value));
assert.equal(entries(), 0, "a test turn saves nothing");
for (const ctx of [turn(lead.id), turn(lead.id, { background: true }), turn(lead.id, { asked: true, test: true })]) {
  assert.ok(!(await call(ctx, "find_food", { words: "banana" })).error, "find_food reads on any turn");
  assert.ok(!(await call(ctx, "read_food", {})).error, "read_food reads on any turn");
}

/* ---------- log_food ---------- */
const said = await call(turn(keeper.id, { asked: true }), "log_food", { items, meal: "breakfast" });
assert.ok(!said.error, JSON.stringify(said.value));
assert.equal(said.value.saved.length, 2); assert.deepEqual(said.value.not_saved, []);
assert.deepEqual(said.value.saved.map((s: { confidence: string }) => s.confidence), ["close", "close"]);
assert.match(said.value.saved[0].entry, /^eat_[a-f0-9]{16}$/); assert.match(said.value.saved[0].energy, /^\d+ Cal \(\d+ kJ\)$/);
assert.match(said.value.day, /Cal \([\d,]+ kJ\), protein \d+ g\./);
const unmatched = await call(turn(keeper.id, { asked: true }), "log_food", { items: [{ words: "a tin of tuna" }] });
assert.equal(unmatched.value.saved.length, 0); assert.equal(entries(), 2, "an unclear item saves nothing");
assert.match(unmatched.value.not_saved[0].question, /^Which did he mean: Tuna, canned in (springwater|oil), or Tuna, canned in (springwater|oil)\?$/);
const choice = unmatched.value.not_saved[0].choices.find((c: { name: string }) => /springwater/.test(c.name));
assert.ok(choice.food_ref.startsWith("ref:")); assert.match(unmatched.value.message, /call again with only those/);
// The meals after breakfast are given, so "my usual breakfast" below is the two breakfast items at any hour (a meal left
// out is guessed from the time, and from 4 to 10:30 am that is breakfast).
const chosen = await call(turn(keeper.id, { asked: true }), "log_food", { items: [{ words: "a tin of tuna", food_ref: choice.food_ref }], meal: "lunch" });
assert.equal(chosen.value.saved[0].amount, "95 g", "the chosen food and its can");
const nothing = await call(turn(keeper.id, { asked: true }), "log_food", { items: [{ words: "a slice of nana's slice" }] });
assert.equal(nothing.value.saved.length, 0); assert.match(nothing.value.not_saved[0].question, /pass your own estimate/);
const est = await call(turn(keeper.id, { asked: true }), "log_food", { items: [{ words: "a slice of nana's slice", estimate: { kj: 900, protein_g: 3, grams: 60 } }], meal: "snack" });
assert.equal(est.value.saved[0].confidence, "rough"); assert.equal(est.value.saved[0].estimated_by_bot, true, "the bot's own number is stored as rough and marked");
const day = await call(turn(lead.id, { background: true }), "read_food", {});
assert.ok(day.value.entries.some((e: { estimated_by_bot?: boolean }) => e.estimated_by_bot));
assert.ok(day.value.totals.rough_share > 0); assert.match(day.value.words, /rough estimates/);

/* ---------- a meal from a photo ---------- */
const snap = await call(turn(keeper.id, { asked: true }), "log_meal_estimate", { description: "Chicken, rice and a banana on a plate", meal: "dinner", items: [{ words: "chicken breast grilled about 150 g" }, { words: "1 cup rice", amount_said: true }, { words: "half a medium banana" }] });
assert.deepEqual(snap.value.saved.map((s: { confidence: string }) => s.confidence), ["rough", "close", "rough"], "photo amounts are rough unless he said them");

/* ---------- labels ---------- */
const bad = await call(turn(keeper.id, { asked: true }), "save_food_label", { name: "Crunch Bites", serve_g: 30, per_100g: { kj: 3000, protein_g: 10, fat_g: 10, carb_g: 60 } });
assert.equal(bad.value.saved, false); assert.match(bad.value.problems[0], /doesn't fit the rest/);
const good = await call(turn(keeper.id, { asked: true }), "save_food_label", { name: "Crunch Bites", brand: "Made-up Snacks", serve_g: 30, serve_name: "bag", per_100g: { kj: 1900, protein_g: 10, fat_g: 18, carb_g: 60 }, per_serve: { kj: 570, protein_g: 3, fat_g: 5.4, carb_g: 18 } });
assert.equal(good.value.saved, true);
const bag = await call(turn(keeper.id, { asked: true }), "log_food", { items: [{ words: "a bag of crunch bites", food_ref: good.value.food_ref }], meal: "snack" });
assert.equal(bag.value.saved[0].confidence, "exact"); assert.equal(bag.value.saved[0].amount, "30 g");
assert.match((await call(turn(lead.id), "save_food_label", { name: "X", per_100g: { kj: 1 } })).value.error, /only when the owner asks/);

/* ---------- meals, repeats, undo, targets ---------- */
const saved = await call(turn(keeper.id, { asked: true }), "save_meal", { name: "my usual breakfast", day: said.value.saved[0].day, meal: "breakfast" }); // the breakfast's own day, even across midnight
assert.equal(saved.value.items, 2);
const usual = await call(turn(keeper.id, { asked: true }), "log_food", { items: [{ words: "my usual breakfast" }], meal: "breakfast" });
assert.equal(usual.value.saved.length, 2);
const n = entries();
const undo = await call(turn(keeper.id, { asked: true }), "undo_food", { entry: "last" });
assert.equal(undo.value.removed.length, 2); assert.equal(entries(), n - 2);
const one = await call(turn(keeper.id, { asked: true }), "undo_food", { entry: bag.value.saved[0].entry });
assert.deepEqual(one.value.removed, ["a bag of crunch bites"]);
const info = await call(turn(keeper.id, { asked: true }), "set_food_targets", { body_kg: 80 });
assert.equal(info.value.saved, false); assert.match(info.value.info, /96 to 160 g/); assert.deepEqual(info.value.targets, [], "information only: nothing set");
const set = await call(turn(keeper.id, { asked: true }), "set_food_targets", { protein_g: 160, protein_low_g: 130 });
assert.equal(set.value.saved, true); assert.match(set.value.today, /Your targets: protein \d+ g of 130 to 160\./);
assert.match((await call(turn(lead.id, { background: true }), "set_food_targets", { protein_g: 100 })).value.error, /only when the owner asks/);

/* ---------- find_food ---------- */
const found = await call(turn(lead.id), "find_food", { words: "a banana" });
assert.equal(found.value.certain, true); assert.equal(found.value.best.name, "Banana, cavendish, peeled, raw");
assert.ok(found.value.best.portions.some((p: string) => /banana, medium: 120 g/.test(p))); assert.match(found.value.credit, /FSANZ/);

/* ---------- the house food record ---------- */
changePantry([{ name: "Tuna in springwater", action: "set", amount: "3 tins", place: "cupboard", source: "said" }]);
const tuna = await call(turn(keeper.id, { asked: true }), "save_food_label", { name: "Tuna in springwater", brand: "Harbour Gull", serve_g: 95, serve_name: "tin", per_100g: { kj: 480, protein_g: 24, fat_g: 1.5, carb_g: 0 } });
assert.equal(tuna.value.house_item, "Tuna in springwater");
const noHome = await call(turn(keeper.id, { asked: true }), "log_food", { items: [{ words: "a tin of tuna in springwater" }] });
assert.equal(noHome.value.saved[0].confidence, "exact");
assert.equal(noHome.value.house[0].house_item, "Tuna in springwater"); assert.match(noHome.value.house[0].message, /not changed here.*change_pantry/);
assert.equal(pantry().find(f => f.name === "Tuna in springwater")!.amount, "3 tins", "a bot without the Home tools leaves the house record alone");
const withHome = await call(turn(both.id, { asked: true }), "log_food", { items: [{ words: "a tin of tuna in springwater" }] });
assert.match(withHome.value.house[0].message, /Took 1 tins off Tuna in springwater in the house record; 2 tins left\./);
assert.equal(pantry().find(f => f.name === "Tuna in springwater")!.amount, "2 tins", "taken off through the Home code's own change");

/* ---------- open_health at food: the Add food page on the phone ---------- */
const shown: { item: { payload: Record<string, unknown> } }[] = [];
bus.on("item", (e: { item: { payload: Record<string, unknown> } }) => shown.push(e));
const phoneTurn = turn(keeper.id, { asked: true }); phoneTurn.turn.origin = { client: "phone", id: "phone-1" };
const open = await bodyTools(phoneTurn).find(t => t.name === "open_health")!.handler({ part: "food" } as never, {});
assert.equal(JSON.parse((open.content[0] as { text: string }).text).message, "The Add food page is open on his phone.");
assert.deepEqual(shown.at(-1)!.item.payload, { view: "food", part: "food" });

/* ---------- one tap for a coffee ---------- */
const first = await oneCoffee({ meal: "breakfast" });
assert.equal(first[0].counter, "coffee"); assert.equal(first[0].food_ref, "ref:F900110"); assert.equal(first[0].portion, "1 cup (250 mL)");
const second = await oneCoffee();
assert.equal(second[0].how, "repeated"); assert.equal(second[0].kj, first[0].kj, "the last coffee again");
console.log("eating-tools ok");

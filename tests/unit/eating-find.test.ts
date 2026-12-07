// Finding a food and turning his amount words into grams: the portion words ("2 slices", "1 cup", "a medium banana",
// "half a cup", "about 150 g"), the Australian tablespoon (20 mL), measures from the food data before our household
// table, a question instead of a guess, close variants not asked about but real choices asked, and his own foods and
// recent entries ranked first. A made-up food table only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { db, newId, nowIso } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";
import { findFood, searchFoods, candidate, tokens, fit } from "../../src/eating/find.js";
import { HOUSEHOLD, parseAmount, portionFor, type PortionFood } from "../../src/eating/portions.js";
import { referenceStatus } from "../../src/eating/reference.js";
import { madeUpReference } from "./eating-fixture.js";

setSetting("time.zone", "Australia/Sydney");
assert.equal(referenceStatus().ready, false, "no food data yet: the log says how to fetch it");
assert.match((referenceStatus() as { words: string }).words, /fetch-food-data\.mjs/);
madeUpReference();
assert.equal(referenceStatus().ready, true);

/* ---------- amount words ---------- */
const p = (w: string) => { const x = parseAmount(w); return { count: x.count, unit: x.unit, size: x.size, grams: x.grams, ml: x.ml, about: x.about, rest: x.rest }; };
assert.deepEqual(p("2 slices of toast"), { count: 2, unit: "slice", size: null, grams: null, ml: null, about: false, rest: "toast" });
assert.deepEqual(p("a medium banana"), { count: 1, unit: null, size: "medium", grams: null, ml: null, about: false, rest: "banana" });
assert.deepEqual(p("1 cup of rice"), { count: 1, unit: "cup", size: null, grams: null, ml: null, about: false, rest: "rice" });
assert.deepEqual(p("half a cup of rice"), { count: 0.5, unit: "cup", size: null, grams: null, ml: null, about: false, rest: "rice" });
assert.deepEqual(p("one and a half cups rice"), { count: 1.5, unit: "cup", size: null, grams: null, ml: null, about: false, rest: "rice" });
assert.deepEqual(p("150g chicken breast"), { count: null, unit: null, size: null, grams: 150, ml: null, about: false, rest: "chicken breast" });
assert.deepEqual(p("chicken breast about 150 g"), { count: null, unit: null, size: null, grams: 150, ml: null, about: true, rest: "chicken breast" });
assert.deepEqual(p("250 mL milk"), { count: null, unit: null, size: null, grams: null, ml: 250, about: false, rest: "milk" });
assert.deepEqual(p("1.5 L water"), { count: null, unit: null, size: null, grams: null, ml: 1500, about: false, rest: "water" });
assert.deepEqual(p("2 tbsp olive oil"), { count: 2, unit: "tablespoon", size: null, grams: null, ml: null, about: false, rest: "olive oil" });
assert.deepEqual(p("2 weetbix"), { count: 2, unit: null, size: null, grams: null, ml: null, about: false, rest: "weetbix" });
assert.deepEqual(p("glass of red wine"), { count: 1, unit: "glass", size: null, grams: null, ml: null, about: false, rest: "red wine" });
assert.deepEqual(parseAmount("a tin of tuna").hints, ["canned"], "a tin says canned");
assert.equal(HOUSEHOLD.tablespoon, 20, "an Australian tablespoon is 20 mL");
assert.equal(HOUSEHOLD.cup, 250);

/* ---------- words to grams ---------- */
const food = (ref: string): PortionFood => { const c = candidate(ref)!; return { name: c.name, basis: c.basis, measures: c.measures, density: c.density, serve_g: c.serve_g, serve_name: c.serve_name, exactFigures: false }; };
const grams = (ref: string, words: string) => { const r = portionFor(food(ref), parseAmount(words)); return r.ok ? [r.amount, r.unit, r.confidence, r.portion] : ["ask", r.ask]; };
assert.deepEqual(grams("ref:F900001", "a medium banana"), [120, "g", "close", "1 medium banana"]);
assert.deepEqual(grams("ref:F900001", "a banana"), [120, "g", "close", "1 medium banana"], "no size: the medium one, said");
assert.deepEqual(grams("ref:F900001", "2 large bananas"), [280, "g", "close", "2 large bananas"]);
assert.deepEqual(grams("ref:F900030", "2 slices"), [64, "g", "close", "2 slices"], "the food data's own measure first");
assert.deepEqual(grams("ref:F900030", "a thick slice"), [44, "g", "close", "1 thick slice"]);
assert.deepEqual(grams("ref:F900020", "2 weetbix"), [34, "g", "close", "2 biscuits"], "a count is the food's own counted measure");
assert.deepEqual(grams("ref:F900060", "1 cup"), [185, "g", "close", "1 cup"]);
assert.deepEqual(grams("ref:F900060", "half a cup"), [92.5, "g", "close", "half cup"]);
assert.deepEqual(grams("ref:F900090", "2 tbsp"), [36.8, "g", "close", "2 tablespoons"]);
assert.deepEqual(grams("ref:F900090", "1 tsp"), [4.6, "g", "close", "1 teaspoon"], "household teaspoon (5 mL) by the food's density");
assert.deepEqual(grams("ref:F900010", "250 mL"), [257.5, "g", "close", "250 mL"]);
assert.deepEqual(grams("ref:F900010", "a glass"), [257.5, "g", "close", "1 glass"], "a glass of milk: 250 mL from our table");
assert.deepEqual(grams("ref:F900040", "about 150 g"), [150, "g", "rough", "150 g"], "an amount said as about is rough");
assert.equal(grams("ref:F900040", "chicken")[0], "ask", "no amount: ask, never guess");
assert.equal(grams("ref:F900040", "a cup")[0], "ask", "a cup of a solid with no density: ask");
assert.equal(grams("ref:F900200", "2 slices")[0], "ask");
assert.match(String(grams("ref:F900080", "a glass of wine")[1]), /How big a glass/);
const bread = portionFor({ name: "Bread, sourdough", basis: "g", measures: [], density: null, serve_g: null, serve_name: "", exactFigures: false }, parseAmount("2 slices"));
assert.ok(bread.ok && bread.amount === 70 && bread.confidence === "close", "a slice of bread with no measure: about 35 g, close");
const label = portionFor({ name: "Muesli bar", basis: "g", measures: [], density: null, serve_g: 32, serve_name: "bar", exactFigures: true }, parseAmount("2"));
assert.ok(label.ok && label.amount === 64 && label.confidence === "exact", "a label's serve with a count is exact");
const labelGrams = portionFor({ name: "Muesli bar", basis: "g", measures: [], density: null, serve_g: 32, serve_name: "bar", exactFigures: true }, parseAmount("40 g"));
assert.ok(labelGrams.ok && labelGrams.confidence === "exact");

/* ---------- finding ---------- */
assert.deepEqual(tokens("Full cream milk!", true), ["regular", "fat", "milk"], "everyday words to the data's words");
assert.ok(fit(["banana"], "Banana, cavendish, peeled, raw") > fit(["banana"], "Banana chip"), "a banana is not a banana chip");
const banana = findFood("banana");
assert.ok(banana.certain && banana.best!.ref === "ref:F900001", JSON.stringify(banana.best?.name));
assert.equal(findFood("weetbix").best?.ref, "ref:F900020");
const milk = findFood("full cream milk");
assert.ok(milk.certain && milk.best!.ref === "ref:F900010", "regular and lactose free are alike: no question");
assert.equal(findFood("chicken breast grilled").best?.ref, "ref:F900040");
const tuna = findFood("tuna");
assert.equal(tuna.certain, false, "springwater or oil changes the figures a lot: ask");
assert.deepEqual([tuna.best!.ref, ...tuna.others.map(o => o.ref)].sort(), ["ref:F900050", "ref:F900051"]);
assert.equal(findFood("egg").best?.ref, "ref:F900100");
assert.equal(findFood("water").best?.ref, "basic:water");
assert.equal(findFood("dragonfruit sorbet").best, null, "nothing like it: no match at all");
assert.ok(searchFoods("lentil").some(c => c.source === "afcd"), "AFCD foods are found too");

/* ---------- his own foods and recent entries first ---------- */
const own = newId("food");
db.prepare("INSERT INTO eating_foods(id,kind,name,brand,basis,kj,protein_g,fat_g,carb_g,serve_g,serve_name,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
  .run(own, "product", "Tuna in springwater", "Harbour Gull", "g", 480, 24, 1.5, 0, 95, "can", "label", nowIso(), nowIso());
const mine = findFood("tuna");
assert.equal(mine.best?.ref, own, "his own tuna comes first");
assert.ok(mine.certain, "his own product clears the rest");
assert.ok(searchFoods("tuna")[0].kind === "his");
const tin = portionFor({ ...food(own), exactFigures: true }, parseAmount("a tin of tuna"));
assert.ok(tin.ok && tin.amount === 95 && tin.confidence === "exact", "a tin of his own tuna: its serve, exact");
// a reference food he eats often beats its near twin
const before = searchFoods("milk").findIndex(c => c.ref === "ref:F900011");
for (let i = 0; i < 3; i++) db.prepare("INSERT INTO eating_log(id,at,local_day,meal,name,food_ref,amount,unit,kj,confidence,how,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
  .run(newId("eat"), nowIso(), new Date().toISOString().slice(0, 10), "breakfast", "Milk, skim", "ref:F900011", 250, "g", 375, "close", "said", nowIso());
const after = searchFoods("milk").findIndex(c => c.ref === "ref:F900011");
assert.ok(after < before && after === 0, `his usual milk rises to the top (${before} -> ${after})`);
assert.equal(findFood("milk").best?.ref, "ref:F900011");
console.log("eating-find ok");

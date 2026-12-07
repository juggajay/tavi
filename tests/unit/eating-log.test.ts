// The food log: items in his words to entries (exact, close, rough), an unclear item not saved, a bot's own estimate
// kept as rough and marked, day totals and how much is rough, the day's facts replaced (never added twice) on save, edit
// and delete, the day part's words, saved meals and repeats, standard drinks and the counters, his own targets, labels
// kept only when they add up, and the house food record link. A made-up food table and made-up products only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { db } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";
import { factsFor } from "../../src/body/day.js";
import { daySummary } from "../../src/body/day-parts.js";
import { bus } from "../../src/events.js";
import { addDays, localDay } from "../../src/time.js";
import { changePantry, pantry } from "../../src/home/store.js";
import {
  dayTotals, deleteEntry, editEntry, entriesFor, foodDay, foodWeek, guessMeal, myFoods, editFood, mergeFoods, deleteFood, recentEntries, repeatEntries, resolveItem, roughWords,
  saveDrafts, saveLabel, saveMeal, undoFood, type ItemIn,
} from "../../src/eating/log.js";
import { proteinInfo, setTargets, targets } from "../../src/eating/targets.js";
import { houseMatch, houseUse, useFromHouse } from "../../src/eating/house.js";
import { madeUpReference } from "./eating-fixture.js";

setSetting("time.zone", "Australia/Sydney");
madeUpReference();
const changes: string[] = []; bus.on("body", e => changes.push(e.part));
const now = new Date(), today = localDay(now), yesterday = addDays(today, -1);
const log = async (items: ItemIn[], o: { day?: string; meal?: "breakfast" | "lunch" | "dinner" | "snack"; snapped?: boolean } = {}) => {
  const outs = await Promise.all(items.map(i => resolveItem(i, { how: o.snapped ? "snapped" : "said", snapped: o.snapped })));
  const ready = outs.filter(x => x.status === "ready");
  return { outs, saved: saveDrafts(ready.flatMap(x => x.status === "ready" ? x.drafts : []), { day: o.day, meal: o.meal }) };
};
const foodFacts = (day: string) => factsFor(day).filter(f => f.source === "food");

/* ---------- said: matched, portioned, saved ---------- */
const bfast = await log([{ words: "2 weetbix" }, { words: "250 mL full cream milk" }, { words: "a medium banana" }], { meal: "breakfast" });
assert.equal(bfast.saved.length, 3);
const [wb, milk, banana] = bfast.saved;
assert.equal(wb.amount, 34); assert.equal(wb.kj, Math.round(1480 * 34 / 100)); assert.equal(wb.confidence, "close"); assert.equal(wb.portion, "2 biscuits"); assert.equal(wb.meal, "breakfast");
assert.equal(milk.amount, 257.5); assert.equal(milk.food_ref, "ref:F900010");
assert.equal(banana.amount, 120); assert.equal(banana.words, "a medium banana");
assert.ok(changes.includes("food"));
const t1 = dayTotals(entriesFor(today));
assert.equal(t1.kj, wb.kj + milk.kj + banana.kj); assert.equal(t1.rough_share, 0); assert.equal(t1.cal, Math.round(t1.kj / 4.184));

/* ---------- unclear: not saved, choices back; nothing like it: a question, or the bot's own estimate as rough ---------- */
const unclear = await log([{ words: "a tin of tuna" }]);
assert.equal(unclear.saved.length, 0);
const ask = unclear.outs[0];
assert.ok(ask.status === "ask" && ask.candidates.length === 2 && ask.candidates.every(c => /Tuna, canned in/.test(c.name)), JSON.stringify(ask));
const withEstimate = await resolveItem({ words: "tuna", estimate: { kj: 500, protein_g: 20 } }, { how: "said" });
assert.equal(withEstimate.status, "ask", "an estimate never stands in for a real choice");
const none = await resolveItem({ words: "grandma's casserole" }, { how: "said" });
assert.ok(none.status === "unknown" && /pass your own estimate/.test(none.question));
const est = await log([{ words: "grandma's casserole, a big bowl", estimate: { kj: 2600, protein_g: 35, fat_g: 25, carb_g: 50, grams: 400 } }], { meal: "lunch" });
const e = est.saved[0];
assert.equal(e.confidence, "rough"); assert.equal(e.estimated_by, "bot"); assert.equal(e.food_ref, null); assert.equal(e.kj, 2600); assert.equal(e.amount, 400);
const t2 = dayTotals(entriesFor(today));
assert.equal(t2.rough_kj, 2600); assert.equal(t2.rough_share, Math.round(2600 / t2.kj * 100) / 100);

/* ---------- the rough share in words ---------- */
assert.equal(roughWords(0, true), ""); assert.equal(roughWords(0.1, true), "A small part of today is rough estimates.");
assert.equal(roughWords(0.34, true), "About a third of today is rough estimates."); assert.equal(roughWords(0.52, false), "About half of the day is rough estimates.");
assert.equal(roughWords(0.7, true), "About two thirds of today is rough estimates."); assert.equal(roughWords(1, true), "All of today is rough estimates.");

/* ---------- snapped: amounts from a photo are rough unless he said them ---------- */
const snap = await log([{ words: "chicken breast grilled", grams: 150 }, { words: "rice", portion: "1 cup", amount_said: true }], { snapped: true, meal: "dinner" });
assert.deepEqual(snap.saved.map(s => [s.confidence, s.how]), [["rough", "snapped"], ["close", "snapped"]]);

/* ---------- the day's facts: replaced on save, edit and delete, never added twice ---------- */
const kinds = foodFacts(today).map(f => f.kind).sort();
assert.equal(kinds.length, 14); assert.equal(new Set(kinds).size, 14, "one fact a kind");
assert.equal(foodFacts(today).find(f => f.kind === "food_kj")!.value, dayTotals(entriesFor(today)).kj);
const edited = editEntry(milk.id, { amount: 515 });
assert.equal(edited.kj, Math.round(milk.kj * 2)); assert.equal(edited.portion, "515 g");
assert.equal(foodFacts(today).length, 14, "an edit replaces the facts");
assert.equal(foodFacts(today).find(f => f.kind === "food_kj")!.value, dayTotals(entriesFor(today)).kj);
editEntry(milk.id, { meal: "snack", note: "in a smoothie" });
assert.equal(entriesFor(today).find(x => x.id === milk.id)!.meal, "snack");
editEntry(banana.id, { day: yesterday });
assert.equal(foodFacts(yesterday).length, 14, "moved to yesterday: yesterday has its facts");
assert.equal(foodFacts(yesterday).find(f => f.kind === "food_kj")!.value, banana.kj);
deleteEntry(banana.id);
assert.equal(foodFacts(yesterday).length, 0, "nothing left that day: its facts go");
assert.throws(() => editEntry(e.id, { amount: 0 }), /above nothing/);

/* ---------- the day part ---------- */
const part = daySummary(today).parts.food;
assert.ok(part && part.title === "Food");
assert.match(part.words, /^[\d,]+ Cal \([\d,]+ kJ\), protein \d+ g\. About (a third|half|two thirds|a quarter|three quarters) of today is rough estimates\.$/);
assert.ok(part.lines!.some(l => /^Lunch: grandma's casserole, a big bowl \(rough\)\. [\d,]+ Cal\.$/.test(l)), part.lines!.join(" | "));
assert.ok(part.figures.some(f => f.label === "Rough estimates" && f.unit === "%"));

/* ---------- counters: water, coffee, standard drinks ---------- */
const drinks = await log([{ words: "water 500 ml" }, { words: "a can of beer" }, { words: "a glass of red wine", ml: 150 }], { meal: "dinner" });
assert.deepEqual(drinks.saved.map(d => d.counter), ["water", "alcohol", "alcohol"]);
assert.equal(drinks.saved[0].kj, 0); assert.equal(drinks.saved[0].confidence, "exact");
const t3 = dayTotals(entriesFor(today));
assert.equal(t3.water_ml, 500);
assert.equal(t3.std_drinks, Math.round((377 * 3.6 / 100 + 148.5 * 11 / 100) / 10 * 10) / 10, "standard drinks: 10 g of alcohol each, from the drinks' own alcohol");
assert.match(foodDay(today).words, /Water 500 mL\. [\d.]+ standard drinks\./);

/* ---------- repeats, saved meals, undo ---------- */
const before = entriesFor(today).length;
const usual = saveMeal("my usual breakfast", [wb.id, milk.id]);
assert.equal(usual.food.kind, "meal"); assert.equal(usual.food.kj, Math.round(wb.kj + Math.round(milk.kj * 2)));
const meal = await resolveItem({ words: "my usual breakfast" }, { how: "said" });
assert.ok(meal.status === "ready" && meal.drafts.length === 2 && meal.drafts.every(d => d.how === "repeated"), JSON.stringify(meal));
const fromMeal = saveDrafts(meal.status === "ready" ? meal.drafts : [], { day: yesterday, meal: "breakfast" });
assert.equal(fromMeal[0].local_day, yesterday); assert.equal(fromMeal[0].kj, wb.kj, "the same figures again");
assert.equal(saveMeal("My usual breakfast", [wb.id]).replaced, true, "same name: replaced, not doubled");
const again = repeatEntries({ day: yesterday, meal: "breakfast" }, { meal: "breakfast" });
assert.equal(again.length, 2); assert.ok(again.every(x => x.how === "repeated" && x.local_day === today));
assert.equal(entriesFor(today).length, before + 2);
const undone = undoFood("last");
assert.equal(undone.length, 2, "undo takes back the last batch");
assert.equal(entriesFor(today).length, before);
assert.ok(recentEntries().length > 0);

/* ---------- targets: his own, none by default, a neutral line ---------- */
assert.deepEqual(targets(), []);
assert.doesNotMatch(foodDay(today).words, /target/i, "no targets, no line");
setTargets({ energy_cal: 2400, protein_g: 160, protein_low_g: 140 });
assert.match(foodDay(today).words, /Your targets: energy [\d,]+ Cal of 2,400, protein \d+ g of 140 to 160\.$/);
assert.throws(() => setTargets({ protein_g: 100, protein_low_g: 150 }), /lower figure up to the higher/);
setTargets({ clear: ["protein_g"] }); assert.deepEqual(targets().map(t => t.key), ["energy_kj"]);
assert.match(proteinInfo(82).words, /1\.2 to 2\.0 g .* for 82 kg that is 98 to 164 g\. It is his choice/);

/* ---------- labels: kept only when they add up; his foods ---------- */
const badLabel = saveLabel({ name: "Crunch Bites", per_100g: { kj: 3000, protein_g: 10, fat_g: 10, carb_g: 60 }, serve_g: 30 });
assert.ok(!badLabel.saved && /doesn't fit the rest/.test(badLabel.problems[0]));
assert.equal(myFoods().filter(f => f.kind === "label").length, 0, "never saved silently wrong");
const label = saveLabel({ name: "Crunch Bites", brand: "Made-up Snacks", barcode: "9300000000059", per_100g: { kj: 1900, protein_g: 10, fat_g: 18, carb_g: 60, sugars_g: 20, sat_fat_g: 5 }, serve_g: 30, serve_name: "bag" });
assert.ok(label.saved);
const bites = await log([{ words: "2 bags of crunch bites" }]);
assert.equal(bites.saved[0].confidence, "exact"); assert.equal(bites.saved[0].amount, 60); assert.equal(bites.saved[0].food_ref, label.food.id);
assert.equal(editFood(label.food.id, { serve_g: 25 }).serve_g, 25);
assert.throws(() => editFood(label.food.id, { per_100g: { kj: 500 } }), /doesn't fit the rest/);
const dupe = saveLabel({ name: "Crunch bites (old)", per_100g: { kj: 1900, protein_g: 10, fat_g: 18, carb_g: 60 } });
assert.ok(dupe.saved);
const merged = mergeFoods(dupe.food.id, label.food.id);
assert.equal(merged.id, label.food.id); assert.equal(myFoods().filter(f => f.kind === "label").length, 1);
assert.equal(deleteFood(label.food.id).name, "Crunch Bites");
assert.ok(entriesFor(today).some(x => x.id === bites.saved[0].id), "deleting a food keeps the entries as eaten");

/* ---------- the house food record ---------- */
changePantry([{ name: "Tuna in springwater", action: "set", amount: "3 tins", place: "cupboard", source: "said" }]);
const tunaLabel = saveLabel({ name: "Tuna in springwater", brand: "Harbour Gull", per_100g: { kj: 480, protein_g: 24, fat_g: 1.5, carb_g: 0 }, serve_g: 95, serve_name: "tin" });
assert.ok(tunaLabel.saved && tunaLabel.house?.name === "Tuna in springwater", "a label for something in the house is linked to it");
const tin = await resolveItem({ words: "a tin of tuna in springwater" }, { how: "said" });
assert.ok(tin.status === "ready" && tin.drafts[0].food_ref === tunaLabel.food.id && tin.drafts[0].confidence === "exact", JSON.stringify(tin));
assert.equal(tin.status === "ready" && tin.house?.name, "Tuna in springwater");
assert.equal(houseUse("3 tins", { count: 1, unit: "can" }), "1 tins");
assert.equal(houseUse("2 L", { count: null, unit: null, ml: 250 }), "0.25 L");
assert.equal(houseUse("half a bag", { count: 1, unit: null }), null, "amounts in words are left to the Home tools");
assert.deepEqual(useFromHouse(houseMatch("tuna in springwater")!, "1 tins"), { name: "Tuna in springwater", took: "1 tins", left: "2 tins" });
assert.equal(pantry().find(f => f.name === "Tuna in springwater")!.amount, "2 tins");

/* ---------- the week, the meal by time ---------- */
const week = foodWeek(today);
assert.equal(week.length, 7); assert.equal(week.at(-1)!.day, today); assert.equal(week.at(-1)!.kj, dayTotals(entriesFor(today)).kj);
assert.equal(guessMeal(new Date("2026-12-06T21:00:00Z")), "breakfast", "8 am in Sydney");
assert.equal(guessMeal(new Date("2026-12-07T02:00:00Z")), "lunch"); assert.equal(guessMeal(new Date("2026-12-07T08:00:00Z")), "dinner");
assert.equal(db.prepare("SELECT COUNT(*) n FROM body_facts WHERE source = 'food' AND local_day = ?").get(today)!.n, 14);
console.log("eating-log ok");

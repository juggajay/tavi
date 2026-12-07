// The label check, in code, before a panel read from a photo is kept: energy against protein, carbohydrate, fat, fibre
// and alcohol (passing and failing, Calories read as kJ, a diet drink near nothing), per-serve arithmetic, sugars and
// saturated fat, alcohol's 29 kJ a gram, missing figures. Made-up panels only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { checkPanel } from "../../src/eating/label.js";

const cereal = { kj: 1480, protein_g: 12, fat_g: 2, sat_fat_g: 0.4, carb_g: 67, sugars_g: 3.3, fibre_g: 10, sodium_mg: 270 };
// 17 x 12 + 17 x 67 + 37 x 2 + 8 x 10 = 1,497 kJ
const ok = checkPanel({ per_100: cereal, serve_g: 30 });
assert.ok(ok.ok, ok.problems.join(" ")); assert.equal(ok.computed_kj, 1497); assert.equal(ok.per100.kj, 1480);

const far = checkPanel({ per_100: { ...cereal, kj: 2400 } });
assert.equal(far.ok, false);
assert.match(far.problems[0], /Energy 2,400 kJ per 100 g doesn't fit the rest: .* about 1,497 kJ \(more than 15% apart\)/);
assert.equal(checkPanel({ per_100: { ...cereal, kj: 358 } }).ok, false, "Calories read as kJ are caught");
assert.ok(checkPanel({ per_100: { ...cereal, kj: 1497 * 1.14 } }).ok, "within 15%");
assert.equal(checkPanel({ per_100: { ...cereal, kj: 1497 * 1.17 } }).ok, false, "past 15%");

/* ---------- per serve ---------- */
const serve = { kj: 444, protein_g: 3.6, fat_g: 0.6, carb_g: 20.1, sugars_g: 1, fibre_g: 3, sodium_mg: 81 };
assert.ok(checkPanel({ per_100: cereal, per_serve: serve, serve_g: 30 }).ok, "per serve = per 100 g x 30 / 100, within rounding");
const wrongServe = checkPanel({ per_100: cereal, per_serve: { ...serve, protein_g: 6 }, serve_g: 30 });
assert.equal(wrongServe.ok, false);
assert.match(wrongServe.problems[0], /Per serve protein 6 g doesn't match per 100 g \(12 g\) for a 30 g serve, which gives 3\.6 g/);
assert.match(checkPanel({ per_100: cereal, per_serve: serve }).problems[0], /needs the serve size/);
assert.equal(checkPanel({ per_100: cereal, per_serve: serve, serve_g: 45 }).ok, false, "a wrong serve size shows in every figure");

/* ---------- sugars, saturated fat, impossible sums, missing figures ---------- */
assert.match(checkPanel({ per_100: { ...cereal, sugars_g: 70 } }).problems.join(" "), /Sugars \(70 g\) can't be more than carbohydrate \(67 g\)/);
assert.match(checkPanel({ per_100: { ...cereal, sat_fat_g: 3 } }).problems.join(" "), /Saturated fat \(3 g\) can't be more than fat \(2 g\)/);
assert.match(checkPanel({ per_100: { kj: 3000, protein_g: 40, fat_g: 40, carb_g: 40 } }).problems.join(" "), /more than the food itself/);
assert.match(checkPanel({ per_100: { kj: 1480, fat_g: 2, carb_g: 67 } }).problems.join(" "), /Protein per 100 g is missing/);
assert.match(checkPanel({ per_100: { protein_g: 12, fat_g: 2, carb_g: 67 } }).problems.join(" "), /energy per 100 g is missing/);
assert.match(checkPanel({ per_100: { ...cereal, protein_g: -1 } }).problems.join(" "), /Protein can't be below nothing/);

/* ---------- alcohol, Calories only, nearly nothing ---------- */
const beer = { kj: 160, protein_g: 0.4, fat_g: 0, carb_g: 2.5, alcohol_g: 3.8 }; // 6.8 + 42.5 + 110.2 = 159.5
const b = checkPanel({ per_100: beer, basis: "ml" });
assert.ok(b.ok, b.problems.join(" ")); assert.equal(b.computed_kj, 160);
const noAlcohol = checkPanel({ per_100: { ...beer, alcohol_g: 0 }, basis: "ml" });
assert.equal(noAlcohol.ok, false, "without its alcohol the beer's energy doesn't fit");
assert.match(noAlcohol.problems[0], /per 100 mL/);
const kcal = checkPanel({ per_100: { kcal: 358, protein_g: 12, fat_g: 2, carb_g: 67, fibre_g: 10 } });
assert.ok(kcal.ok); assert.equal(kcal.per100.kj, 1498); assert.match(kcal.notes[0], /Cal x 4\.184/);
assert.ok(checkPanel({ per_100: { kj: 5, protein_g: 0, fat_g: 0, carb_g: 0 }, basis: "ml" }).ok, "a diet drink: within 20 kJ of nothing");
assert.equal(checkPanel({ per_100: { kj: 60, protein_g: 0, fat_g: 0, carb_g: 0 }, basis: "ml" }).ok, false);
console.log("eating-label ok");

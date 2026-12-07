// Plate loading, rounding to what can be loaded, and warm-up sets (src/training/plates.ts): the fewest plates a side,
// heaviest first; never more plates than he has; the nearest loadable weights below and above when a weight cannot be
// made; under the bar; another bar; small plates; rounding to a dumbbell or machine step; and the warm-up ladder's
// edge cases (light work, a step too close to the next or to the bar, no bar). Made-up figures only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { barJump, loadBar, roundToBar, roundToStep, warmups, type Kit } from "../../src/training/plates.js";
import { loadWords } from "../../src/training/words.js";

const KIT: Kit = { bar_kg: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25] };
const side = (kg: number, kit = KIT) => loadBar(kg, kit).loading?.side;

/* ---------- loading ---------- */
assert.deepEqual(side(20), [], "the bar alone");
assert.deepEqual(side(60), [20]);
assert.deepEqual(side(100), [25, 15], "fewest plates, heaviest first");
assert.deepEqual(side(142.5), [25, 25, 10, 1.25]);
assert.deepEqual(side(85, { ...KIT, plates: [20, 15, 10, 5, 2.5, 1.25] }), [20, 10, 2.5], "without 25s: each side 20, 10, 2.5");
assert.equal(loadWords(loadBar(85, { ...KIT, plates: [20, 15, 10, 5, 2.5, 1.25] })), "Each side: 20, 10, 2.5");
assert.equal(loadWords(loadBar(20, KIT)), "The bar alone");
assert.deepEqual(side(60, { ...KIT, bar_kg: 15 }), [20, 2.5], "a 15 kg bar");
assert.deepEqual(side(81, { ...KIT, plates: [20, 10, 5, 2.5, 1.25, 0.5] }), [20, 10, 0.5], "half-kilo plates");
assert.deepEqual(side(42.5, { ...KIT, plates: [20, "x" as unknown as number, -5, 10, 1.25] }), [10, 1.25], "nonsense sizes are ignored");

/* ---------- not exactly loadable ---------- */
const odd = loadBar(83, KIT);
assert.equal(odd.exact, false); assert.equal(odd.loading, null);
assert.deepEqual(odd.below, { kg: 82.5, side: [25, 5, 1.25] }); assert.deepEqual(odd.above, { kg: 85, side: [25, 5, 2.5] });
assert.equal(loadWords(odd), "Can't load 83 kg exactly: 82.5 kg (each side: 25, 5, 1.25) or 85 kg (each side: 25, 5, 2.5).");
assert.equal(roundToBar(83, KIT), 82.5, "the nearer");
assert.equal(roundToBar(83.75, KIT), 82.5, "as near both ways: the lower");
assert.equal(roundToBar(83.75, KIT, "up"), 85);
assert.equal(roundToBar(84.5, KIT), 85);
assert.equal(roundToBar(100, KIT), 100, "an exact weight stays");
const under = loadBar(15, KIT);
assert.equal(under.exact, false); assert.deepEqual(under.above, { kg: 20, side: [] }); assert.equal(under.below, null);
assert.equal(loadWords(under), "Under the bar's 20 kg.");
assert.equal(roundToBar(15, KIT), 20);

/* ---------- limited plates: never more than he has (a count is both sides together; none given is plenty) ---------- */
const pairs: Kit = { bar_kg: 20, plates: [20, 10, 5, 2.5, 1.25], counts: { 20: 2, 10: 2, 5: 2, 2.5: 2, 1.25: 2 } };
const short = loadBar(100, pairs);
assert.equal(short.exact, false); assert.deepEqual(short.below, { kg: 97.5, side: [20, 10, 5, 2.5, 1.25] }); assert.equal(short.above, null, "nothing heavier can be made");
assert.equal(loadWords(short), "Can't load 100 kg exactly: 97.5 kg (each side: 20, 10, 5, 2.5, 1.25).");
assert.equal(roundToBar(100, pairs), 97.5);
assert.deepEqual(side(140, { ...KIT, counts: { 25: 2, 20: 4 } }), [25, 20, 15], "one 25 a side, so 25 + 20 + 15 rather than three 20s");
assert.deepEqual(side(100, { ...KIT, counts: { 25: 0 } }), [20, 20], "no 25s at all");
assert.deepEqual(side(100, { ...KIT, counts: { 25: 1 } }), [20, 20], "one 25 can't go on one side alone");
assert.deepEqual(side(62.5, { ...KIT, counts: { 1.25: 0 } }) ?? null, null, "no 1.25s: 62.5 needs 21.25 a side");
assert.equal(roundToBar(62.5, { ...KIT, counts: { 1.25: 0 } }), 60, "as near both ways: the lower");
assert.equal(barJump(KIT), 2.5); assert.equal(barJump({ ...KIT, counts: { 1.25: 1 } }), 5, "a single 1.25 can't make a jump");

/* ---------- steps (dumbbells per hand, machine stacks) ---------- */
assert.equal(roundToStep(83, 2.5), 82.5); assert.equal(roundToStep(83.75, 2.5), 82.5, "as near: the lower");
assert.equal(roundToStep(32.5, 2), 32); assert.equal(roundToStep(33.1, 2), 34); assert.equal(roundToStep(47, 5), 45); assert.equal(roundToStep(47.6, 5), 50);
assert.equal(roundToStep(31, 1), 31); assert.equal(roundToStep(31, 2, "up"), 32); assert.equal(roundToStep(31, 2, "down"), 30);

/* ---------- warm-ups ---------- */
const bar = (kit = KIT) => ({ bar: kit.bar_kg, round: (kg: number) => roundToBar(kg, kit), jump: barJump(kit) });
assert.deepEqual(warmups(100, bar()), [{ kg: 20, reps: 10 }, { kg: 50, reps: 5 }, { kg: 70, reps: 3 }, { kg: 85, reps: 2 }]);
assert.deepEqual(warmups(60, bar()), [{ kg: 20, reps: 10 }, { kg: 30, reps: 5 }, { kg: 42.5, reps: 3 }, { kg: 50, reps: 2 }], "each rounded to what loads");
assert.deepEqual(warmups(25, bar()), [], "light work under 1.5 x the bar: none");
assert.deepEqual(warmups(29.5, bar()), [], "just under 1.5 x the bar: none");
assert.deepEqual(warmups(30, bar()), [{ kg: 20, reps: 10 }, { kg: 25, reps: 2 }], "steps at or below the bar go");
assert.deepEqual(warmups(32.5, bar()), [{ kg: 20, reps: 10 }, { kg: 27.5, reps: 2 }], "22.5 is within one plate step of the bar: it goes, the bar stays");
const big = { ...KIT, plates: [20, 10, 5] }; // a jump of 10
assert.deepEqual(warmups(60, bar(big)), [{ kg: 20, reps: 10 }, { kg: 40, reps: 3 }], "50 is within one plate step of the 60 work set, 30 of the 40");
assert.deepEqual(warmups(30, { bar: null, round: (kg: number) => roundToStep(kg, 2.5), jump: 2.5 }), [{ kg: 15, reps: 5 }, { kg: 20, reps: 3 }, { kg: 25, reps: 2 }], "dumbbells: no bar row");
assert.deepEqual(warmups(8, { bar: null, round: (kg: number) => roundToStep(kg, 2.5), jump: 2.5 }), [], "light dumbbells: none");
assert.deepEqual(warmups(0, bar()), []);
console.log("Plates: the fewest a side, heaviest first, never more than he has; the nearest loadable below and above; steps; warm-up ladders and their edge cases.");

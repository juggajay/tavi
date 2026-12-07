// Progression rules (src/training/progress.ts), each through success, a miss, repeated misses and the back-off; a full
// 5/3/1 wave (and one whose week 3 top set missed); GZCLP's tier 1 failure ladder to the retest, tier 2's restart and
// tier 3; rounding to his plates; per-hand dumbbells with their own step; his override becoming the new base; the
// one-rep max formulas and the percentage table. Every sentence is plain and never scolds. Made-up figures only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { advance, brzycki, defaultStep, epley, isLower, override, percentTable, startState, targets, type DoneSet, type SlotRule, type SlotState } from "../../src/training/progress.js";
import { roundToBar, roundToStep, type Kit } from "../../src/training/plates.js";
import { PROG } from "../../src/training/words.js";

const KIT: Kit = { bar_kg: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25] };
const bar = (kg: number, how?: "nearest" | "down" | "up") => roundToBar(kg, KIT, how);
const slot = (o: Partial<SlotRule>): SlotRule => ({ rule: "linear", sets: 3, reps: 5, reps_max: null, amrap: false, tier: null, step: 2.5, lower: false, bodyweight: false, ...o });
const sets = (kg: number | null, ...reps: number[]): DoneSet[] => reps.map(r => ({ kg, reps: r }));
const said: string[] = [];
/** Run one session: the next state, and keep the sentence to check them all at the end. */
const run = (s: SlotRule, st: SlotState, done: DoneSet[], round = bar) => { const r = advance(s, st, done, round); said.push(r.words); return r; };

/* ---------- the formulas ---------- */
assert.equal(epley(100, 5), 116.7); assert.equal(brzycki(100, 5), 112.5); assert.equal(brzycki(100, 1), 100);
assert.equal(brzycki(60, 20), brzycki(60, 12), "reps counted up to 12");
const table = percentTable(117.5, bar);
assert.deepEqual(table[0], { pct: 100, kg: 117.5, load: 117.5 });
assert.deepEqual(table.find(r => r.pct === 85), { pct: 85, kg: 99.88, load: 100 }, "worked out, and as it loads");
assert.equal(table.length, 11); assert.equal(table.at(-1)!.pct, 50);
assert.equal(isLower(["lower back"]), true); assert.equal(isLower(["chest", "triceps"]), false);
assert.equal(defaultStep(["quadriceps"]), 5); assert.equal(defaultStep(["shoulders"]), 2.5);

/* ---------- none ---------- */
const none = slot({ rule: "none" });
assert.deepEqual(run(none, { kg: 70, misses: 0 }, [{ kg: 70, reps: 5 }, { kg: 72.5, reps: 5 }]).state.kg, 72.5);
assert.equal(said.at(-1), "Same weight next time: 72.5 kg.");

/* ---------- linear ---------- */
const lin = slot({});
let st: SlotState = startState(lin, { start_kg: 80, one_rm: null }, bar);
assert.deepEqual(st, { kg: 80, misses: 0 });
assert.deepEqual(targets(lin, st, bar).sets, [{ kg: 80, reps: 5, amrap: false }, { kg: 80, reps: 5, amrap: false }, { kg: 80, reps: 5, amrap: false }]);
assert.equal(targets(lin, st, bar).what, "3 x 5"); assert.equal(targets(lin, st, bar).why, "Start: 80 kg.");
let r = run(lin, st, sets(80, 5, 5, 5));
assert.equal(r.state.kg, 82.5); assert.equal(r.change, "up"); assert.equal(r.words, "All sets hit 5: up 2.5 kg to 82.5 kg.");
assert.equal(targets(lin, r.state, bar).why, r.words, "the sentence shows with the next target");
st = r.state;
r = run(lin, st, sets(82.5, 5, 5, 4)); assert.equal(r.state.kg, 82.5); assert.equal(r.state.misses, 1); assert.equal(r.words, "Missed the target on a set: 82.5 kg again next time.");
r = run(lin, r.state, sets(82.5, 5, 5)); assert.equal(r.state.misses, 2, "fewer sets than planned is a miss");
r = run(lin, r.state, sets(82.5, 5, 4, 3)); assert.equal(r.change, "down"); assert.equal(r.state.misses, 0);
assert.equal(r.state.kg, 75, "82.5 less 10% is 74.25: 75 loads nearest"); assert.equal(r.words, "Missed reps three sessions running: back 10% to 75 kg.");
r = run(lin, { kg: 80, misses: 2 }, sets(80, 5, 5, 4)); assert.equal(r.words, "Missed reps three sessions running: back 10% to 72.5 kg.", "the brief's own example");
r = run(lin, { kg: 80, misses: 2 }, sets(80, 5, 5, 5)); assert.equal(r.state.misses, 0, "a success clears the misses");
r = run(lin, { kg: 80, misses: 0 }, sets(85, 5, 5, 5)); assert.equal(r.state.kg, 87.5, "heavier than the target, every rep: up from what he lifted");
r = run(lin, { kg: 80, misses: 0 }, [{ kg: 80, reps: 5 }, { kg: 80, reps: 5 }, { kg: 75, reps: 5 }]); assert.equal(r.change, "same", "a set lighter than the target is not the target");
r = run(slot({ lower: true, step: 5 }), { kg: 100, misses: 0 }, sets(100, 5, 5, 5)); assert.equal(r.state.kg, 105, "lower body: 5 kg");
assert.deepEqual(run(lin, { kg: 80, misses: 1 }, []), { state: { kg: 80, misses: 1 }, words: PROG.notDone, change: "none" }, "not done: nothing changes");
// Find it: the first time, what he lifts becomes the start.
st = startState(lin, { start_kg: null, one_rm: null }, bar);
assert.equal(targets(lin, st, bar).sets[0].kg, null); assert.equal(targets(lin, st, bar).why, PROG.findIt);
r = run(lin, st, sets(61, 5, 5, 5)); assert.equal(r.state.kg, 60, "rounded to what loads"); assert.equal(r.change, "start"); assert.equal(r.words, "Started at 60 kg: that is the base from now on.");
assert.equal(run(lin, st, sets(null, 5, 5, 5)).words, PROG.noWeight);
// His override becomes the new base.
const mine = override(lin, { kg: 80, misses: 2 }, { kg: 86 }, bar);
assert.deepEqual(mine.state, { kg: 85, misses: 0, reps: undefined, why: "Set by you: 85 kg." }, "rounded, the misses cleared");
assert.equal(run(lin, mine.state, sets(85, 5, 5, 5)).state.kg, 87.5);

/* ---------- double progression ---------- */
const dbl = slot({ rule: "double", reps: 8, reps_max: 12 });
st = { kg: 60, misses: 0 };
assert.equal(targets(dbl, st, bar).what, "3 x 8–12"); assert.deepEqual(targets(dbl, st, bar).sets.map(s => s.reps), [8, 8, 8]);
r = run(dbl, st, sets(60, 10, 9, 8));
assert.equal(r.change, "same"); assert.deepEqual(r.state.reps, [10, 9, 8]); assert.equal(r.words, "In the range at 60 kg: same weight, aim for a rep more, up to 12.");
assert.deepEqual(targets(dbl, r.state, bar).sets.map(s => s.reps), [11, 10, 9], "a rep more than last time, set by set");
r = run(dbl, r.state, sets(60, 12, 12, 12));
assert.equal(r.state.kg, 62.5); assert.equal(r.words, "All sets hit 12: up 2.5 kg to 62.5 kg."); assert.equal(r.state.reps, undefined);
assert.deepEqual(targets(dbl, r.state, bar).sets.map(s => s.reps), [8, 8, 8], "back to the bottom of the range");
r = run(dbl, r.state, sets(62.5, 8, 7, 6)); assert.equal(r.words, "A set fell under 8: 62.5 kg again next time."); assert.equal(r.state.misses, 1);
r = run(dbl, r.state, sets(62.5, 9, 8, 8)); assert.equal(r.state.misses, 0, "in the range again clears the misses");
r = run(dbl, run(dbl, r.state, sets(62.5, 7, 7, 7)).state, sets(62.5, 7, 7, 7));
r = run(dbl, r.state, sets(62.5, 8, 8, 7));
assert.equal(r.change, "down"); assert.equal(r.state.kg, 55, "62.5 less 10% is 56.25: 55 and 57.5 as near, the lower"); assert.equal(r.words, "Missed reps three sessions running: back 10% to 55 kg.");
// Per-hand dumbbells with their own step: the figures are each hand's; the rack goes up in 2 kg.
const dumbbells = slot({ rule: "double", reps: 8, reps_max: 12, step: 2.5 });
const rack = (kg: number, how?: "nearest" | "down" | "up") => roundToStep(kg, 2, how);
r = run(dumbbells, { kg: 30, misses: 0 }, sets(30, 12, 12, 12), rack);
assert.equal(r.state.kg, 32, "30 + 2.5 is 32.5 a hand; the rack has 32"); assert.equal(r.words, "All sets hit 12: up 2 kg to 32 kg.");
r = run({ ...dumbbells, step: 1 }, { kg: 30, misses: 0 }, sets(30, 12, 12, 12), (kg, how) => roundToStep(kg, 1, how));
assert.equal(r.state.kg, 31, "a 1 kg step for this exercise");
r = run({ ...dumbbells, step: 1 }, { kg: 30, misses: 0 }, sets(30, 12, 12, 12), rack);
assert.equal(r.state.kg, 32, "a step smaller than the rack still goes up: the next one there is");
// Bodyweight: the reps move, there is no weight to add.
const pull = slot({ rule: "double", reps: 6, reps_max: 10, bodyweight: true });
st = startState(pull, { start_kg: null, one_rm: null }, bar);
assert.equal(targets(pull, st, bar).why, PROG.bodyweight);
r = run(pull, st, sets(null, 10, 10, 10)); assert.equal(r.state.kg, null); assert.equal(r.words, "All sets hit 10: add weight or a harder version when you want to.");

/* ---------- 5/3/1: a full wave, then one whose week 3 top set missed ---------- */
const bench531 = slot({ rule: "531", step: 2.5 });
st = startState(bench531, { start_kg: null, one_rm: 100 }, bar);
assert.equal(st.tm, 90, "90% of the one-rep max"); assert.equal(st.week, 1);
const week = (s: SlotState) => targets(bench531, s, bar).sets.map(t => [t.kg, t.reps, t.amrap]);
assert.deepEqual(week(st), [[57.5, 5, false], [67.5, 5, false], [77.5, 5, true]], "65%, 75%, 85% of 90, each as it loads");
assert.equal(targets(bench531, st, bar).what, "Week 1: 5, 5, 5+ at 65%, 75%, 85% of 90 kg");
r = run(bench531, st, sets(null, 5, 5, 8).map((d, i) => ({ ...d, kg: [57.5, 67.5, 77.5][i] })));
assert.equal(r.state.week, 2); assert.equal(r.words, "Week 1 done: week 2 next.");
assert.deepEqual(week(r.state), [[62.5, 3, false], [72.5, 3, false], [80, 3, true]]);
r = run(bench531, r.state, sets(70, 3, 3, 6));
assert.deepEqual(week(r.state), [[67.5, 5, false], [77.5, 3, false], [85, 1, true]]);
r = run(bench531, r.state, sets(80, 5, 3, 3)); assert.equal(r.state.week, 4); assert.equal(r.state.wave_missed, false); assert.equal(r.words, "Week 3 done: the easy week next.");
assert.deepEqual(week(r.state), [[35, 5, false], [45, 5, false], [55, 5, false]], "the easy week: 40%, 50%, 60%, no + set");
assert.equal(targets(bench531, r.state, bar).what, "Week 4 (easy): 5, 5, 5 at 40%, 50%, 60% of 90 kg");
r = run(bench531, r.state, sets(45, 5, 5, 5)); assert.equal(r.state.tm, 92.5); assert.equal(r.state.week, 1); assert.equal(r.change, "up");
assert.equal(r.words, "Wave done: training max up 2.5 kg to 92.5 kg.");
// The second wave: week 3's top set makes no rep.
r = run(bench531, r.state, sets(70, 5, 5, 5)); r = run(bench531, r.state, sets(75, 3, 3, 3));
r = run(bench531, r.state, [{ kg: 70, reps: 5 }, { kg: 80, reps: 3 }, { kg: 87.5, reps: 0 }]);
assert.equal(r.state.wave_missed, true); assert.equal(r.words, "Week 3's top set missed its 1 rep: the easy week next, then the training max goes back 10%.");
r = run(bench531, r.state, sets(45, 5, 5, 5)); assert.equal(r.state.tm, 82.5, "92.5 less 10% is 83.25: 82.5 loads"); assert.equal(r.change, "down");
assert.equal(r.words, "Wave done: training max back 10% to 82.5 kg."); assert.equal(r.state.wave_missed, false);
// Lower body: the training max goes up 5 kg; and with no training max, his best set sets one.
r = run(slot({ rule: "531", lower: true, step: 5 }), { kg: null, misses: 0, tm: 140, week: 4 }, sets(60, 5, 5, 5)); assert.equal(r.state.tm, 145);
st = startState(bench531, { start_kg: null, one_rm: null }, bar);
assert.equal(st.tm, null); assert.equal(targets(bench531, st, bar).why, PROG.noTm); assert.deepEqual(targets(bench531, st, bar).sets.map(t => t.kg), [null, null, null]);
r = run(bench531, st, sets(100, 5)); assert.equal(r.state.tm, 105, "90% of Epley's 116.7, down to what loads"); assert.equal(r.words, "Training max set at 105 kg: 90% of an estimated 116.7 kg.");
assert.equal(override(bench531, r.state, { tm: 101 }, bar).state.tm, 100, "his training max, down to what loads");

/* ---------- GZCLP ---------- */
const t1 = slot({ rule: "gzclp", tier: 1, lower: true, step: 5 });
st = startState(t1, { start_kg: 100, one_rm: null }, bar);
assert.deepEqual(st, { kg: 100, misses: 0, stage: 0, base10: null });
assert.equal(targets(t1, st, bar).what, "5 x 3, last as many as you can"); assert.equal(targets(t1, st, bar).sets.length, 5); assert.equal(targets(t1, st, bar).sets[4].amrap, true);
r = run(t1, st, sets(100, 3, 3, 3, 3, 6)); assert.equal(r.state.kg, 105); assert.equal(r.words, "All sets hit 3: up 5 kg to 105 kg.");
// The failure ladder: 5x3, 6x2, 10x1, then the retest.
r = run(t1, r.state, sets(105, 3, 3, 3, 3, 2)); assert.equal(r.state.stage, 1); assert.equal(r.words, "Missed reps at 5 x 3: next time 6 x 2 at 105 kg.");
assert.equal(targets(t1, r.state, bar).what, "6 x 2, last as many as you can"); assert.equal(targets(t1, r.state, bar).sets.length, 6);
r = run(t1, r.state, sets(105, 2, 2, 2, 2, 2, 1)); assert.equal(r.state.stage, 2); assert.equal(r.words, "Missed reps at 6 x 2: next time 10 x 1 at 105 kg.");
assert.equal(targets(t1, r.state, bar).sets.length, 10);
r = run(t1, r.state, sets(105, 1, 1, 1, 1, 1, 1, 1, 1, 1)); assert.equal(r.state.stage, 3); assert.equal(r.words, "Missed reps at 10 x 1: next time, work up to a new heaviest set of 5.");
assert.equal(targets(t1, r.state, bar).what, "Work up to a new heaviest set of 5"); assert.deepEqual(targets(t1, r.state, bar).sets, [{ kg: 105, reps: 5, amrap: false }]);
assert.equal(run(t1, r.state, sets(100, 4, 3)).words, "No set of 5 was logged: the retest again next time.");
r = run(t1, r.state, [{ kg: 60, reps: 5 }, { kg: 80, reps: 5 }, { kg: 100, reps: 5 }, { kg: 110, reps: 5 }, { kg: 115, reps: 3 }]);
assert.equal(r.state.stage, 0); assert.equal(r.state.kg, 92.5, "85% of 110 is 93.5: 92.5 loads nearest"); assert.equal(r.words, "New 5-rep best 110 kg: 5 x 3 again from 92.5 kg (85%).");
// A success at 6x2 stays at 6x2 with more weight.
r = run(t1, { kg: 100, misses: 0, stage: 1 }, sets(100, 2, 2, 2, 2, 2, 4)); assert.equal(r.state.stage, 1); assert.equal(r.state.kg, 105);
// Tier 2: 3x10, 3x8, 3x6, then 3x10 again 5 kg (upper body) over the last 3x10.
const t2 = slot({ rule: "gzclp", tier: 2, step: 2.5 });
st = startState(t2, { start_kg: 60, one_rm: null }, bar);
assert.equal(targets(t2, st, bar).what, "3 x 10"); assert.equal(targets(t2, st, bar).sets[2].amrap, false, "tier 2 has no + set");
r = run(t2, st, sets(60, 10, 10, 10)); assert.equal(r.state.kg, 62.5); assert.equal(r.state.base10, 60);
r = run(t2, r.state, sets(62.5, 10, 9, 8)); assert.equal(r.state.stage, 1); assert.equal(r.state.base10, 62.5); assert.equal(r.words, "Missed reps at 3 x 10: next time 3 x 8 at 62.5 kg.");
r = run(t2, r.state, sets(62.5, 8, 8, 7)); assert.equal(r.state.stage, 2);
r = run(t2, r.state, sets(62.5, 6, 6, 5)); assert.equal(r.state.stage, 0); assert.equal(r.state.kg, 67.5);
assert.equal(r.words, "Missed reps at 3 x 6: 3 x 10 again at 67.5 kg, 5 kg over your last 3 x 10.");
r = run(slot({ rule: "gzclp", tier: 2, lower: true, step: 5 }), { kg: 80, misses: 0, stage: 2, base10: 80 }, sets(80, 6, 5, 5)); assert.equal(r.state.kg, 87.5, "lower body: 7.5 kg over");
// Tier 3: 3x15+, more weight when the last set reaches 25.
const t3 = slot({ rule: "gzclp", tier: 3, step: 2.5 });
const stack = (kg: number, how?: "nearest" | "down" | "up") => roundToStep(kg, 2.5, how);
assert.equal(targets(t3, { kg: 40, misses: 0 }, stack).what, "3 x 15, last as many as you can");
r = run(t3, { kg: 40, misses: 0 }, sets(40, 15, 15, 20), stack); assert.equal(r.state.kg, 40); assert.equal(r.words, "Last set 20 of 25: 40 kg again next time.");
r = run(t3, r.state, sets(40, 15, 15, 25), stack); assert.equal(r.state.kg, 42.5); assert.equal(r.words, "Last set hit 25: up 2.5 kg to 42.5 kg.");

/* ---------- the words: plain, figures only, nothing that scolds ---------- */
for (const w of said) {
  assert.ok(/^[A-Z0-9].*\.$/.test(w), `a sentence: ${w}`);
  assert.ok(!/fail|should|must|bad|poor|weak|lazy|injur|pain|diagnos/i.test(w), `nothing scolds or advises: ${w}`);
}
console.log("Progression: none, linear, double, 5/3/1 (a full wave and a missed week 3), GZCLP tiers 1 to 3 (the failure ladder and the retest), rounding to plates and racks, per-hand dumbbells, his overrides; Epley, Brzycki and the percentage table.");

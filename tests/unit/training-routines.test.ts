// Routines (src/training/routines.ts, plan.ts): every template is made from the library; a routine's weekly sets per
// muscle and each day's length; a rotation across days not trained and a skipped day, and set weekdays with rest days;
// starting a workout from a day lays out warm-ups and targets with the reason; Finish runs each slot's rule and says what
// changes next time; the same lift on two days moves as one; opening a workout again puts the rules back; swap for
// today leaves the routine alone (and "change the routine" doesn't); his overrides; the Programmes page's history; and
// the routes. Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { setSetting } from "../../src/store/proactive.js";
import { libraryFile } from "../../src/training/library.js";
import { deleteSession, editSet, finishSession, reopenSession, sessionView, startSession } from "../../src/training/service.js";
import {
  addDay, addSlot, alternatives, deleteDay, deleteSlot, duplicateRoutine, listRoutines, makeRoutine, patchDay, patchRoutine, patchSlot, pickDay, programmes,
  routineView, setActive, setSlotState, skipToday, startDay, swapToday, todayPlan, type RoutineView,
} from "../../src/training/routines.js";
import { TEMPLATES, templateFor } from "../../src/training/templates.js";
import { PROG } from "../../src/training/words.js";
import { rig } from "./hq-api-fixture.test.js";

setSetting("time.zone", "Australia/Sydney");
const MON = new Date("2026-12-07T07:00:00Z"); // Monday, 6 pm in Sydney
const day = (n: number, minutes = 0) => new Date(MON.getTime() + n * 86400_000 + minutes * 60_000);
const SQUAT = "barbell-squat", BENCH = "barbell-bench-press-medium-grip", ROW = "bent-over-barbell-row", OHP = "standing-military-press", DEAD = "barbell-deadlift";
const DB_BENCH = "dumbbell-bench-press", INCLINE = "incline-dumbbell-press";
const slot = (v: RoutineView, dayName: string, ex: string) => v.days.find(d => d.name === dayName)!.slots.find(s => s.exercise.id === ex)!;
/** Tick an exercise's work sets in a workout, each with its own figures if given. */
function tick(session: string, ex: string, figures: { kg?: number | null; reps?: number }[], at: Date) {
  const sets = sessionView(session).exercises.find(e => e.exercise.id === ex)!.sets.filter(s => s.kind === "work");
  sets.forEach((s, i) => { if (figures[i]) editSet(s.id, { ...figures[i], done: true }, at); });
}

/* ---------- templates: each made from the library ---------- */
const lib = new Set(libraryFile().exercises.map(e => e.id));
for (const t of TEMPLATES) for (const d of t.days) for (const [ex] of d.slots) assert.ok(lib.has(ex), `${t.name}: ${ex} is in the library`);
assert.equal(templateFor("5/3/1")?.key, "531-4"); assert.equal(templateFor("Wendler")?.key, "531-4"); assert.equal(templateFor("gzcl")?.key, "gzclp-4");
assert.equal(templateFor("push pull legs")?.key, "ppl-3"); assert.equal(templateFor("push pull legs, six days")?.key, "ppl-6");
assert.equal(templateFor("upper lower")?.key, "upper-lower-4"); assert.equal(templateFor("Full body, 3 days")?.key, "full-body-3"); assert.equal(templateFor("zumba"), null);
const made = Object.fromEntries(TEMPLATES.map(t => [t.key, makeRoutine({ template: t.key }, MON)]));
for (const t of TEMPLATES) {
  const v = made[t.key];
  assert.equal(v.routine.name, t.name); assert.equal(v.days.length, t.days.length); assert.equal(v.routine.schedule, t.schedule);
  assert.deepEqual(v.days.map(d => d.slots.length), t.days.map(d => d.slots.length), `${t.name}: every slot made`);
}
assert.equal(made["full-body-3"].routine.active, true, "the first routine made becomes the active one");
assert.ok(Object.values(made).filter(v => v.routine.active).length === 1);
const gz = made["gzclp-4"].days[0].slots;
assert.deepEqual(gz.map(s => [s.exercise.id, s.tier, s.sets, s.reps, s.amrap]), [[SQUAT, 1, 5, 3, true], [BENCH, 2, 3, 10, false], ["wide-grip-lat-pulldown", 3, 3, 15, true]]);
assert.deepEqual(gz.map(s => s.next.what), ["5 x 3, last as many as you can", "3 x 10", "3 x 15, last as many as you can"]);
const w531 = made["531-4"].days[0].slots;
assert.deepEqual(w531.map(s => s.rule), ["531", "double", "double"]); assert.equal(w531[0].next.why, PROG.noTm, "no record: no training max yet");
assert.equal(made["upper-lower-4"].days[0].slots.filter(s => s.superset === "A").length, 2, "a superset pair");
assert.equal(listRoutines().templates.length, 6);

/* ---------- the weekly summary and each day's length ---------- */
const sets = (v: RoutineView) => Object.fromEntries(v.summary.muscles.map(m => [m.muscle, [m.sets, m.light]]));
const ppl3 = sets(made["ppl-3"]), ppl6 = sets(made["ppl-6"]);
assert.deepEqual([ppl3.chest, ppl3.shoulders, ppl3.calves, ppl3.lats], [[6, false], [9, false], [3, true], [3, true]], "under 4 a week is light");
assert.deepEqual([ppl6.chest, ppl6.calves], [[12, false], [6, false]], "the same days twice a week");
assert.equal(made["ppl-6"].summary.sessions_a_week, 6);
const full = sets(made["full-body-3"]);
assert.deepEqual([full.quadriceps, full.chest, full["lower back"]], [[9, false], [4.5, false], [1.5, true]], "a rotation of 2 days, 3 a week: each day 1.5 times");
assert.equal(made["ppl-3"].summary.days[0].minutes, 45, "Push: 15 work sets, 6 warm-ups and the rests");
assert.match(made["ppl-3"].summary.words, /general information, not advice/);
assert.equal(made["ppl-3"].routine.words, "Mon Push, Wed Pull, Fri Legs");
assert.equal(made["full-body-3"].routine.words, "2 days in turn, the next each time you train, about 3 a week");

/* ---------- a rotation: Monday's Day A, from his own start weights ---------- */
const fb = made["full-body-3"], fbId = fb.routine.id;
patchSlot(slot(fb, "Day A", SQUAT).id, { start_kg: 100 }, MON);
const afterBench = patchSlot(slot(fb, "Day A", BENCH).id, { start_kg: 80 }, MON);
assert.equal(slot(afterBench, "Day B", SQUAT).state.kg, 100, "the squat on Day B is the same lift as on Day A");
let plan = todayPlan(MON);
assert.equal(plan.state, "ready"); assert.equal(plan.words, "Today: Day A (day 1 of 2)");
assert.deepEqual(plan.slots.map(s => [s.exercise.id, s.what, s.sets[0].kg, s.why]), [[SQUAT, "3 x 5", 100, "Set by you: 100 kg."], [BENCH, "3 x 5", 80, "Set by you: 80 kg."], [ROW, "3 x 5", null, PROG.findIt]]);
assert.deepEqual(plan.slots[0].warmups, [{ kg: 20, reps: 10 }, { kg: 50, reps: 5 }, { kg: 70, reps: 3 }, { kg: 85, reps: 2 }]);
assert.deepEqual(plan.slots[1].warmups.map(w => w.kg), [20, 40, 55, 67.5]);
assert.deepEqual(plan.slots[0].loading, [{ kg: 100, words: "Each side: 25, 15" }]);
assert.deepEqual(plan.slots[2].warmups, [], "find it: no warm-ups until there is a weight");
const mon = startDay({}, MON);
assert.equal(mon.started, true); assert.equal(mon.view.title, "Day A");
const squatCard = mon.view.exercises[0];
assert.deepEqual(squatCard.sets.map(s => [s.kind, s.kg, s.reps, s.done_at]), [["warmup", 20, 10, null], ["warmup", 50, 5, null], ["warmup", 70, 3, null], ["warmup", 85, 2, null], ["work", 100, 5, null], ["work", 100, 5, null], ["work", 100, 5, null]]);
assert.equal(squatCard.plan?.what, "3 x 5"); assert.equal(squatCard.plan?.why, "Set by you: 100 kg."); assert.equal(squatCard.plan?.rest, 120); assert.equal(squatCard.plan?.barbell, true);
assert.deepEqual(mon.view.exercises[2].sets.map(s => [s.kg, s.reps]), [[20, 5], [20, 5], [20, 5]], "find it on a barbell: the bar to start from");
assert.equal(startDay({}, MON).started, false, "one open at a time");
assert.equal(todayPlan(MON).state, "open"); assert.equal(todayPlan(MON).words, "Training now: Day A");
// He lifts: squat all 5s, bench one short, the row at 60.
for (const s of squatCard.sets.filter(x => x.kind === "warmup")) editSet(s.id, { done: true }, day(0, 5));
tick(mon.view.session.id, SQUAT, [{}, {}, {}], day(0, 20));
tick(mon.view.session.id, BENCH, [{}, {}, { reps: 4 }], day(0, 35));
tick(mon.view.session.id, ROW, [{ kg: 60 }, { kg: 60 }, { kg: 60 }], day(0, 45));
const monDone = finishSession(mon.view.session.id, day(0, 50));
assert.ok(monDone.kept);
assert.deepEqual(monDone.next, [
  "Barbell Squat: All sets hit 5: up 5 kg to 105 kg.",
  "Barbell Bench Press - Medium Grip: Missed the target on a set: 80 kg again next time.",
  "Bent Over Barbell Row: Started at 60 kg: that is the base from now on.",
], "warm-ups never count");
plan = todayPlan(day(0, 60));
assert.equal(plan.state, "done"); assert.equal(plan.words, "Done today: Day A. Next: Day B.");
// Tuesday, not trained yet: Day B, with the squat at 105 from Monday (one lift on both days).
plan = todayPlan(day(1));
assert.equal(plan.words, "Today: Day B (day 2 of 2)");
assert.deepEqual(plan.slots.map(s => [s.exercise.id, s.sets[0].kg]), [[SQUAT, 105], [OHP, null], [DEAD, null]]);
assert.equal(plan.slots[0].why, "All sets hit 5: up 5 kg to 105 kg.");
// He skips Tuesday: the rotation moves on to Day A.
plan = skipToday(day(1));
assert.equal(plan.state, "skipped"); assert.equal(plan.words, "Skipped today. Next: Day A.");
assert.throws(() => startDay({}, day(1)), /No day is set for today/);
// Wednesday: Day A comes up; he picks Day B instead (swapping days on the day).
assert.equal(todayPlan(day(2)).words, "Today: Day A (day 1 of 2)");
assert.equal(todayPlan(day(2)).slots[1].sets[0].kg, 80, "the bench stays at 80 after one miss");
plan = pickDay(fb.days[1].id, day(2));
assert.equal(plan.words, "Today: Day B (day 2 of 2)");
const wed = startDay({}, day(2));
assert.equal(wed.view.title, "Day B");
tick(wed.view.session.id, SQUAT, [{}, {}, {}], day(2, 20));
tick(wed.view.session.id, OHP, [{ kg: 40 }, { kg: 40 }, { kg: 40 }], day(2, 30));
tick(wed.view.session.id, DEAD, [{ kg: 120 }], day(2, 40));
assert.deepEqual(finishSession(wed.view.session.id, day(2, 45)).next, [
  "Barbell Squat: All sets hit 5: up 5 kg to 110 kg.", "Standing Military Press: Started at 40 kg: that is the base from now on.", "Barbell Deadlift: Started at 120 kg: that is the base from now on.",
]);
// Opening Wednesday's workout again puts each rule back; finishing it again runs them once more.
reopenSession(wed.view.session.id);
let now = routineView(fbId);
assert.equal(slot(now, "Day A", SQUAT).state.kg, 105); assert.equal(slot(now, "Day B", OHP).state.kg, null);
assert.equal(programmes().slots.find(s => s.exercise.id === OHP)!.log.length, 0, "and its history entry goes");
finishSession(wed.view.session.id, day(2, 46));
now = routineView(fbId);
assert.equal(slot(now, "Day B", SQUAT).state.kg, 110);
// Thursday nothing; Friday: Day A again (days not trained never move a rotation).
plan = todayPlan(day(4));
assert.equal(plan.words, "Today: Day A (day 1 of 2)");
assert.deepEqual(plan.slots.map(s => s.sets[0].kg), [110, 80, 60]);
assert.equal(plan.slots[2].why, "Started at 60 kg: that is the base from now on.");
// The Programmes page: the squat's history, newest first, the same on both days.
const prog = programmes();
assert.equal(prog.routine?.name, "Full body, 3 days");
const squatLog = prog.slots.find(s => s.exercise.id === SQUAT && s.day_name === "Day B")!.log.map(l => [l.kind, l.words]);
assert.deepEqual(squatLog, [["session", "All sets hit 5: up 5 kg to 110 kg."], ["session", "All sets hit 5: up 5 kg to 105 kg."], ["override", "Set by you: 100 kg."]]);
// His override becomes the new base; a reset starts from the slot's start weight.
let o = setSlotState(slot(now, "Day A", SQUAT).id, { kg: 112 }, day(4));
assert.equal(o.slot.state.kg, 112.5, "rounded to what loads"); assert.equal(o.log[0].words, "Set by you: 112.5 kg.");
assert.equal(slot(routineView(fbId), "Day B", SQUAT).state.kg, 112.5);
o = setSlotState(slot(now, "Day A", SQUAT).id, { reset: true }, day(4));
assert.equal(o.slot.state.kg, 100); assert.equal(o.log[0].words, PROG.reset);
// Deleting a workout puts its rules back too.
const fri = startDay({}, day(4));
tick(fri.view.session.id, BENCH, [{}, {}, {}], day(4, 20));
finishSession(fri.view.session.id, day(4, 30));
assert.equal(slot(routineView(fbId), "Day A", BENCH).state.kg, 82.5);
deleteSession(fri.view.session.id);
assert.equal(slot(routineView(fbId), "Day A", BENCH).state.kg, 80); assert.equal(slot(routineView(fbId), "Day A", BENCH).state.misses, 1);

/* ---------- set weekdays: rest days, a skipped day ---------- */
const ppl = made["ppl-3"];
setActive(ppl.routine.id, MON);
assert.equal(routineView(fbId).routine.active, false);
assert.equal(todayPlan(MON).words, "Today: Push (day 1 of 3)", "Monday's full-body workout is another routine's");
assert.equal(todayPlan(day(1)).words, "Rest day. Next: Pull on Wednesday.");
assert.equal(todayPlan(day(2)).words, "Today: Pull (day 2 of 3)");
assert.equal(skipToday(day(2)).words, "Skipped today. Next: Legs on Friday.");
assert.equal(todayPlan(day(4)).words, "Today: Legs (day 3 of 3)");
assert.equal(todayPlan(day(5)).words, "Rest day. Next: Push on Monday.");
assert.equal(todayPlan(day(7)).words, "Today: Push (day 1 of 3)");

/* ---------- swap for today, and changing the routine ---------- */
const alt = alternatives(BENCH);
assert.ok(alt.some(e => e.id === DB_BENCH)); assert.ok(alt.every(e => e.primary[0] === "chest" && e.id !== BENCH), "the same main muscle");
const push = startDay({}, day(7));
const sid = push.view.session.id;
assert.deepEqual(push.view.exercises.map(e => e.exercise.id), [BENCH, OHP, INCLINE, "side-lateral-raise", "triceps-pushdown"]);
let v = swapToday(sid, { from: BENCH, to: DB_BENCH }, day(7, 2));
assert.deepEqual(v.exercises.map(e => e.exercise.id).slice(0, 2), [DB_BENCH, OHP], "in the same place");
assert.deepEqual(v.exercises[0].sets.map(s => [s.kind, s.kg, s.reps]), [["work", null, 6], ["work", null, 6], ["work", null, 6]], "the warm-ups go; no record for the dumbbells, so no weight");
assert.equal(v.exercises[0].plan?.swapped_from, "Barbell Bench Press - Medium Grip"); assert.equal(v.exercises[0].plan?.why, PROG.swapped);
assert.equal(slot(routineView(ppl.routine.id), "Push", BENCH).exercise.id, BENCH, "the routine is unchanged");
assert.throws(() => swapToday(sid, { from: OHP, to: DB_BENCH }, day(7)), /in this workout already/);
tick(sid, OHP, [{}], day(7, 5));
assert.throws(() => swapToday(sid, { from: OHP, to: "dumbbell-shoulder-press" }, day(7)), /ticked already/);
v = swapToday(sid, { from: INCLINE, to: "butterfly", routine: true }, day(7, 6));
assert.equal(v.exercises[2].exercise.id, "butterfly"); assert.equal(v.exercises[2].plan?.swapped_from, null);
const changedSlot = slot(routineView(ppl.routine.id), "Push", "butterfly");
assert.ok(changedSlot, "change the routine: the slot is the new exercise");
assert.equal(programmes().slots.find(s => s.id === changedSlot.id)!.log[0].words, "Changed to Butterfly: it starts again.");
tick(sid, DB_BENCH, [{ kg: 30 }, { kg: 30 }, { kg: 30 }], day(7, 10));
const pushDone = finishSession(sid, day(7, 40));
assert.ok(pushDone.kept && pushDone.next.includes("Dumbbell Bench Press: Swapped for today: this slot's target is unchanged."));
assert.equal(slot(routineView(ppl.routine.id), "Push", BENCH).state.kg, null, "the bench slot waits for next time");

/* ---------- making and changing routines ---------- */
const mine = makeRoutine({ name: "Two days", schedule: "weekdays", days: [{ name: "Upper", weekdays: [2], slots: [{ exercise: BENCH, start_kg: 60 }] }] }, MON);
assert.equal(mine.routine.active, false, "another routine is active");
assert.deepEqual([mine.days[0].slots[0].rule, mine.days[0].slots[0].sets, mine.days[0].slots[0].reps, mine.days[0].slots[0].reps_max], ["double", 3, 8, 12], "new slots: double progression, 3 x 8-12");
assert.throws(() => makeRoutine({ name: "Twice", days: [{ name: "A", slots: [{ exercise: BENCH }, { exercise: BENCH }] }] }), /twice/);
assert.throws(() => makeRoutine({ name: "Nope", days: [{ name: "A", slots: [{ exercise: "no-such-lift" }] }] }), /not in the library/);
assert.throws(() => makeRoutine({ template: "zumba" }), /No template/);
let m = addDay(mine.routine.id, { name: "Lower", weekdays: [4] });
const lower = m.days[1].id;
m = addSlot(lower, { exercise: SQUAT, rule: "linear", sets: 5, reps: 5, warmups: true });
m = addSlot(lower, { exercise: "lying-leg-curls", superset: "a" });
m = addSlot(lower, { exercise: "leg-extensions", superset: "A" });
assert.throws(() => addSlot(lower, { exercise: SQUAT }), /on this day already/);
assert.throws(() => addSlot(lower, { exercise: "leg-press", reps: 12, reps_max: 8 }), /below the bottom/);
assert.deepEqual(m.days[1].slots.map(s => [s.exercise.id, s.superset]), [[SQUAT, ""], ["lying-leg-curls", "A"], ["leg-extensions", "A"]]);
const quads = (x: RoutineView) => x.summary.muscles.find(q => q.muscle === "quadriceps")!.sets;
assert.equal(quads(m), 8);
m = patchSlot(m.days[1].slots[0].id, { sets: 3 });
assert.equal(quads(m), 6, "the summary follows the sets");
m = patchDay(lower, { order: [m.days[1].slots[2].id, m.days[1].slots[0].id], name: "Legs", weekdays: [4, 6] });
assert.deepEqual(m.days[1].slots.map(s => s.exercise.id), ["leg-extensions", SQUAT, "lying-leg-curls"]); assert.equal(m.days[1].name, "Legs");
assert.equal(quads(m), 12, "two days a week now");
m = patchSlot(m.days[1].slots[1].id, { rule: "531", one_rm: 140 });
assert.equal(m.days[1].slots[1].state.tm, 125, "90% of 140 is 126: 125 loads"); assert.equal(m.days[1].slots[1].next.sets[2].kg, 105, "85% is 106.25: 105 and 107.5 as near, the lower");
m = patchSlot(m.days[1].slots[1].id, { one_rm: 150 });
assert.equal(m.days[1].slots[1].state.tm, 135); assert.equal(m.days[1].slots[1].next.why, "Training max set by you: 135 kg.");
m = deleteSlot(m.days[1].slots[0].id);
assert.equal(m.days[1].slots.length, 2);
m = patchRoutine(mine.routine.id, { name: "Upper and legs", order: [lower], schedule: "rotation", per_week: 2 });
assert.deepEqual(m.days.map(d => d.name), ["Legs", "Upper"]); assert.equal(m.routine.name, "Upper and legs");
const copy = duplicateRoutine(mine.routine.id, MON);
assert.equal(copy.routine.name, "Upper and legs (copy)"); assert.equal(copy.routine.active, false);
assert.deepEqual(copy.days.map(d => d.slots.map(s => [s.exercise.id, s.state.tm ?? s.state.kg])), m.days.map(d => d.slots.map(s => [s.exercise.id, s.state.tm ?? s.state.kg])), "where each rule stands is copied");
m = deleteDay(m.days[0].id);
assert.deepEqual(m.days.map(d => d.name), ["Upper"]);
m = patchRoutine(mine.routine.id, { archived: true });
assert.equal(m.routine.archived, true);
assert.equal(patchRoutine(copy.routine.id, { active: true }).routine.active, true);
assert.equal(routineView(ppl.routine.id).routine.active, false);
setActive(null);
assert.equal(todayPlan(MON).state, "none");
assert.throws(() => startDay({}, MON), /No routine is set/);
const free = startDay({ free: true }, day(8));
assert.equal(free.view.title, "Workout", "a free workout without a routine"); assert.equal(free.view.exercises.length, 0);
finishSession(free.view.session.id, day(8, 1));

/* ---------- the routes ---------- */
const r = await rig();
try {
  setActive(fbId);
  const list = await r.request("/body/training/routines", "GET", undefined, true);
  assert.equal(list.status, 200, list.text); assert.equal(list.data.templates.length, 6); assert.ok(list.data.routines.some((x: { active: boolean; name: string }) => x.active && x.name === "Full body, 3 days"));
  const made2 = await r.request("/body/training/routines", "POST", { template: "gzclp-4", name: "My GZCLP" }, true);
  assert.equal(made2.status, 200, made2.text); assert.equal(made2.data.routine.name, "My GZCLP");
  const rid = made2.data.routine.id, d1 = made2.data.days[0];
  assert.equal((await r.request(`/body/training/routines/${rid}`)).data.days.length, 4);
  const pt = await r.request(`/body/training/slots/${d1.slots[0].id}`, "PATCH", { start_kg: 100 }, true);
  assert.equal(pt.status, 200, pt.text); assert.equal(pt.data.days[0].slots[0].next.sets[0].kg, 100);
  assert.equal((await r.request(`/body/training/slots/${d1.slots[0].id}`, "PATCH", { colour: "red" })).status, 400);
  const st = await r.request(`/body/training/slots/${d1.slots[0].id}/state`, "PUT", { kg: 102.5 }, true);
  assert.equal(st.data.slot.state.kg, 102.5);
  assert.equal((await r.request(`/body/training/slots/${d1.slots[0].id}/state`)).data.log[0].words, "Set by you: 102.5 kg.");
  assert.equal((await r.request(`/body/training/routines/${rid}`, "PATCH", { active: true }, true)).data.routine.active, true);
  const today = await r.request("/body/training/today");
  assert.equal(today.data.routine.name, "My GZCLP"); assert.equal(today.data.state, "ready");
  const overview = await r.request("/body/training");
  assert.equal(overview.data.plan.routine.name, "My GZCLP", "the workout page opens with today's plan");
  const start = await r.request("/body/training/today/start", "POST", {}, true);
  assert.equal(start.status, 200, start.text); assert.equal(start.data.started, true); assert.equal(start.data.exercises[0].plan.what, "5 x 3, last as many as you can");
  const swap = await r.request(`/body/training/sessions/${start.data.session.id}/swap`, "POST", { from: BENCH, to: DB_BENCH }, true);
  assert.equal(swap.status, 200, swap.text); assert.equal(swap.data.exercises[1].exercise.id, DB_BENCH);
  assert.ok((await r.request(`/body/training/exercises/${BENCH}/alternatives`)).data.exercises.length > 3);
  assert.equal((await r.request("/body/training/programmes")).data.routine.name, "My GZCLP");
  assert.equal((await r.request("/body/training/today", "POST", { skip: true, colour: "red" })).status, 400);
  assert.equal((await r.request("/body/training/routines", "DELETE")).status, 405);
  assert.equal((await r.request(`/body/training/routines/${rid}`, "PATCH", { name: "X" }, false, { origin: "https://elsewhere.invalid" })).status, 403);
  assert.equal((await r.request("/body/training/routines/trr_zz")).status, 404, "an id of the wrong shape is no route");
} finally { await r.close(); }
console.log("Routines: templates from the library, weekly sets and session length, rotations and weekdays with skips and picks, a day laid out with warm-ups and targets, Finish says what changes, the same lift moves as one, opening again puts the rules back, swap for today, overrides and the history, the routes.");

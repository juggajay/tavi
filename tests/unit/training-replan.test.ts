// A finished workout's sets changed by hand on the desktop (src/training/plan.ts replanSession, through the routes): the
// routine slot's rule runs again from the state before that workout while it is still the slot's latest decision, and
// the answer says what was worked out again; a later workout is never rewritten; a free workout and an open one change
// nothing. Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { setSetting } from "../../src/store/proactive.js";
import { editSet, finishSession, replanAfterEdit, sessionView, startSession, addSet, removeSet } from "../../src/training/service.js";
import { makeRoutine, routineView, startDay } from "../../src/training/routines.js";
import { slotLog } from "../../src/training/plan.js";
import { rig } from "./hq-api-fixture.test.js";

setSetting("time.zone", "Australia/Sydney");
// The first workout was yesterday and the next one is tomorrow, by the real clock. The changes below go through the
// routes, which work at the real time, so they must fall between the two: with fixed days (7 and 9 December 2026) the
// test only held until the second one's day had come.
const FIRST = new Date(Date.now() - 86400_000);
const day = (n: number, minutes = 0) => new Date(FIRST.getTime() + n * 86400_000 + minutes * 60_000);
const SQUAT = "barbell-squat";
const routine = makeRoutine({ name: "Squat days", schedule: "rotation", days: [{ name: "A", slots: [{ exercise: SQUAT, sets: 3, reps: 5, rule: "linear", start_kg: 100, warmups: false }] }] }, FIRST);
const slotState = () => routineView(routine.routine.id).days[0].slots[0].state;
const work = (session: string) => sessionView(session).exercises[0].sets.filter(s => s.kind === "work");
const tickAll = (session: string, reps: number[], at: Date) => work(session).forEach((s, i) => editSet(s.id, { kg: 100, reps: reps[i], done: true }, at));

// The first workout: all three sets at 5: up a step to 105 kg.
const a = startDay({}, day(0)).view.session.id;
tickAll(a, [5, 5, 5], day(0, 5));
assert.match(finishSession(a, day(0, 40)).next?.[0] ?? "", /105 kg/);
assert.equal(slotState().kg, 105);
// He corrects its last set on the desktop: it was 3, not 5. It is still the latest decision: worked out again.
const r = await rig();
try {
  const last = work(a)[2];
  const edit = await r.request(`/body/training/sets/${last.id}`, "PATCH", { reps: 3 }, true);
  assert.equal(edit.status, 200, edit.text);
  assert.equal(edit.data.replanned.length, 1);
  assert.match(edit.data.replanned[0], /^Worked out again: Barbell Squat: /);
  assert.equal(slotState().kg, 100, "a missed set: the same weight again, not 105");
  assert.equal(slotLog(routineView(routine.routine.id).days[0].slots[0].id).filter(l => l.from_workout).length, 1, "one decision for that workout, replaced, never two");
  // Back to 5: up again.
  const back = await r.request(`/body/training/sets/${last.id}`, "PATCH", { reps: 5 }, true);
  assert.match(back.data.replanned[0], /105 kg/); assert.equal(slotState().kg, 105);
  // Removing and adding a set on the desktop work it out again too.
  const gone = await r.request(`/body/training/sets/${last.id}`, "DELETE", undefined, true);
  assert.equal(gone.status, 200, gone.text); assert.match(gone.data.replanned[0], /^Worked out again/);
  assert.equal(slotState().kg, 100, "fewer sets than planned counts as a miss");
  const added = await r.request(`/body/training/sessions/${a}/sets`, "POST", { exercise: SQUAT, kg: 100, reps: 5, done: true }, true);
  assert.equal(added.status, 200, added.text); assert.match(added.data.replanned[0], /105 kg/); assert.equal(slotState().kg, 105);

  // The next workout, two days on, moves it on again (110 kg). Now the first one's sets changed are history: never rewritten.
  const b = startDay({}, day(2)).view.session.id;
  work(b).forEach(s => editSet(s.id, { kg: 105, reps: 5, done: true }, day(2, 5)));
  finishSession(b, day(2, 40));
  assert.equal(slotState().kg, 110);
  const old = await r.request(`/body/training/sets/${work(a)[0].id}`, "PATCH", { reps: 2 }, true);
  assert.equal(old.data.replanned.length, 1); assert.match(old.data.replanned[0], /not worked out again, as a later workout or change has moved its target since/);
  assert.equal(slotState().kg, 110, "the later decision stands");
  // A free workout, and an open one, change nothing in the routine.
  const free = startSession({ day: "2026-12-05", time: "07:00", minutes: 30, name: "Free" }, day(2, 50)).view.session.id;
  const set = addSet(free, { exercise: SQUAT, kg: 120, reps: 5, done: true }, day(2, 50)).set;
  assert.deepEqual(replanAfterEdit(free, SQUAT), []);
  removeSet(set.id);
  const open = startDay({}, day(4)).view.session.id;
  assert.deepEqual(replanAfterEdit(open, SQUAT), [], "an open workout: its rule runs at Finish");
  assert.equal(slotState().kg, 110);
  // The Sessions page reads each exercise's plan (target against done) from the view.
  assert.equal(sessionView(a).exercises[0].plan?.what, "3 x 5");
} finally { await r.close(); }
console.log("A finished workout changed on the desktop: worked out again while it is the latest; history never rewritten.");

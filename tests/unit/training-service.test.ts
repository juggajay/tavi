// The gym's sessions and sets: one open workout at a time, sets laid out and ticked, last time's figures, bests
// (heaviest, the Epley estimated max, most reps at a weight), finishing writes the day's fact and deleting removes it,
// a past workout added by hand, the day's line, and the routes with the same sign-in checks as the other team routes.
// Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { db } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";
import { factsFor } from "../../src/body/day.js";
import { daySummary } from "../../src/body/day-parts.js";
import {
  addSet, bestsFor, deleteSession, editSet, exerciseHistory, finishSession, lastTime, listSessions, logSets, openSession, patchSession, removeExercise, removeSet,
  reopenSession, sameAsLast, saveSettings, sessionView, startSession, trainingSettings, undoLast,
} from "../../src/training/service.js";
import { epley } from "../../src/training/shape.js";
import { setsWords, dayWords } from "../../src/training/words.js";
import { earlier } from "../../src/shared/earlier.js";
import { bus } from "../../src/events.js";
import { rig } from "./hq-api-fixture.test.js";

setSetting("time.zone", "Australia/Sydney");
const changes: string[] = [];
bus.on("body", e => changes.push(e.part));
const at = (iso: string) => new Date(iso);
const BENCH = "barbell-bench-press-medium-grip", SQUAT = "barbell-squat", DB = "dumbbell-bench-press", PULL = "pullups";

/* ---------- Epley and the words ---------- */
assert.equal(epley(100, 5), 116.7); assert.equal(epley(100, 1), 103.3); assert.equal(epley(60, 20), epley(60, 12), "reps counted up to 12");
assert.equal(setsWords([{ kind: "work", kg: 80, reps: 5, seconds: null, metres: null }, { kind: "work", kg: 80, reps: 5, seconds: null, metres: null }, { kind: "work", kg: 80, reps: 4, seconds: null, metres: null }]), "80 x 5, 5, 4");
assert.equal(setsWords([{ kind: "warmup", kg: 40, reps: 10, seconds: null, metres: null }, { kind: "work", kg: 85, reps: 3, seconds: null, metres: null }, { kind: "work", kg: 80, reps: 5, seconds: null, metres: null }]), "85 x 3, 80 x 5", "warm-ups left out");
assert.equal(setsWords([{ kind: "work", kg: null, reps: 12, seconds: null, metres: null }, { kind: "work", kg: null, reps: 10, seconds: null, metres: null }]), "bodyweight x 12, 10");
assert.equal(setsWords([{ kind: "work", kg: null, reps: null, seconds: 60, metres: null }]), "60 s");
assert.equal(dayWords({ minutes: 52, exercises: 5, sets: 18, open: false }), "Trained 52 min: 5 exercises, 18 sets.");
assert.equal(dayWords({ minutes: null, exercises: 1, sets: 1, open: false }), "Trained: 1 exercise, 1 set.");

/* ---------- settings ---------- */
assert.deepEqual(trainingSettings(), { rest_seconds: 120, bar_kg: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25], step_kg: 2.5, plate_counts: {}, exercise_steps: {} });
assert.deepEqual(saveSettings({ plate_counts: { "2.50": 4, "7": 2 }, exercise_steps: { "dumbbell-bench-press": 2 } }).plate_counts, { "2.5": 4 }, "a count only for a plate he has, written one way");
assert.deepEqual(trainingSettings().exercise_steps, { "dumbbell-bench-press": 2 });
saveSettings({ plate_counts: {}, exercise_steps: {} });
assert.deepEqual(saveSettings({ rest_seconds: 90, plates: [1.25, 25, 25, 10] }).plates, [25, 10, 1.25]);
assert.equal(trainingSettings().rest_seconds, 90);
assert.throws(() => saveSettings({ rest_seconds: 2 })); assert.throws(() => saveSettings({ colour: "red" }));
saveSettings({ rest_seconds: 120, plates: [25, 20, 15, 10, 5, 2.5, 1.25] });

/* ---------- last week's workout, added by hand on the desktop ---------- */
const now = at("2026-12-07T07:00:00Z"); // 6 pm in Sydney
const past = startSession({ day: "2026-11-30", time: "17:30", minutes: 50, name: "Push" }, now).view;
assert.equal(past.session.state, "done"); assert.equal(past.session.local_day, "2026-11-30"); assert.equal(past.totals.minutes, 50);
assert.equal(openSession(), null, "a past workout is not open");
assert.equal(factsFor("2026-11-30").length, 0, "no sets yet, no fact");
for (const reps of [5, 5, 4]) addSet(past.session.id, { exercise: BENCH, kg: 80, reps, done: true }, now);
addSet(past.session.id, { exercise: BENCH, kind: "warmup", kg: 40, reps: 10, done: true }, now);
addSet(past.session.id, { exercise: DB, kg: 30, reps: 10, done: true }, now);
const pastFact = factsFor("2026-11-30").find(f => f.kind === "training_session")!;
assert.equal(pastFact.value, 50); assert.equal(pastFact.ref, past.session.id);
assert.deepEqual(pastFact.detail, { sets: 4, volume_kg: 80 * 14 + 30 * 10 * 2, minutes: 50, exercises: 2, name: "Push" }, "warm-ups out of sets and volume; dumbbells count both hands");
assert.throws(() => startSession({ day: "2026-12-09" }, now), /day that has been/);
assert.throws(() => startSession({ day: "2026-11-30", time: "25:00" }, now), /18:30/);

/* ---------- today's workout on the phone ---------- */
const { view: first, started } = startSession({}, now);
assert.ok(started); assert.equal(first.session.state, "open"); assert.equal(first.session.local_day, "2026-12-07");
assert.equal(startSession({}, now).started, false, "one open at a time: starting again returns it");
assert.equal(startSession({}, now).view.session.id, first.session.id);
const id = first.session.id;
// "Same as last" lays out last time's sets to tick.
const laid = sameAsLast(id, BENCH, now);
assert.deepEqual(laid.exercises[0].sets.map(s => [s.kind, s.kg, s.reps, s.done_at]), [["work", 80, 5, null], ["work", 80, 5, null], ["work", 80, 4, null], ["warmup", 40, 10, null]]);
assert.equal(laid.exercises[0].last?.words, "Last: 80 x 5, 5, 4"); assert.equal(laid.exercises[0].last?.day, "2026-11-30");
assert.throws(() => sameAsLast(id, SQUAT, now), /no last time/);
const [s1, s2, s3, warm] = laid.exercises[0].sets;
// Ticking: bests only for a ticked working set that beats what came before.
assert.deepEqual(editSet(warm.id, { done: true }, now).bests, [], "a warm-up is never a best");
assert.deepEqual(editSet(s1.id, { done: true }, now).bests, [], "the same as before is not a best");
const heavier = editSet(s2.id, { kg: 85, reps: 5, done: true }, at("2026-12-07T07:05:00Z"));
assert.deepEqual(heavier.bests.map(b => b.words), ["New best: heaviest, 85 kg.", "New best: estimated max 99.2 kg."]);
assert.equal(heavier.set.done_at, "2026-12-07T07:05:00.000Z");
const more = editSet(s3.id, { reps: 7, done: true }, at("2026-12-07T07:08:00Z"));
assert.deepEqual(more.bests.map(b => b.words), ["New best: 7 reps at 80 kg."], "most reps at this weight (its estimated max is below 99.2)");
assert.deepEqual(editSet(s3.id, { done: false }, now).set.done_at, null, "unticked");
editSet(s3.id, { done: true }, at("2026-12-07T07:08:00Z"));
// A bodyweight exercise: no kg; most reps.
const p1 = addSet(id, { exercise: PULL, reps: 8, done: true }, at("2026-12-07T07:10:00Z"));
assert.equal(p1.set.kg, null); assert.deepEqual(p1.bests, [], "the first time is not a best");
assert.deepEqual(addSet(id, { exercise: PULL, reps: 9, done: true }, at("2026-12-07T07:12:00Z")).bests.map(b => b.words), ["New best: 9 reps."]);
const planned = addSet(id, { exercise: SQUAT, kg: 100, reps: 5 }, now);
assert.equal(planned.set.done_at, null); assert.deepEqual(planned.bests, []);
assert.deepEqual(bestsFor({ ...planned.set }), [], "an unticked set is no best");
// The view: exercises in the order they first appear; reorder; remove an exercise.
assert.deepEqual(sessionView(id, now).exercises.map(e => e.exercise.id), [BENCH, PULL, SQUAT]);
patchSession(id, { order: [SQUAT, BENCH] }, now);
assert.deepEqual(sessionView(id, now).exercises.map(e => e.exercise.id), [SQUAT, BENCH, PULL]);
assert.deepEqual(sessionView(id, now).exercises[1].sets.map(s => s.kg), [80, 85, 80, 40], "each exercise's sets keep their order");
removeExercise(id, SQUAT);
assert.deepEqual(sessionView(id, now).exercises.map(e => e.exercise.id), [BENCH, PULL]);
patchSession(id, { notes: "Felt good.", name: "Push and pull" }, now);
// Last time and history.
assert.equal(lastTime(BENCH, id)?.words, "80 x 5, 5, 4");
assert.equal(lastTime(BENCH)?.words, "80 x 5, 85 x 5, 80 x 7", "this workout once it is the latest");
// The day's line while it is open.
assert.equal(daySummary("2026-12-07").parts.training.words, "Training now: 2 exercises, 5 sets so far.");
// Finishing: unticked sets go, the fact is written.
addSet(id, { exercise: SQUAT, kg: 100, reps: 5 }, now);
const done = finishSession(id, at("2026-12-07T07:52:00Z"));
assert.ok(done.kept);
assert.equal(done.view.session.state, "done"); assert.equal(done.view.totals.minutes, 52);
assert.equal(done.words, "Trained 52 min: 2 exercises, 5 sets.");
assert.ok(!done.view.exercises.some(e => e.exercise.id === SQUAT), "the unticked squat went");
const fact = factsFor("2026-12-07").find(f => f.kind === "training_session")!;
assert.equal(fact.source, "training"); assert.equal(fact.ref, id); assert.equal(fact.value, 52);
assert.deepEqual(fact.detail, { sets: 5, volume_kg: 80 * 5 + 85 * 5 + 80 * 7, minutes: 52, exercises: 2, name: "Push and pull" });
const part = daySummary("2026-12-07").parts.training;
assert.equal(part.words, "Trained 52 min: 2 exercises, 5 sets.");
assert.deepEqual(part.lines, ["Barbell Bench Press - Medium Grip: 80 x 5, 85 x 5, 80 x 7", "Pullups: bodyweight x 8, 9"]);
assert.ok(changes.includes("training"));
// Changing a finished workout's set rewrites its fact; reopening removes it; finishing again writes it.
const after = sessionView(id, now).exercises[0].sets[0];
editSet(after.id, { reps: 6 }, now);
assert.equal(factsFor("2026-12-07").find(f => f.kind === "training_session")!.detail.volume_kg, 80 * 6 + 85 * 5 + 80 * 7);
reopenSession(id);
assert.equal(factsFor("2026-12-07").filter(f => f.kind === "training_session").length, 0);
assert.throws(() => reopenSession(past.session.id), /Finish the workout that is open first/);
finishSession(id, at("2026-12-07T07:52:00Z"));
assert.equal(factsFor("2026-12-07").filter(f => f.kind === "training_session").length, 1);
// A past workout's day and time can change; its fact moves with it.
patchSession(past.session.id, { day: "2026-11-29", time: "06:15", minutes: 40 }, now);
assert.equal(factsFor("2026-11-30").length, 0); assert.equal(factsFor("2026-11-29")[0].value, 40);
assert.throws(() => patchSession(past.session.id, { day: "2026-12-30" }, now), /day that has been/);

/* ---------- the bots' way: log sets, take them back ---------- */
const later = at("2026-12-08T08:00:00Z"); // the next evening
const logged = logSets({ exercise: BENCH, kg: 87.5, reps: 3, sets: 3 }, later);
assert.equal(logged.session.session.state, "open"); assert.equal(logged.session.session.local_day, "2026-12-08", "a new workout today");
assert.equal(logged.added.length, 3); assert.ok(logged.added.every(s => s.done_at === later.toISOString()));
assert.deepEqual(logged.bests.map(b => b.words), ["New best: heaviest, 87.5 kg."]);
assert.equal(logged.before?.words, "80 x 6, 85 x 5, 80 x 7");
logSets({ exercise: PULL, reps: 10 }, at("2026-12-08T08:05:00Z"));
const undone = undoLast(at("2026-12-08T08:06:00Z"));
assert.equal(undone.removed, 1); assert.equal(undone.exercise, "Pullups");
assert.equal(undoLast(at("2026-12-08T08:06:00Z")).removed, 3, "then the three bench sets together");
assert.throws(() => undoLast(at("2026-12-08T08:06:00Z")), /Nothing has been logged/);
// An open workout from yesterday is finished when a new day's first set is logged.
logSets({ exercise: BENCH, kg: 80, reps: 5 }, at("2026-12-08T08:10:00Z"));
const nextDay = logSets({ exercise: BENCH, kg: 80, reps: 5 }, at("2026-12-09T08:00:00Z"));
assert.equal(nextDay.session.session.local_day, "2026-12-09");
assert.equal(listSessions({}, at("2026-12-09T09:00:00Z")).find(s => s.day === "2026-12-08")?.state, "done", "yesterday's was finished at its last set");
// A past day's sets go into that day's workout.
const backdated = logSets({ exercise: SQUAT, kg: 100, reps: 5, sets: 2, day: "2026-12-07" }, at("2026-12-09T08:30:00Z"));
assert.equal(backdated.session.session.id, id);
assert.ok(backdated.session.exercises.some(e => e.exercise.id === SQUAT));
// Finishing with nothing ticked keeps nothing.
finishSession(openSession()!.id, at("2026-12-09T09:00:00Z"));
const empty = startSession({}, at("2026-12-09T10:00:00Z")).view;
addSet(empty.session.id, { exercise: BENCH, kg: 60, reps: 5 });
assert.deepEqual(finishSession(empty.session.id, at("2026-12-09T10:30:00Z")), { kept: false, words: "Nothing was ticked, so this workout was not kept." });

/* ---------- history ---------- */
const h = exerciseHistory(BENCH);
assert.deepEqual(h.best_set && [h.best_set.kg, h.best_set.reps, h.best_set.e1rm], [85, 5, 99.2]);
assert.deepEqual(h.heaviest && [h.heaviest.kg, h.heaviest.reps], [85, 5]);
assert.deepEqual(h.best_reps.map(r => [r.kg, r.reps]), [[85, 5], [80, 7]]);
assert.deepEqual(h.sessions.map(s => s.day), ["2026-11-29", "2026-12-07", "2026-12-08", "2026-12-09"]);
assert.equal(exerciseHistory(PULL).most_reps_bodyweight?.reps, 9);

/* ---------- deleting ---------- */
const gone = removeSet(sessionView(past.session.id).exercises[0].sets[0].id);
assert.equal(gone.view.exercises[0].sets.length, 3);
deleteSession(past.session.id);
assert.equal(factsFor("2026-11-29").length, 0, "deleting a workout removes its fact");
assert.equal((db.prepare("SELECT COUNT(*) n FROM training_sets WHERE session = ?").get(past.session.id) as { n: number }).n, 0, "and its sets");
assert.throws(() => sessionView(past.session.id), /no longer here/);

/* ---------- the owner's routes ---------- */
const r = await rig();
try {
  const start = await r.request("/body/training/sessions", "POST", {}, true);
  assert.equal(start.status, 200, start.text); assert.equal(start.data.started, true);
  const sid = start.data.session.id;
  // The overview lists the past year's workouts by the real clock, so it is read once the route has started one now:
  // the fixed-day workouts above fall out of that year from December 2027.
  const overview = await r.request("/body/training", "GET", undefined, true);
  assert.equal(overview.status, 200, overview.text); assert.equal(overview.data.settings.bar_kg, 20);
  assert.ok(overview.data.recent.some((s: { id: string }) => s.id === sid), "the workout going now is in the recent list");
  assert.equal(overview.data.open?.session.id, sid);
  assert.ok(overview.data.muscles.includes("chest")); assert.match(overview.data.credit, /Unlicense/);
  const set = await r.request(`/body/training/sessions/${sid}/sets`, "POST", { exercise: SQUAT, kg: 102.5, reps: 5 }, true);
  assert.equal(set.status, 200, set.text); assert.equal(set.data.set.done_at, null); assert.equal(set.data.view.exercises[0].exercise.id, SQUAT);
  const tick = await r.request(`/body/training/sets/${set.data.set.id}`, "PATCH", { done: true }, true);
  assert.equal(tick.status, 200); assert.equal(tick.data.bests[0].words, "New best: heaviest, 102.5 kg.");
  assert.equal((await r.request(`/body/training/sets/${set.data.set.id}`, "PATCH", { done: true, colour: "red" })).status, 400, "only a set's own fields");
  assert.equal((await r.request(`/body/training/sessions/${sid}/sets`, "POST", { exercise: "no-such-lift", reps: 5 })).status, 400);
  assert.equal((await r.request(`/body/training/sessions/${sid}/sets`, "POST", { exercise: SQUAT, reps: 5 }, false, { origin: "https://elsewhere.invalid" })).status, 403);
  assert.equal((await r.request(`/body/training/sessions/${sid}`, "GET", undefined, false, { [earlier.agentHeader]: "1" })).status, 403, "never from Tavi's own browser");
  const search = await r.request("/body/training/exercises?q=lat%20pulldown&limit=5");
  assert.equal(search.data.exercises[0].name, "Wide-Grip Lat Pulldown");
  const page = await r.request(`/body/training/exercises/${BENCH}`);
  assert.equal(page.data.exercise.name, "Barbell Bench Press - Medium Grip"); assert.ok(page.data.best_set);
  const hide = await r.request(`/body/training/exercises/${BENCH}`, "PATCH", { hidden: true }, true);
  assert.equal(hide.data.exercise.hidden, true);
  await r.request(`/body/training/exercises/${BENCH}`, "PATCH", { hidden: false });
  const own = await r.request("/body/training/exercises", "POST", { name: "Tyre flip", muscles: ["glutes", "quadriceps"] }, true);
  assert.equal(own.data.source, "own");
  const finish = await r.request(`/body/training/sessions/${sid}`, "PATCH", { state: "done" }, true);
  assert.equal(finish.status, 200, finish.text); assert.equal(finish.data.view.session.state, "done"); assert.match(finish.data.words, /^Trained( \d+ min)?: 1 exercise, 1 set\.$/, "under a minute says no minutes");
  const list = await r.request("/body/training/sessions?to=2026-12-31&limit=3");
  assert.equal(list.data.sessions.length, 3);
  assert.equal((await r.request("/body/training/sessions?from=last-week")).status, 400);
  const settings = await r.request("/body/training/settings", "PUT", { rest_seconds: 150 }, true);
  assert.equal(settings.data.rest_seconds, 150);
  assert.equal((await r.request("/body/training/settings", "POST", { rest_seconds: 150 })).status, 405);
  assert.equal((await r.request(`/body/training/sessions/${sid}`, "DELETE", undefined, false, { origin: "https://elsewhere.invalid" })).status, 403);
  assert.equal((await r.request(`/body/training/sessions/${sid}`, "DELETE", undefined, true)).status, 200);
  assert.equal((await r.request(`/body/training/sessions/${sid}`)).status, 400);
  assert.equal((await r.request("/body/training/sessions/trs_zz")).status, 404, "an id of the wrong shape is no route");
} finally { await r.close(); }
console.log("The gym: one open workout, sets laid out and ticked, bests by Epley, the day's fact on finishing and gone on deleting, a past workout by hand, the bots' log and undo, the routes refuse other sites and Tavi's browser.");

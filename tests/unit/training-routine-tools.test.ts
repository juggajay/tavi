// The routine tools in the Health group: set_active_routine, make_routine, change_routine_slot, skip_today and pick_day
// save only on a turn the owner asked for, never a background one, and nothing on a test turn; make_routine with an
// exercise that is unclear or unknown saves nothing and says which; read_routines and read_today_plan read on any turn
// and change nothing; a workout started from the routine is laid out and finish_workout says what changes next time.
// Answers carry names, figures and the app's words, never ids. Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { createBot } from "../../src/hq/bots.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { trainingTools } from "../../src/hq/toolbox/training.js";
import { db } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";

fakeAccountProtection();
setSetting("time.zone", "Australia/Sydney");
const lead = createBot({ id: "main", name: "Main", servers: ["calc"] });
const other = createBot({ id: "fern", name: "Fern", servers: ["calc"] });
let job = 0;
const turn = (bot: string, o: { asked?: boolean; background?: boolean; test?: boolean } = {}): TurnCtx => {
  const ctx = newTurnCtx(); ctx.bot = bot; ctx.turn.bot = bot; ctx.turn.job_id = `job-${++job}`;
  if (o.asked !== undefined) noteRequester(ctx.turn.job_id, o.asked);
  if (o.background) { ctx.background = true; ctx.turn.background = true; }
  if (o.test) ctx.test = true;
  return ctx;
};
const call = async (ctx: TurnCtx, name: string, args: Record<string, unknown> = {}) => {
  const result = await trainingTools(ctx).find(t => t.name === name)!.handler(args as never, {});
  const text = (result.content[0] as { text: string }).text;
  assert.ok(!/trr_|trd_|trsl_|trs_|tset_|done_at|state_json|"position"|"session"|"slot"/.test(text), `${name} answers without ids or raw rows: ${text}`);
  return { error: result.isError === true, text, value: (() => { try { return JSON.parse(text); } catch { return text; } })() };
};
const asked = () => turn(lead.id, { asked: true });
const count = (table: string) => (db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n;

/* ---------- the turn rules ---------- */
const savers: [string, Record<string, unknown>][] = [["set_active_routine", { routine: "Push pull" }], ["make_routine", { template: "5/3/1" }],
  ["change_routine_slot", { exercise: "bench", kg: 100 }], ["skip_today", {}], ["pick_day", { day: "pull" }]];
for (const [name, args] of savers) {
  assert.match((await call(turn(lead.id), name, args)).value.error, /only when the owner asks/, `${name}: not asked`);
  assert.match((await call(turn(lead.id, { asked: false }), name, args)).value.error, /only when the owner asks/, `${name}: another bot's question is not his`);
  assert.match((await call(turn(lead.id, { asked: true, background: true }), name, args)).value.error, /only when the owner asks/, `${name}: a background turn saves nothing`);
  assert.match((await call(turn(lead.id, { asked: true, test: true }), name, args)).text, /test run: nothing was saved/, `${name}: a test turn saves nothing`);
  assert.match((await call(turn(other.id, { asked: true }), name, args)).value.error, /does not grant/, `${name}: only with the group`);
}
assert.equal(count("training_routines"), 0);

/* ---------- make_routine: unclear and unknown exercises save nothing ---------- */
const unsure = await call(asked(), "make_routine", { name: "Mine", days: [{ name: "Push", exercises: [{ exercise: "bench", sets: 3, reps: 5 }, { exercise: "press", reps: 8 }, { exercise: "zzqx wobble" }] }] });
assert.ok(!unsure.error, unsure.text); assert.equal(unsure.value.saved, false);
assert.match(unsure.value.message, /nothing was saved/);
assert.deepEqual(unsure.value.unknown.map((u: { words: string }) => u.words), ["press", "zzqx wobble"]);
assert.ok(unsure.value.unknown[0].candidates.length >= 2, "the likely ones, to ask him"); assert.deepEqual(unsure.value.unknown[1].candidates, []);
assert.equal(count("training_routines"), 0); assert.equal(count("training_slots"), 0);
assert.match((await call(asked(), "make_routine", { template: "zumba" })).value.message, /No template has that name; nothing was saved/);
assert.equal(count("training_routines"), 0);

/* ---------- making routines ---------- */
const w531 = await call(asked(), "make_routine", { template: "5/3/1" });
assert.equal(w531.value.saved, true); assert.equal(w531.value.message, "5/3/1, 4 days is made and active.");
assert.deepEqual(w531.value.routine.days.map((d: { name: string }) => d.name), ["Press", "Deadlift", "Bench", "Squat"]);
const mine = await call(asked(), "make_routine", { name: "Push pull", days: [
  { name: "Push", exercises: [{ exercise: "bench", sets: 3, reps: 5, rule: "linear", kg: 80, warmups: true }, { exercise: "ohp", reps: 8, reps_max: 12 }] },
  { name: "Pull", exercises: [{ exercise: "deadlift", sets: 1, reps: 5, rule: "linear" }, { exercise: "pull ups", reps: 6, reps_max: 10 }] },
] });
assert.equal(mine.value.saved, true); assert.equal(mine.value.message, "Push pull is made.");
assert.equal(mine.value.routine.schedule, "2 days in turn, the next each time you train");
assert.deepEqual(mine.value.routine.days[0].exercises.map((e: { name: string; what: string; rule: string }) => [e.name, e.what, e.rule]),
  [["Barbell Bench Press - Medium Grip", "3 x 5", "Linear"], ["Standing Military Press", "3 x 8–12", "Double progression"]]);

/* ---------- reading: any turn, changes nothing ---------- */
const before = [count("training_routines"), count("training_slots"), count("training_sessions")];
for (const ctx of [asked(), turn(lead.id, { background: true }), turn(lead.id, { asked: true, test: true }), turn(lead.id)]) {
  const all = await call(ctx, "read_routines");
  assert.deepEqual(all.value.routines.map((r: { name: string; active: boolean }) => [r.name, r.active]), [["5/3/1, 4 days", true], ["Push pull", false]]);
  assert.equal(all.value.templates.length, 6); assert.ok(all.value.rules.some((r: { name: string }) => r.name === "GZCLP"));
  const one = await call(ctx, "read_routines", { routine: "push pull" });
  assert.equal(one.value.routine.name, "Push pull"); assert.equal(one.value.routine.days[0].exercises[0].next[0].kg, 80);
  assert.ok(one.value.routine.sets_a_week.some((m: { muscle: string; sets: number }) => m.muscle === "chest" && m.sets === 3));
  assert.equal((await call(ctx, "read_routines", { routine: "zumba" })).value.found, false);
  assert.equal((await call(ctx, "read_today_plan")).value.routine, "5/3/1, 4 days");
}
assert.deepEqual([count("training_routines"), count("training_slots"), count("training_sessions")], before, "reading changes nothing");

/* ---------- the active routine and today's plan ---------- */
const active = await call(asked(), "set_active_routine", { routine: "push pull" });
assert.deepEqual(active.value, { saved: true, active: "Push pull", today: "Today: Push (day 1 of 2)" });
assert.equal((await call(asked(), "set_active_routine", { routine: "zumba" })).value.saved, false);
let plan = (await call(turn(lead.id, { background: true }), "read_today_plan")).value;
assert.equal(plan.state, "ready"); assert.equal(plan.day, "Push (day 1 of 2)"); assert.deepEqual(plan.days, ["Push", "Pull"]);
const bench = plan.exercises[0];
assert.equal(bench.name, "Barbell Bench Press - Medium Grip"); assert.equal(bench.why, "Start: 80 kg."); assert.equal(bench.rest_seconds, 120);
assert.deepEqual(bench.targets, [{ kg: 80, reps: 5 }, { kg: 80, reps: 5 }, { kg: 80, reps: 5 }]);
assert.deepEqual(bench.warmups, [{ kg: 20, reps: 10 }, { kg: 40, reps: 5 }, { kg: 55, reps: 3 }, { kg: 67.5, reps: 2 }]);
assert.deepEqual(bench.plates, [{ kg: 80, words: "Each side: 25, 5" }]);
assert.equal(plan.exercises[1].targets[0].kg, null, "find it: no weight is made up");

/* ---------- change_routine_slot ---------- */
const heavier = await call(asked(), "change_routine_slot", { exercise: "bench", kg: 86 });
assert.equal(heavier.value.saved, true); assert.deepEqual(heavier.value.next[0], { kg: 85, reps: 5 }, "rounded to what loads"); assert.equal(heavier.value.why, "Set by you: 85 kg.");
const swapped = await call(asked(), "change_routine_slot", { day: "push", exercise: "ohp", to: "dumbbell shoulder press", sets: 4 });
assert.equal(swapped.value.exercise, "Dumbbell Shoulder Press"); assert.equal(swapped.value.what, "4 x 8–12");
assert.equal((await call(asked(), "change_routine_slot", { exercise: "curl", sets: 2 })).value.saved, false, "no such exercise in the routine");
const unclear = await call(asked(), "change_routine_slot", { exercise: "bench", to: "press" });
assert.equal(unclear.value.saved, false); assert.ok(unclear.value.candidates.length >= 2);
assert.match((await call(asked(), "change_routine_slot", { day: "legs", exercise: "bench", sets: 2 })).value.message, /No day/);
assert.match((await call(asked(), "change_routine_slot", { exercise: "bench" })).value.error, /Say what to change/);

/* ---------- pick, skip, and a workout from the routine ---------- */
plan = (await call(asked(), "pick_day", { day: "pull" })).value;
assert.equal(plan.day, "Pull (day 2 of 2)"); assert.equal(plan.exercises[0].name, "Barbell Deadlift");
assert.equal((await call(asked(), "pick_day", { day: "legs" })).value.saved, false);
plan = (await call(asked(), "skip_today")).value;
assert.equal(plan.state, "skipped"); assert.equal(plan.words, "Skipped today. Next: Push.");
const started = await call(asked(), "start_workout", { day: "push" });
assert.equal(started.value.started, true); assert.equal(started.value.workout.name, "Push");
assert.equal(count("training_sets"), 4 + 3 + 4, "bench warm-ups and work sets, and the shoulder press's 4 sets, laid out to tick");
assert.equal((await call(asked(), "start_workout", { day: "legs" })).value.started, false);
await call(asked(), "log_sets", { exercise: "bench", kg: 85, reps: 5, sets: 3 });
const finished = await call(asked(), "finish_workout");
assert.equal(finished.value.kept, true);
assert.deepEqual(finished.value.next_time, ["Barbell Bench Press - Medium Grip: All sets hit 5: up 2.5 kg to 87.5 kg."]);
plan = (await call(asked(), "read_today_plan")).value;
assert.equal(plan.state, "done"); assert.equal(plan.words, "Done today: Push. Next: Pull.");
for (const t of trainingTools(asked()).filter(x => ["read_routines", "read_today_plan", "set_active_routine", "make_routine", "change_routine_slot", "skip_today", "pick_day"].includes(x.name))) {
  assert.match(t.description, /never invent, round or change a weight yourself/, t.name);
  assert.match(t.description, /never give medical or injury advice/i, t.name);
}
console.log("Routine tools: savers only on his asked turns (never background, nothing on a test turn); unclear or unknown exercises save nothing and say which; reads on any turn; today's plan with targets, warm-ups and plates; a routine workout's next-time lines; no ids.");

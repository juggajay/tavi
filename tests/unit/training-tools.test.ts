// The gym's tools in the Health group: log_sets and the other savers only on a turn the owner asked for, never a
// background one, and a test turn saves nothing; an exercise that is not clear saves nothing and comes back with
// choices; find_exercise and read_training read on any turn; and the answers carry the listed fields only, never ids or
// raw rows. Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { createBot } from "../../src/hq/bots.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { trainingTools } from "../../src/hq/toolbox/training.js";
import { listedTools } from "../../src/hq/toolbox/tools.js";
import { db } from "../../src/store/db.js";
import { bus } from "../../src/events.js";
import { setSetting } from "../../src/store/proactive.js";
import { openSession } from "../../src/training/service.js";
import type { Item } from "../../src/shared/protocol.js";

fakeAccountProtection();
setSetting("time.zone", "Australia/Sydney");
assert.deepEqual(listedTools("body").map(t => t.name), ["open_body_check", "read_body_checks", "open_health", "log_body_weight", "read_day",
  "log_sets", "start_workout", "finish_workout", "undo_last_sets", "find_exercise", "read_training", "add_exercise",
  "read_routines", "read_today_plan", "set_active_routine", "make_routine", "change_routine_slot", "skip_today", "pick_day",
  "read_progress", "export_training", "export_health", "read_watch", "watch_setup",
  "log_food", "log_meal_estimate", "save_food_label", "save_meal", "undo_food", "set_food_targets", "find_food", "read_food",
  "log_measurements", "read_measurements", "read_scans"]);
const lead = createBot({ id: "main", name: "Main", servers: ["calc"] });
const other = createBot({ id: "fern", name: "Fern", servers: ["calc"] });
const shown: Item[] = [];
bus.on("item", (e: { item: Item }) => shown.push(e.item));
let job = 0;
const turn = (bot: string, o: { asked?: boolean; background?: boolean; test?: boolean; client?: "phone" | "desktop" } = {}): TurnCtx => {
  const ctx = newTurnCtx(); ctx.bot = bot; ctx.turn.bot = bot; ctx.turn.job_id = `job-${++job}`;
  if (o.asked !== undefined) noteRequester(ctx.turn.job_id, o.asked);
  if (o.background) { ctx.background = true; ctx.turn.background = true; }
  if (o.test) ctx.test = true;
  if (o.client) ctx.turn.origin = { client: o.client, id: `${o.client}-1` };
  return ctx;
};
const call = async (ctx: TurnCtx, name: string, args: Record<string, unknown> = {}) => {
  const result = await trainingTools(ctx).find(t => t.name === name)!.handler(args as never, {});
  const text = (result.content[0] as { text: string }).text;
  // Never an id or a raw row in what a bot reads.
  assert.ok(!/trs_|tset_|done_at|"position"|"session"|edited_json/.test(text), `${name} answers without ids or raw rows: ${text}`);
  return { error: result.isError === true, text, value: (() => { try { return JSON.parse(text); } catch { return text; } })() };
};
const sets = () => (db.prepare("SELECT COUNT(*) n FROM training_sets").get() as { n: number }).n;
const sessions = () => (db.prepare("SELECT COUNT(*) n FROM training_sessions").get() as { n: number }).n;

/* ---------- the turn rules ---------- */
for (const [name, args] of [["log_sets", { exercise: "bench", kg: 80, reps: 5 }], ["start_workout", {}], ["finish_workout", {}], ["undo_last_sets", {}], ["add_exercise", { name: "Tyre flip", muscles: ["glutes"] }]] as const) {
  assert.match((await call(turn(lead.id), name, args)).value.error, /only when the owner asks/, `${name}: not asked`);
  assert.match((await call(turn(lead.id, { asked: false }), name, args)).value.error, /only when the owner asks/, `${name}: another bot's question is not his`);
  assert.match((await call(turn(lead.id, { asked: true, background: true }), name, args)).value.error, /only when the owner asks/, `${name}: a background turn saves nothing`);
  const dry = await call(turn(lead.id, { asked: true, test: true }), name, args);
  assert.match(dry.text, /test run: nothing was saved/, `${name}: a test turn saves nothing`);
  assert.match((await call(turn(other.id, { asked: true }), name, args)).value.error, /does not grant/, `${name}: only with the group`);
}
assert.equal(sets(), 0); assert.equal(sessions(), 0); assert.equal(shown.length, 0);

/* ---------- log_sets ---------- */
const unsure = await call(turn(lead.id, { asked: true, client: "phone" }), "log_sets", { exercise: "press", kg: 60, reps: 8 });
assert.ok(!unsure.error); assert.equal(unsure.value.saved, false);
assert.match(unsure.value.message, /Ask him which one he means; nothing was saved/);
assert.ok(unsure.value.candidates.length >= 2 && unsure.value.candidates.length <= 5 && unsure.value.candidates.every((c: { name: string }) => typeof c.name === "string"));
assert.equal(sets(), 0, "an exercise that is not clear saves nothing"); assert.equal(sessions(), 0); assert.equal(shown.length, 0);
assert.match((await call(turn(lead.id, { asked: true }), "log_sets", { exercise: "zzqx wobble", reps: 8 })).value.message, /No exercise in the library matches/);
const logged = await call(turn(lead.id, { asked: true, client: "phone" }), "log_sets", { exercise: "bench", kg: 80, reps: 5, sets: 3, effort: 8 });
assert.ok(!logged.error, logged.text);
assert.deepEqual(Object.keys(logged.value).sort(), ["each", "exercise", "last_time", "new_bests", "saved", "sets", "shown", "workout"]);
assert.equal(logged.value.exercise, "Barbell Bench Press - Medium Grip"); assert.equal(logged.value.sets, 3);
assert.deepEqual(logged.value.each, { kg: 80, reps: 5, kind: "work" }); assert.equal(logged.value.last_time, null);
assert.equal(logged.value.workout, "Training now: 1 exercise, 3 sets so far."); assert.equal(logged.value.shown, "The workout page is open on his phone.");
assert.equal(sets(), 3); assert.ok(openSession());
const item = shown.at(-1)!;
assert.equal(item.kind, "body");
const payload = item.payload as { view: string; part: string; session: string; added: string[] };
assert.equal(payload.view, "workout"); assert.equal(payload.session, openSession()!.id); assert.equal(payload.added.length, 3, "the phone offers Undo on these");
const best = await call(turn(lead.id, { asked: true, client: "desktop" }), "log_sets", { exercise: "Bench press", kg: 85, reps: 5 });
assert.deepEqual(best.value.new_bests, ["New best: heaviest, 85 kg.", "New best: estimated max 99.2 kg."]);
assert.equal(best.value.shown, "The Training part of the Health space is open on his desktop.");
const pull = await call(turn(lead.id, { asked: true }), "log_sets", { exercise: "pull ups", reps: 10, sets: 2 });
assert.deepEqual(pull.value.each, { kg: null, reps: 10, kind: "work" }, "bodyweight: no kg");

/* ---------- undo, start, finish ---------- */
const undo = await call(turn(lead.id, { asked: true }), "undo_last_sets");
assert.equal(undo.value.message, "Took back 2 sets of Pullups."); assert.equal(sets(), 4);
const again = await call(turn(lead.id, { asked: true }), "start_workout", { name: "Push" });
assert.equal(again.value.started, false); assert.match(again.value.message, /already open/);
assert.equal(again.value.workout.exercises[0].done.length, 4);
const finished = await call(turn(lead.id, { asked: true, client: "phone" }), "finish_workout");
assert.equal(finished.value.kept, true); assert.match(finished.value.message, /^Trained( \d+ min)?: 1 exercise, 4 sets\.$/);
assert.match((await call(turn(lead.id, { asked: true }), "finish_workout")).value.error, /No workout is open/);

/* ---------- reading: any turn, changes nothing ---------- */
const before = [sets(), sessions()];
for (const ctx of [turn(lead.id, { asked: true }), turn(lead.id, { background: true }), turn(lead.id, { asked: true, test: true })]) {
  const found = await call(ctx, "find_exercise", { words: "ohp" });
  assert.equal(found.value.certain, true); assert.equal(found.value.best.name, "Standing Military Press");
  const read = await call(ctx, "read_training", { exercise: "bench", days: 7 });
  assert.ok(!read.error, read.text);
  assert.equal(read.value.workouts.length, 1); assert.equal(read.value.open, null);
  assert.equal(read.value.exercise.name, "Barbell Bench Press - Medium Grip");
  assert.deepEqual([read.value.exercise.best_set.kg, read.value.exercise.best_set.reps, read.value.exercise.best_set.e1rm], [85, 5, 99.2]);
  assert.equal(read.value.exercise.last_time.sets, "80 x 5, 5, 5, 85 x 5");
  assert.match(read.value.note, /never give a number the record does not hold/);
}
assert.deepEqual([sets(), sessions()], before, "reading changes nothing");
const choose = await call(turn(lead.id), "read_training", { exercise: "press" });
assert.equal(choose.value.exercise.not_sure, true);

/* ---------- add_exercise ---------- */
const own = await call(turn(lead.id, { asked: true }), "add_exercise", { name: "Tyre flip", muscles: ["glutes", "quadriceps"], equipment: "other" });
assert.equal(own.value.message, "Tyre flip is in his library now.");
assert.equal((await call(turn(lead.id), "find_exercise", { words: "tyre flip" })).value.best.name, "Tyre flip");
for (const t of trainingTools(turn(lead.id))) {
  assert.match(t.description, /never give medical or injury advice/i, t.name);
  assert.match(t.description, /never invent a figure/i, t.name);
}
console.log("Gym tools: savers only on his asked turns (never background, nothing on a test turn); an unclear exercise saves nothing and offers choices; reads on any turn; no ids or raw rows in the answers.");

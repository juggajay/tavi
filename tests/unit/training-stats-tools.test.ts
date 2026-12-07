// The gym's progress tools in the Health group: read_progress reads on any turn (asked or not, background, a test turn)
// and changes nothing; export_training makes a file only on a turn he asked for (never a background one, nothing on a
// test turn) and hands it over as a card, as a made workbook is; both need the group on the bot's job card; an unclear
// exercise comes back with choices; the answers hold names, figures and the app's sentences, never ids or raw rows.
// Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createBot } from "../../src/hq/bots.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { progressTools } from "../../src/hq/toolbox/progress.js";
import { db } from "../../src/store/db.js";
import { bus } from "../../src/events.js";
import { setSetting } from "../../src/store/proactive.js";
import { addSet, startSession } from "../../src/training/service.js";
import { addWeight } from "../../src/body/weight.js";
import { localDay } from "../../src/time.js";
import { shiftDay } from "../../src/training/stats.js";
import type { Item } from "../../src/shared/protocol.js";

fakeAccountProtection();
setSetting("time.zone", "Australia/Sydney");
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
  const result = await progressTools(ctx).find(t => t.name === name)!.handler(args as never, {});
  const text = (result.content[0] as { text: string }).text;
  assert.ok(!/trs_|tset_|trimp_|fact_|done_at|"position"|"session"|edited_json/.test(text), `${name} answers without ids or raw rows: ${text}`);
  return { error: result.isError === true, text, value: (() => { try { return JSON.parse(text); } catch { return text; } })() };
};
const count = (table: string) => (db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n;

// A made-up record: three bench workouts over ten weeks, squats, pull-ups, and two weighings.
const today = localDay(), day = (n: number) => shiftDay(today, -n);
const BENCH = "barbell-bench-press-medium-grip", SQUAT = "barbell-squat", PULLUPS = "pullups";
for (const [d, rows] of [[70, [[BENCH, 80, 5], [SQUAT, 100, 5]]], [14, [[BENCH, 85, 5], [PULLUPS, null, 8]]], [2, [[BENCH, 90, 3], [SQUAT, 110, 5], [PULLUPS, null, 10]]]] as const) {
  const s = startSession({ day: day(d), time: "06:00", minutes: 50 }).view.session.id;
  addSet(s, { exercise: BENCH, kind: "warmup", kg: 40, reps: 10, done: true });
  for (const [exercise, kg, reps] of rows) addSet(s, { exercise, kg, reps, done: true });
}
addWeight(84, day(30)); addWeight(83, day(2));

/* ---------- read_progress: any turn, changes nothing ---------- */
const before = [count("training_sets"), count("training_sessions"), count("body_facts"), count("training_progress")];
for (const ctx of [turn(lead.id), turn(lead.id, { asked: true }), turn(lead.id, { background: true }), turn(lead.id, { asked: true, test: true }), turn(lead.id, { asked: false })]) {
  const all = await call(ctx, "read_progress");
  assert.ok(!all.error, all.text);
  assert.deepEqual(all.value.lifts.map((l: { name: string }) => l.name), ["Barbell Bench Press - Medium Grip", "Barbell Squat", "Pullups"]);
  assert.match(all.value.lifts[0].words, /^Barbell Bench Press - Medium Grip: estimated max 99.2 kg, up 5.9 kg in 8 weeks\. Best 85 x 5 on \d{1,2} [A-Z][a-z]{2}( \d{4})?\.$/);
  assert.equal(all.value.lifts[0].trend, "up");
  assert.equal(all.value.lifts_are, "the lifts he did most in the last 12 weeks");
  assert.match(all.value.this_week, /^This week: /);
  assert.equal(all.value.sessions_per_week.length, 12);
  assert.ok(all.value.hard_sets_by_muscle_group.every((m: { group: string }) => typeof m.group === "string"));
  assert.match(all.value.body_weight, /^Last weighed 83 kg\. Trend /);
  assert.match(all.value.guideline, /at least 2 days a week/);
  assert.match(all.value.note, /never invent, round or estimate a figure yourself/);
  const one = await call(ctx, "read_progress", { exercise: "bench", weeks: 4 });
  assert.equal(one.value.name, "Barbell Bench Press - Medium Grip");
  assert.equal(one.value.followed_by, "estimated one-rep max");
  assert.deepEqual(one.value.by_session.map((p: { estimated_max_kg: number }) => p.estimated_max_kg), [99.2, 99], "the last 4 weeks only");
  assert.deepEqual(one.value.bests.heaviest, { kg: 90, reps: 3, day: day(2) }, "the 40 kg warm-ups are never counted");
  assert.deepEqual(one.value.bests.best_estimated_max, { kg: 99.2, from_set: "85 x 5", day: day(14) });
  assert.equal(one.value.last_sessions.length, 3);
  assert.equal(one.value.last_sessions[0].sets, "90 x 3");
  const pulls = await call(ctx, "read_progress", { exercise: "pull ups" });
  assert.equal(pulls.value.followed_by, "most reps in a set");
  assert.deepEqual(pulls.value.bests.most_reps, { reps: 10, day: day(2) });
}
assert.deepEqual([count("training_sets"), count("training_sessions"), count("body_facts"), count("training_progress")], before, "reading changes nothing");
assert.equal(shown.length, 0, "reading opens nothing");
const unsure = await call(turn(lead.id), "read_progress", { exercise: "press" });
assert.equal(unsure.value.not_sure, true); assert.ok(unsure.value.candidates.length >= 2);
assert.match((await call(turn(other.id, { asked: true }), "read_progress")).value.error, /does not grant/, "only with the group");
/* ---------- export_training: only on his asked turn; a file handed over as a card ---------- */
const docs = () => count("docs");
const docsBefore = docs();
for (const args of [{ format: "openweight" }, { format: "weight_csv", from: day(40) }]) {
  assert.match((await call(turn(lead.id), "export_training", args)).value.error, /only when the owner asks/, "not asked");
  assert.match((await call(turn(lead.id, { asked: false }), "export_training", args)).value.error, /only when the owner asks/, "another bot's question is not his");
  assert.match((await call(turn(lead.id, { asked: true, background: true }), "export_training", args)).value.error, /only when the owner asks/, "never on a background turn");
  assert.match((await call(turn(lead.id, { asked: true, test: true }), "export_training", args)).text, /test run: nothing was saved/, "a test turn makes nothing");
  assert.match((await call(turn(other.id, { asked: true }), "export_training", args)).value.error, /does not grant/);
}
assert.equal(docs(), docsBefore); assert.equal(shown.length, 0, "nothing made or shown so far");
const made = await call(turn(lead.id, { asked: true, client: "desktop" }), "export_training", { format: "openweight" });
assert.ok(!made.error, made.text);
assert.deepEqual([made.value.saved, made.value.holds], [true, "3 workouts"]);
assert.match(made.value.file, /^tavi-workouts-\d{4}-\d{2}-\d{2}\.json$/);
assert.match(made.value.message, /is on a card in the conversation to open or save a copy/);
const card = shown.at(-1)!;
assert.equal(card.kind, "doc"); assert.equal(card.title, made.value.file);
const doc = db.prepare("SELECT path FROM docs WHERE id = ?").get((card.payload as { file_id: string }).file_id) as { path: string };
const written = JSON.parse(readFileSync(doc.path, "utf8"));
assert.equal(written.length, 3); assert.equal(written[0].exercises[0].exercise.name, "Barbell Bench Press - Medium Grip");
const ranged = await call(turn(lead.id, { asked: true }), "export_training", { format: "sets_csv", from: day(20) });
assert.equal(ranged.value.holds, "7 sets", "the last two workouts' sets, warm-ups too: every ticked set");
const none = await call(turn(lead.id, { asked: true }), "export_training", { format: "routines" });
assert.deepEqual([none.value.saved, none.value.message], [false, "There is nothing to export: he has no routines with exercises yet. No file was made."]);
assert.match((await call(turn(lead.id, { asked: true }), "export_training", { format: "pdf" })).value.error, /Check the fields/);
for (const t of progressTools(turn(lead.id))) {
  assert.match(t.description, /never give medical or injury advice/i, t.name);
  assert.match(t.description, /never invent a figure/i, t.name);
}
console.log("Gym progress tools: read_progress on any turn, changing nothing; export_training only on his asked turn, never background, nothing on a test turn, a file handed over as a card; only with the Health group; an unclear exercise offers choices; no ids or raw rows.");

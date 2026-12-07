// The daily record: facts against his local day, replaced and removed by what they came from, the registry of day parts,
// body weight and its smoothed trend, the three Health tools of the body group (open_health, log_body_weight, read_day)
// on asked, background and test turns, and the owner's routes with the same sign-in checks as the other team routes.
// Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { db, MIGRATIONS } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";
import { addFact, factsBetween, factsFor, getFact, registerDayPart, removeFactsFor, daySummary, dayLine, isDay } from "../../src/body/day.js";
import { daySummaries, today } from "../../src/body/day-parts.js";
import { addWeight, removeWeight, weightScreen, weightTrend, weightWords } from "../../src/body/weight.js";
import { takeCheck } from "../../src/body/service.js";
import { createBot } from "../../src/hq/bots.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { bodyTools } from "../../src/hq/toolbox/body.js";
import { bus } from "../../src/events.js";
import { earlier } from "../../src/shared/earlier.js";
import { rig } from "./hq-api-fixture.test.js";
import { synth } from "./body-synth.js";
import type { Item } from "../../src/shared/protocol.js";

fakeAccountProtection();
setSetting("time.zone", "Australia/Sydney");
const changes: string[] = [];
bus.on("body", e => changes.push(e.part));

/* ---------- the upgrade step and the table ---------- */
assert.ok(MIGRATIONS.some(m => /CREATE TABLE body_facts/.test(m)));
assert.deepEqual((db.prepare("PRAGMA table_info(body_facts)").all() as { name: string }[]).map(c => c.name), ["id", "local_day", "at", "source", "kind", "value", "unit", "detail_json", "ref"]);
assert.ok(isDay("2026-12-07") && !isDay("2026-02-30") && !isDay("7/12/2026"));

/* ---------- facts: the local day, replace by ref, remove with their source ---------- */
const evening = new Date("2026-12-06T20:30:00Z"); // 7:30 am on the 7th in Sydney
const a = addFact({ source: "manual", kind: "sleep_minutes", value: 410, unit: "min", at: evening });
assert.equal(a.local_day, "2026-12-07", "the day in his time zone, not the PC's");
const s1 = addFact({ source: "training", kind: "training_session", value: 52, unit: "min", ref: "trs_0000000000000001", detail: { sets: 18 }, at: evening });
const s2 = addFact({ source: "training", kind: "training_session", value: 55, unit: "min", ref: "trs_0000000000000001", detail: { sets: 20 }, at: evening });
assert.equal(s2.id, s1.id, "saving the same thing again replaces its fact and keeps its id");
assert.equal(s2.value, 55); assert.deepEqual(s2.detail, { sets: 20 });
assert.equal(factsFor("2026-12-07").filter(f => f.kind === "training_session").length, 1);
addFact({ source: "watch", kind: "training_session", value: 50, unit: "min", ref: "trs_0000000000000001", at: evening });
assert.equal(factsFor("2026-12-07").filter(f => f.kind === "training_session").length, 2, "another source's fact with the same ref is its own");
addFact({ source: "manual", kind: "steps", value: 9000, day: "2026-12-05", at: evening });
assert.deepEqual(factsBetween("2026-12-05", "2026-12-07", ["steps"]).map(f => f.value), [9000]);
assert.deepEqual(factsBetween("2026-12-05", "2026-12-07").map(f => f.kind), ["steps", "sleep_minutes", "training_session", "training_session"]);
assert.equal(removeFactsFor("training", "trs_0000000000000001"), 1);
assert.equal(getFact(s1.id), null);
assert.equal(factsFor("2026-12-07").filter(f => f.source === "watch").length, 1, "only that source's facts go");
assert.throws(() => addFact({ source: "magic" as "manual", kind: "x" }), /known source/);
assert.throws(() => addFact({ source: "manual", kind: "Weight KG" }), /short kind/);
assert.throws(() => addFact({ source: "manual", kind: "x", value: Number.NaN }), /must be a number/);
assert.throws(() => addFact({ source: "manual", kind: "x", day: "2026-13-01" }), /2026-12-07/);

/* ---------- the registry of day parts ---------- */
registerDayPart("zz_test", day => day === "2026-12-07" ? { title: "Test", figures: [{ label: "Things", value: 2, unit: "" }], words: "Two things." } : null);
let breaking = true;
registerDayPart("zz_broken", () => { if (breaking) throw new Error("broken part"); return null; });
const quiet = console.error; console.error = () => {};
const summary = daySummary("2026-12-07");
console.error = quiet; breaking = false;
assert.deepEqual(summary.parts.zz_test, { title: "Test", figures: [{ label: "Things", value: 2, unit: "" }], words: "Two things." });
assert.ok(!("zz_broken" in summary.parts), "a part that fails is left out, never the whole day");
assert.ok(!("zz_test" in daySummary("2026-12-06").parts), "a part with nothing for a day is left out");
assert.equal(dayLine({ day: "2026-12-01", parts: {} }), "Nothing logged yet today.");
assert.throws(() => daySummary("yesterday"), /2026-12-07/);

/* ---------- body weight and its trend ---------- */
const line = weightTrend([{ day: "2026-12-01", kg: 80 }, { day: "2026-12-03", kg: 81 }, { day: "2026-12-04", kg: 82 }, { day: "2026-12-04", kg: 80 }]);
assert.deepEqual(line.map(p => p.day), ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
assert.deepEqual(line.map(p => p.kg), [80, null, 81, 81], "two weighings in a day: their average");
assert.deepEqual(line.map(p => p.trend), [80, 80, 80.1, 80.19], "trend += 0.1 x (weight - trend), carried over a gap");
assert.equal(weightTrend([]).length, 0);
assert.equal(weightTrend([{ day: "2026-12-01", kg: 80 }], "2026-12-03").at(-1)?.trend, 80, "carried to the day asked for");
const now = new Date("2026-12-07T01:00:00Z");
const w1 = addWeight(82.44, "2026-12-01", now), w2 = addWeight(81.9, undefined, now);
assert.equal(w1.kg, 82.4); assert.equal(w1.day, "2026-12-01"); assert.equal(w2.day, "2026-12-07");
assert.throws(() => addWeight(12, undefined, now), /between 20 and 400/);
assert.throws(() => addWeight(80, "2026-12-09", now), /hasn't come yet/);
const screen = weightScreen(84, now);
assert.deepEqual(screen.entries.map(e => e.kg), [81.9, 82.4], "newest first");
assert.equal(screen.series.at(-1)?.day, "2026-12-07"); assert.equal(screen.trend, 82.35);
assert.equal(screen.words, "Last weighed 81.9 kg. Trend 82.4 kg.");
assert.equal(weightWords({ id: "x", day: "d", at: "t", kg: 80 }, 80.04, -0.6), "Last weighed 80 kg. Trend 80 kg. 0.6 kg below four weeks ago.");
assert.equal(weightWords(null, null, null), "No weight logged yet.");
assert.ok(changes.includes("weight"), "a weighing tells the open apps");
assert.deepEqual(daySummary("2026-12-07").parts.weight, { title: "Weight", figures: [{ label: "Weight", value: 81.9, unit: "kg" }, { label: "Trend", value: 82.4, unit: "kg" }], words: "Weight 81.9 kg, trend 82.4 kg." });
removeWeight(w2.id);
assert.throws(() => removeWeight(w2.id), /no longer here/);
assert.throws(() => removeWeight(a.id), /no longer here/, "only a weighing is removed as a weight");

/* ---------- the checks' part ---------- */
takeCheck(synth({ bpm: 62, jitter: 3, noise: 0.1 }).input, new Date("2026-12-06T21:00:00Z"));
const checks = daySummary("2026-12-07").parts.checks;
assert.equal(checks.title, "Checks"); assert.match(checks.words, /^Morning check: pulse 62, recovery measure \d+\.$/);
assert.equal(checks.figures[0].value, 62);
takeCheck({ kind: "alert", length_ms: 180000, trials: [{ outcome: "tap", wait: 3000, rt: 300 }] }, new Date("2026-12-06T22:00:00Z"));
assert.match(daySummary("2026-12-07").parts.checks.words, /Alertness test: didn't count\.$/, "a test that did not count shows no number");
assert.equal(daySummaries(3, "2026-12-07").map(d => d.day).join(), "2026-12-07,2026-12-06,2026-12-05");
assert.equal(daySummaries(500, "2026-12-07").length, 62);
assert.equal(typeof today().line, "string");

/* ---------- the tools: open_health, log_body_weight, read_day ---------- */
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
  const result = await bodyTools(ctx).find(t => t.name === name)!.handler(args as never, {});
  const text = (result.content[0] as { text: string }).text;
  return { error: result.isError === true, text, value: (() => { try { return JSON.parse(text); } catch { return text; } })() };
};
const weights = () => (db.prepare("SELECT COUNT(*) n FROM body_facts WHERE kind='weight_kg'").get() as { n: number }).n;
// open_health: only when he asks; truthful about where.
assert.match((await call(turn(lead.id), "open_health", {})).value.error, /only when the owner asks/);
assert.match((await call(turn(lead.id, { asked: true, background: true }), "open_health", {})).value.error, /only when the owner asks/);
assert.match((await call(turn(other.id, { asked: true }), "open_health", {})).value.error, /does not grant/);
const desk = await call(turn(lead.id, { asked: true, client: "desktop" }), "open_health", { part: "training" });
assert.equal(desk.value.where, "his desktop"); assert.equal(desk.value.message, "The Health space is open on his desktop at Training.");
assert.deepEqual(shown.at(-1)!.payload, { view: "workout", part: "training" }); assert.equal(shown.at(-1)!.kind, "body");
const phone = await call(turn(lead.id, { asked: true, client: "phone" }), "open_health", {});
assert.equal(phone.value.message, "The Health home is open on his phone."); assert.deepEqual(shown.at(-1)!.payload, { view: "home", part: "today" });
const practice = await call(turn(lead.id, { asked: true, test: true, client: "phone" }), "open_health", { part: "body" });
assert.match(practice.value.message, /test turn/); assert.equal((shown.at(-1)!.payload as { practice?: boolean }).practice, true);
assert.ok((await call(turn(lead.id, { asked: true }), "open_health", { part: "sleep" })).error);
// Every part opens: on the phone, training is the workout page, food the Add food page, the rest the Health home; on
// the desktop, the space at that part.
const PHONE = { today: ["home", "The Health home is open on his phone."], training: ["workout", "The workout page is open on his phone."], food: ["food", "The Add food page is open on his phone."], body: ["home", "The Health home is open on his phone."], progress: ["home", "The Health home is open on his phone."] } as const;
for (const [part, [view, message]] of Object.entries(PHONE)) {
  const onPhone = await call(turn(lead.id, { asked: true, client: "phone" }), "open_health", { part });
  assert.equal(onPhone.value.message, message, part); assert.deepEqual(shown.at(-1)!.payload, { view, part });
  const onDesk = await call(turn(lead.id, { asked: true, client: "desktop" }), "open_health", { part });
  assert.match(onDesk.value.message, /^The Health space is open on his desktop at (Today|Training|Food|Body|Progress)\.$/, part);
}
// log_body_weight: asked turns only; a test turn saves nothing.
const before = weights();
assert.match((await call(turn(lead.id, { background: true, asked: true }), "log_body_weight", { kg: 81 })).value.error, /only when the owner asks/);
assert.match((await call(turn(lead.id, { asked: false }), "log_body_weight", { kg: 81 })).value.error, /only when the owner asks/, "another bot's question is not his");
const dry = await call(turn(lead.id, { asked: true, test: true }), "log_body_weight", { kg: 81 });
assert.match(dry.text, /test run: nothing was saved/); assert.equal(weights(), before, "a test turn saves nothing");
// The day is given, so the test reads the same on any date (it was first written to pass only on the day it was made).
const saved = await call(turn(lead.id, { asked: true }), "log_body_weight", { kg: 81.25, day: "2026-12-07" });
assert.ok(!saved.error, saved.text); assert.equal(saved.value.saved.kg, 81.3); assert.match(saved.value.message, /^Saved 81\.3 kg for \d{4}-\d{2}-\d{2}\.$/);
assert.equal(weights(), before + 1);
assert.ok((await call(turn(lead.id, { asked: true }), "log_body_weight", { kg: 900 })).error);
// read_day: read-only on any turn, figures and fixed words only.
for (const ctx of [turn(lead.id, { asked: true }), turn(lead.id, { background: true }), turn(lead.id, { asked: true, test: true })]) {
  const read = await call(ctx, "read_day", { day: "2026-12-07", days: 2 });
  assert.ok(!read.error, read.text);
  assert.deepEqual(read.value.days.map((d: { day: string }) => d.day), ["2026-12-07", "2026-12-06"]);
  assert.match(read.value.days[0].parts.weight.words, /^Weight [\d.]+ kg, trend [\d.]+ kg\.$/); assert.ok(Array.isArray(read.value.days[0].joined));
  assert.match(read.value.note, /never give a number the record does not hold/);
}
assert.equal((await call(turn(lead.id), "read_day", { days: 30 })).value.days.length, 14, "up to 14 days");
for (const t of bodyTools(turn(lead.id))) assert.match(t.description, /never diagnose, never say he is fine, well, healthy, safe or fit to drive, and never give a number the record does not hold/i);

/* ---------- the owner's routes ---------- */
const r = await rig();
try {
  const day = await r.request("/body/day?day=2026-12-07", "GET", undefined, true);
  assert.equal(day.status, 200, day.text); assert.equal(day.data.day, "2026-12-07"); assert.ok(day.data.parts.checks);
  const todayNow = await r.request("/body/today");
  assert.equal(todayNow.status, 200); assert.equal(typeof todayNow.data.line, "string");
  const days = await r.request("/body/days?days=3&to=2026-12-07");
  assert.deepEqual(days.data.days.map((d: { day: string }) => d.day), ["2026-12-07", "2026-12-06", "2026-12-05"]);
  assert.equal((await r.request("/body/day?day=2026-02-30")).status, 400);
  assert.equal((await r.request("/body/days?days=lots")).status, 400);
  const add = await r.request("/body/weight", "POST", { kg: 83.2 }, true);
  assert.equal(add.status, 200, add.text); assert.equal(add.data.saved.kg, 83.2); assert.equal(add.data.screen.last.kg, 83.2);
  assert.equal((await r.request("/body/weight", "POST", { kg: 83.2, note: "x" })).status, 400, "only kg and day");
  assert.equal((await r.request("/body/weight", "POST", { kg: "heavy" })).status, 400);
  assert.equal((await r.request("/body/weight", "POST", { kg: 80 }, false, { origin: "https://elsewhere.invalid" })).status, 403);
  assert.equal((await r.request("/body/weight", "GET", undefined, false, { [earlier.agentHeader]: "1" })).status, 403, "never from Tavi's own browser");
  const list = await r.request("/body/weight?days=30");
  assert.equal(list.data.entries[0].kg, 83.2);
  assert.equal((await r.request(`/body/weight/${add.data.saved.id}`, "DELETE", undefined, false, { origin: "https://elsewhere.invalid" })).status, 403);
  const gone = await r.request(`/body/weight/${add.data.saved.id}`, "DELETE", undefined, true);
  assert.equal(gone.status, 200); assert.equal(gone.data.deleted, add.data.saved.id);
  assert.equal((await r.request(`/body/weight/${add.data.saved.id}`, "DELETE")).status, 400);
  assert.equal((await r.request("/body/weight", "PUT", { kg: 80 })).status, 405);
} finally { await r.close(); }
console.log("The daily record: facts by his day, replaced and removed by their source; day parts from a registry; weight and its trend; open_health, log_body_weight and read_day by the turn rules; the routes refuse other sites and Tavi's browser.");

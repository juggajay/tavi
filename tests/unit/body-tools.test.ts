// The body tool group: who has it (the lead always; another bot only when its card lists it), open_body_check only on
// a turn the owner asked for, what each tool says on an asked, a background and a test turn, and that read_body_checks
// gives figures and words but never a recording. Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { createBot, botGroups, getBot } from "../../src/hq/bots.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { bodyTools } from "../../src/hq/toolbox/body.js";
import { ALL_SERVERS, listedTools } from "../../src/hq/toolbox/tools.js";
import { CARD_SERVERS } from "../../src/hq/cards/index.js";
import { toolGroups } from "../../src/hq/team/groups.js";
import { takeCheck } from "../../src/body/service.js";
import { db } from "../../src/store/db.js";
import { bus } from "../../src/events.js";
import { setSetting } from "../../src/store/proactive.js";
import { synth } from "./body-synth.js";
import type { Item } from "../../src/shared/protocol.js";

fakeAccountProtection();
setSetting("time.zone", "Australia/Sydney");
assert.ok(ALL_SERVERS.includes("body") && CARD_SERVERS.includes("body") && toolGroups.some(g => g.id === "body"));
assert.deepEqual(listedTools("body").map(t => t.name).slice(0, 2), ["open_body_check", "read_body_checks"]); // the rest of Health: body-day, training-tools
const lead = createBot({ id: "main", name: "Main", servers: ["calc", "show"] });
const other = createBot({ id: "fern", name: "Fern", servers: ["calc"] });
const keeper = createBot({ id: "moss", name: "Moss", servers: ["calc", "body"] });
assert.deepEqual(botGroups(getBot(lead.id)!), ["calc", "show", "body"], "the lead always has the body checks");
assert.deepEqual(botGroups(getBot(other.id)!), ["calc"]);

const shown: { item: Item; open: boolean }[] = [];
bus.on("item", (e: { item: Item; open: boolean }) => shown.push(e));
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
  return { error: result.isError === true, value: JSON.parse((result.content[0] as { text: string }).text) };
};
const items = () => (db.prepare("SELECT COUNT(*) n FROM items").get() as { n: number }).n;

/* ---------- open_body_check ---------- */
assert.match((await call(turn(lead.id), "open_body_check", { kind: "pulse" })).value.error, /only when the owner asks/);
assert.ok((await call(turn(lead.id, { asked: false }), "open_body_check", { kind: "pulse" })).error, "another bot's question is not his");
const background = await call(turn(lead.id, { asked: true, background: true }), "open_body_check", { kind: "pulse" });
assert.ok(background.error && /only when the owner asks/.test(background.value.error), "a background turn opens nothing");
assert.equal(shown.length, 0);
assert.match((await call(turn(other.id, { asked: true, client: "phone" }), "open_body_check", { kind: "pulse" })).value.error, /does not grant the body checks/);
assert.ok((await call(turn(lead.id, { asked: true, client: "phone" }), "open_body_check", { kind: "height" })).error);
const phone = await call(turn(lead.id, { asked: true, client: "phone" }), "open_body_check", { kind: "pulse" });
assert.ok(!phone.error); assert.equal(phone.value.where, "his phone"); assert.match(phone.value.message, /open on his phone, waiting for him to press Start/);
assert.equal(shown.length, 1); assert.equal(shown[0].item.kind, "body"); assert.deepEqual(shown[0].item.payload, { open: "pulse" }); assert.equal(shown[0].item.title, "Morning check");
const desk = await call(turn(keeper.id, { asked: true, client: "desktop" }), "open_body_check", { kind: "alert" });
assert.equal(desk.value.where, "his desktop"); assert.match(desk.value.message, /taken on the phone/);
assert.equal(shown.at(-1)!.item.title, "Alertness test");
const before = items();
const practice = await call(turn(lead.id, { asked: true, test: true, client: "phone" }), "open_body_check", { kind: "alert" });
assert.match(practice.value.message, /test turn: a practice card was shown and nothing is saved/);
assert.deepEqual(shown.at(-1)!.item.payload, { open: "alert", practice: true });
assert.equal(items(), before, "a test turn saves nothing");
// Every other kind opens too, each by its own name: the eye check, the vision test and the skin spot photos.
for (const [kind, title] of [["eyes", "Eye check"], ["sight", "Vision test"], ["skin", "Skin spot photos"]] as const) {
  const opened = await call(turn(lead.id, { asked: true, client: "phone" }), "open_body_check", { kind });
  assert.ok(!opened.error, JSON.stringify(opened.value)); assert.equal(opened.value.shown, title);
  assert.deepEqual(shown.at(-1)!.item.payload, { open: kind });
}

/* ---------- read_body_checks ---------- */
const recording = synth({ bpm: 62, jitter: 3, noise: 0.1 }).input;
takeCheck(recording, new Date(Date.now() - 3 * 3600_000));
takeCheck({ kind: "alert", length_ms: 180000, trials: Array.from({ length: 10 }, () => ({ outcome: "tap", wait: 3000, rt: 300 })) }, new Date(Date.now() - 3600_000));
const checksBefore = (db.prepare("SELECT COUNT(*) n FROM body_checks").get() as { n: number }).n;
for (const [name, ctx] of [["asked", turn(lead.id, { asked: true })], ["background", turn(lead.id, { background: true })], ["test", turn(lead.id, { asked: true, test: true })]] as const) {
  const read = await call(ctx, "read_body_checks", {});
  assert.ok(!read.error, `${name}: ${JSON.stringify(read.value)}`);
  const v = read.value;
  assert.equal(v.checks.length, 2, name);
  const pulse = v.checks.find((c: { kind: string }) => c.kind === "pulse"), alert = v.checks.find((c: { kind: string }) => c.kind === "alert");
  assert.equal(pulse.reading, "good"); assert.equal(pulse.figures.pulse, 62); assert.equal(typeof pulse.figures.recovery_measure_ms, "number");
  assert.equal(alert.reading, "could not be read"); assert.deepEqual(alert.figures, {}, "no figures from a test that did not count");
  assert.match(alert.words, /didn't count/);
  assert.equal(v.normal.morning_check.words, "Building your normal: 1 of 7 days."); assert.equal(v.normal.alertness_test.ready, false);
  assert.match(v.note, /never say he is fine, well, healthy, safe or fit to drive/);
  // Numbers only: no recording, no frame series, no file names.
  const text = JSON.stringify(v);
  assert.ok(!/segments|"t"|"r"|"g"|"b"|\.gz|body\//.test(text), name);
  const arrays: unknown[][] = []; JSON.parse(text, (_k, value) => (Array.isArray(value) && arrays.push(value), value));
  assert.ok(arrays.every(a => a.length <= 200 && a.every(x => typeof x !== "number")), "no series of numbers");
}
assert.equal((db.prepare("SELECT COUNT(*) n FROM body_checks").get() as { n: number }).n, checksBefore, "reading changes nothing");
const onlyAlert = await call(turn(keeper.id, { asked: true }), "read_body_checks", { kind: "alert", days: 1 });
assert.ok(onlyAlert.value.checks.every((c: { kind: string }) => c.kind === "alert") && !("morning_check" in onlyAlert.value.normal));
assert.match((await call(turn(other.id, { asked: true }), "read_body_checks", {})).value.error, /does not grant/);
for (const t of bodyTools(turn(lead.id))) assert.match(t.description, /never diagnose, never say he is fine, well, healthy, safe or fit to drive, and never give a number the record does not hold/i);
// The tools that open or read an eye check or a vision test carry their limits and when to see someone.
for (const t of bodyTools(turn(lead.id)).filter(t => ["open_body_check", "read_body_checks", "read_day"].includes(t.name))) {
  assert.match(t.description, /never name a condition and never say his eyes or sight are fine or healthy/);
  assert.match(t.description, /an optometrist or GP the same day, or emergency/);
}
const kinds = await call(turn(lead.id, { asked: true }), "read_body_checks", { kind: "sight" });
assert.ok(!kinds.error && "vision_test" in kinds.value.normal && !("skin_spots" in kinds.value));
console.log("Body tools: the lead has them, other bots by their card; opening only when asked, truthful about where; test turns save nothing; reads give numbers and words, never recordings.");

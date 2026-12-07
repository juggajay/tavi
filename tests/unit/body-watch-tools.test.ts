// The Watch's tools in the Health group (src/hq/toolbox/body-watch.ts): read_watch is read-only on any turn (asked,
// background, test) and changes nothing; only a bot with the group has it; with no packet, or none for two days, it
// says so and points to the set-up rather than giving figures it doesn't have; its answers hold no ids or raw rows.
// watch_setup gives the steps (never a key); putting them on screen only on a turn he asked for, never on a test turn.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { createBot } from "../../src/hq/bots.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { bodyWatchTools } from "../../src/hq/toolbox/body-watch.js";
import { listedTools } from "../../src/hq/toolbox/tools.js";
import { db } from "../../src/store/db.js";
import { bus } from "../../src/events.js";
import { setSetting } from "../../src/store/proactive.js";
import { addDays, localDay } from "../../src/time.js";
import { pairShortcut } from "../../src/gateway/shortcut.js";
import { LAST_PACKET, takeDays } from "../../src/body/packet.js";
import type { Item } from "../../src/shared/protocol.js";

fakeAccountProtection();
setSetting("time.zone", "Australia/Sydney");
const listed = listedTools("body").map(t => t.name);
assert.deepEqual(listed.slice(listed.indexOf("read_watch"), listed.indexOf("read_watch") + 2), ["read_watch", "watch_setup"]); // after the gym's, before food's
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
  const result = await bodyWatchTools(ctx).find(t => t.name === name)!.handler(args as never, {});
  const text = (result.content[0] as { text: string }).text;
  assert.ok(!/fact_|trs_|detail_json|local_day/.test(text), `${name} answers without ids or raw rows: ${text.slice(0, 300)}`);
  return { error: result.isError === true, text, value: JSON.parse(text) };
};
const facts = () => (db.prepare("SELECT COUNT(*) n FROM body_facts").get() as { n: number }).n;
const items = () => (db.prepare("SELECT COUNT(*) n FROM items").get() as { n: number }).n;
const kinds = [["asked", { asked: true }], ["background", { background: true }], ["test", { asked: true, test: true }], ["not asked", {}]] as const;

/* ---------- read_watch: nothing yet ---------- */
for (const [name, o] of kinds) {
  const r = await call(turn(lead.id, o), "read_watch");
  assert.ok(!r.error, `${name}: ${r.text}`);
  assert.deepEqual(r.value.days, [], name);
  assert.equal(r.value.no_packet, "No packet from the phone has arrived yet. The set-up steps are in Health, Body, Set up the daily packet.", name);
  assert.match(r.value.note, /point him to the set-up steps \(watch_setup\) rather than guessing/);
}
assert.match((await call(turn(other.id, { asked: true }), "read_watch")).value.error, /does not grant/);

/* ---------- read_watch: a week of figures, read on every kind of turn and changing nothing ---------- */
const today = localDay();
for (let i = 9; i >= 0; i--) takeDays([{ day: addDays(today, -i), values: { resting_pulse: 54 + (i % 2), hrv_ms: 46 + (i % 3), steps: 8000 + i }, sleep: { asleep_min: 420 - i } }], { via: "lines" });
const before = [facts(), items()];
for (const [name, o] of kinds) {
  const r = await call(turn(lead.id, o), "read_watch", { days: 3 });
  assert.ok(!r.error, name);
  assert.deepEqual(r.value.days.map((d: { day: string }) => d.day), [today, addDays(today, -1), addDays(today, -2)], name);
  assert.equal(r.value.days[0].figures.recovery_measure_ms, 46);
  assert.equal(r.value.days[0].figures.sleep.asleep_min, 420);
  assert.match(r.value.days[0].words, /^Slept 7 h 00 \(usual 6 h 55\)\. Resting pulse 54, about your normal\. Recovery measure about your normal\.$/);
  assert.equal(r.value.usual.recovery_measure_ms, 47);
  assert.equal(r.value.flags.run_down, null); assert.equal(r.value.flags.short_night, false);
  assert.equal(r.value.no_packet, undefined, "a packet came today");
  assert.equal(r.value.last_packet.days_ago, 0);
  assert.equal(r.value.workouts_note, "Watch workouts arrive only through the Health Auto Export app or the history import, never through the Apple Shortcut.");
  assert.match(r.value.resting_pulse_note, /resting pulse comes a day late/);
}
const description = bodyWatchTools(turn(lead.id)).find(t => t.name === "read_watch")!.description;
assert.match(description, /Watch workouts arrive only through the Health Auto Export app or the history import, never through the Apple Shortcut\. With the Shortcut alone no workouts are listed and none is called unlogged\./);
assert.deepEqual([facts(), items()], before, "reading changes nothing");
// no packet for three days: said, with the way to the set-up, and nothing guessed
db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(JSON.stringify({ at: new Date(Date.now() - 3 * 86_400_000 - 60_000).toISOString(), via: "lines", days: [today], figures: 4 }), LAST_PACKET);
const stale = await call(turn(lead.id, { background: true }), "read_watch");
assert.equal(stale.value.no_packet, "No packet from the phone for 3 days. Open the phone once to send it, or check the set-up steps in Health, Body, Set up the daily packet.");

/* ---------- watch_setup ---------- */
const { key } = pairShortcut("iPhone");
for (const [name, o] of kinds) {
  const r = await call(turn(lead.id, o), "watch_setup");
  assert.ok(!r.error, name);
  assert.match(r.value.steps, /Build the shortcut, Health to Tavi/);
  assert.match(r.value.steps, /\(to confirm on the phone\)/);
  assert.match(r.value.steps, /day=\[Yesterday\]\n {3}steps=\[Steps\]\n {3}resting_pulse=\[Resting\]\n {3}weight_kg=\[Weight\]\n {3}day=\[Today\]\n {3}hrv_ms=\[Recovery\]\n {3}\[Repeat Results\]/);
  assert.match(r.value.steps, /sleep_piece=\[Repeat Item: Value\] \| \[Repeat Item: Start Date\] \| \[Repeat Item: End Date\]/);
  assert.match(r.value.steps, /Headers: X-Tavi-Key, with your key as its value\. Request Body: Form, with one Text field named packet/);
  assert.match(r.value.steps, /The Apple Shortcut \(free\): About 30 minutes to build by hand, once\..*No workouts/);
  assert.match(r.value.steps, /Data Type Workouts: each automation sends one kind/);
  assert.equal(r.value.workouts, "Watch workouts arrive only through the Health Auto Export app or the history import, never through the Apple Shortcut.");
  assert.ok(!r.text.includes(key) && !r.text.includes(key.replace(/-/g, "")), "never the key");
  assert.equal(r.value.on_screen, "nothing");
}
assert.equal(shown.length, 0);
assert.match((await call(turn(lead.id), "watch_setup", { show: true })).value.error, /only when the owner asks/);
assert.match((await call(turn(lead.id, { asked: true, background: true }), "watch_setup", { show: true })).value.error, /only when the owner asks/);
const practice = await call(turn(lead.id, { asked: true, test: true }), "watch_setup", { show: true });
assert.equal(practice.value.on_screen, "nothing"); assert.match(practice.value.message, /test turn/);
assert.equal(shown.length, 0, "a test turn shows nothing");
const onPhone = await call(turn(lead.id, { asked: true, client: "phone" }), "watch_setup", { show: true });
assert.equal(onPhone.value.on_screen, "the set-up steps"); assert.equal(onPhone.value.where, "his phone");
assert.equal(shown.length, 1);
assert.equal(shown[0].kind, "note"); assert.equal(shown[0].title, "Send your Watch's figures to Tavi");
const rows = (shown[0].payload as { rows: { label: string; value: string }[] }).rows;
assert.ok(rows.length > 20 && rows.length <= 60);
assert.ok(rows.some(r => /Get Contents of URL/.test(r.value)));
assert.ok(!JSON.stringify(shown[0]).includes(key));

console.log("body watch tools: ok");

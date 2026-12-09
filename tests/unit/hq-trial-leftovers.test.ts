import "../isolate.js";
import assert from "node:assert/strict";
import { rig, until } from "./hq-api-fixture.test.js";
import { db } from "../../src/store/db.js";
import { createBot, getBot, listBots, seedTeam } from "../../src/hq/bots.js";
import { trialOnly, TRIAL_ID } from "../../src/hq/team/state.js";
import type { JobCard } from "../../src/hq/cards/index.js";
import type { Engine } from "../../src/hq/contract.js";

// On 9 December 2026 the safety switch walled itself during a trial of a bot's job card. The trial copy's clean-up was
// refused, nothing tried it again, and three trial copies stayed in the app (two with Linux users and engine profiles,
// their screens on the switch's list until taken off by hand). Now a refused clean-up keeps the trial's result and
// leaves the copy for a clean-up that runs at the start and whenever the switch is opened: it removes each copy as the
// trial's own clean-up does, never while the switch is not open or a trial is running, goes on to the rest when one
// fails, and never touches a real bot.
seedTeam();   // the usual bots first, so no copy below is ever the lead
const leftover = (id: string, display?: number) => {
  createBot({ id, name: "Helper", computer: display !== undefined });
  trialOnly(id, true);
  if (display !== undefined) db.prepare("UPDATE bots SET box = ? WHERE id = ?").run(JSON.stringify({ user: `bot-${id}`, display, vncPort: 5910 + display, cdpPort: 9210 + display }), id);
};
const withScreen = "try-0a0a0a0a0a0a0a0a0a0a", plain = "try-0b0b0b0b0b0b0b0b0b0b";
leftover(withScreen, 7); leftover(plain);
// Real bots, never to be touched: one waiting for its first trials, one on the team, and one whose name only looks like a copy.
createBot({ id: "scout", name: "Scout" }); trialOnly("scout", true);
createBot({ id: "helper", name: "Helper" });
createBot({ id: "try-out", name: "Try out" }); trialOnly("try-out", true);
const real = ["pebble", "tim", "scout", "helper", "try-out"];

const seen: string[] = [];
const refuseOnce = new Set([`DELETE /bots/${plain}/profile`]);
let refuseCopies = false;
let failing = "";
const answer = (method: string, route: string) => {
  const request = `${method} ${route}`;
  seen.push(request);
  if (request === failing) return { status: 503, value: { error: "The saved logins could not be removed. Try again before removing the bot." } };
  if (refuseOnce.delete(request) || (refuseCopies && method === "DELETE" && /^\/bots\/try-[a-f0-9]{20}\/profile$/.test(route)))
    return { status: 409, value: { error: "The guard must be ready and its safety switch open before starting the Linux space or doing work in it." } };
  return undefined;
};
let gate: Promise<void> | null = null;
const engine: Engine = { kind: "hermes", ready: async () => ({ ok: true }), run: async (bot, _input, on, signal) => {
  if (gate && TRIAL_ID.test(bot.id)) await gate;
  if (!signal.aborted) on({ type: "done", text: "Two clear choices with costs", engine: bot.primary });
} };
const copies = () => listBots().filter((b) => TRIAL_ID.test(b.id)).map((b) => b.id);
const deletes = () => seen.filter((s) => s.startsWith("DELETE "));
const card: JobCard = { version: 1, purpose: "Compare travel choices", notFor: "Booking or paying", handsBack: "Two sourced choices", example: "A short comparison", given: "Dates and places", servers: ["calc"], stopAndAsk: "When dates are missing", choice: { provider: "anthropic", model: "claude-opus-5-5", effort: "high" }, fallbacks: [], computer: false, trials: [{ ask: "Compare two short trips", goodAnswer: "Two clear choices with costs" }], privateInfo: "none" };

const r = await rig(engine, {}, 0, answer);
try {
  // At the start: the copy with a screen is removed the way a trial removes its copy (its screen off the switch's list,
  // its engine profile, then its row). The other one's removal is refused; that does not hold up the start or the rest.
  await until(() => !getBot(withScreen) && deletes().includes(`DELETE /bots/${plain}/profile`), 10_000);
  assert.ok(deletes().includes(`DELETE /bots/bot-${withScreen}/ports`), "its screen is taken off the switch's list");
  assert.ok(deletes().includes(`DELETE /bots/${withScreen}/profile`), "its engine profile is removed");
  assert.ok(getBot(plain), "a refused removal leaves the copy for next time");
  for (const id of real) assert.ok(getBot(id), `${id} is a real bot and is kept`);
  assert.ok(!deletes().some((s) => real.some((id) => s.includes(`/${id}/`) || s.includes(`/bot-${id}/`))), "nothing is asked of the switch for a real bot");

  // While the switch is walled the clean-up does nothing.
  await r.guard.setLevel({ level: "walled", reason: "Test", by: "test" });
  await until(() => r.guard.level() === "walled");
  seen.length = 0;
  await r.hq.clearTrialLeftovers();
  assert.deepEqual(deletes(), [], "nothing is asked of the switch while it is walled");
  assert.ok(getBot(plain));

  // Opened again: the clean-up runs by itself and removes the rest.
  await r.guard.setLevel({ level: "open", reason: "Test", by: "test", pin: "1357" });
  await until(() => !getBot(plain), 10_000);
  assert.ok(deletes().includes(`DELETE /bots/${plain}/profile`));
  for (const id of real) assert.ok(getBot(id));
  assert.deepEqual(copies(), []);

  // A trial whose copy cannot be removed (the switch refuses, as when it walled itself) keeps its result.
  refuseCopies = true;
  const changed = await r.request("/bots/helper/card", "PUT", { ...card, purpose: "Compare rail choices" });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.passed, true, "the trial's result was not thrown away");
  assert.equal(copies().length, 1, "and its copy is left for the clean-up");
  const stuck = copies()[0];
  refuseCopies = false;

  // Never while a trial is running: neither that trial's own copy nor the one left before is taken.
  let release!: () => void;
  gate = new Promise<void>((resolve) => { release = resolve; });
  const pending = r.request("/bots/helper/card", "PUT", { ...card, purpose: "Compare coach choices" });
  await until(() => copies().length === 2, 10_000);
  await r.hq.clearTrialLeftovers();
  assert.equal(copies().length, 2, "nothing is cleared while a trial runs");
  release();
  assert.equal((await pending).data.passed, true);
  await until(() => copies().length === 1 && copies()[0] === stuck, 10_000);   // the trial removed its own copy
  gate = null;
  await r.hq.clearTrialLeftovers();
  assert.deepEqual(copies(), [], "and the one left before goes at the next clean-up");
  for (const id of real) assert.ok(getBot(id));

  // A removal the switch cannot complete (503, not a plain refusal) makes the app treat the switch as walled for a
  // moment and then open again. That "open" starts the clean-up, which must not ask for the same removal again, round
  // and round (each round cut off every bot's work). It is asked once and the copy is left alone for a while.
  const broken = "try-0c0c0c0c0c0c0c0c0c0c";
  leftover(broken);
  failing = `DELETE /bots/${broken}/profile`;
  seen.length = 0;
  await r.hq.clearTrialLeftovers();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(deletes().filter((s) => s === failing).length, 1, "asked once, not round and round");
  await until(() => r.guard.level() === "open", 10_000);
  await r.hq.clearTrialLeftovers();
  assert.equal(deletes().filter((s) => s === failing).length, 1, "and left alone for a while");
  assert.ok(getBot(broken), "the copy is kept for a later clean-up");
  for (const id of real) assert.ok(getBot(id));
} finally { await r.close(); }
console.log("Trial copies: a refused clean-up keeps the trial's result; leftovers are removed at the start and when the switch opens, never while walled or during a trial, and never a real bot.");

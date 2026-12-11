// Quicker thinking on calls (voice.quick_thinking, off by default) reaches the engine's own request: the real Hermes
// engine against the made-up one, so the effort is read from what is sent, after everything that could set it back.
// (On 19 November call turns were meant to think at medium; the hq engine wrapper set every turn back to the bot's own
// effort, so it never reached the request. This checks the request itself.) Off: his call turns ask for the bot's own
// effort, as before. On: medium for his own call turns only; typed words and other turns keep the bot's own.
import "../isolate.js";
import assert from "node:assert/strict";
import { rig, until } from "./hq-api-fixture.test.js";
import { db } from "../../src/store/db.js";
import { getBot, listBots } from "../../src/hq/bots.js";
import { updateSettings } from "../../src/store/settings.js";
import { quickChoice } from "../../src/hq/turns/index.js";

updateSettings({ "engine.route": "sessions" }, "local");
const r = await rig();
try {
  // every bot's engine set up and the restart that follows over, as the engine session test waits (otherwise a later
  // bot's set-up can restart the engine under a turn)
  for (const member of listBots()) await r.hq.ensure(member);
  await until(() => db.prepare("SELECT value FROM settings WHERE key='team:restart-needed'").get()?.value === "no");
  assert.equal(getBot("pebble")!.primary.effort, "high", "the bots think at high by default");
  const sent = (words: string) => r.gateway.requests.findLast((q) => q.path.endsWith("/chat/stream") && q.body.input === words);
  // (the made-up engine writes a request down once it has read all of it, which can be just after the answer)
  const effort = async (words: string) => { await until(() => !!sent(words)); return (sent(words)!.body.model_options as { reasoning_effort: string }).reasoning_effort; };

  // Off (the default): a call turn asks for the bot's own effort, as before.
  await r.hq.answer("What's on tomorrow", { bot: "pebble", via: "voice", origin: { kind: "voice" } });
  assert.equal(await effort("What's on tomorrow"), "high");

  // On: his own call turn asks for medium; his typed words keep the bot's own effort.
  updateSettings({ "voice.quick_thinking": true }, "brain");
  await r.hq.answer("And on Friday", { bot: "pebble", via: "voice", origin: { kind: "voice" } });
  assert.equal(await effort("And on Friday"), "medium", "the setting reaches the engine's request");
  const typed = await r.hq.answer("And on Saturday", { bot: "pebble", via: "typed", origin: { kind: "voice" } });
  assert.ok(typed.ok, JSON.stringify(typed));
  assert.equal(await effort("And on Saturday"), "high", "typed words: the bot's own effort");
  // a bot already set lower is never raised
  for (const effort of ["minimal", "low", "medium"] as const) assert.equal(quickChoice({ ...getBot("pebble")!.primary, effort }).effort, effort);
  updateSettings({ "voice.quick_thinking": false }, "brain");
  console.log("hq-voice-effort: quicker thinking reaches the engine's request for his call turns only; off, the bot's own effort");
} finally { await r.close(); }

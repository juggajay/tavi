// Each part of a turn's context goes to the engine once (11 December 2026). Since 20 November the recent conversation
// and the current work went twice in every step of his turns: in the turn's own instructions, then again from the
// team's engine wrapper. A call turn's request also carried a "Recent conversation" heading whose placeholder is filled
// in only on the old single-brain path (so the bot read the bare placeholder), and the rule for answers read aloud a
// second time. A typical typed turn and a typical call turn, after a made-up conversation of eight exchanges and one
// piece of work running: each block once, and the sizes printed for the notes. No real call or model.
// What a step's instructions came to here, before the fixed standing words the engine adds: a typed turn 5,249
// characters before, 3,684 after; a call turn 7,692 before, 5,811 after (11 December 2026). Since 20 December a call turn
// no longer carries the request's own Context and the quote of his words (gateway/server.ts teamDetails).
import "../isolate.js";
import assert from "node:assert/strict";
import { mock } from "node:test";
import { rig, until } from "./hq-api-fixture.test.js";
import { startGateway } from "../gateway.js";
import { Sideband } from "../../src/gateway/live.js";
import type { Engine, TurnInput } from "../../src/hq/contract.js";
import { SPOKEN_AFTER_HANDOVER } from "../../src/brain/rules.js";
import { RECENT } from "../../src/brain/brain.js";

process.env.LH_V3 = "1";
process.env.LH_FAKE_TTS = "1";
const inputs: TurnInput[] = [];
let reply = "";
const engine: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(bot, input, on) {
  inputs.push(input);
  on({ type: "text", delta: reply });
  on({ type: "done", text: reply, engine: bot.primary });
} };
const r = await rig(engine);
const gw = await startGateway({ seed: false });
const { voiceCall } = await import("../../src/gateway/server.js");
const events: Record<string, unknown>[] = [];
mock.method(Sideband.prototype, "attach", async () => {});
mock.method(Sideband.prototype, "send", (e: Record<string, unknown>) => { events.push(e); return `test_${events.length}`; });
const realFetch = globalThis.fetch;
mock.method(globalThis, "fetch", (async (input, init) => {
  if (String(input) === "https://api.openai.com/v1/live/sessions") return new Response(JSON.stringify({ session: { id: "test-session" }, transport: { sdp: "v=0" } }), { status: 201 });
  return realFetch(input, init);
}) as typeof fetch);
const count = (text: string, part: string) => text.split(part).length - 1;
let failed = true;
try {
  // A made-up conversation of typical length: eight exchanges.
  const exchanges: [string, string][] = [
    ["What's on tomorrow?", "Tomorrow you have two things on: the dentist at nine with Dr Ruvo, and a call with Mara Quist at three about the spring fair stalls."],
    ["Can you move the call to four?", "I've asked Mara whether four works instead of three. She usually answers within the hour, and I'll tell you as soon as she does."],
    ["What did the window cleaners quote?", "The quote from Fenwick Cleaning came on Monday: they can come on the 14th, about half a day, and they need the sills cleared first."],
    ["Remind me to clear the sills on the 13th.", "Done: a reminder for the evening of the 13th to clear the window sills before Fenwick Cleaning arrive."],
    ["How far is the fair ground from home?", "About 18 minutes by car outside peak times, 25 in the afternoon rush. There's parking behind the hall on Ellery Street."],
    ["Did Sol send the photos?", "Yes, Sol sent six photos last night of the garden beds. They're in your files under Garden, and two of them show the broken edging you asked about."],
    ["Order more of the green edging then.", "I found the same green edging at the garden centre on Kell Road: 12 lengths would cover the broken run with two spare. Shall I place the order for pick-up on Saturday?"],
    ["Yes, Saturday morning.", "Ordered for pick-up on Saturday morning; it will be held at the front counter under your name, and the receipt is in your files."],
  ];
  for (const [q, a] of exchanges) { reply = a; await r.hq.answer(q, { bot: "pebble", via: "typed", origin: { client: "phone", id: "context-phone" } }); }
  r.hq.turns.workState("pebble", [{ id: "w1", title: "Compare three quotes for the fence", state: "working", doing: "Reading the second quote", since: new Date().toISOString(), steps: 4 }]);

  // A typical typed turn.
  reply = "The fence quotes are still being compared: two of three read so far.";
  await r.hq.answer("How are the fence quotes going?", { bot: "pebble", via: "typed", origin: { client: "phone", id: "context-phone" } });
  const typed = inputs.at(-1)!.instructions;

  // A typical call turn, through the gateway as the voice hands it over.
  const phone = await gw.client({ hello: { v: 2, client: "phone", id: "voice-phone", hq: true } });
  await phone.waitFor((m) => m.type === "hello");
  process.env.LH_NO_VOICE = "0";
  process.env.OPENAI_API_KEY = "made-up-for-this-test";
  const res = await fetch(gw.base + "/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sdp: "v=0", client_id: "voice-phone", bot: "pebble" }) });
  assert.equal(res.status, 201);
  reply = "Mara said four works, so the call is now at four tomorrow.";
  const before = inputs.length;
  voiceCall.onEvent({ type: "session.input_transcript.delta", delta: "Did Mara say four is okay", start_ms: 1000, end_ms: 1600 });
  voiceCall.onEvent({ type: "session.delegation.created", delegation: { id: "context-call" }, offset_ms: 1700 });
  await until(() => inputs.length > before, 6000);
  const call = inputs.at(-1)!.instructions;

  const sizes = { typed_chars: typed.length, call_chars: call.length };
  console.log("hq-context-once sizes:", JSON.stringify(sizes));
  for (const [name, text] of [["typed", typed], ["call", call]] as const) {
    assert.equal(count(text, "Recent conversation:"), 1, `${name}: the recent conversation once`);
    assert.equal(count(text, "Current work:"), 1, `${name}: the current work once`);
    assert.equal(count(text, "Compare three quotes for the fence"), 1, `${name}: the work itself once`);
    assert.equal(count(text, "garden centre on Kell Road"), 1, `${name}: an earlier answer once`);
    assert.ok(!text.includes(RECENT), `${name}: never a bare placeholder`);
  }
  assert.equal(count(call, SPOKEN_AFTER_HANDOVER), 1, "call: the rule for answers read aloud once");
  // (since 20 December the request's Context and the quote of his words are not given again: his words are the message)
  for (const [name, text] of [["typed", typed], ["call", call]] as const) assert.equal(count(text, "Context:\nNow: "), 1, `${name}: the Context once`);
  assert.ok(!call.includes("The user said (by voice"), "call: no quote of his words in the details");
  assert.equal(inputs.at(-1)!.text, "Did Mara say four is okay", "call: what he said is the message");
  console.log("hq-context-once: the recent conversation, the current work and the spoken-answer rule go once a step");
  failed = false;
} catch (error) {
  console.error(error);
  throw error;
} finally {
  voiceCall.end();
  await r.close(); mock.restoreAll(); await gw.stop(failed ? 1 : 0);
}

// A team call's answer said as it is written (voice.speak_as_written), end to end through the gateway and the bot's turn
// (no real call or model: the voice service and the engine are fakes that write a few letters at a time). Off, the
// answer is said once it is complete, as before. On (asked for through call_settings), the first sentence goes to the
// voice while the bot is still writing; the line the bot writes just before a step is never said early; what was said
// before a step stays in the conversation even when the engine's final reply leaves it out; nothing is said twice; and a
// check of what the call's voice said by itself is never said early. Timing records tell the two apart.
import "../isolate.js";
import assert from "node:assert/strict";
import { mock } from "node:test";
import { rig, until } from "./hq-api-fixture.test.js";
import { startGateway } from "../gateway.js";
import { Sideband } from "../../src/gateway/live.js";
import type { Engine, EngineEvent, TurnInput } from "../../src/hq/contract.js";
import { db } from "../../src/store/db.js";
import { getBot } from "../../src/hq/bots.js";
import { rowsOf } from "../../src/hq/rows.js";
import { newTurnCtx } from "../../src/brain/turn.js";
import { callSettingsTools } from "../../src/hq/toolbox/callSettings.js";
import { AS_WRITTEN } from "../../src/hq/turns/index.js";

process.env.LH_V3 = "1";
process.env.LH_FAKE_TTS = "1";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** What the made-up engine does next: words a few letters at a time, a step, or a pause until the test lets it go on. */
type Part = string | { step: string } | { wait: Promise<void> } | { fail: string };
let script: { parts: Part[]; reply: string } = { parts: [], reply: "" };
const inputs: TurnInput[] = [];
const engine: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(bot, input, on, signal) {
  inputs.push(input);
  let n = 0;
  for (const part of script.parts) {
    if (typeof part === "string") for (let i = 0; i < part.length; i += 4) { on({ type: "text", delta: part.slice(i, i + 4) }); await sleep(1); }
    else if ("step" in part) {
      const id = `step-${++n}`;
      on({ type: "tool", phase: "start", id, name: part.step } as EngineEvent);
      await sleep(20);
      on({ type: "tool", phase: "end", id, name: part.step, ok: true } as EngineEvent);
    } else if ("fail" in part) { on({ type: "failed", reason: "error", message: part.fail }); return; }
    else await Promise.race([part.wait, new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }))]);
  }
  on({ type: "done", text: script.reply, engine: bot.primary });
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
const said = (from = 0) => events.slice(from).filter((e) => e.type === "session.commentary.append").map((e) => String(e.content));
const rows = () => { const bot = getBot("pebble")!; return rowsOf(bot.id, bot.generation).filter((x) => x.body.kind === "message").map((x) => x.body as { from: string; text: string; streaming?: boolean }); };
const setting = async (args: Record<string, unknown>) => JSON.parse(((await callSettingsTools(newTurnCtx())[0].handler(args as never, {} as never)).content[0] as { text: string }).text);
const replied = () => (db.prepare("SELECT detail FROM audit_log WHERE event = 'replied' ORDER BY id").all() as { detail: string }[]).map((r) => JSON.parse(r.detail));
let clock = 1000;
/** He says a line and the voice hands it over, as the voice service would. */
const ask = (text: string, id: string) => {
  voiceCall.onEvent({ type: "session.input_transcript.delta", delta: text, start_ms: clock, end_ms: clock + 600 });
  voiceCall.onEvent({ type: "session.delegation.created", delegation: { id }, offset_ms: clock + 700 });
  clock += 10_000;
};
let failed = true;
let go: (() => void) | undefined;
try {
  const phone = await gw.client({ hello: { v: 2, client: "phone", id: "voice-phone", hq: true } });
  await phone.waitFor((m) => m.type === "hello");
  process.env.LH_NO_VOICE = "0";
  process.env.OPENAI_API_KEY = "made-up-for-this-test";
  const res = await fetch(gw.base + "/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sdp: "v=0", client_id: "voice-phone", bot: "pebble" }) });
  assert.equal(res.status, 201);

  // Off (the default): nothing is said while the bot writes; the whole answer once it is complete.
  script = { parts: ["Tomorrow has two things on. The first is at nine. ", { wait: new Promise<void>((resolve) => { go = resolve; }) }, "The second is at three."], reply: "Tomorrow has two things on. The first is at nine. The second is at three." };
  let from = events.length;
  ask("What's on tomorrow", "off");
  await until(() => inputs.length === 1);
  await sleep(150);
  assert.deepEqual(said(from), [], "off: nothing while it is written");
  assert.ok(!inputs[0].instructions.includes(AS_WRITTEN));
  go!();
  await until(() => said(from).length === 1, 6000);
  assert.deepEqual(said(from), ["Tomorrow has two things on. The first is at nine. The second is at three."]);
  voiceCall.onEvent({ type: "session.output_transcript.delta", delta: said(from)[0], start_ms: clock - 8000, end_ms: clock - 6000 });
  await until(() => replied().length === 1);
  assert.equal(replied()[0].as_written, undefined);

  // On, by asking: the first sentence is said while the rest is still being written; nothing twice.
  assert.equal((await setting({ speak_as_written: true })).speak_as_written, true);
  script = { parts: ["Tomorrow has two things on. The first is at nine. ", { wait: new Promise<void>((resolve) => { go = resolve; }) }, "The second is at three."], reply: "Tomorrow has two things on. The first is at nine. The second is at three." };
  from = events.length;
  ask("What's on tomorrow", "on");
  await until(() => said(from).length === 1, 6000);
  assert.deepEqual(said(from), ["Tomorrow has two things on."], "the first sentence goes as soon as the next has begun");
  assert.ok(inputs.at(-1)!.instructions.includes(AS_WRITTEN), "the bot is told its words are read out as written");
  voiceCall.onEvent({ type: "session.output_transcript.delta", delta: "Tomorrow has two things on.", start_ms: clock - 8500, end_ms: clock - 7000 });
  go!();
  await until(() => said(from).length === 3, 6000);
  await sleep(100);
  assert.deepEqual(said(from), ["Tomorrow has two things on.", "The first is at nine.", "The second is at three."]);
  assert.equal(replied().at(-1).as_written, true);
  assert.equal(rows().at(-1)!.text, "Tomorrow has two things on. The first is at nine. The second is at three.");

  // A step: the line written just before it is never said early; what was said before it stays in the conversation
  // even though the engine's final reply leaves it out (as an engine that returns only its last message would).
  script = {
    parts: ["You have two things tomorrow. Let me check the second.", { step: "calendar_read" }, "It moved to three. So nine and three."],
    reply: "It moved to three. So nine and three.",
  };
  from = events.length;
  ask("What's on tomorrow, again", "step");
  await until(() => !rows().at(-1)!.streaming && rows().at(-1)!.from === "bot" && rows().at(-1)!.text.includes("nine and three"), 6000);
  await until(() => said(from).length >= 3, 6000);
  await sleep(100);
  assert.deepEqual(said(from), ["You have two things tomorrow.", "It moved to three.", "So nine and three."], "never the line before the step, nothing twice");
  assert.equal(rows().at(-1)!.text, "You have two things tomorrow.\n\nIt moved to three. So nine and three.", "the conversation holds what he heard");
  assert.ok(db.prepare("SELECT 1 FROM conversation_log WHERE role = 'assistant' AND text LIKE 'You have two things tomorrow.%nine and three.'").get(), "and so does the searchable history");
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE event = 'stepped'").get());

  // It fails after a sentence was said: what he heard stays in the conversation, then a plain sorry is said.
  script = { parts: ["You have one thing tomorrow. It is at nine", { fail: "made-up fault" }], reply: "" };
  from = events.length;
  ask("And the day after", "fails");
  await until(() => said(from).length >= 2, 6000);
  await sleep(100);
  assert.equal(said(from)[0], "You have one thing tomorrow.");
  assert.equal(said(from).length, 2, "the sentence, then one line about the fault");
  assert.ok(!said(from)[1].includes("one thing tomorrow"), "nothing said twice");
  assert.equal(rows().at(-1)!.text, "You have one thing tomorrow.", "the conversation holds what he heard");
  assert.ok(db.prepare("SELECT 1 FROM conversation_log WHERE role = 'assistant' AND text = 'You have one thing tomorrow.'").get());

  // Talking fast, a check of what the call's voice said by itself is never said early: it may still be nothing to add.
  assert.equal((await setting({ fast_talk: true })).fast_talk, true);
  const res2 = await fetch(gw.base + "/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sdp: "v=0", client_id: "voice-phone", bot: "pebble" }) });
  assert.equal(res2.status, 201);
  script = { parts: ["Sorry, I had that wrong: the dentist is on Friday. It is at ten. ", { wait: new Promise<void>((resolve) => { go = resolve; }) }, "Bring the form."], reply: "Sorry, I had that wrong: the dentist is on Friday. It is at ten. Bring the form." };
  from = events.length;
  const before = inputs.length;
  voiceCall.onEvent({ type: "session.input_transcript.delta", delta: "When is my dentist appointment", start_ms: clock, end_ms: clock + 900 });
  voiceCall.onEvent({ type: "session.output_transcript.delta", delta: "It's on Thursday.", start_ms: clock + 1300, end_ms: clock + 2000 });
  await until(() => inputs.length > before, 9000);
  assert.ok(inputs.at(-1)!.instructions.includes("already answered"), "a check");
  await sleep(200);
  assert.deepEqual(said(from), [], "nothing said while a check is written");
  go!();
  await until(() => said(from).length === 1, 6000);
  assert.deepEqual(said(from), ["Sorry, I had that wrong: the dentist is on Friday. It is at ten. Bring the form."]);

  console.log("hq-voice-written: off unchanged; on: said as written, never the line before a step, kept as heard, checks whole");
  failed = false;
} catch (error) {
  console.error(error);
  throw error;
} finally {
  go?.();
  voiceCall.end();
  await r.close(); mock.restoreAll(); await gw.stop(failed ? 1 : 0);
}

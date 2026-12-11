// Talking fast on a team call, end to end through the gateway (no real call or model: the voice service and the
// engine are fakes). The owner turns it on by asking a bot (call_settings); with it off the call's session is made
// exactly as before. On: the session carries the briefing (no health figures), the voice's own exchanges land in the
// bot's conversation, a voice answer that needed checking gets a bot turn that says nothing when there is nothing to
// add, and quicker thinking lowers only his own call turns.
import "../isolate.js";
import assert from "node:assert/strict";
import { mock } from "node:test";
import { rig, until } from "./hq-api-fixture.test.js";
import { startGateway } from "../gateway.js";
import { Sideband, teamVoiceInstructions } from "../../src/gateway/live.js";
import type { Engine, TurnInput } from "../../src/hq/contract.js";
import { db } from "../../src/store/db.js";
import { getBot } from "../../src/hq/bots.js";
import { rowsOf } from "../../src/hq/rows.js";
import { getSettings } from "../../src/store/settings.js";
import { newTurnCtx } from "../../src/brain/turn.js";
import { callSettingsTools } from "../../src/hq/toolbox/callSettings.js";
import { QUIET } from "../../src/gateway/fastTalk.js";

process.env.LH_V3 = "1";
process.env.LH_FAKE_TTS = "1";
const inputs: TurnInput[] = [];
const engine: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(bot, input, on) {
  inputs.push(input);
  // a check of what the voice said by itself: right, so nothing to add
  const text = input.instructions.includes("Your voice on this call already answered") ? QUIET : `${bot.name} answered.`;
  on({ type: "done", text, engine: bot.primary });
} };
const r = await rig(engine);
const gw = await startGateway({ seed: false });
const { voiceCall, refreshBriefing } = await import("../../src/gateway/server.js");
const events: Record<string, unknown>[] = [];
const sessions: { session: Record<string, unknown> }[] = [];
mock.method(Sideband.prototype, "attach", async () => {});
mock.method(Sideband.prototype, "send", (e: Record<string, unknown>) => { events.push(e); return `test_${events.length}`; });
const realFetch = globalThis.fetch;
mock.method(globalThis, "fetch", (async (input, init) => {
  if (String(input) === "https://api.openai.com/v1/live/sessions") {
    sessions.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ session: { id: `test-session-${sessions.length}` }, transport: { sdp: "v=0" } }), { status: 201 });
  }
  return realFetch(input, init);
}) as typeof fetch);
const rows = () => { const bot = getBot("pebble")!; return rowsOf(bot.id, bot.generation).filter((x) => x.body.kind === "message").map((x) => x.body as { from: string; text: string; via?: string; streaming?: boolean }); };
const tool = (ctx = newTurnCtx()) => callSettingsTools(ctx)[0];
const answer = async (args: Record<string, unknown>, ctx = newTurnCtx()) => JSON.parse(((await tool(ctx).handler(args as never, {} as never)).content[0] as { text: string }).text);
let failed = true;
try {
  const phone = await gw.client({ hello: { v: 2, client: "phone", id: "voice-phone", hq: true } });
  await phone.waitFor((m) => m.type === "hello");
  process.env.LH_NO_VOICE = "0";
  process.env.OPENAI_API_KEY = "made-up-for-this-test";
  const startCall = async () => {
    const res = await fetch(gw.base + "/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sdp: "v=0", client_id: "voice-phone", bot: "pebble" }) });
    assert.equal(res.status, 201);
    return sessions.at(-1)!.session;
  };

  // Off by default: the call's session is made with exactly the words it always had.
  assert.equal(getSettings()["voice.fast_talk"], false); assert.equal(getSettings()["conversation.quick_thinking"], false);
  const plain = await startCall();
  assert.deepEqual(Object.keys(plain).sort(), ["audio", "delegation", "instructions", "model"]);
  assert.equal(plain.instructions, teamVoiceInstructions("Pebble"), "off: the same words as before");
  assert.ok(!String(plain.instructions).includes("Briefing"));

  // He asks a bot: "talk fast". Read, then changed; a practice run and words from outside change nothing.
  assert.deepEqual(await answer({}), { fast_talk: false, quick_thinking: false, speak_as_written: false });
  const practice = newTurnCtx(); practice.test = true;
  await answer({ fast_talk: true }, practice); assert.equal(getSettings()["voice.fast_talk"], false);
  const outside = newTurnCtx(); outside.external.add("an email");
  assert.match((await answer({ fast_talk: true }, outside)).error, /owner's own request/); assert.equal(getSettings()["voice.fast_talk"], false);
  const changed = await answer({ fast_talk: true });
  assert.equal(changed.fast_talk, true); assert.match(changed.note, /next call/);
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE event = 'settings.changed'").get(), "the change is in the record");

  // Something private in the conversation before the call stays out of the briefing.
  r.hq.callLine("pebble", "owner", "Log my weight, 84.2 kg.");
  r.hq.callLine("pebble", "bot", "Logged 84.2 kg for today.");
  r.hq.callLine("pebble", "owner", "Remind me about the Ash Street quote on Monday.");
  r.hq.callLine("pebble", "bot", "Done: Monday at 8 am.");
  const fast = await startCall();
  const words = String(fast.instructions);
  assert.ok(words.startsWith("You are Pebble,") && words.includes("Briefing (true as of the start of this call"));
  assert.ok(words.includes("Remind me about the Ash Street quote on Monday.") && words.includes("Pebble: Done: Monday at 8 am."));
  assert.ok(!/84\.2|weight/i.test(words), "no health figures in the voice's briefing");
  assert.ok(words.length < 20_000);
  assert.equal(JSON.parse((db.prepare("SELECT detail FROM audit_log WHERE event = 'call.start' ORDER BY id DESC").get() as { detail: string }).detail).fast, true);
  const before = rows().length;

  // "What's the time?" handed over: the voice's own. No bot turn; the exchange is in Pebble's conversation.
  const turnsBefore = inputs.length;
  voiceCall.onEvent({ type: "session.input_transcript.delta", delta: "What's the time?", start_ms: 5000, end_ms: 5600 });
  voiceCall.onEvent({ type: "session.delegation.created", delegation: { id: "own_time" }, offset_ms: 5800 });
  await until(() => events.some((e) => e.type === "session.thinking.append" && e.delegation_id === "own_time"));
  voiceCall.onEvent({ type: "session.output_transcript.delta", delta: "It's twenty to four.", start_ms: 6400, end_ms: 7400 });
  await until(() => rows().some((m) => m.from === "bot" && m.text === "It's twenty to four."), 6000);
  assert.deepEqual(rows().slice(before).map((m) => [m.from, m.text, m.via ?? null]), [["owner", "What's the time?", "voice"], ["bot", "It's twenty to four.", null]]);
  assert.equal(inputs.length, turnsBefore, "no bot turn for it");
  assert.ok(db.prepare("SELECT 1 FROM conversation_log WHERE bot_id = 'pebble' AND role = 'assistant' AND text = ?").get("It's twenty to four."), "and in the searchable history");

  // The voice answers his question about his own things by itself: the bot checks it and has nothing to add, so
  // nothing more is said, and the bot's message is what the voice said.
  const said = events.length;
  voiceCall.onEvent({ type: "session.input_transcript.delta", delta: "What's on my calendar tomorrow", start_ms: 15000, end_ms: 16200 });
  voiceCall.onEvent({ type: "session.output_transcript.delta", delta: "Nothing tomorrow.", start_ms: 16600, end_ms: 17400 });
  await until(() => db.prepare("SELECT 1 FROM audit_log WHERE event = 'answered' AND detail LIKE '%\"quiet\":true%'").get() !== undefined, 9000);
  const check = inputs.at(-1)!;
  assert.ok(check.instructions.includes("Nothing tomorrow.") && check.instructions.includes(QUIET));
  assert.equal(events.slice(said).some((e) => e.type === "session.commentary.append"), false, "nothing more is said");
  assert.equal(rows().at(-1)!.text, "Nothing tomorrow.");
  assert.ok(!rows().some((m) => m.text.includes(QUIET)), "the marker never shows");
  const timing = JSON.parse((db.prepare("SELECT detail FROM audit_log WHERE event = 'replied' ORDER BY id DESC").get() as { detail: string }).detail);
  assert.equal(timing.by, "voice"); assert.equal(timing.quiet, true);

  // The briefing is brought up to date: words typed to the bot meanwhile and its answer (never a private one), with the
  // time. The call's own words are not repeated to it: it heard them.
  const briefed = events.length;
  r.hq.callLine("pebble", "owner", "My weight this morning was 83.9 kg.");
  await r.request("/bots/pebble/messages", "POST", { text: "Add the library to Friday's list" });
  await until(() => rows().at(-1)!.from === "bot" && !rows().at(-1)!.streaming);
  refreshBriefing();
  const update = events.slice(briefed).find((e) => e.type === "session.instructions.append");
  assert.ok(update, "an update was sent at a quiet moment");
  const told = String(update!.content);
  assert.ok(told.startsWith("(Tavi) Briefing update. Now:") && told.includes("Add the library to Friday's list") && told.includes("Pebble: Pebble answered."), told);
  assert.ok(!/83\.9|weight/i.test(told) && !told.includes("What's the time?"), told);
  refreshBriefing();
  assert.equal(events.slice(briefed).filter((e) => e.type === "session.instructions.append").length, 1, "nothing new: nothing sent");

  // Quicker thinking: off, his call turn thinks at the bot's own effort; on, at medium at most, typed lines as well.
  const ownEffort = getBot("pebble")!.primary.effort;
  assert.equal(ownEffort, "high", "the bots think at high by default");
  assert.equal(check.call, true); assert.equal(check.choice.effort, "high", "off: the bot's own effort, as before");
  assert.equal((await answer({ quick_thinking: true })).quick_thinking, true);
  voiceCall.onEvent({ type: "session.input_transcript.delta", delta: "Can you find the library's opening hours", start_ms: 30000, end_ms: 31000 });
  voiceCall.onEvent({ type: "session.delegation.created", delegation: { id: "hours" }, offset_ms: 31200 });
  await until(() => events.some((e) => e.type === "session.commentary.append" && e.content === "Pebble answered."), 6000);
  const quick = inputs.at(-1)!;
  assert.equal(quick.call, true);
  assert.equal(quick.choice.effort, "medium");
  const typed = await r.request("/bots/pebble/messages", "POST", { text: "And on Saturday?" });
  assert.ok(typed.status < 300, typed.text);
  await until(() => inputs.at(-1) !== quick);
  // (since later on 11 December quicker thinking covers his typed lines too: hq-voice-effort.test.ts)
  assert.equal(inputs.at(-1)!.call, undefined); assert.equal(inputs.at(-1)!.choice.effort, "medium", "typed: medium too");

  // He asks to go back: the next call is made as before.
  assert.equal((await answer({ fast_talk: false, quick_thinking: false })).fast_talk, false);
  assert.equal((await startCall()).instructions, teamVoiceInstructions("Pebble"));
  console.log("hq-voice-fast: off unchanged; switched by asking; briefing without health; own lines kept; checks quiet; quicker thinking only on calls");
  failed = false;
} finally {
  voiceCall.end();
  await r.close(); mock.restoreAll(); await gw.stop(failed ? 1 : 0);
}

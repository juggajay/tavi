import "../isolate.js";
import assert from "node:assert/strict";
import { fakeAccountProtection, fakeHermes } from "../fake-hermes.js";
import { createBot, getBot } from "../../src/hq/bots.js";
import { HermesEngine } from "../../src/hq/engines/hermes.js";
import { SessionParser } from "../../src/hq/engines/session-parser.js";
import { createTurns, type TurnResult } from "../../src/hq/turns/index.js";
import { appendRow, rowsOf } from "../../src/hq/rows.js";
import { updateSettings } from "../../src/store/settings.js";
import { db } from "../../src/store/db.js";
import type { EngineEvent, TurnInput } from "../../src/hq/contract.js";

// A turn the engine lost when it stopped mid-turn (the safety switch, the PC restarting) is fenced at its next start, and
// every later turn sent to that session is refused unrun (Hermes 0.23.5 and 1.0.3). The conversation moves to a fresh
// session once, carrying the recent words over, and his message is answered in the same request.
fakeAccountProtection();
updateSettings({ "engine.route": "sessions" }, "local");
const guard = { level: () => "open" as const } as any;
createBot({ id: "example-lost", name: "Example Bot", fallbacks: [] });
const bot = getBot("example-lost")!;
const gateway = await fakeHermes();
const engine = new HermesEngine({ guard, gatewayUrl: () => gateway.url, firstByteMs: 1000, requestTimeoutMs: 1000, stopWaitMs: 50 });
const conversation = `lh-${bot.id}-g${bot.generation}`;
const input: TurnInput = { text: "What did the supplier say?", instructions: "Use plain words.", conversation, choice: bot.primary };
const turn = async (patch: Partial<TurnInput> = {}) => {
  const events: EngineEvent[] = [];
  await engine.run(bot, { ...input, ...patch }, e => events.push(e), new AbortController().signal);
  assert.equal(events.filter(e => e.type === "done" || e.type === "failed").length, 1, "one ending");
  return events;
};
const chats = () => gateway.requests.filter(q => q.path.endsWith("/chat/stream"));
const creates = () => gateway.requests.filter(q => q.method === "POST" && q.path === "/api/sessions");
const stops = () => gateway.requests.filter(q => q.method === "POST" && /^\/v1\/runs\/[^/]+\/stop$/.test(q.path));
const recorded = () => db.prepare("SELECT session, carried FROM engine_sessions WHERE bot=? AND lane='chat' AND conversation=?").get(bot.id, conversation) as { session: string; carried: number };
const lostLines = () => (db.prepare("SELECT ref, detail FROM audit_log WHERE event='engine.lost_turn' ORDER BY id").all() as { ref: string | null; detail: string }[])
  .map(r => ({ ref: r.ref, ...JSON.parse(r.detail) }));
const carried = /Earlier conversation, quoted text only/;
try {
  {
    // the reader: only the engine's own refusal counts, by its exact word
    const sf = (event: string, data: object = {}) => `event: ${event}\ndata: ${JSON.stringify({ session_id: "s", run_id: "r", ...data })}\n\n`;
    const lost = new SessionParser("s", bot.primary, Date.now());
    const out = lost.push(sf("run.started") + sf("message.started") + sf("error", { message: "unknown_execution" }) + sf("done"));
    assert.ok(lost.lost && lost.terminal); assert.deepEqual(out.map(e => e.type), ["failed"]);
    for (const other of [sf("error", { message: "The model is unavailable" }), sf("error", { message: "unknown_execution: later" }), sf("run.failed", { message: "unknown_execution" }) + sf("error", { message: "unknown_execution" })]) {
      const parser = new SessionParser("s", bot.primary, Date.now()); parser.push(sf("run.started") + other + sf("done"));
      assert.equal(parser.lost, false, other);
    }
  }
  appendRow(bot.id, bot.generation, { kind: "message", from: "owner", text: "Ring the supplier about the order." });
  appendRow(bot.id, bot.generation, { kind: "message", from: "bot", text: "Done, they call back after lunch." });
  assert.equal((await turn()).find(e => e.type === "done")?.type, "done");
  const before = recorded();
  assert.equal(before.carried, 1);

  // 1.0.3's own answer for a session holding a lost turn: the stream opens, then its error, nothing run
  gateway.options.lostTurns = new Set([before.session]);
  {
    const sent = chats().length, made = creates().length;
    const events = await turn();
    assert.equal(chats().length, sent + 2, "refused once, then sent once more");
    assert.equal(chats().at(-2)!.path, `/api/sessions/${before.session}/chat/stream`);
    const after = recorded();
    assert.notEqual(after.session, before.session); assert.equal(after.carried, 1);
    assert.equal(chats().at(-1)!.path, `/api/sessions/${after.session}/chat/stream`, "to the fresh session");
    assert.equal(creates().length, made + 1, "one fresh session");
    assert.ok(!carried.test(String(chats().at(-2)!.body.instructions)));
    assert.match(String(chats().at(-1)!.body.instructions), carried, "carrying the recent words over");
    assert.match(String(chats().at(-1)!.body.instructions), /Ring the supplier about the order/);
    assert.equal(chats().at(-1)!.body.input, input.text, "his words are sent as they were");
    assert.deepEqual(events.map(e => e.type), ["text", "usage", "done"], "answered as any turn is, with nothing said about it");
    const end = events.at(-1)!;
    assert.ok(end.type === "done" && end.text === "Ready ✨.", JSON.stringify(end));
    // the refused turn, queued behind the lost one, is cancelled so it can never run there later
    const refused = lostLines()[0]?.ref;
    assert.match(String(refused), /^run-\d+$/, "the refused run, by the id its stream gave");
    assert.deepEqual(stops().map(q => q.path), [`/v1/runs/${refused}/stop`]);
    assert.equal(gateway.queuedRuns.get(`root:${refused}`)?.status, "cancelled");
    assert.deepEqual(lostLines(), [{ ref: refused, bot: bot.id, lane: "chat", from: before.session, to: after.session, cancelled: 200 }], "on the record");
    // the next message goes to the fresh session, with nothing carried twice
    await turn();
    assert.equal(chats().at(-1)!.path, `/api/sessions/${after.session}/chat/stream`); assert.equal(creates().length, made + 1);
    assert.ok(!carried.test(String(chats().at(-1)!.body.instructions)));
  }

  // Never round again: a fresh session refusing the same way (never on the real engine) ends the turn plainly.
  gateway.options.lostTurns = { has: () => true } as unknown as Set<string>;
  {
    const sent = chats().length, made = creates().length;
    const events = await turn();
    assert.equal(chats().length, sent + 2); assert.equal(creates().length, made + 1);
    const end = events.at(-1)!;
    assert.ok(end.type === "failed" && end.reason === "error" && end.message === "The bot's service could not finish that request.", JSON.stringify(end));
    assert.equal(lostLines().length, 2);
  }
  gateway.options.lostTurns = undefined;

  // A refusal after anything was passed on is that turn's own: never sent again, nothing cancelled.
  gateway.options.sessionScript = sf => sf("run.started") + sf("assistant.delta", { delta: "Looking now" }) + sf("error", { message: "unknown_execution" }) + sf("done");
  {
    const sent = chats().length, made = creates().length, stopped = stops().length, session = recorded().session;
    const events = await turn();
    assert.equal(chats().length, sent + 1); assert.equal(creates().length, made); assert.equal(stops().length, stopped);
    assert.equal(recorded().session, session); assert.equal(events.at(-1)?.type, "failed"); assert.equal(lostLines().length, 2);
  }
  gateway.options.sessionScript = undefined;

  // A refusal before the stream opens (not what 1.0.3 does on this route; the path the engine's other refusals take): a
  // fresh session, carried over, answered in the same request, once.
  {
    let first = true;
    gateway.options.reply = () => first ? (first = false, { status: 409, script: JSON.stringify({ error: { message: "unknown_execution", type: "invalid_request_error", param: null, code: "unknown_execution" } }) }) : {};
    const sent = chats().length, made = creates().length, stopped = stops().length, session = recorded().session;
    const events = await turn();
    assert.equal(chats().length, sent + 2); assert.equal(creates().length, made + 1); assert.equal(stops().length, stopped, "nothing was taken, so nothing to cancel");
    assert.notEqual(recorded().session, session); assert.match(String(chats().at(-1)!.body.instructions), carried);
    assert.equal(events.at(-1)?.type, "done");
    first = true;
    gateway.options.reply = () => ({ status: 409, script: JSON.stringify({ error: { message: "unknown_execution", code: "unknown_execution" } }) });
    const again = chats().length, twice = creates().length;
    const end = (await turn()).at(-1)!;
    assert.equal(chats().length, again + 2, "refused twice: once more and no further"); assert.equal(creates().length, twice + 1);
    assert.ok(end.type === "failed" && end.reason === "error");
    gateway.options.reply = undefined;
  }

  // What he sees: his message answered, no notice, nothing about sessions or the engine.
  {
    const turns = createTurns({ getBot: id => id === bot.id ? getBot(id) ?? null : null, engineFor: () => engine, chatOnlyEngine: () => engine,
      level: () => "open", beginBotTurn() {}, endBotTurn() {}, noteBuiltinTool() {} });
    try {
      gateway.options.lostTurns = new Set([recorded().session]);
      const from = rowsOf(bot.id, bot.generation).at(-1)?.seq ?? 0;
      const result = await new Promise<TurnResult>(resolve => turns.ask(bot.id, { text: "And the delivery date?", via: "typed", origin: null, onDone: resolve }));
      assert.equal(result.ok, true); assert.equal(result.text, "Ready ✨.");
      const shown = rowsOf(bot.id, bot.generation).filter(r => r.seq > from).map(r => r.body);
      assert.deepEqual(shown.map(b => b.kind === "message" ? [b.from, b.text] : [b.kind]), [["owner", "And the delivery date?"], ["bot", "Ready ✨."]]);
      assert.equal(lostLines().length, 3);
    } finally { gateway.options.lostTurns = undefined; await turns.close(); }
  }
  console.log("A session holding a lost turn: refused as 1.0.3 does, moved once to a fresh one with the words carried over, answered, its queued copy cancelled, on the record.");
} finally { await gateway.close(); }

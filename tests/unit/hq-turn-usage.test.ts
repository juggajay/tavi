import "../isolate.js";
import assert from "node:assert/strict";
import { rig, until } from "./hq-api-fixture.test.js";
import { listBots } from "../../src/hq/bots.js";
import { teamTools } from "../../src/hq/team/index.js";
import { botTurn } from "../../src/hq/toolbox/turns.js";
import { runTool } from "../../src/hq/toolbox/calls.js";
import { newTurnCtx } from "../../src/brain/turn.js";
import { createJob } from "../../src/store/jobs.js";
import { steerWork } from "../../src/brain/tasks.js";
import { db } from "../../src/store/db.js";
import { createQuietTurns } from "../../src/hq/turns/quiet.js";
import { LimitStop, type TurnRecord } from "../../src/hq/turns/record.js";
import type { Engine } from "../../src/hq/contract.js";

// Every engine turn leaves one record, in its own lane: a conversation, a handed-over job, another bot's question, a
// routine, each round of longer work, and a quiet look.
const read = (result: { content: unknown[] }) => JSON.parse((result.content[0] as { text: string }).text);
const records = () => (db.prepare("SELECT ref, detail FROM audit_log WHERE event = 'turn.usage' ORDER BY id").all() as { ref: string | null; detail: string }[])
  .map((row) => ({ ref: row.ref, ...(JSON.parse(row.detail) as TurnRecord) }));
let leadId = "";
const workInstructions: string[] = [], briefInstructions: string[] = [];
const engine: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(bot, input, on) {
  const ctx = botTurn(bot.id, input.lane)!;
  on({ type: "tool", phase: "start", id: "1", name: "mcp__calc__calculate", input: { expression: "a private sum" } });
  on({ type: "tool", phase: "end", id: "1", name: "mcp__calc__calculate", ok: true });
  on({ type: "usage", input: 1000, output: 10, cached: 600, engine: bot.primary });
  let answer = "Done.";
  if (input.text.startsWith('{\n  "to"')) {
    briefInstructions.push(input.instructions);
    const asked = read(await runTool(bot.id, "team", "ask_bot", { to: leadId, question: "What is your name?", why: "To sign the result." }, () => "open"));
    answer = `Asked: ${asked.answer}`;
    read(await runTool(bot.id, "team", "hand_back", { summary: answer, made: [], sources: [], unsure: "", proposals: [] }, () => "open"));
  } else if (input.conversation.includes("-work-")) {
    workInstructions.push(input.instructions);
    // One turn does the job (no [MORE] rounds since 11 December 2026); what the owner adds while it runs reaches it in
    // one more turn when it ends, so this job has two turns, each with its own record.
    if (input.text === "Two parts") steerWork(ctx.turn.job_id!, "Add the second part too.");
    answer = input.text.startsWith("The owner added to this job") ? "All done." : "First part.";
  }
  else if (input.text === "What is your name?") answer = "Pebble.";
  else if (ctx.background) answer = JSON.stringify({ notify: false, title: "Checked", spoken: "Nothing new.", priority: "low" });
  on({ type: "done", text: answer, engine: bot.primary });
} };
const r = await rig(engine);
try {
  const bots = listBots(), lead = bots.find((b) => b.lead)!, specialist = bots.find((b) => !b.lead)!;
  leadId = lead.id;
  await r.hq.answer("Plain question with private words", { bot: lead.id, via: "typed", origin: { kind: "voice" } });
  let chat = records().find((x) => x.lane === "chat")!;
  assert.ok(chat, JSON.stringify(records()));
  assert.equal(chat.bot, lead.id); assert.equal(chat.ended, "finished"); assert.equal(chat.test, false);
  assert.deepEqual(chat.tools, { mcp__calc__calculate: 1 }); assert.equal(chat.input, 1000); assert.equal(chat.cached, 600);
  assert.ok(chat.ref?.startsWith(`lh-${lead.id}-`));

  const ctx = newTurnCtx(); ctx.bot = lead.id;
  const brief = { to: specialist.id, aim: "Find the name to sign the result with", scope: "Only the lead's name", given: "Nothing private", done: "The lead's name confirmed by the lead", form: "One sentence", minutes: 1 };
  const handed = read(await teamTools(ctx).find((t) => t.name === "hand_over")!.handler(brief, {}));
  assert.ok(handed.job, handed.error);
  await until(() => r.hq.team().handovers().some((j) => j.job === handed.job && j.state === "done"));
  await until(() => r.hq.turns.live(lead.id).state === "idle" && r.hq.turns.live(specialist.id).state === "idle");
  const handOver = records().find((x) => x.lane === "hand-over")!;
  assert.ok(handOver, JSON.stringify(records().map((x) => x.lane)));
  assert.equal(handOver.bot, specialist.id);
  assert.deepEqual(handOver.tools, { mcp__calc__calculate: 1 });
  const question = records().find((x) => x.lane === "question")!;
  assert.ok(question); assert.equal(question.bot, lead.id); assert.equal(question.ended, "finished");

  await r.hq.background(specialist.id, "Check for anything new", "A routine");
  assert.ok(records().some((x) => x.lane === "routine" && x.bot === specialist.id && x.ended === "finished"));

  const id = createJob("task", "Two parts", "Two parts");
  await r.hq.work(specialist.id, { id, title: "Two parts", brief: "Two parts", origin: null });
  const rounds = records().filter((x) => x.lane === "work" && x.ref === id);
  assert.deepEqual(rounds.map((x) => [x.round, x.ended]), [[1, "finished"], [2, "finished"]]);
  // B3: the work is told its real time limit at the start, and at each round how much is used and left.
  assert.equal(workInstructions.length, 2);
  for (const words of workInstructions) { assert.match(words, /up to about 30 minutes/); assert.match(words, /Time so far: \d+ of about 30 minutes used, about \d+ left\./); }
  assert.match(briefInstructions[0] ?? "", /up to 1 minute\b/);
  assert.match(briefInstructions[0] ?? "", /five questions/);

  const written = JSON.stringify(db.prepare("SELECT detail FROM audit_log WHERE event = 'turn.usage'").all());
  for (const secret of ["private words", "a private sum", "Find the name", "Two parts"]) assert.ok(!written.includes(secret), secret);
  chat = records().filter((x) => x.lane === "chat").at(-1)!;
  assert.equal(chat.lane, "chat");
} finally { await r.close(); }

// A quiet look (the finds lane) is recorded too, with the limit that stopped it.
const quietRecords = records().length;
const bot = listBots()[0];
const quiet = createQuietTurns({
  available: () => true,
  engine: () => ({ kind: "hermes", ready: async () => ({ ok: true }), async run(_b, _i, on, signal) {
    on({ type: "tool", phase: "start", id: "s", name: "mcp__web__search" });
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    on({ type: "failed", reason: "stopped", message: "Stopped." });
  } }),
  context: () => "", run: async (_b, _s, body) => body(), turn: () => null, live: () => ({ bot: bot.id, state: "idle", doing: null, since: null, steps: 0, queued: 0 }), show: () => {},
});
const limit = new AbortController();
const looking = quiet.run(bot, { id: "finds:look-1", text: "Look", test: false, choice: bot.primary, signal: limit.signal, event: () => {} });
setTimeout(() => limit.abort(new LimitStop("time")), 20);
await looking;
const look = records().slice(quietRecords).find((x) => x.lane === "finds")!;
assert.ok(look, "a quiet look leaves a record");
assert.equal(look.ended, "limit"); assert.equal(look.limit, "time"); assert.equal(look.ref, "finds:look-1");
console.log("turn records: one per engine turn, in its lane (chat, hand-over, question, routine, work rounds, finds)");

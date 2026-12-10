// Longer work on a Hermes bot is one turn under the job's own limits (the harness audit, third build, 11 December
// 2026): no "[MORE]" rounds. A long job runs to its time limit in one turn and says so; an answer still ending "[MORE]"
// from an old habit is the answer; what the owner adds is one more turn after it; "the quick version, now" stops the
// turn at once and the next one answers. Each turn has its record, and a limit's name is in it.
import "../isolate.js";
import assert from "node:assert/strict";
import { rig, until } from "./hq-api-fixture.test.js";
import type { Engine, TurnInput } from "../../src/hq/contract.js";

const { steerWork } = await import("../../src/brain/tasks.js");
const { botTurn } = await import("../../src/hq/toolbox/index.js");
const { createJob } = await import("../../src/store/jobs.js");
const { db } = await import("../../src/store/db.js");

const turns: { job: string; input: TurnInput }[] = [];
const engine: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(bot, input, on, signal) {
  const job = botTurn(bot.id, input.lane)!.turn.job_id!;
  turns.push({ job, input });
  on({ type: "usage", input: 5, output: 4, engine: bot.primary });
  if (input.text === "Long job" || input.text === "Hurry job") {
    // a long job: a tool step every 20 ms, for as long as it is let run
    let n = 0;
    while (!signal.aborted) { on({ type: "tool", phase: "start", id: `s${++n}`, name: "mcp__calc__calculate" }); on({ type: "tool", phase: "end", id: `s${n}`, name: "mcp__calc__calculate", ok: true }); await new Promise((r) => setTimeout(r, 20)); }
    on({ type: "failed", reason: "stopped", message: "Stopped." }); return;
  }
  const text = input.text === "Old habit" ? "Two options checked. [MORE]" : input.instructions.includes("He wants it now") ? "The best so far: the oak one. The finish is not chosen yet." : "Done.";
  on({ type: "done", text, engine: bot.primary });
} };
const r = await rig(engine);
const job = (id: string) => db.prepare("SELECT status, result FROM jobs WHERE id=?").get(id) as { status: string; result: string | null };
const records = (id: string) => (db.prepare("SELECT detail FROM audit_log WHERE event='turn.usage' AND ref=? ORDER BY id").all(id) as { detail: string }[]).map((x) => JSON.parse(x.detail));
const start = (title: string) => { const id = createJob("task", title, title); return { id, done: r.hq.work("tim", { id, title, brief: title, origin: null }) }; };
try {
  // A long job runs in one turn to its time limit, and says which limit and its number.
  process.env.LH_WORK_LIMIT_MS = "600";
  const long = start("Long job");
  await long.done;
  assert.equal(turns.filter((t) => t.job === long.id).length, 1, "one turn, no rounds");
  const said = JSON.parse(job(long.id).result!);
  assert.match(said.spoken, /^I stopped at this job's time limit of \d+ minutes\./);
  assert.equal(said.limit, "time");
  assert.deepEqual(records(long.id).map((x) => [x.round, x.ended, x.limit]), [[1, "limit", "time"]]);
  assert.ok(records(long.id)[0].tool_calls > 5, "its tool calls all in the one turn");
  const words = turns.find((t) => t.job === long.id)!.input.instructions;
  assert.ok(!words.includes("[MORE]") && !/small steps/i.test(words));
  assert.match(words, /Do the whole job in this turn, then give the finished result/);
  assert.match(words, /Time so far: \d+ of about \d+ minutes? used/);
  delete process.env.LH_WORK_LIMIT_MS;

  // An answer ending "[MORE]" is the answer: no second turn, and the mark is not shown.
  const old = start("Old habit");
  await old.done;
  assert.equal(turns.filter((t) => t.job === old.id).length, 1);
  assert.equal(JSON.parse(job(old.id).result!).spoken.includes("[MORE]"), false);
  assert.deepEqual(records(old.id).map((x) => [x.round, x.ended]), [[1, "finished"]]);

  // "The quick version, now": that turn stops at once, the next one is given it and answers.
  const hurry = start("Hurry job");
  await until(() => turns.some((t) => t.job === hurry.id));
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(steerWork(hurry.id, '(Tavi) He wants it now: "just tell me". Stop where you are and give him the best answer you have, saying what\'s unfinished.'), true);
  await hurry.done;
  assert.equal(job(hurry.id).status, "done");
  assert.match(JSON.parse(job(hurry.id).result!).spoken, /oak one/);
  assert.equal(JSON.parse(job(hurry.id).result!).limit, undefined);
  assert.deepEqual(records(hurry.id).map((x) => [x.round, x.ended]), [[1, "stopped"], [2, "finished"]]);
  const second = turns.filter((t) => t.job === hurry.id)[1].input;
  assert.match(second.text, /^The owner added to this job while you worked/);
  assert.match(second.instructions, /The owner added: \(Tavi\) He wants it now/);
  console.log("longer work: one turn to its time limit, [MORE] gone, added words one more turn, the quick version at once");
} finally { delete process.env.LH_WORK_LIMIT_MS; await r.close(); }

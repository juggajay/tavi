import "../isolate.js";
import assert from "node:assert/strict";
import { db } from "../../src/store/db.js";
import { LimitStop, turnRecorder, type TurnRecord } from "../../src/hq/turns/record.js";
import { parseEngineChunks } from "../../src/hq/engines/parser.js";
import { SessionParser } from "../../src/hq/engines/session-parser.js";
import type { EngineChoice } from "../../src/hq/contract.js";

// One record per engine turn: counts and names only, never words, tool inputs or file names.
const choice: EngineChoice = { provider: "anthropic", model: "made-up-model", effort: "high" };
const records = () => (db.prepare("SELECT ref, detail FROM audit_log WHERE event = 'turn.usage' ORDER BY id").all() as { ref: string | null; detail: string }[])
  .map((row) => ({ ref: row.ref, ...(JSON.parse(row.detail) as TurnRecord) }));
let clock = 1_000;
const now = () => clock;

// A turn with two tools at once, then one more after a thought, then the answer.
const one = turnRecorder({ bot: "pebble", lane: "chat", choice, test: false, ref: "job-1", now });
one.event({ type: "tool", phase: "start", id: "a", name: "mcp__files__read_file", input: { file: "Secret plan.docx", words: "private words" } });
one.event({ type: "tool", phase: "start", id: "b", name: "mcp__drawings__read_sheet", input: { sheet: "A-101" } });
clock += 40; one.event({ type: "tool", phase: "end", id: "a", name: "mcp__files__read_file", ok: true });
one.event({ type: "tool", phase: "end", id: "b", name: "mcp__drawings__read_sheet", ok: true });
one.event({ type: "thinking", delta: "now compare them" });
clock += 2_000; one.event({ type: "tool", phase: "start", id: "c", name: "mcp__files__read_file", input: { file: "Other private.xlsx" } });
clock += 10; one.event({ type: "tool", phase: "end", id: "c", name: "mcp__files__read_file", ok: true });
one.event({ type: "text", delta: "The answer is a private sentence." });
one.event({ type: "usage", input: 52_000, output: 900, cached: 40_000, engine: { ...choice, model: "made-up-model-2" } });
one.event({ type: "done", text: "The answer is a private sentence.", engine: { ...choice, model: "made-up-model-2" } });
clock += 50;
const first = one.end();
assert.equal(first.ended, "finished");
assert.equal(first.steps, 3, "two tools at once are one step, the next tool another, and the answer a third");
assert.deepEqual(first.tools, { mcp__files__read_file: 2, mcp__drawings__read_sheet: 1 });
assert.equal(first.tool_calls, 3);
assert.equal(first.input, 52_000); assert.equal(first.output, 900); assert.equal(first.cached, 40_000);
assert.equal(first.model, "made-up-model-2"); assert.equal(first.provider, "anthropic");
assert.equal(first.ms, 2_100);
const saved = records();
assert.equal(saved.length, 1);
assert.equal(saved[0].ref, "job-1");
assert.equal(saved[0].lane, "chat"); assert.equal(saved[0].bot, "pebble"); assert.equal(saved[0].test, false);
const written = JSON.stringify(db.prepare("SELECT * FROM audit_log").all());
for (const secret of ["Secret plan", "private words", "Other private", "A-101", "private sentence", "compare them"]) assert.ok(!written.includes(secret), secret);

// Several tools run one after another as one batch: no gap, nothing said between them.
const batch = turnRecorder({ bot: "tim", lane: "hand-over", choice, test: true, now });
for (const id of ["x", "y", "z"]) { batch.event({ type: "tool", phase: "start", id, name: "terminal" }); batch.event({ type: "tool", phase: "end", id, name: "terminal" }); }
batch.event({ type: "done", text: "ok", engine: choice });
const batched = batch.end();
assert.equal(batched.steps, 2);
assert.equal(batched.cached, null, "no cached count when the engine gives none");
assert.equal(batched.test, true);

// How a turn ended: a limit (and which one), the plan's limit, a refusal, a stop, a failure.
const limits = new AbortController();
const timed = turnRecorder({ bot: "tim", lane: "work", choice, test: false, round: 3, now });
limits.abort(new LimitStop("time"));
timed.event({ type: "failed", reason: "stopped", message: "Stopped." });
const t = timed.end(limits.signal);
assert.equal(t.ended, "limit"); assert.equal(t.limit, "time"); assert.equal(t.round, 3);
assert.ok(new LimitStop("usage") instanceof Error, "a limit's reason is still an error for code that reads one");
const plan = turnRecorder({ bot: "tim", lane: "chat", choice, test: false, now });
plan.event({ type: "failed", reason: "limit", message: "This service's usage limit has been reached." });
assert.deepEqual([plan.end().ended, records().at(-1)!.limit], ["limit", "plan"]);
const refused = turnRecorder({ bot: "tim", lane: "chat", choice, test: false, now });
refused.event({ type: "failed", reason: "error", message: "The model declined that request.", refused: true });
assert.equal(refused.end().ended, "refused");
const stop = new AbortController(); stop.abort();
const stopped = turnRecorder({ bot: "tim", lane: "finds", choice, test: false, now });
stopped.event({ type: "failed", reason: "stopped", message: "Stopped." });
assert.equal(stopped.end(stop.signal).ended, "stopped");
const broken = turnRecorder({ bot: "tim", lane: "routine", choice, test: false, now });
broken.event({ type: "failed", reason: "engine_down", message: "down" });
const b = broken.end();
assert.equal(b.ended, "failed"); assert.equal(b.why, "engine_down");
const told = turnRecorder({ bot: "tim", lane: "work", choice, test: false, round: 250, now });
told.event({ type: "done", text: "more [MORE]", engine: choice });
assert.deepEqual([told.end(undefined, { ended: "limit", limit: "rounds" }).limit, records().at(-1)!.ended], ["rounds", "limit"]);
const twice = turnRecorder({ bot: "tim", lane: "chat", choice, test: false, now });
twice.end(); twice.end();
assert.equal(records().filter((r) => r.bot === "tim" && r.lane === "chat").length, 3, "a record is written once");

// The engine's cached count is read when it gives one (the reply's own words for it).
const cachedReply = parseEngineChunks([`event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 100, output_tokens: 5, input_tokens_details: { cached_tokens: 80 } }, output: [] } })}\n\n`], choice);
assert.deepEqual(cachedReply.find((e) => e.type === "usage"), { type: "usage", input: 100, output: 5, cached: 80, engine: choice });
const plain = parseEngineChunks([`event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 1 }, output: [] } })}\n\n`], choice);
assert.deepEqual(plain.find((e) => e.type === "usage"), { type: "usage", input: 10, output: 1, engine: choice });
const session = new SessionParser("s", choice, 0);
const sessionEvents = session.push(`event: run.completed\ndata: ${JSON.stringify({ usage: { input_tokens: 300, output_tokens: 7, cache_read_input_tokens: 200 } })}\n\nevent: done\ndata: {}\n\n`);
assert.deepEqual(sessionEvents.find((e) => e.type === "usage"), { type: "usage", input: 300, output: 7, cached: 200, engine: choice });
console.log("turn records: counts and names only, steps estimated, cached when given, and how each turn ended");

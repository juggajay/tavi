import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { db } from "../../src/store/db.js";
import type { TurnRecord } from "../../src/hq/turns/record.js";

// scripts/turn-usage.mjs on made-up records: a plain summary per bot, lane and model for a date range.
const add = (ts: string, ref: string, r: Partial<TurnRecord>) => db.prepare("INSERT INTO audit_log (ts, actor, event, ref, detail) VALUES (?, 'system', 'turn.usage', ?, ?)").run(ts, ref, JSON.stringify({
  bot: "pebble", lane: "chat", provider: "anthropic", model: "model-a", effort: "high", input: 0, output: 0, cached: null, steps: 1, tools: {}, tool_calls: 0, ms: 1000, ended: "finished", test: false, ...r,
}));
add("2026-11-20T03:00:00.000Z", "old", { input: 999_999 }); // outside the range
add("2026-12-02T03:00:00.000Z", "c1", { input: 40_000, output: 500, cached: 30_000, steps: 3, tools: { "mcp__files__read_file": 2, "mcp__show__show_page": 1 }, tool_calls: 3, ms: 4000 });
add("2026-12-02T04:00:00.000Z", "c2", { input: 60_000, output: 700, cached: 50_000, steps: 2, tools: { "mcp__files__read_file": 1 }, tool_calls: 1, ms: 6000 });
add("2026-12-03T04:00:00.000Z", "c3", { input: 50_000, output: 600, cached: null, steps: 1, ms: 5000 });
add("2026-12-03T05:00:00.000Z", "job-1", { lane: "work", round: 1, input: 100_000, output: 2000, steps: 6, tools: { "mcp__model__show_model": 4 }, tool_calls: 4, ms: 60_000 });
add("2026-12-03T05:05:00.000Z", "job-1", { lane: "work", round: 2, input: 120_000, output: 2000, steps: 4, tools: { "mcp__model__show_model": 2 }, tool_calls: 2, ms: 50_000, ended: "limit", limit: "time" });
add("2026-12-04T05:00:00.000Z", "t1", { bot: "tim", provider: "openai-codex", model: "model-b", input: 30_000, output: 300, ended: "limit", limit: "plan" });
add("2026-12-04T06:00:00.000Z", "t2", { bot: "tim", provider: "openai-codex", model: "model-b", lane: "hand-over", input: 70_000, output: 800, ended: "limit", limit: "stall" });
add("2026-12-04T07:00:00.000Z", "x", { bot: "tim", provider: "openai-codex", model: "model-b", ended: "refused" });
add("2026-12-05T07:00:00.000Z", "test-1", { test: true, input: 5, lane: "chat" });
db.prepare("INSERT INTO audit_log (ts, actor, event, ref, detail) VALUES (?, 'system', 'other.thing', NULL, '{}')").run("2026-12-03T00:00:00.000Z");
// The bots' problem reports (report_problem) are listed too: one row a day for each bot, kind and tool, with a count.
const problem = (ts: string, count: number) => db.prepare("INSERT INTO audit_log (ts, actor, event, ref, detail) VALUES (?, 'system', 'problem.reported', ?, ?)").run(ts, ts.slice(0, 10) + "|tim|tool_failed|render_model", JSON.stringify({ bot: "tim", kind: "tool_failed", tool: "render_model", detail: "Timed out.", count, day: ts.slice(0, 10), first: ts, last: ts }));
problem("2026-12-02T01:00:00.000Z", 3); problem("2026-12-03T01:00:00.000Z", 1);

const run = (...args: string[]) => execFileSync(process.execPath, ["scripts/turn-usage.mjs", TEST_DIR, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const out = run("--from", "2026-12-01", "--to", "2026-12-07");
if (process.env.SHOW) console.log(out);
assert.match(out, /8 turns/);
assert.match(out, /pebble\s+chat\s+anthropic model-a/);
assert.match(out, /turns 3/);
assert.match(out, /input median 50,000, total 150,000/);
assert.match(out, /cached median 40,000, total 80,000 \(2 of 3 turns reported it\)/);
assert.match(out, /steps median 2/);
assert.match(out, /pebble\s+work\s+anthropic model-a/);
assert.match(out, /Longer work: 1 job, rounds per job median 2, most 2/);
assert.match(out, /mcp__model__show_model 6/);
assert.ok(out.indexOf("mcp__model__show_model 6") < out.indexOf("mcp__files__read_file 3"), "tools are listed most used first");
assert.match(out, /Stopped at a limit: plan 1, stall 1, time 1/);
assert.match(out, /Ended: finished 4, limit 3, refused 1/);
assert.ok(!out.includes("999,999"), "records outside the range are left out");
assert.match(out, /tim: tool_failed \(render_model\), on 2 days, 4 times/);
const tests = run("--from", "2026-12-01", "--to", "2026-12-07", "--test");
assert.match(tests, /1 turn\b/);
assert.match(tests, /test turns only/);
const json = JSON.parse(run("--from", "2026-12-01", "--to", "2026-12-07", "--json"));
assert.equal(json.turns, 8);
assert.equal(json.groups.find((g: { bot: string; lane: string }) => g.bot === "tim" && g.lane === "hand-over").turns, 1);
assert.deepEqual(json.limits, { plan: 1, stall: 1, time: 1 });
assert.throws(() => run("--from", "December"), /YYYY-MM-DD/);
const empty = run("--from", "2025-01-01", "--to", "2025-01-02");
assert.match(empty, /No turns recorded/);
console.log("turn usage summary: per bot, lane and model, medians and totals, top tools and limit stops");

import "../isolate.js";
import assert from "node:assert/strict";
import { mock } from "node:test";
import { db } from "../../src/store/db.js";
import { newTurnCtx } from "../../src/brain/turn.js";
import { createBot } from "../../src/hq/bots.js";
import { saveCard } from "../../src/hq/cards/index.js";
import { listedTools, toolsFor } from "../../src/hq/toolbox/tools.js";
import { listProblems, problemsThisWeek } from "../../src/store/problems.js";
import { fakeAccountProtection } from "../fake-hermes.js";

// report_problem (the harness audit of 9 December 2026, part B6): one tool every bot has, to say its setup stopped it or
// made the work worse. It records the report, fixes nothing and never interrupts the owner.
fakeAccountProtection();
const lead = createBot({ id: "lead", name: "Lead", servers: "all", lead: true });
createBot({ id: "narrow", name: "Narrow" });
saveCard("narrow", { version: 1, purpose: "A narrow job", notFor: "Anything else", handsBack: "An answer", example: null, given: "A brief", servers: ["team"], stopAndAsk: "When unsure", choice: lead.primary, fallbacks: [], computer: false, trials: [], privateInfo: "none" }, "owner", "A narrow bot.");
for (const bot of ["lead", "narrow"]) assert.ok(listedTools("team", bot).some((t) => t.name === "report_problem"), bot);
const tool = listedTools("team", "lead").find((t) => t.name === "report_problem")!;
assert.match(tool.description, /fixes nothing/);
assert.match(tool.description, /never tell the owner to contact a developer/i);

const call = async (bot: string, args: Record<string, unknown>, test = false) => {
  const ctx = newTurnCtx(); ctx.bot = bot; ctx.test = test; ctx.turn.bot = bot;
  const report = toolsFor(ctx, "team").find((t) => t.name === "report_problem")!;
  const text = ((await report.handler(args, {})).content[0] as { text: string }).text;
  try { return JSON.parse(text); } catch { return { text }; }
};
const rows = () => (db.prepare("SELECT ts, ref, detail FROM audit_log WHERE event = 'problem.reported' ORDER BY id").all() as { ts: string; ref: string; detail: string }[]).map((r) => ({ ...r, ...JSON.parse(r.detail) }));
const notificationsBefore = (db.prepare("SELECT COUNT(*) n FROM notifications").get() as { n: number }).n;

mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-09T01:00:00Z") });
try {
  // A test turn records nothing, as other writing tools.
  assert.match((await call("lead", { kind: "tool_failed", tool: "render_model", detail: "It timed out twice." }, true)).text, /nothing was saved/);
  assert.equal(rows().length, 0);

  const first = await call("lead", { kind: "tool_failed", tool: "render_model", detail: "It timed out twice with a plain model." });
  assert.equal(typeof first.said, "string");
  assert.ok(first.said.split(/(?<=\.)\s/).length <= 2 && !first.said.includes("\n"), "one line");
  assert.match(first.said, /fixes nothing/i);
  await call("lead", { kind: "tool_failed", tool: "render_model", detail: "Timed out again." });
  assert.equal(rows().length, 1, "the same kind, tool and bot are counted once a day");
  assert.equal(rows()[0].count, 2);
  assert.equal(rows()[0].detail, "Timed out again.", "the newest words are kept");
  await call("lead", { kind: "missing_tool", detail: "No way to rotate a sheet." });
  await call("narrow", { kind: "tool_failed", tool: "render_model", detail: "It timed out." });
  assert.equal(rows().length, 3);
  // Private words never reach the record: what the private-words filter refuses is left out.
  await call("narrow", { kind: "sign_in_broken", tool: "browser_vault", detail: "The saved login for jo@example.com was refused." });
  const signIn = rows().at(-1)!;
  assert.ok(!JSON.stringify(signIn).includes("example.com"));
  assert.match(signIn.detail, /left out/);
  // Checked inputs: a known kind, at most 1000 characters.
  assert.ok((await call("lead", { kind: "broken", detail: "x" })).error);
  assert.ok((await call("lead", { kind: "other", detail: "x".repeat(1001) })).error);
  // Next day, a new row.
  mock.timers.tick(24 * 3600_000);
  await call("lead", { kind: "tool_failed", tool: "render_model", detail: "Still timing out." });
  assert.equal(rows().length, 5);
  assert.equal(problemsThisWeek(), 4, "distinct kind, tool and bot this week");
  const list = listProblems();
  assert.equal(list.length, 4);
  const render = list.find((p) => p.bot === "lead" && p.tool === "render_model")!;
  assert.deepEqual([render.days, render.count, render.detail], [2, 3, "Still timing out."]);
  assert.equal(render.name, "Lead");
  mock.timers.tick(8 * 24 * 3600_000);
  assert.equal(problemsThisWeek(), 0, "only this week's are counted");
} finally { mock.timers.reset(); }
// It never interrupts the owner: nothing is queued to tell him.
assert.equal((db.prepare("SELECT COUNT(*) n FROM notifications").get() as { n: number }).n, notificationsBefore);
console.log("report_problem: every bot has it; recorded once a day with a count, private words left out, nothing fixed, nobody interrupted");

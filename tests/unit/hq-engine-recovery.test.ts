import "../isolate.js";
import assert from "node:assert/strict";
import { fakeAccountProtection, fakeHermes, scripts, frame } from "../fake-hermes.js";
import { createBot, DEFAULT_CHOICES } from "../../src/hq/bots.js";
import { HermesEngine } from "../../src/hq/engines/hermes.js";
import { SessionParser } from "../../src/hq/engines/session-parser.js";
import { updateSettings } from "../../src/store/settings.js";
import type { EngineEvent } from "../../src/hq/contract.js";

fakeAccountProtection();
const guard = { level: () => "open" as const } as any;
for (const route of ["sessions", "responses"]) {
  updateSettings({ "engine.route": route }, "local");
  for (const completed of [false, true]) {
    const bot = createBot({ id: `${route}-${completed}`, name: "Example Bot", fallbacks: [DEFAULT_CHOICES.openai] });
    const tool = frame("response.output_item.added", { item: { type: "function_call", call_id: "example", name: "write_file", arguments: "{}" } })
      + (completed ? frame("response.output_item.done", { item: { type: "function_call_output", call_id: "example", output: "{}" } }) : "");
    const gateway = await fakeHermes({ reply: (_body, index) => ({ script: index === 0 ? tool + scripts.limit : scripts.plain }) });
    try {
      const events: EngineEvent[] = [];
      const engine = new HermesEngine({ guard, gatewayUrl: () => gateway.url, firstByteMs: 1000 });
      await engine.run(bot, { text: "Save an example once", instructions: "", conversation: bot.id, choice: bot.primary }, e => events.push(e), new AbortController().signal);
      assert.equal(gateway.requests.filter(r => r.path.endsWith("/chat/stream") || r.path.endsWith("/v1/responses")).length, 1, "no replay after a tool starts, including one that never completes");
      assert.ok(events.some(e => e.type === "failed" && e.reason === "limit"));
    } finally { await gateway.close(); }
  }
  for (const deadline of [false, true]) {
    const bot = createBot({ id: `${route}-stall-${deadline}`, name: "Example Bot", fallbacks: [] });
    const gateway = await fakeHermes({ script: frame("response.output_text.delta", { delta: "Example words" }), holdOpen: true,
      ...(deadline ? { chunkBytes: 2, delayMs: 15 } : {}) });
    const controller = new AbortController();
    const watchdog = setTimeout(() => controller.abort(), 2000);
    try {
      const events: EngineEvent[] = [];
      const engine = new HermesEngine({ guard, gatewayUrl: () => gateway.url, firstByteMs: 500, inactivityMs: 80, turnTimeoutMs: deadline ? 180 : 1500, stopWaitMs: 10 });
      const began = Date.now();
      await engine.run(bot, { text: "Answer an example", instructions: "", conversation: bot.id, choice: bot.primary }, e => events.push(e), controller.signal);
      assert.equal(controller.signal.aborted, false, deadline ? "a busy stream still has a total deadline" : "silence after the first bytes has a timeout");
      if (deadline) assert.ok(Date.now() - began >= 130, "incoming bytes reset the shorter inactivity timer");
      assert.ok(events.some(e => e.type === "failed" && e.reason === "engine_down"));
    } finally { clearTimeout(watchdog); controller.abort(); await gateway.close(); }
  }
}

const sessionFrame = (event: string) => `event: ${event}\ndata: ${JSON.stringify({ run_id: "example-run", tool_name: "write_file" })}\n\n`;
for (const ending of ["run.failed", "run.cancelled", "run.interrupted", "error", "missing", "run.completed"]) {
  const parser = new SessionParser("example-session", DEFAULT_CHOICES.anthropic, Date.now());
  const events = parser.push(sessionFrame("tool.started") + sessionFrame(ending) + sessionFrame("done"));
  const end = events.find(e => e.type === "tool" && e.phase === "end");
  assert.equal(end?.type === "tool" && end.ok, ending === "run.completed", `unfinished tools reflect ${ending}`);
}

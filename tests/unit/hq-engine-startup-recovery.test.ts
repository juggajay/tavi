import "../isolate.js";
import assert from "node:assert/strict";
import { fakeAccountProtection } from "../fake-hermes.js";
import { createBot } from "../../src/hq/bots.js";
import { HermesEngine } from "../../src/hq/engines/hermes.js";
import { db } from "../../src/store/db.js";

fakeAccountProtection();
const bot = createBot({ id: "example-start", name: "Example Bot" });
const originalFetch = globalThis.fetch;
let healthy = false, starts = 0;
let level = "open";
globalThis.fetch = async url => String(url).endsWith("/health")
  ? new Response("{}", { status: healthy ? 200 : 503 })
  : new Response(JSON.stringify({ providers: [{ slug: bot.primary.provider, authenticated: true }] }));
const engine = new HermesEngine({ guard: { level: () => level, async startProcess() { starts++; }, async stopProcess() {},
  async makeTeam() {}, async writeTeamFile() {} } as any, startupMs: 15, pollMs: 2, retryMs: 80 });
try {
  const result = await engine.ensureTeam();
  assert.equal(result.ok, false);
  const unavailable = await engine.ready(bot);
  assert.match(unavailable.why ?? "", /did not start in time/, "the timeout reason survives readiness checks");
  assert.ok((engine as any).quietTimer, "a timeout schedules recovery");
  level = "paused";
  healthy = true;
  await new Promise(resolve => setTimeout(resolve, 110));
  assert.equal(starts, 1, "the retry respects the safety switch");
  level = "open";
  const until = Date.now() + 2000;
  while ((db.prepare("SELECT value FROM settings WHERE key='team:restart-needed'").get() as any)?.value !== "no") {
    assert.ok(Date.now() < until, "recovery finishes without another owner request");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(starts, 2);
  assert.equal((await engine.ready(bot)).ok, true);
} finally {
  clearTimeout((engine as any).quietTimer);
  globalThis.fetch = originalFetch;
}

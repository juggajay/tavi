import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GuardClient } from "../../src/hq/guardClient.js";
import { HermesEngine, type HermesMcpServers } from "../../src/hq/engines/hermes.js";
import type { Bot, SafetyLevel } from "../../src/hq/contract.js";
import { fakeHermes, fakeAccountProtection } from "../fake-hermes.js";

// The engine's program can be running and yet not answering: it starts, cannot take its port, gives the port up
// for good and stays alive. Asking the guard to start a program that is already running changes nothing, so the
// app's "try again" never brought the engine back and every bot stayed off until the whole app was restarted.
// An engine that is not answering is stopped first, and then started.
fakeAccountProtection();
const level: SafetyLevel = "open";
const relay = "b".repeat(64);
const secretPath = path.join(TEST_DIR, "relay-parked");
writeFileSync(secretPath, relay);
const calls: string[] = [];
const gateway = await fakeHermes();
gateway.options.health = false; // running, not answering
let running = true;
const guardServer = createServer(async (req, res) => {
  for await (const _ of req) { /* read the body */ }
  const url = req.url || "";
  calls.push(`${req.method} ${url}`);
  res.setHeader("Content-Type", "application/json");
  if (url === "/state") { res.end(JSON.stringify({ level })); return; }
  if (url.endsWith("/procs/gateway/stop")) running = false;
  // Only a start from stopped gives a fresh engine that takes its port; a start while running changes nothing.
  if (url.endsWith("/procs/gateway/start")) { if (!running) gateway.options.health = true; running = true; }
  res.end("{}");
});
await new Promise<void>((resolve) => guardServer.listen(0, "127.0.0.1", resolve));
const address = guardServer.address();
assert.ok(address && typeof address !== "string");
const guard = new GuardClient({ baseUrl: `http://127.0.0.1:${address.port}`, secretPath, watch: false });
const mcp: HermesMcpServers = (id, o) => Object.fromEntries(o.servers.map((name) => [name, { url: `${o.baseUrl}/bots/${id}/${name}`, headers: { Authorization: `Bearer ${o.token}` }, timeout: 600, connect_timeout: 30 }]));
const engine = new HermesEngine({ guard, busy: () => false, teamGatewayUrl: gateway.url, gatewayUrl: (bot: Bot) => `${gateway.url}/p/${bot.id}`, toolboxBaseUrl: "http://172.22.160.1:3090",
  allServers: ["drawings", "calc"], hermesMcpServers: mcp, startupMs: 400, pollMs: 5, retryMs: 20, requestTimeoutMs: 50 });
try {
  await guard.state();
  const result = await engine.ensureTeam();
  const stop = calls.findIndex((c) => c.endsWith("/procs/gateway/stop")), start = calls.findIndex((c) => c.endsWith("/procs/gateway/start"));
  assert.ok(stop >= 0, "an engine that is running but not answering is stopped");
  assert.ok(start > stop, "and started after it has stopped");
  assert.equal(result.ok, true, "the engine answers after its fresh start");

  // The time the app waits for the engine to answer covers a slow start: the real engine has taken 99 seconds,
  // and at 90 the app moved on to the next bot's screen check, which then held the engine's port as it tried to take it.
  const source = readFileSync("src/hq/engines/hermes.ts", "utf8");
  const wait = Number(/this\.options\.startupMs \?\? ([\d_]+)/.exec(source)?.[1].replaceAll("_", ""));
  assert.ok(wait >= 180_000 && wait <= 300_000, `the app waits 3 to 5 minutes for the engine, not ${wait} ms`);
  console.log("Engine: one that is running but not answering is stopped and started again; a slow start is waited for.");
} finally {
  guardServer.closeAllConnections();
  guardServer.close(); await gateway.close();
}

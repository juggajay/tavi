// The bots' toolbox answers a refused connection so the engine keeps trying, except for a key that is truly wrong or
// missing. Hermes 1.0 parks a tool server that answers 401 or 403 when connecting and never tries it again until its
// key changes or the engine restarts (tools/mcp/errors.py McpCredentialsRejectedError; 0.23.5 parks too, then looks
// again after five minutes): a refusal that is only about now (the safety switch, no request open, a work profile not in
// use) must not cost a bot its tools for the rest of the day. Each is still refused exactly as before. Made-up bots.
import "../isolate.js";
import assert from "node:assert/strict";
import { startToolbox, type SafetyLevel } from "../../src/hq/toolbox/index.js";
import { toolboxAccess } from "../../src/hq/toolbox/access.js";
import { twinName, twinSecret } from "../../src/hq/toolbox/lanes.js";
import { createBot, toolboxToken, removeBot } from "../../src/hq/bots.js";
import { fakeAccountProtection } from "../fake-hermes.js";

fakeAccountProtection();
let safety: SafetyLevel = "open";
const keys = new Map([["sprout", "made-up-sprout-key"], ["w-0123456789abcdef0123", "made-up-twin-key"]]);
let inUse = new Set(["sprout", "w-0123456789abcdef0123"]);
const toolbox = await startToolbox({
  host: "127.0.0.1", port: 0, level: () => safety,
  tokenFor: (address) => keys.get(address) ?? null,
  resolveAddress: (address) => (inUse.has(address) ? { bot: "sprout", lane: address === "sprout" ? "chat" : "work" } : null),
});
const post = (address: string, key: string | null, method = "initialize", params: unknown = {}) => fetch(`${toolbox.baseUrl}/mcp/${address}/calc`, {
  method: "POST", headers: { "Content-Type": "application/json", ...(key === null ? {} : { Authorization: `Bearer ${key}` }) },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
});

try {
  // a key that is truly wrong or missing, or an address nobody has: 401, as before
  for (const [address, key] of [["sprout", null], ["sprout", "wrong"], ["sprout", "made-up-twin-key"], ["nobody", "made-up-sprout-key"], ["nobody", null]] as const) {
    const r = await post(address, key);
    assert.equal(r.status, 401, `${address} with ${key}`);
    await r.text();
  }
  // the right key, the profile in use: served
  assert.equal((await post("sprout", "made-up-sprout-key")).status, 200);
  assert.equal((await post("w-0123456789abcdef0123", "made-up-twin-key")).status, 200);

  // the right key for a profile that is not in use just now: 503 and why, never 401; the wrong key there is still 401
  inUse = new Set(["sprout"]);
  {
    const r = await post("w-0123456789abcdef0123", "made-up-twin-key");
    assert.equal(r.status, 503);
    const body = await r.json() as { error: { message: string } };
    assert.match(body.error.message, /not in use just now/);
    assert.equal((await post("w-0123456789abcdef0123", "wrong")).status, 401);
  }
  inUse = new Set(["sprout", "w-0123456789abcdef0123"]);

  // the safety switch on: the tools are still listed (never 401 or 403), and every call is refused at the tool, as before
  for (const level of ["paused", "walled", "killed"] as const) {
    safety = level;
    for (const method of ["initialize", "tools/list", "ping"]) assert.equal((await post("sprout", "made-up-sprout-key", method)).status, 200, `${level}: ${method}`);
    const r = await post("sprout", "made-up-sprout-key", "tools/call", { name: "calculate", arguments: {} });
    assert.equal(r.status, 200);
    const reply = await r.json() as { result: { isError: boolean; content: { text: string }[] } };
    assert.equal(reply.result.isError, true);
    assert.equal(reply.result.content[0].text, `The safety switch is on (${level}), so nothing was done.`);
  }
  safety = "open";
  // no request open for the bot: refused at the tool, as before
  {
    const r = await post("sprout", "made-up-sprout-key", "tools/call", { name: "calculate", arguments: {} });
    assert.equal(r.status, 200);
    const reply = await r.json() as { result: { isError: boolean; content: { text: string }[] } };
    assert.deepEqual([reply.result.isError, reply.result.content[0].text], [true, "No request is in progress, so nothing was done."]);
  }

  // whose key an address is, and whether it is in use: a work twin keeps its key while its bot is on the team, whatever
  // engine the bot is on now; it is in use only on the engine that has work twins
  {
    const hermes = createBot({ id: "fern", name: "Fern" });
    const builtin = createBot({ id: "moss", name: "Moss", engine: "builtin" });
    const twinKey = twinSecret("moss", "toolbox-token", true)!;
    twinSecret("fern", "toolbox-token", true);
    assert.deepEqual([toolboxAccess("fern").token, toolboxAccess("fern").target?.lane], [toolboxToken("fern"), "chat"]);
    assert.deepEqual([toolboxAccess(twinName("fern")).token, toolboxAccess(twinName("fern")).target?.lane], [twinSecret("fern", "toolbox-token"), "work"]);
    assert.deepEqual([toolboxAccess(twinName("moss")).token, toolboxAccess(twinName("moss")).target], [twinKey, null], "a built-in bot's twin: its key, not in use");
    assert.deepEqual(toolboxAccess("nobody"), { token: null, target: null });
    assert.deepEqual(toolboxAccess(twinName("nobody")), { token: null, target: null });
    removeBot(builtin.id);
    assert.deepEqual(toolboxAccess(twinName("moss")), { token: null, target: null }, "a bot taken off the team: no key at all");
    void hermes;
  }
} finally { await toolbox.close(); }
console.log("Toolbox: a wrong or missing key is 401; the right key for a profile not in use is 503 with why; the safety switch and no open request are refused at the tool, the tools still listed.");

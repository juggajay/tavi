// A drawing's one-time address is served only on the toolbox listener (the address bots reach). The app's own port, the
// one the phone and desktop use, has no such route: a real address sent there is neither served nor spent, and it still
// works on the toolbox afterwards. The team here runs against the test guard and engine (hq-api-fixture), never the PC's.
import "../isolate.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rig } from "./hq-api-fixture.test.js";
import { startGateway } from "../gateway.js";

process.env.LH_V3 = "1";
const r = await rig();
const gw = await startGateway({ seed: false });
let code = 1;
try {
  const { createBot, toolboxToken } = await import("../../src/hq/bots.js");
  const { beginBotTurn, endBotTurn } = await import("../../src/hq/toolbox/index.js");
  const { noteRequester } = await import("../../src/hq/turns/requester.js");
  createBot({ id: "drafter", name: "Drafter", computer: true });
  const toolbox = r.hq.trialState().toolboxAddress!;
  assert.ok(toolbox && !toolbox.endsWith(`:${gw.port}`), "the toolbox listens apart from the app");
  const job = `lh-drafter-${randomUUID()}`;
  noteRequester(job, true);
  beginBotTurn("drafter", { job_id: job, origin: null, test: false, background: false });
  const reply = await fetch(`${toolbox}/mcp/drafter/drawings`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${toolboxToken("drafter")}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "bring_in_drawing", arguments: { name: "A-101.pdf", drawing_set: "Lot 12", page: "https://plans.example.com/jobs/12", site: "Example Plans" } } }),
  });
  const run = JSON.parse((await reply.json()).result.content[0].text).run_once as string;
  const address = /"(http:[^"]+)"$/.exec(run)![1];
  assert.ok(address.startsWith(`${toolbox}/bring-in/drafter/`), address);
  const route = new URL(address).pathname;
  for (const [method, headers] of [["POST", {}], ["POST", { Origin: gw.base }], ["GET", {}], ["PUT", { Origin: gw.base }]] as const) {
    const res = await fetch(gw.base + route, { method, headers, ...(method === "GET" ? {} : { body: "A plain note, not a drawing." }) });
    const text = await res.text();
    assert.notEqual(res.status, 200, `${method} on the app's port`);
    assert.ok(!/Received|not a PDF|nothing was taken|That address is not open/.test(text), `${method} on the app's port never reaches the route`);
  }
  // Still open on the toolbox: the app's port neither served it nor spent it.
  const there = await fetch(address, { method: "POST", body: "A plain note, not a drawing." });
  assert.equal(there.status, 415);
  assert.match(await there.text(), /^That is not a PDF/);
  endBotTurn("drafter");
  code = 0;
  console.log("bring-in public port: the address works only on the toolbox listener: ok");
} catch (error) { console.error(error); }
finally { await r.close(); await gw.stop(code); }

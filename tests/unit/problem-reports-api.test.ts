import "../isolate.js";
import assert from "node:assert/strict";
import { rig } from "./hq-api-fixture.test.js";
import { newTurnCtx } from "../../src/brain/turn.js";
import { toolsFor } from "../../src/hq/toolbox/tools.js";

// The desktop reads the bots' problem reports through the team's own routes: a weekly count with the state, and the
// plain list. Both are read only.
const r = await rig();
try {
  assert.equal((await r.request("/state")).data.problems, 0);
  const ctx = newTurnCtx(); ctx.bot = "pebble"; ctx.turn.bot = "pebble";
  const report = toolsFor(ctx, "team").find((t) => t.name === "report_problem")!;
  await report.handler({ kind: "wrong_result", tool: "cut_list", detail: "Two parts came out the same length when they should differ." }, {});
  const state = await r.request("/state");
  assert.equal(state.data.problems, 1);
  const listed = await r.request("/problems", "GET", undefined, true);
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.data.problems.map((p: { name: string; kind: string; tool: string; count: number }) => [p.name, p.kind, p.tool, p.count]), [["Pebble", "wrong_result", "cut_list", 1]]);
  assert.equal((await r.request("/problems", "POST", {})).status, 404, "the list cannot be changed from outside");
  console.log("problem reports: the weekly count comes with the state and the plain list is read only");
} finally { await r.close(); }

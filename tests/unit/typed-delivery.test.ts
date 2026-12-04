import "../isolate.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { db } from "../../src/store/db.js";
import { createJob, failJob } from "../../src/store/jobs.js";
import { logConversation, audit } from "../../src/store/log.js";
import { appendRow, rowsOf } from "../../src/hq/rows.js";
import { TYPED_MAX, TYPED_TOO_LONG } from "../../src/shared/typed.js";
import { tryFastPath } from "../../src/gateway/fastpath.js";
import { clients, toAll } from "../../src/gateway/clients.js";
import { bus } from "../../src/events.js";

// Evaluate the registered production listener without starting the application.
const source = readFileSync(process.env.TYPED_HANDLER_SOURCE ?? "src/gateway/server.ts", "utf8");
const start = source.indexOf('ws.on("message", async (raw) => {');
const end = source.indexOf('\n  });\n  ws.on("close"', start);
assert.ok(start >= 0 && end > start);
const code = transformSync(`(${source.slice(start, end).replace(/^ws\.on\("message", /, "")}\n})`, { loader: "ts", target: "es2022" }).code;
const countJobs = () => Number((db.prepare("SELECT COUNT(*) n FROM jobs").get() as { n: number }).n);
function fixture(extra: Record<string, unknown> = {}) {
  const replies: any[] = [], asks: any[] = [];
  const ws = { readyState: 1, send: (raw: string) => replies.push(JSON.parse(raw)) };
  const me = { v: 2 as const, kind: "phone" as const, id: "made-up-phone", connectedAt: 0, screen: null };
  const bot = { id: "made-up-bot", generation: 1 };
  const handler = runInNewContext(code, {
    me, ws, Error, process: { env: { LH_V3: "1" } },
    hq: { seen() {}, pick: (_text: string, id?: string) => {
      if (id && id !== bot.id) throw new Error("That bot is no longer on the team.");
      return { bot };
    }, publish: (m: unknown) => replies.push(m) },
    createJob, failJob, logConversation, audit, db, appendRow, TYPED_MAX, TYPED_TOO_LONG,
    remember() {}, tryFastPath: async () => null, table: { wants: () => false },
    buildContext: () => "Made-up context", describeScreen: () => "", RECENT: "", toAll,
    askBrain: async (ask: unknown) => { asks.push(ask); }, ...extra,
  });
  return { replies, asks, ws, me, send: (text: string, request_id: string, bot?: string) => handler(Buffer.from(JSON.stringify({ type: "typed", text, request_id, bot }))) };
}

const oversize = fixture(), before = countJobs();
await oversize.send("A".repeat(TYPED_MAX) + " Keep the final instruction.", "made-up-long");
assert.equal(oversize.asks.length, 0, "Oversize input must be rejected before starting any work.");
assert.equal(countJobs(), before);
assert.deepEqual(oversize.replies, [{ type: "typed_delivery", request_id: "made-up-long", status: "rejected", message: TYPED_TOO_LONG }]);

const boundary = fixture(), text = "A".repeat(TYPED_MAX - 28) + " Keep the final instruction.";
assert.equal(text.length, TYPED_MAX);
await boundary.send(text, "made-up-boundary");
assert.equal(boundary.asks[0].said, text);
assert.equal(boundary.asks[0].bot, "made-up-bot");
assert.equal(boundary.replies[0].status, "accepted");

const stale = fixture(), jobsBeforeStale = countJobs();
await stale.send("Read the blue note", "made-up-stale", "made-up-removed");
assert.equal(countJobs(), jobsBeforeStale, "A removed recipient must not leave a queued job.");
assert.equal(stale.asks.length, 0);
assert.equal(stale.replies[0].request_id, "made-up-stale");
assert.equal(stale.replies[0].status, "rejected");
assert.match(stale.replies[0].message, /no longer on the team/);

for (const problem of ["sync", "async"]) {
  const failed = fixture({ tryFastPath: problem === "sync" ? () => { throw new Error("Made-up failure"); } : async () => { throw new Error("Made-up failure"); } });
  await failed.send("Read the green note", `made-up-${problem}`);
  assert.equal(failed.replies[0].status, "rejected");
  const job = db.prepare("SELECT status FROM jobs ORDER BY rowid DESC LIMIT 1").get() as { status: string };
  assert.equal(job.status, "failed", "A callback failure must settle its work.");
}

const fast = fixture({ tryFastPath }), surfaces: string[] = [];
clients.set(fast.ws as never, fast.me);
const surface = (m: { cmd: { cmd: string } }) => surfaces.push(m.cmd.cmd);
bus.on("surface", surface);
try {
  await fast.send("let me draw it", "made-up-fast");
  assert.deepEqual(surfaces, ["pad"]);
  const saved = rowsOf("made-up-bot", 1);
  assert.equal(saved.length, 2);
  assert.deepEqual(saved.map(r => r.body.kind === "message" ? [r.body.from, r.body.text] : null), [["owner", "let me draw it"], ["bot", "Go ahead, draw it."]]);
  assert.equal(fast.replies.filter(m => m.type === "hq_row").length, 2);
  assert.ok(fast.replies.some(m => m.type === "typed_delivery" && m.request_id === "made-up-fast" && m.status === "accepted"));
  assert.equal(fast.asks.length, 0);
} finally { clients.clear(); bus.off("surface", surface); }
console.log("PASS typed size limit, recipient validation, caught failures, quick-command rows and receipts");

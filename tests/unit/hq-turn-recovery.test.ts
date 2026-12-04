import "../isolate.js";
import assert from "node:assert/strict";
import { mock } from "node:test";
import { createTurns, type TurnDeps, type Ask } from "../../src/hq/turns/index.js";
import { rowsOf } from "../../src/hq/rows.js";
import { db } from "../../src/store/db.js";
import { registerOperation, requestOperationApproval, decide } from "../../src/broker/broker.js";
import { Hq } from "../../src/hq/hq.js";
import { GuardClient } from "../../src/hq/guardClient.js";
import { createBot } from "../../src/hq/bots.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import type { Bot, Engine, TurnInput } from "../../src/hq/contract.js";

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean) {
  const end = Date.now() + 3000;
  while (!check()) { assert.ok(Date.now() < end, "the expected turn finishes"); await delay(2); }
}
const makeBot = (id: string): Bot => ({ id, name: "Example Bot", role: "Help", soul: "", look: { shape: "circle", colour: "blue" }, engine: "hermes",
  primary: { provider: "anthropic", model: "example-model" }, fallbacks: [], servers: "all", computer: false, voice: "ash",
  box: { user: null, display: null, vncPort: null, cdpPort: null }, generation: 0, lead: true, createdAt: "2026-01-01T00:00:00.000Z" });
function deps(bot: Bot, engine: Engine, begin: TurnDeps["beginBotTurn"] = () => {}): TurnDeps {
  return { getBot: id => id === bot.id ? bot : null, engineFor: () => engine, chatOnlyEngine: () => engine,
    level: () => "open", beginBotTurn: begin, endBotTurn() {}, noteBuiltinTool() {} };
}
const ask = (text: string, extra: Partial<Ask> = {}): Ask => ({ text, via: "typed", origin: null, ...extra });

// Replace a queue with just the durable records. Started tool work is never replayed.
{
  const bot = makeBot("example-queue");
  let started = false;
  const held: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(_b, _i, on, signal) {
    on({ type: "tool", phase: "start", id: "example-step", name: "write_file" });
    on({ type: "text", delta: "Example partial answer" }); started = true;
    await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
  } };
  const before = createTurns(deps(bot, held));
  before.ask(bot.id, ask("Example active"));
  await until(() => started);
  const second = before.ask(bot.id, ask("Example second", { images: ["example-image"], given_items: ["example-item"], background: true }));
  before.ask(bot.id, ask("Example third"));
  assert.equal(second.position, 1);
  assert.ok(rowsOf(bot.id, 0).some(r => r.body.kind === "message" && r.body.text === "Example second"), "accepted words are saved before execution");
  const calls: TurnInput[] = [];
  const replacement: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(b, input, on) {
    calls.push(input); on({ type: "done", text: "Example answer", engine: b.primary });
  } };
  const after = createTurns(deps(bot, replacement));
  try {
    assert.equal(after.live(bot.id).queued, 2);
    const recovered = rowsOf(bot.id, 0);
    assert.ok(!recovered.some(r => r.body.kind === "step" && r.body.state === "running"));
    assert.ok(!recovered.some(r => r.body.kind === "message" && r.body.streaming));
    assert.ok(recovered.some(r => r.body.kind === "notice" && r.body.text.includes("restarted")));
    await before.close();
    await until(() => after.live(bot.id).state === "idle");
    assert.deepEqual(calls.map(i => i.text), ["Example second", "Example third"]);
    assert.deepEqual(calls[0].images, ["example-image"]);
    assert.ok(!calls[0].instructions.includes("owner: Example third"), "later waiting messages do not leak into the current request");
    assert.ok(calls[1].instructions.includes("bot: Example answer"), "the preceding answer remains in context even when the next message was accepted first");
    assert.equal(rowsOf(bot.id, 0).filter(r => r.body.kind === "message" && r.body.text === "Example second").length, 1);
  } finally { await before.close(); await after.close(); }
  const again = createTurns(deps(bot, replacement));
  await delay(5); await again.close();
  assert.equal(calls.length, 2, "completed requests stay completed on another restart");
}

// Pending and completed decisions both reconnect to their original card and produce one follow-up.
for (const offline of [false, true]) for (const decision of ["reject", "approve"] as const) {
  const bot = makeBot(`example-approval-${offline}-${decision}`);
  let job = "", calls = 0, runs = 0;
  let approval!: ReturnType<typeof requestOperationApproval>;
  registerOperation(`example.restart.${offline}.${decision}`, { account: "Example Service", declined: "Example request declined", view: () => ({ subject: "Example change", rows: [] }),
    run: async () => { runs++; return { status: "verified", message: "Example change saved" }; } });
  const engine: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(b, _input, on) {
    calls++;
    if (calls === 1) approval = requestOperationApproval(`example.restart.${offline}.${decision}`, {}, { jobId: job });
    on({ type: "done", text: "Example reply", engine: b.primary });
  } };
  const options = deps(bot, engine, (_id, turn) => { job = turn.job_id!; });
  let turns = createTurns(options);
  await new Promise<void>(resolve => turns.ask(bot.id, ask("Example request", { onDone: () => resolve() })));
  await turns.close();
  if (offline) await decide(approval.id, approval.nonce, decision);
  turns = createTurns(options);
  try {
    if (!offline) {
      assert.equal(turns.live(bot.id).state, "waiting_for_owner");
      await decide(approval.id, approval.nonce, decision);
    }
    await until(() => calls === 2 && turns.live(bot.id).state === "idle");
    const card = rowsOf(bot.id, 0).find(r => r.body.kind === "card" && r.body.ref === approval.id)!;
    assert.equal(card.body.kind === "card" && card.body.state, decision === "reject" ? "declined" : "approved");
    await decide(approval.id, approval.nonce, decision);
  } finally { await turns.close(); }
  turns = createTurns(options);
  await delay(5); await turns.close();
  assert.equal(calls, 2, "a saved decision is not delivered twice");
  assert.equal(runs, decision === "approve" ? 1 : 0, "recovery never repeats the approved action");
}

// Recovery uses the grant's expiry or decision time, never the time we noticed an old card.
for (const status of ["expired", "rejected", "used"] as const) for (const age of ["recent", "boundary", "old"] as const) {
  const recent = age === "recent";
  const bot = makeBot(`example-age-${status}-${age}`);
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  const ended = new Date(now - (age === "old" ? 3 * 24 * 60 * 60_000 : 30 * 60_000 + (recent ? 0 : 1))).toISOString();
  let job = "", calls = 0;
  let approval!: ReturnType<typeof requestOperationApproval>;
  const operation = `example.age.${status}.${age}`;
  registerOperation(operation, { account: "Example Service", declined: "Example declined", view: () => ({ subject: "Example decision", rows: [] }),
    run: async () => ({ status: "verified", message: "Example saved" }) });
  const engine: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(b, _input, on) {
    if (++calls === 1) approval = requestOperationApproval(operation, {}, { jobId: job });
    on({ type: "done", text: "Example answer", engine: b.primary });
  } };
  const options = { ...deps(bot, engine, (_id: string, turn: { job_id: string | null }) => { job = turn.job_id!; }), now: () => new Date(now) };
  let turns = createTurns(options);
  await new Promise<void>(resolve => turns.ask(bot.id, ask("Example request", { onDone: () => resolve() })));
  await turns.close();
  // An expiry noticed today must still use yesterday's expiry, even with a new decided_at.
  db.prepare("UPDATE approvals SET status=?,expires_at=?,decided_at=?,outcome_json=NULL WHERE id=?")
    .run(status === "expired" ? "pending" : status, status === "expired" ? ended : new Date(now + 60_000).toISOString(), status === "expired" ? new Date(now).toISOString() : ended, approval.id);
  if (status === "used") db.prepare("INSERT INTO actions(id,approval_id,operation,status,created_at,updated_at) VALUES(?,?,?,'verified',?,?)")
    .run(`example-action-${age}`, approval.id, operation, ended, new Date(now).toISOString());
  turns = createTurns(options);
  try {
    await until(() => turns.live(bot.id).state === "idle");
    const card = rowsOf(bot.id, 0).find(r => r.body.kind === "card" && r.body.ref === approval.id)!;
    assert.equal(card.body.kind === "card" && card.body.state, status === "used" ? "approved" : status === "rejected" ? "declined" : "expired");
    assert.equal(calls, recent ? 2 : 1, "only decisions live within the last thirty minutes start a follow-up");
  } finally { await turns.close(); }
  turns = createTurns(options); await delay(5); await turns.close();
  assert.equal(calls, recent ? 2 : 1, "quiet settlement and recent delivery both survive another restart");
}

// A bad or duplicate tap cannot end an approval; a consumed refusal must end it.
{
  const bot = makeBot("example-refusal");
  let job = "", calls = 0, runs = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let approval!: ReturnType<typeof requestOperationApproval>;
  registerOperation("example.refuse", { account: "Example Service", declined: "Example request declined", view: () => ({ subject: "Example change", rows: [] }),
    run: async () => { runs++; await gate; return { status: "refused", message: "The example connection is off." }; } });
  const engine: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(b, _input, on) {
    if (++calls === 1) approval = requestOperationApproval("example.refuse", {}, { jobId: job });
    on({ type: "done", text: "Example reply", engine: b.primary });
  } };
  const options = deps(bot, engine, (_id, turn) => { job = turn.job_id!; });
  let turns = createTurns(options);
  const state = () => {
    const row = rowsOf(bot.id, 0).find(r => r.body.kind === "card" && r.body.ref === approval.id)!;
    return row.body.kind === "card" && row.body.state;
  };
  try {
    await new Promise<void>(resolve => turns.ask(bot.id, ask("Example change", { onDone: () => resolve() })));
    await decide(approval.id, "example-wrong-nonce", "approve");
    assert.equal(state(), "waiting");
    const pending = decide(approval.id, approval.nonce, "approve");
    await until(() => runs === 1);
    await decide(approval.id, approval.nonce, "approve");
    assert.equal(state(), "waiting", "an action in flight is not a terminal refusal");
    release();
    const outcome = await pending;
    assert.equal(outcome.status, "refused");
    assert.equal(outcome.terminal, true);
    assert.equal(state(), "declined");
    await until(() => calls === 2 && turns.live(bot.id).state === "idle");
    await decide(approval.id, approval.nonce, "approve");
    assert.equal(runs, 1);
    assert.equal(calls, 2);
  } finally { release(); await turns.close(); }
  turns = createTurns(options); await delay(5); await turns.close();
  assert.equal(calls, 2);
  assert.equal(runs, 1);
}

// Fresh cancels the old generation's waiting callers, and a later request still runs.
{
  const restoreProtection = fakeAccountProtection();
  const bot = createBot({ id: "example-fresh", name: "Example Bot", engine: "builtin" });
  const guard = new GuardClient({ watch: false });
  mock.method(guard, "level", () => "open"); mock.method(guard, "seen", async () => {});
  let started = false;
  const calls: string[] = [];
  const engine: Engine = { kind: "builtin", ready: async () => ({ ok: true }), async run(b, input, on, signal) {
    calls.push(input.text);
    if (calls.length === 1) { started = true; await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true })); }
    if (!signal.aborted) on({ type: "done", text: "Example answer", engine: b.primary });
  } };
  const hq = new Hq({ guard, engine, toolboxHost: null });
  try {
    const first = new Promise(resolve => hq.ask(bot.id, ask("Example active request", { onDone: resolve })));
    await until(() => started);
    const second = new Promise(resolve => hq.ask(bot.id, ask("Example queued request", { onDone: resolve })));
    hq.fresh(bot.id);
    await Promise.all([first, second]);
    assert.deepEqual(calls, ["Example active request"]);
    await new Promise(resolve => hq.ask(bot.id, ask("Example fresh request", { onDone: resolve })));
    assert.deepEqual(calls, ["Example active request", "Example fresh request"]);
  } finally { await hq.close(); mock.restoreAll(); restoreProtection(); }
}

// One yes per task, part two (11 December 2026): "If it's doing something on my computer and I have to give it permission,
// I want to give permission for the whole task." Allow for this task, on one of Tavi's own cards raised inside his own
// request or a job he asked for: this one, the others of the same kind already waiting in that task, and later ones of
// that kind in that task, with no card. Never for a kind that is never covered; never for another task or kind; never for
// a request that is not his own; never with the safety switch not open; it ends with the task. Each one is in the record.
import "../isolate.js";
import assert from "node:assert/strict";
import { db } from "../../src/store/db.js";
import { registerOperation, requestOperationApproval, decide, onBrokerEvent, setTaskSwitch, endTaskAllow, dropTaskAllows, approvalNote, allowedForTask, type BrokerEvent } from "../../src/broker/broker.js";
import { createTurns, type TurnDeps } from "../../src/hq/turns/index.js";
import { rowsOf } from "../../src/hq/rows.js";
import type { Bot, Engine } from "../../src/hq/contract.js";

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean) {
  const end = Date.now() + 3000;
  while (!check()) { assert.ok(Date.now() < end, "it happens in time"); await delay(2); }
}
const runs: string[] = [];
const op = (name: string, task?: { kind: string; covers?: (g: Record<string, unknown>) => boolean }) => registerOperation(name, {
  account: "Example", declined: "Nothing was changed.", view: (g) => ({ subject: `Example ${String(g.n ?? "")}`.trim(), rows: [] }),
  run: async (g) => { runs.push(`${name}:${String(g.n)}`); return { status: "verified", message: `Done ${String(g.n)}` }; }, ...(task ? { task } : {}),
});
op("example.page", { kind: "example pages" });
op("example.note", { kind: "example notes" });
op("example.card", { kind: "example pages", covers: (g) => g.risky !== true });
op("example.never");
let open = true;
setTaskSwitch(() => open);
const events: BrokerEvent[] = [];
onBrokerEvent((e) => { events.push(e); });
const records = (id: string) => (db.prepare("SELECT actor, event, detail FROM audit_log WHERE ref = ? ORDER BY rowid").all(id) as { actor: string; event: string; detail: string | null }[])
  .map(r => ({ actor: r.actor, event: r.event, ...(r.detail ? JSON.parse(r.detail) : {}) }));
const status = (id: string) => (db.prepare("SELECT status FROM approvals WHERE id = ?").get(id) as { status: string }).status;
const ask = (operation: string, n: number, jobId: string | undefined, own: boolean, extra: Record<string, unknown> = {}) => requestOperationApproval(operation, { n, ...extra }, { jobId, own });

// Offered only on a card raised inside his own request, for a kind that may be covered, with the switch open.
{
  assert.equal(ask("example.page", 1, "job-a", true).task, "example pages");
  assert.equal(ask("example.page", 2, "job-a", false).task, undefined, "not his own request: no Allow for this task");
  assert.equal(ask("example.page", 3, undefined, true).task, undefined, "no task to hold it to");
  assert.equal(ask("example.never", 4, "job-a", true).task, undefined, "a kind that is never covered");
  assert.equal(ask("example.card", 5, "job-a", true, { risky: true }).task, undefined, "a grant that is never covered");
  open = false; assert.equal(ask("example.page", 6, "job-a", true).task, undefined, "the switch not open"); open = true;
  for (const r of db.prepare("SELECT id, nonce FROM approvals WHERE status = 'pending'").all() as { id: string; nonce: string }[]) await decide(r.id, r.nonce, "reject");
}

// His tap: this one, the others of the same kind waiting in the same task, and later ones; nothing else.
{
  runs.length = 0;
  const first = ask("example.page", 10, "job-b", true);
  const sameKind = ask("example.card", 11, "job-b", true);          // another operation, the same kind of change
  const otherKind = ask("example.note", 12, "job-b", true);
  const otherTask = ask("example.page", 13, "job-c", true);
  const never = ask("example.never", 14, "job-b", true);
  const notHis = ask("example.page", 15, "job-b", false);
  const outcome = await decide(first.id, first.nonce, "approve", "task");
  assert.equal(outcome.status, "verified");
  await until(() => status(sameKind.id) === "used");
  assert.deepEqual(runs.sort(), ["example.card:11", "example.page:10"]);
  for (const a of [otherKind, otherTask, never, notHis]) assert.equal(status(a.id), "pending", "only the same kind, in the same task, raised in his own request");
  assert.ok(allowedForTask("job-b", "example pages"));
  const allowed = records(first.id).find(r => r.event === "approval.task_allowed")!;
  assert.deepEqual([allowed.actor, allowed.job, allowed.kind, allowed.later, allowed.waiting], ["user", "job-b", "example pages", true, 1]);
  const covered = records(sameKind.id).find(r => r.event === "approval.approved")!;
  assert.deepEqual([covered.actor, covered.who, covered.why, covered.card], ["system", "automatic", "allowed for this task", first.id]);
  const told = events.find((e): e is Extract<BrokerEvent, { type: "outcome" }> => e.type === "outcome" && e.outcome.approvalId === sameKind.id)!;
  assert.equal(told.outcome.allowed, true); assert.equal(told.outcome.terminal, true);

  // A later one of that kind in that task: no card, it runs at once, and the bot is told so.
  runs.length = 0; events.length = 0;
  const later = ask("example.page", 16, "job-b", true);
  assert.deepEqual(later.allowed, { card: first.id }); assert.equal(later.task, undefined);
  assert.equal((events.find(e => e.type === "approval") as Extract<BrokerEvent, { type: "approval" }>).approval.allowed?.card, first.id, "the apps skip the card");
  assert.equal(approvalNote(later).allowed_for_this_task, true);
  assert.deepEqual(approvalNote(otherKind), {});
  await until(() => status(later.id) === "used");
  assert.deepEqual(runs, ["example.page:16"]);
  assert.equal(records(later.id).find(r => r.event === "approval.requested")!.allowed_for_task, first.id);
  assert.equal(records(later.id).find(r => r.event === "approval.approved")!.why, "allowed for this task");

  // Never: a request that is not his own (words from outside cannot reach it); a kind never covered; another kind; another task.
  for (const [operation, job, own, extra] of [["example.page", "job-b", false, {}], ["example.never", "job-b", true, {}], ["example.note", "job-b", true, {}],
    ["example.page", "job-c", true, {}], ["example.card", "job-b", true, { risky: true }]] as const) {
    const a = ask(operation, 17, job, own, extra);
    assert.equal(a.allowed, undefined, `${operation} ${job} ${own}`); assert.equal(status(a.id), "pending");
    await decide(a.id, a.nonce, "reject");
  }
  // The switch not open: nothing is covered, and it is not offered.
  open = false;
  const closed = ask("example.page", 18, "job-b", true);
  assert.equal(closed.allowed, undefined); assert.equal(closed.task, undefined); assert.equal(status(closed.id), "pending");
  await decide(closed.id, closed.nonce, "reject");
  open = true;
  // The switch leaving open ends it for good (dropJobAllows calls this): the next one is a card again.
  dropTaskAllows();
  const afterDrop = ask("example.page", 19, "job-b", true);
  assert.equal(afterDrop.allowed, undefined); assert.equal(afterDrop.task, "example pages");
  // Tapping Allow for this task again grants it again; the task ending (endJobAllow calls this) ends it.
  await decide(afterDrop.id, afterDrop.nonce, "approve", "task");
  assert.ok(allowedForTask("job-b", "example pages"));
  endTaskAllow("job-b");
  assert.ok(!allowedForTask("job-b", "example pages"));
  const afterEnd = ask("example.page", 20, "job-b", true);
  assert.equal(afterEnd.allowed, undefined); await decide(afterEnd.id, afterEnd.nonce, "reject");
  for (const a of [otherKind, otherTask, never, notHis]) await decide(a.id, a.nonce, "reject");
}

// Allow for this task on a card it was not offered on is a plain Approve of that one; a covered approval that ran
// out of time first is not done.
{
  const plain = ask("example.page", 30, "job-d", false);
  await decide(plain.id, plain.nonce, "approve", "task");
  assert.equal(status(plain.id), "used"); assert.ok(!allowedForTask("job-d", "example pages"));
  assert.equal(records(plain.id).find(r => r.event === "approval.task_refused")!.why, "not a change a yes for the whole task may cover");
  const never = ask("example.never", 31, "job-d", true);
  await decide(never.id, never.nonce, "approve", "task");
  assert.ok(!allowedForTask("job-d", "example pages"));
  const first = ask("example.page", 32, "job-d", true), stale = ask("example.page", 33, "job-d", true);
  db.prepare("UPDATE approvals SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), stale.id);
  runs.length = 0;
  await decide(first.id, first.nonce, "approve", "task"); await delay(20);
  assert.deepEqual(runs, ["example.page:32"], "a card that ran out of time is not done");
  assert.equal(records(stale.id).at(-1)!.reason, "no longer covered by his yes for this task");
  endTaskAllow("job-d");
}

// In his conversation: a covered one adds no card and nothing waits, and the bot still hears the result.
{
  const bot: Bot = { id: "example-task", name: "Example Bot", role: "Help", soul: "", look: { shape: "circle", colour: "blue" }, engine: "hermes",
    primary: { provider: "anthropic", model: "example-model" }, fallbacks: [], servers: "all", computer: false, voice: "ash",
    box: { user: null, display: null, vncPort: null, cdpPort: null }, generation: 0, lead: true, createdAt: "2026-01-01T00:00:00.000Z" };
  let job = "", calls = 0, ids: string[] = [];
  const inputs: string[] = [];
  const engine: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(b, input, on) {
    inputs.push(input.text);
    if (++calls === 1) {
      const first = ask("example.page", 40, job, true);
      await decide(first.id, first.nonce, "approve", "task");
      const later = ask("example.page", 41, job, true);
      ids = [first.id, later.id];
    }
    on({ type: "done", text: "Example reply", engine: b.primary });
  } };
  const deps: TurnDeps = { getBot: id => id === bot.id ? bot : null, engineFor: () => engine, chatOnlyEngine: () => engine,
    level: () => "open", beginBotTurn: (_id, turn) => { job = turn.job_id!; }, endBotTurn() {}, noteBuiltinTool() {} };
  const turns = createTurns(deps);
  try {
    turns.ask(bot.id, { text: "Example request", via: "typed", origin: null });
    await until(() => inputs.some(t => t.startsWith("Under his yes for this whole task, with no tap")) && turns.live(bot.id).state === "idle");
    const cards = rowsOf(bot.id, 0).filter(r => r.body.kind === "card" && r.body.card === "approval");
    assert.deepEqual(cards.map(r => r.body.kind === "card" && r.body.ref), [ids[0]], "only the card he tapped is in the conversation");
    assert.match(inputs.find(t => t.startsWith("Under his yes"))!, /Example 41\. Result: Done 41\./);
    assert.ok(!allowedForTask(job, "example pages"), "his conversation turn ending ends it");
  } finally { await turns.close(); }
}
setTaskSwitch(null);
console.log("Allow for this task covers only the same kind in the same task of his, while it runs and the switch is open.");

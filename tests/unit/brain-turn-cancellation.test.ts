import "../isolate.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { BrainSession } from "../../src/brain/brain.js";
import { newTurnCtx } from "../../src/brain/turn.js";
import { profileVersion } from "../../src/profile/profile.js";

const drain = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
function fixture() {
  const queue: unknown[] = [];
  const requests: string[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  let interrupts = 0;
  let finishInterrupt = () => {};
  const q = {
    interrupt: () => { interrupts++; return new Promise<void>(resolve => { finishInterrupt = resolve; }); },
    async *[Symbol.asyncIterator]() {
      while (!closed) {
        if (!queue.length) await new Promise<void>(resolve => { wake = resolve; });
        while (queue.length) yield queue.shift();
      }
    },
  };
  const session = new BrainSession({ name: "turn-fixture", model: () => "fixture", effort: () => "low", maxTurns: 10 });
  // Only the SDK transport is replaced; exercise the real session's request and result handling.
  const raw = session as any;
  raw.s = { q, inbox: { push: (text: string) => requests.push(text), close() {} }, ctx: newTurnCtx(), version: profileVersion(), model: "fixture", effort: "low" };
  const pump = raw.pump(q);
  return {
    session, requests,
    get interrupts() { return interrupts; },
    finishInterrupt: () => finishInterrupt(),
    result(spoken: string) { queue.push({ type: "result", subtype: "success", structured_output: { spoken } }); wake?.(); },
    fail() { queue.push({ type: "result", subtype: "error_during_execution" }); wake?.(); },
    async close() { session.close(); closed = true; wake?.(); await pump; },
  };
}

await test("a cancelled turn drains its result and interrupt before submitting the next question", async () => {
  const f = fixture();
  try {
    const ac = new AbortController();
    const stopped = f.session.think("Count violet doors.", { signal: ac.signal });
    const rejected = assert.rejects(stopped, /stopped/);
    ac.abort();
    await rejected;
    let answered = false;
    const next = f.session.think("Count amber windows.").then(r => { answered = true; return r; });
    await drain();
    assert.deepEqual(f.requests, ["Count violet doors."], "do not submit while the old result is outstanding");
    f.result("Six violet doors.");
    await drain();
    assert.equal(answered, false, "the old result cannot answer the new question");
    assert.equal(f.requests.length, 1, "also wait for interrupt to finish");
    f.finishInterrupt();
    await drain();
    assert.deepEqual(f.requests, ["Count violet doors.", "Count amber windows."]);
    f.result("Four amber windows.");
    assert.equal((await next).spoken, "Four amber windows.");
  } finally { await f.close(); }
});

for (const failed of [false, true]) await test(`aborting a settled question cannot interrupt a later question (failed=${failed})`, async () => {
  const f = fixture();
  try {
    const old = new AbortController();
    const first = f.session.think("Count violet doors.", { signal: old.signal });
    if (failed) {
      f.fail();
      await assert.rejects(first, /brain stopped/);
    } else {
      f.result("Six violet doors.");
      await first;
    }
    const next = f.session.think("Count amber windows.");
    old.abort();
    await drain();
    assert.equal(f.interrupts, 0);
    f.result("Four amber windows.");
    assert.equal((await next).spoken, "Four amber windows.");
  } finally { await f.close(); }
});

await test("an already cancelled question is never submitted", async () => {
  const f = fixture();
  try {
    await assert.rejects(f.session.think("Count silver lamps.", { signal: AbortSignal.abort() }), /stopped/);
    assert.deepEqual(f.requests, []);
    assert.equal(f.interrupts, 0);
  } finally { await f.close(); }
});

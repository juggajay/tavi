import "../isolate.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { VoiceCall, type Answer, type HandOver } from "../../src/gateway/voiceCall.js";
import { db } from "../../src/store/db.js";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const utterance = "Count the violet doors.";
function ask(call: VoiceCall, id: string) {
  call.onEvent({ type: "session.input_transcript.delta", delta: utterance, start_ms: 1, end_ms: 2 });
  call.onEvent({ type: "session.output_transcript.delta", delta: "One sec.", start_ms: 3, end_ms: 4 });
  call.onEvent({ type: "session.delegation.created", delegation: { id }, offset_ms: 5 });
}

for (const withDelivery of [false, true]) await test(`late answers and stream pieces stay out of replacement calls (delivery=${withDelivery})`, async () => {
  let enter!: () => void;
  const began = new Promise<void>(resolve => { enter = resolve; });
  let finish!: (answer: Answer) => void;
  let handover!: HandOver;
  const remembered: string[] = [];
  const delivered: string[] = [];
  const call = new VoiceCall({
    answer: t => { handover = t; enter(); return new Promise(resolve => { finish = resolve; }); },
    ...(withDelivery ? { deliver: async (text: string) => { delivered.push(text); return false; } } : {}),
    remember: text => remembered.push(text), fillerMs: 0, settleMs: 0, lateMs: 0,
  });
  try {
    call.attach({ send: () => "old-event" });
    ask(call, `late-${withDelivery}`);
    await began;
    call.end();
    const replacement: Record<string, unknown>[] = [];
    call.attach({ send: event => { replacement.push(event); return "new-event"; } });
    const before = remembered.length;
    handover.speak?.("Six violet doors.");
    finish({ spoken: "Six violet doors." });
    await sleep(25);
    assert.deepEqual(replacement, []);
    assert.deepEqual(delivered, []);
    assert.equal(remembered.length, before, "old completions cannot update replacement context");
  } finally { call.end(); }
});

for (const immediate of [false, true]) await test(`ending while collecting prevents work and preserves replacement input (immediate=${immediate})`, async () => {
  const asked: string[] = [];
  const call = new VoiceCall({ answer: async t => { asked.push(t.utterance); return { spoken: "Made-up answer." }; }, fillerMs: 0, settleMs: 30, lateMs: 0, maxWaitMs: 40 });
  try {
    call.attach({ send: () => "old-event" });
    ask(call, "gather-old");
    await Promise.resolve();
    const jobs = (db.prepare("SELECT count(*) n FROM jobs").get() as { n: number }).n;
    call.end();
    if (immediate) {
      call.attach({ send: () => "new-event" });
      call.onEvent({ type: "session.input_transcript.delta", delta: "Count amber windows.", start_ms: 1, end_ms: 2 });
    }
    await sleep(100);
    assert.deepEqual(asked, []);
    assert.equal((db.prepare("SELECT count(*) n FROM jobs").get() as { n: number }).n, jobs);
    if (immediate) call.onEvent({ type: "session.delegation.created", delegation: { id: "gather-new" }, offset_ms: 5 });
    else {
      call.attach({ send: () => "new-event" });
      call.control({ type: "call_control", session: "new-call", action: "mode", enabled: true, firstTurn: true });
      call.onEvent({ type: "session.input_transcript.delta", delta: "Count amber windows.", start_ms: 1, end_ms: 2 });
      call.control({ type: "call_control", session: "new-call", action: "finish" });
    }
    await sleep(100);
    assert.deepEqual(asked, ["Count amber windows."]);
  } finally { call.end(); }
});

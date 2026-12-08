// When a hands-free call from the linked iPhone app rests (src/gateway/rest.ts, smalltalk.ts signsOff), with a made-up
// clock: asked (after the sign-off has played; a few seconds on if the voice says nothing), quiet (quiet_s after the
// last of his words, the voice's speech as played and finished work), never while the voice speaks or a bot works on
// what he asked, and the app's own state. Then the PC's second lock while resting (voiceCall.ts rest), with a scripted
// call: nothing heard is kept or passed on, a hand-over is closed with nothing said, the voice is told to stop if it
// starts by itself, no finished work is announced, and an answer already asked for is still said.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { RestClock, type CallView } from "../../src/gateway/rest.js";
import { signsOff, smallTalk } from "../../src/gateway/smalltalk.js";
import { REST_HUSH, REST_NOTE, VoiceCall, type Activity } from "../../src/gateway/voiceCall.js";
import { db } from "../../src/store/db.js";

/* ---------- what counts as him being done ---------- */
for (const line of ["thanks Pebble", "Thanks, Pebble. That's all.", "that's all", "Talk later.", "cheers mate", "bye", "okay, that's it for now",
  "I'll let you go", "nah that's all thanks", "Thanks heaps, Pebble, talk soon", "all done, cheers", "good night"])
  assert.ok(signsOff(line, ["Pebble"]), `a sign-off: ${line}`);
for (const line of ["hey Pebble", "how are you going", "thanks, can you check the weather", "What's on tomorrow?", "", "Thanks Tim",
  "morning", "thanks for that, and remind me at five", "are you still there"])
  assert.ok(!signsOff(line, ["Pebble"], ["Tim"]), `not a sign-off: ${line}`);
assert.ok(signsOff("yeah thanks", ["Pebble"]), "after an answer that asked nothing, a yeah-thanks is done");
assert.ok(!signsOff("yeah thanks", ["Pebble"], [], true), "after the bot asked something, a yes is his answer");
assert.ok(signsOff("nah, that's all thanks", ["Pebble"], [], true), "a no and done is both");
// the web calls' small talk is exactly as before: the extra ways of saying done are for the hands-free rest only
assert.equal(smallTalk("I'll let you go"), false);
assert.equal(smallTalk("thanks Pebble", ["Pebble"]), true);

/* ---------- the clock ---------- */
let view: CallView = { busy: false, answers: 0, question: false };
const clock = (quietMs = 20_000) => new RestClock({ quietMs, names: () => ["Pebble"] }, () => view, 0);
const firstRest = (c: RestClock, from: number, to: number, step = 50) => {
  for (let t = from; t <= to; t += step) { const why = c.check(t); if (why) return { t, why }; }
  return null;
};

// Asked: "thanks Pebble, that's all"; the voice says "Talk soon." playing until 3.5 s; rest once that has played
{
  const c = clock();
  c.heard("Thanks Pebble,", 1000); c.heard(" that's all.", 1200);
  c.said(2500, 1500); c.said(3500, 1600);
  assert.deepEqual(firstRest(c, 1000, 10_000), { t: 4300, why: "asked" }, "after the sign-off has finished playing (and a moment)");
}
// Asked, and the voice says nothing: a few seconds after his words
{
  const c = clock();
  c.heard("that's all thanks", 1000);
  assert.deepEqual(firstRest(c, 1000, 10_000), { t: 4000, why: "asked" });
}
// Trailing words of the same sign-off after the voice began: still a sign-off
{
  const c = clock();
  c.heard("thanks Peb", 1000); c.said(2600, 1300); c.heard("ble, talk later", 1400);
  assert.equal(firstRest(c, 1000, 10_000)?.why, "asked");
}
// He carries on talking after "thanks": no rest for that
{
  const c = clock();
  c.heard("thanks Pebble", 1000); c.said(2000, 1300); c.heard(" and what's on tomorrow?", 2200);
  assert.equal(firstRest(c, 1000, 15_000), null, "a request after the thanks: not done");
  assert.equal(firstRest(c, 15_000, 30_000)?.why, "quiet", "the quiet clock still runs");
}
// Signed off while a bot was working on what he asked: rest once its answer has been said
{
  const c = clock();
  view = { busy: true, answers: 0, question: false };
  c.heard("thanks Pebble", 1000);
  assert.equal(firstRest(c, 1000, 9_000), null, "never while a bot works on what he asked");
  view = { busy: false, answers: 1, question: false };
  c.said(12_000, 9_100);
  assert.deepEqual(firstRest(c, 9_000, 20_000), { t: 12_800, why: "asked" }, "after its answer has been said");
  // the same, but the answer asks him something: he gets to answer it
  view = { busy: true, answers: 1, question: false };
  const d = clock();
  d.heard("thanks Pebble", 1000);
  firstRest(d, 1000, 9_000);
  view = { busy: false, answers: 2, question: true };
  d.said(12_000, 9_100);
  assert.deepEqual(firstRest(d, 9_000, 40_000), { t: 32_000, why: "quiet" }, "no asked rest: only the quiet clock, from the end of the question");
}
view = { busy: false, answers: 0, question: false };
// Quiet: quiet_s after the last thing
{
  const c = clock();
  assert.deepEqual(firstRest(c, 0, 30_000), { t: 20_000, why: "quiet" }, "from the start of the call");
  const d = clock();
  d.heard("What's on tomorrow?", 3000);
  d.said(9_000, 4000);
  assert.deepEqual(firstRest(d, 0, 40_000), { t: 29_000, why: "quiet" }, "from the end of the voice's speech, as played");
  const e = clock();
  e.workDone(15_000);
  assert.deepEqual(firstRest(e, 0, 40_000), { t: 35_000, why: "quiet" }, "a piece of work finishing starts it again");
}
// Never while the voice speaks, never while a bot works: a hand-over can take a minute
{
  const c = clock();
  c.said(30_000, 1000);
  assert.equal(firstRest(c, 1000, 30_000), null, "not while it speaks");
  assert.deepEqual(firstRest(c, 30_000, 60_000), { t: 50_000, why: "quiet" });
  const d = clock();
  d.heard("Compare the three quotes", 1000);
  view = { busy: true, answers: 0, question: false };
  assert.equal(firstRest(d, 1000, 61_000), null, "a minute of work: no rest");
  view = { busy: false, answers: 1, question: false };
  d.said(70_000, 61_500);
  assert.deepEqual(firstRest(d, 61_000, 100_000), { t: 90_000, why: "quiet" }, "the quiet clock starts once its answer has been said");
  view = { busy: false, answers: 0, question: false };
}
// The app's own state: resting stops it all; awake starts the quiet clock again
{
  const c = clock();
  c.rested();
  c.heard("thanks Pebble", 1000);
  assert.equal(firstRest(c, 0, 60_000), null, "resting: nothing");
  c.wake(100_000);
  assert.equal(firstRest(c, 100_000, 119_950), null);
  assert.deepEqual(firstRest(c, 119_950, 130_000), { t: 120_000, why: "quiet" }, "awake: quiet_s from waking");
  const d = clock();
  d.heard("thanks Pebble", 1000);
  d.wake(1500);
  assert.equal(firstRest(d, 1500, 10_000), null, "a sign-off before waking is forgotten");
}

/* ---------- the PC's second lock while resting (a scripted call) ---------- */
const sent: Record<string, unknown>[] = [];
const acts: Activity[] = [];
let asked = 0;
const call = new VoiceCall({
  answer: async () => { asked++; await new Promise((r) => setTimeout(r, 60)); return { spoken: "The forecast is fine." }; },
  activity: (a) => acts.push(a), talk: (t) => smallTalk(t, ["Pebble"]), settleMs: 10, lateMs: 50, maxWaitMs: 150, lineIdleMs: 200, fillerMs: 0,
});
call.attach({ send: (e) => { sent.push(e); return `e${sent.length}`; } }, "lock-call");
call.onEvent({ type: "session.input_transcript.delta", delta: "What's the forecast?", start_ms: 1000, end_ms: 1800 });
assert.deepEqual(acts.at(-1), { kind: "heard", text: "What's the forecast?" }, "his words reach the rest clock");
call.onEvent({ type: "session.delegation.created", delegation: { id: "d1" }, offset_ms: 2000 });
await new Promise((r) => setTimeout(r, 5));
assert.equal(call.working, true, "a hand-over gathering his words is work");
// he squeezes the stem to rest while it is being worked on: the answer he asked for is still said
const handed = Date.now() + 2000;
while (asked < 1 && Date.now() < handed) await new Promise((r) => setTimeout(r, 5));
call.rest(true);
const until = Date.now() + 2000;
while (!sent.some((e) => e.type === "session.commentary.append") && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
assert.ok(sent.some((e) => e.type === "session.commentary.append" && e.content === "The forecast is fine."), "the answer he asked for is still sent");
assert.equal(call.working, true, "answered but not yet said: still busy");
assert.equal(call.answers, 1);
const before = sent.length;
call.onEvent({ type: "session.output_transcript.delta", delta: "The forecast is fine.", start_ms: 4000, end_ms: 5200 });
assert.equal(sent.slice(before).some((e) => e.content === REST_HUSH), false, "reading out his answer is not hushed");
assert.equal(call.working, false, "once it is being said, nothing is waiting");
assert.equal(acts.at(-1)?.kind, "said");
assert.ok((acts.at(-1) as { until: number }).until >= Date.now() - 50, "with when it finishes playing");
await new Promise((r) => setTimeout(r, 250)); // the voice's line is finished
// resting: his words are not kept or passed on, a hand-over gets no turn, and the voice talking by itself is stopped
const heard = acts.length;
call.onEvent({ type: "session.input_transcript.delta", delta: "Pebble, send the email", start_ms: 9000, end_ms: 9800 });
assert.equal(acts.length, heard, "nothing he says while resting reaches the rest clock");
call.onEvent({ type: "session.delegation.created", delegation: { id: "d2" }, offset_ms: 10_000 });
assert.deepEqual(sent.at(-1), { type: "session.thinking.append", delegation_id: "d2", content: REST_NOTE }, "a hand-over is closed with nothing to say");
call.onEvent({ type: "session.output_transcript.delta", delta: "Sure, sending", start_ms: 10_500, end_ms: 11_000 });
assert.deepEqual(sent.at(-1), { type: "session.instructions.append", delegation_id: null, content: REST_HUSH }, "the voice talking by itself is told to stop");
await new Promise((r) => setTimeout(r, 300));
assert.equal(asked, 1, "no bot was asked anything while resting");
assert.equal(await call.announce("The comparison is ready.", "task:x", 2000, 20), false, "finished work isn't announced while resting");
assert.ok(!JSON.stringify(db.prepare("SELECT * FROM audit_log WHERE event = 'heard'").all()).includes("send the email"), "and what he said while resting is not on the record");
// awake again: a hand-over is answered as usual
call.rest(false);
call.onEvent({ type: "session.input_transcript.delta", delta: "And tomorrow?", start_ms: 20_000, end_ms: 20_600 });
call.onEvent({ type: "session.delegation.created", delegation: { id: "d3" }, offset_ms: 20_800 });
const by = Date.now() + 2000;
while (asked < 2 && Date.now() < by) await new Promise((r) => setTimeout(r, 10));
assert.equal(asked, 2, "awake: answered as usual");
call.rest(true);
call.end();
assert.equal(call.resting, false, "a new call starts awake");
console.log("app-rest: asked, quiet, never during speech or work, the app's state and the resting lock passed");

// A call's answer said as it is written (voice.speak_as_written, brain/spoken.ts AsWritten): the rule for what may be
// said early, and how the call says it. A sentence is said once the next has begun, so the words written just before a
// step are never said early; what was said is never said twice; he can still cut in; what he says while the bot takes a
// step is not cutting in; the timing record says the answer was said as written. Scripted events, a clock under control;
// no real call.
import "../isolate.js";
import assert from "node:assert/strict";
import { mock } from "node:test";
import { db } from "../../src/store/db.js";
import { AsWritten, leftToSay } from "../../src/brain/spoken.js";
import { SORRY, VoiceCall, type Answer, type HandOver } from "../../src/gateway/voiceCall.js";
import { asksProgress, smallTalk } from "../../src/gateway/smalltalk.js";

// ---------- the rule ----------
const written = (o: { refuse?: number } = {}) => {
  const said: string[] = [], steps: number[] = [];
  const a = new AsWritten({ question: "what's on tomorrow", names: [], say: (s) => { if (o.refuse !== undefined && said.length >= o.refuse) return false; said.push(s); return true; }, stepped: () => steps.push(said.length) });
  const write = (text: string) => { for (const ch of text) a.text(ch); };
  return { a, said, steps, write };
};
{
  // whole sentences, once the next has begun; the last one waits for the end; a leading "okay" comes off the first
  const w = written();
  w.write("Okay, so tomorrow has two things on. The first is at 9.30 with Ruvo");
  assert.deepEqual(w.said, ["Tomorrow has two things on."]);
  w.write(". The second is at three.");
  assert.deepEqual(w.said, ["Tomorrow has two things on.", "The first is at 9.30 with Ruvo."], "a decimal doesn't end a sentence; the last waits");
  assert.equal(leftToSay("Tomorrow has two things on. The first is at 9.30 with Ruvo. The second is at three.", w.said), "The second is at three.");
}
{
  // the words just before a step are never said early; after it, a new stretch
  const w = written();
  w.write("Let me check your calendar.");
  w.a.step();
  assert.deepEqual(w.said, [], "the line before a step is not said early");
  assert.deepEqual(w.steps, [], "and no step is reported when nothing was said");
  w.write("Okay, nothing tomorrow. Enjoy the day off.");
  assert.deepEqual(w.said, ["Okay, nothing tomorrow."], "after a step the first sentence is said as written");
  // the engine's reply with the line before the step in it: nothing said twice, the rest follows
  assert.equal(w.a.kept("Let me check your calendar. Okay, nothing tomorrow. Enjoy the day off."), "Let me check your calendar. Okay, nothing tomorrow. Enjoy the day off.");
  assert.equal(leftToSay("Let me check your calendar. Okay, nothing tomorrow. Enjoy the day off.", w.said), "Enjoy the day off.",
    "the line before the step is not said after the answer has begun, and nothing is said twice");
}
{
  // words said before a step stand; the answer kept is what he heard, then the reply
  const w = written();
  w.write("You have two things tomorrow. Let me check the second.");
  w.a.step();
  assert.deepEqual(w.said, ["You have two things tomorrow."]);
  assert.deepEqual(w.steps, [1], "a step after words were said is reported");
  w.write("It moved to three. So nine and three.");
  assert.deepEqual(w.said, ["You have two things tomorrow.", "It moved to three."]);
  const kept = w.a.kept("It moved to three. So nine and three.");
  assert.equal(kept, "You have two things tomorrow.\n\nIt moved to three. So nine and three.", "the reply leaves out what was said: it is kept in front");
  assert.equal(leftToSay(kept, w.said), "So nine and three.");
  assert.equal(w.a.kept("You have two things tomorrow. Let me check the second. It moved to three. So nine and three."), "You have two things tomorrow. Let me check the second. It moved to three. So nine and three.", "already in the reply: unchanged");
}
{
  // refused once: nothing more is said early this turn
  const w = written({ refuse: 1 });
  w.write("One. Two. Three. Four. Five.");
  assert.deepEqual(w.said, ["One. Two."], "(a first sentence under three words goes with the next)");
  w.write(" Six. Seven.");
  assert.deepEqual(w.said, ["One. Two."], "stopped");
}
{
  // the strength wall: from the first sentence that could claim something is strong enough, nothing more is said early
  // (the checked answer, said again without the claim, comes at the end as it always does)
  const w = written();
  w.write("The shelf is 300 deep. It is strong enough for the books. The sizes are on the sheet. Ask me anything else.");
  assert.deepEqual(w.said, ["The shelf is 300 deep."], "the claim and everything after it wait for the checked answer");
  const v = written();
  v.write("Whether it is strong enough is for an engineer to confirm. The sizes are on the sheet. Ask me.");
  assert.deepEqual(v.said, ["Whether it is strong enough is for an engineer to confirm.", "The sizes are on the sheet."], "saying who confirms it is not a claim");
}
// what is left to say: spacing, case and a dropped "okay" don't matter; nothing from the middle is dropped
assert.equal(leftToSay("Okay, you have nothing tomorrow. Enjoy it.", ["You have nothing tomorrow."]), "Enjoy it.");
assert.equal(leftToSay("you  have NOTHING tomorrow! Enjoy it.", ["You have nothing tomorrow."]), "Enjoy it.");
assert.equal(leftToSay("Something went wrong on my side: x.", ["Let me look."]), "Something went wrong on my side: x.", "none of it said: all of it");
assert.equal(leftToSay("Got it. Yes. The gate is open.", ["Got it. Yes."]), "The gate is open.", "a merged first piece");
assert.equal(leftToSay("A. B. C.", ["A.", "B.", "C."]), "");
assert.equal(leftToSay("Two meetings, at 9 and 11.", ["Two meetings."]), "Two meetings, at 9 and 11.", "a changed sentence is said whole, never cut");

// ---------- on the call ----------
const records = (event: string) => (db.prepare("SELECT ref, detail FROM audit_log WHERE event = ? ORDER BY id").all(event) as { ref: string; detail: string }[]).map(r => ({ ref: r.ref, ...JSON.parse(r.detail) }));
const drain = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const tick = async (ms: number) => { mock.timers.tick(ms); await drain(); };

function setup() {
  db.prepare("DELETE FROM audit_log").run();
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const sent: Record<string, unknown>[] = [];
  const asked: HandOver[] = [];
  const finish: ((answer: Answer) => void)[] = [];
  const delivered: string[] = [];
  const call = new VoiceCall({
    answer: t => { asked.push(t); return new Promise(resolve => finish.push(resolve)); },
    fillerMs: 0, settleMs: 0, lateMs: 0, lineIdleMs: 500,
    talk: (text: string) => smallTalk(text, ["Mira"]), progress: asksProgress,
    deliver: async (text) => { delivered.push(text); return false; },
  });
  call.attach({ send: e => { sent.push(e); return `event_${sent.length}`; } });
  const origin = Date.now();
  const at = () => Date.now() - origin;
  const owner = (text: string) => call.onEvent({ type: "session.input_transcript.delta", delta: text, start_ms: at() + 1, end_ms: at() + 2 });
  const voice = (text: string) => call.onEvent({ type: "session.output_transcript.delta", delta: text, start_ms: at() + 3, end_ms: at() + 4 });
  const handOver = async (id: string) => { call.onEvent({ type: "session.delegation.created", delegation: { id }, offset_ms: at() + 5 }); await drain(); await tick(0); };
  const spoken = () => sent.filter(e => e.type === "session.commentary.append").map(e => e.content);
  const close = async () => { call.end(); for (const resolve of finish) resolve(null); await drain(); mock.timers.reset(); };
  return { call, sent, asked, finish, delivered, owner, voice, handOver, spoken, close };
}

// Sentences go to the voice as they come; at the end only what is left, once. The whole answer is never played as a
// recording on top. The timing record says it was said as written.
{
  const s = setup();
  try {
    await tick(3000);
    s.owner("What's on tomorrow"); await s.handOver("tomorrow");
    await tick(400); s.voice("One sec."); await tick(300);
    const early = s.asked[0].early!;
    assert.equal(early.say("Tomorrow has two things on."), true);
    assert.deepEqual(s.spoken(), ["Tomorrow has two things on."]);
    s.voice("Tomorrow has two things on."); await tick(800);
    assert.equal(early.say("The first is at nine."), true);
    s.voice("The first is at nine."); await tick(300);
    s.finish[0]({ spoken: "Tomorrow has two things on. The first is at nine. The second is at three." }); await drain(); await tick(0);
    assert.deepEqual(s.spoken(), ["Tomorrow has two things on.", "The first is at nine.", "The second is at three."], "nothing said twice");
    assert.deepEqual(s.delivered, [], "never played again as a recording");
    const replied = records("replied");
    assert.equal(replied.length, 1); assert.equal(replied[0].as_written, true); assert.equal(typeof replied[0].answer_ms, "number");
    assert.equal(records("answered").at(-1).as_written, true);
  } finally { await s.close(); }
}

// He cuts in while it is being said: nothing more of it is said, now or at the end.
{
  const s = setup();
  try {
    await tick(3000);
    s.owner("What's on tomorrow"); await s.handOver("cut");
    await tick(700);
    assert.equal(s.asked[0].early!.say("Tomorrow has two things on."), true);
    s.voice("Tomorrow has"); await tick(200);
    s.owner("Hang on"); await tick(50);
    assert.equal(s.asked[0].early!.say("The first is at nine."), false, "after he cut in, nothing more goes");
    s.finish[0]({ spoken: "Tomorrow has two things on. The first is at nine." }); await drain(); await tick(0);
    assert.deepEqual(s.spoken(), ["Tomorrow has two things on."]);
  } finally { await s.close(); }
}

// He has just spoken over the start: the answer is not begun over him; it is said whole at the end, as before.
{
  const s = setup();
  try {
    await tick(3000);
    s.owner("What's on tomorrow"); await s.handOver("over");
    await tick(500); s.owner("okay"); await tick(100);
    assert.equal(s.asked[0].early!.say("Tomorrow has two things on."), false);
    await tick(3000);
    s.finish[0]({ spoken: "Tomorrow has two things on." }); await drain(); await tick(0);
    assert.ok(s.spoken().includes("Tomorrow has two things on."));
    assert.equal(s.spoken().filter(x => x === "Tomorrow has two things on.").length, 1);
  } finally { await s.close(); }
}

// Words said, then a step: what he says during the step is not cutting in, and the rest is said when it comes. A turn
// that fails after words were said ends with a sorry, never silence.
{
  const s = setup();
  try {
    await tick(3000);
    s.owner("What's on tomorrow"); await s.handOver("step");
    await tick(700);
    const early = s.asked[0].early!;
    assert.equal(early.say("You have two things tomorrow."), true);
    s.voice("You have two things tomorrow."); await tick(600);
    early.stepped();
    assert.equal(records("stepped").length, 1);
    s.owner("okay"); await tick(2000);
    s.finish[0]({ spoken: "You have two things tomorrow.\n\nThe second moved to three." }); await drain(); await tick(0);
    assert.deepEqual(s.spoken(), ["You have two things tomorrow.", "The second moved to three."], "the rest is said once");
    assert.equal(records("interrupted").length, 0);
  } finally { await s.close(); }
  const f = setup();
  try {
    await tick(3000);
    f.owner("What's on tomorrow"); await f.handOver("fails");
    await tick(700);
    assert.equal(f.asked[0].early!.say("Let me see."), true);
    f.finish[0](null); await drain(); await tick(0);
    assert.deepEqual(f.spoken(), ["Let me see.", SORRY]);
  } finally { await f.close(); }
}

console.log("voice-written: sentences said as written, once, never over him or after he cut in; a step keeps the turn working; timed");

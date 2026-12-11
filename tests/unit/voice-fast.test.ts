// Talking fast on a call (voice.fast_talk, fastTalk.ts): the call's voice answers ordinary talk itself, at once; every
// other line still reaches the bot, once, and a voice answer that wasn't its own to give is checked by the bot, which
// says nothing more when there is nothing to add. Its own exchanges go into the bot's conversation, and each line gets
// a timing record. With the setting off a call works exactly as before. Scripted events and a clock under control; no
// real call.
import "../isolate.js";
import assert from "node:assert/strict";
import { mock } from "node:test";
import { db } from "../../src/store/db.js";
import { ADDED_MS, FILLER, PROMISE_WAIT_MS, SPEAK_AFTER_MS, TALK_NOTE, VoiceCall, type Answer, type HandOver } from "../../src/gateway/voiceCall.js";
import { asksProgress, smallTalk } from "../../src/gateway/smalltalk.js";
import { CHAT_DONE, CHAT_NOTE, chatLine } from "../../src/gateway/fastTalk.js";

const records = (event: string) => (db.prepare("SELECT ref, detail FROM audit_log WHERE event = ? ORDER BY id").all(event) as { ref: string; detail: string }[]).map(r => ({ ref: r.ref, ...JSON.parse(r.detail) }));
const drain = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const tick = async (ms: number) => { mock.timers.tick(ms); await drain(); };
const QUIET: Answer = { silent: "", quiet: true };

function setup(o: { fast?: boolean; fillerMs?: number } = {}) {
  db.prepare("DELETE FROM audit_log").run();
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const sent: Record<string, unknown>[] = [];
  const asked: HandOver[] = [];
  const finish: ((answer: Answer) => void)[] = [];
  const cancelled: string[] = [];
  const owns: { heard?: string; said?: string }[] = [];
  const call = new VoiceCall({
    answer: t => { asked.push(t); return new Promise(resolve => finish.push(resolve)); },
    cancel: id => { cancelled.push(id); },
    fillerMs: o.fillerMs ?? 0, settleMs: 0, lateMs: 0, lineIdleMs: 500,
    talk: (text: string) => smallTalk(text, ["Mira"]), progress: asksProgress,
    chat: (text: string) => chatLine(text, ["Mira"]),
    own: (x) => { owns.push(x); },
  });
  call.attach({ send: e => { sent.push(e); return `event_${sent.length}`; } }, undefined, { fast: o.fast !== false });
  const origin = Date.now();
  const at = () => Date.now() - origin;
  const owner = (text: string, start = at() + 1) => call.onEvent({ type: "session.input_transcript.delta", delta: text, start_ms: start, end_ms: start + 1 });
  const voice = (text: string) => call.onEvent({ type: "session.output_transcript.delta", delta: text, start_ms: at() + 3, end_ms: at() + 4 });
  const handOver = async (id: string) => { call.onEvent({ type: "session.delegation.created", delegation: { id }, offset_ms: at() + 5 }); await drain(); await tick(0); };
  const notes = (id: string) => sent.filter(e => e.type === "session.thinking.append" && e.delegation_id === id).map(e => e.content);
  const spoken = () => sent.filter(e => e.type === "session.commentary.append").map(e => e.content);
  const close = async () => { call.end(); for (const resolve of finish) resolve(null); await drain(); mock.timers.reset(); };
  return { call, sent, asked, finish, cancelled, owns, owner, voice, handOver, notes, spoken, close, at };
}

// Off (the setting's default): a line the voice could answer itself still goes to the bot, as before. Nothing new is
// recorded and nothing is written to the bot's conversation by the call.
{
  const s = setup({ fast: false });
  try {
    await tick(3000);
    s.owner("What's the time?"); await s.handOver("time");
    assert.equal(s.asked.length, 1, "off: every line that is not small talk is the bot's");
    s.finish[0]({ spoken: "Twenty to four." }); await drain();
    assert.deepEqual(s.spoken(), ["Twenty to four."]);
    s.voice("Twenty to four."); await tick(600);
    // a line the voice answered by itself during work still goes to the bot and takes the work's place, as before
    s.owner("Can you compare three heaters for the back room"); await s.handOver("work");
    assert.equal(s.asked.length, 2);
    await tick(3000); s.owner("What's the time?"); s.voice("Twenty to four."); await tick(ADDED_MS + 100);
    assert.equal(s.asked.length, 3); assert.deepEqual(s.cancelled, [s.asked[1].jobId]);
    assert.equal(s.owns.length, 0, "off: nothing of the call's own is written to the bot's conversation");
    assert.deepEqual(records("replied").map(r => r.by), ["brain"], "off: only the bot's answer read out is timed (as on every call)");
    assert.equal(records("call.start").at(-1).fast, undefined);
  } finally { await s.close(); }
}

// Fast: "What's the time?" handed over is the voice's own to answer: no bot turn, the hand-over is closed with a quiet
// note, and his line and its answer go into the bot's conversation. The timing is recorded.
{
  const s = setup();
  try {
    await tick(3000);
    assert.equal(records("call.start").at(-1).fast, true);
    s.owner("What's the time?", 3001); await s.handOver("time");
    assert.equal(s.asked.length, 0, "no bot turn");
    assert.deepEqual(s.notes("time"), [CHAT_NOTE]);
    s.voice("Twenty to four."); await tick(600);
    assert.deepEqual(s.owns, [{ heard: "What's the time?" }, { said: "Twenty to four." }]);
    const timing = records("replied").at(-1);
    assert.equal(timing.by, "voice"); assert.equal(typeof timing.ms, "number"); assert.ok(timing.ms >= 0 && timing.ms < 1000);
    // a hand-over for small talk is closed as before
    s.owner("Hey Mira, how are you"); await s.handOver("hello");
    assert.deepEqual(s.notes("hello"), [TALK_NOTE]); assert.equal(s.asked.length, 0);
  } finally { await s.close(); }
}

// Fast: the voice answers small talk and its own kinds without handing over. No bot turn; the exchanges are kept.
{
  const s = setup();
  try {
    await tick(3000);
    s.owner("Hey Mira, how are you going"); s.voice("Good, thanks. You?"); await tick(PROMISE_WAIT_MS + 1000);
    s.owner("What's 15 times 12?"); s.voice("That's 180."); await tick(PROMISE_WAIT_MS + 1000);
    s.owner("Sorry, say that again?"); s.voice("180."); await tick(PROMISE_WAIT_MS + 1000);
    assert.equal(s.asked.length, 0, "no bot turn for the voice's own lines");
    assert.deepEqual(s.owns, [
      { heard: "Hey Mira, how are you going", said: "Good, thanks. You?" },
      { heard: "What's 15 times 12?", said: "That's 180." },
      { heard: "Sorry, say that again?", said: "180." },
    ]);
    assert.equal(records("replied").filter(r => r.by === "voice").length, 3);
    // a hand-over that turns up late for its own line has nothing to answer
    await s.handOver("late"); assert.equal(s.asked.length, 0); assert.deepEqual(s.notes("late"), [CHAT_DONE]);
  } finally { await s.close(); }
}

// Fast: a question about his own things is never left to the voice. It answered by itself; the bot gets the line
// with what the voice said, once it has finished saying it, and checks it. Nothing to add: nothing more is said.
{
  const s = setup({ fillerMs: 1000 });
  try {
    await tick(3000);
    s.owner("What's on my calendar tomorrow"); s.voice("Nothing on"); await tick(400); s.voice(" tomorrow, as far as I know.");
    await tick(PROMISE_WAIT_MS + 1000);
    assert.equal(s.asked.length, 1, "the bot has it");
    assert.equal(s.asked[0].by, "unhanded"); assert.equal(s.asked[0].check, true);
    assert.equal(s.asked[0].voiceSaid, "Nothing on tomorrow, as far as I know.", "all of what it said");
    await tick(8000);
    assert.deepEqual(s.spoken(), [], "no \"Still on it.\" after an answer he already has");
    s.finish[0](QUIET); await drain();
    assert.deepEqual(s.spoken(), [], "nothing to add: nothing more is said");
    const timing = records("replied").at(-1);
    assert.equal(timing.by, "voice"); assert.equal(timing.checked, true); assert.equal(timing.quiet, true);
    assert.ok(records("answered").some(r => r.quiet === true));
    assert.equal(s.owns.length, 0, "the bot's own turn keeps this exchange");
  } finally { await s.close(); }
}

// ...and when the voice had it wrong, the bot's correction is said, plainly and once. A bot answer that only says it
// again is not said at all. Even a short line goes to the bot.
{
  const s = setup();
  try {
    await tick(3000);
    s.owner("Any emails?"); s.voice("No new emails."); await tick(PROMISE_WAIT_MS + 600);
    assert.equal(s.asked.length, 1); assert.equal(s.asked[0].check, true);
    s.finish[0]({ spoken: "Sorry, I had that wrong: two came in this morning, both from Rowan." }); await drain();
    assert.deepEqual(s.spoken(), ["Sorry, I had that wrong: two came in this morning, both from Rowan."]);
    s.voice("Sorry, I had that wrong: two came in this morning, both from Rowan."); await tick(5000);
    s.owner("Is the library open on Sunday"); s.voice("Yes, it opens at ten on Sundays."); await tick(PROMISE_WAIT_MS + 600);
    assert.equal(s.asked.length, 2);
    s.finish[1]({ spoken: "Yes, it opens at ten on Sundays." }); await drain();
    assert.equal(s.spoken().length, 1, "a repeat is not said");
    assert.ok(records("answered").some(r => r.repeat === true));
  } finally { await s.close(); }
}

// Fast: a real request reaches the bot exactly once, whether the voice hands it over or only says it will do it.
{
  const s = setup();
  try {
    await tick(3000);
    s.owner("Can you send the summary to Rowan"); s.voice("Sure, one sec."); await s.handOver("send");
    assert.equal(s.asked.length, 1); assert.equal(s.asked[0].check, undefined, "the voice only acknowledged: the bot answers");
    await s.handOver("send-again"); await tick(PROMISE_WAIT_MS + 1000);
    assert.equal(s.asked.length, 1, "one line of his, one turn");
    s.finish[0]({ spoken: "Sent." }); await drain();
    await tick(5000);
    // no hand-over at all, only a promise: the gateway sends it on, and the bot is not invited to stay quiet
    s.owner("Book the table for Friday"); s.voice("Sure, I'll book it now."); await tick(PROMISE_WAIT_MS + 600);
    assert.equal(s.asked.length, 2); assert.equal(s.asked[1].by, "promise"); assert.equal(s.asked[1].check, undefined);
  } finally { await s.close(); }
}

// Fast: the voice asked him one question back: his answer is the next line, judged on its own. The exchange is kept.
{
  const s = setup();
  try {
    await tick(3000);
    s.owner("What about the other one"); s.voice("Which one do you mean?"); await tick(PROMISE_WAIT_MS + 1000);
    assert.equal(s.asked.length, 0);
    assert.deepEqual(s.owns, [{ heard: "What about the other one", said: "Which one do you mean?" }]);
  } finally { await s.close(); }
}

// Fast: while work goes on, his small talk and the voice's own kinds don't stop and restart the work.
{
  const s = setup();
  try {
    await tick(3000);
    s.owner("Can you compare three heaters for the back room"); await s.handOver("work");
    assert.equal(s.asked.length, 1);
    await tick(3000); s.owner("What's the time?"); s.voice("Twenty to four."); await tick(ADDED_MS + 100);
    assert.equal(s.asked.length, 1, "the work carries on"); assert.deepEqual(s.cancelled, []);
    assert.deepEqual(s.owns, [{ heard: "What's the time?", said: "Twenty to four." }]);
    s.finish[0]({ spoken: "The second one is the best fit." }); await tick(SPEAK_AFTER_MS + 200);
    assert.deepEqual(s.spoken(), ["The second one is the best fit."]);
    // a real addition still goes to the work, as before
    await tick(5000); s.owner("Can you check the warranty on the first one"); await s.handOver("more");
    s.finish[1]({ spoken: "Five years." }); await drain();
    assert.equal(s.asked.length, 2);
  } finally { await s.close(); }
}

// Fast: he moves on while a check is still running. The check stops (it was answered on the call), the new line goes
// to the bot with what was said before, not as a line still waiting for its answer. The old check is never said.
{
  const s = setup();
  try {
    await tick(3000);
    s.owner("What's on my calendar tomorrow"); s.voice("Nothing tomorrow."); await tick(PROMISE_WAIT_MS + 600);
    assert.equal(s.asked.length, 1); const checkJob = s.asked[0].jobId;
    await tick(500); s.owner("And what about Friday"); await s.handOver("friday");
    assert.equal(s.asked.length, 2);
    assert.equal(s.asked[1].corrects, undefined); assert.deepEqual(s.asked[1].carried, []);
    assert.deepEqual(s.asked[1].checked, [{ line: "What's on my calendar tomorrow", said: "Nothing tomorrow." }]);
    assert.deepEqual(s.cancelled, [checkJob]);
    s.finish[0]({ spoken: "Sorry, I had that wrong." }); s.finish[1]({ spoken: "Friday is clear." }); await drain();
    assert.deepEqual(s.spoken(), ["Friday is clear."]);
  } finally { await s.close(); }
}

// Fast: Stop on the call bar still cuts a correction that was coming; and an answer waits while he is talking.
{
  const s = setup();
  try {
    await tick(3000);
    s.owner("Any messages from Rowan"); s.voice("None today."); await tick(PROMISE_WAIT_MS + 600);
    assert.equal(s.asked.length, 1);
    s.call.control({ type: "call_control", action: "stop", session: "x" } as never);
    s.finish[0]({ spoken: "Sorry, I had that wrong: one came at noon." }); await drain();
    assert.deepEqual(s.spoken(), [], "he stopped it");
    await tick(5000);
    s.owner("Can you find the opening hours for the library"); await s.handOver("hours");
    await tick(4000); s.owner("mm"); await tick(300);
    s.finish[1]({ spoken: "Nine to five." }); await drain();
    assert.deepEqual(s.spoken(), [], "not over him");
    await tick(SPEAK_AFTER_MS); assert.deepEqual(s.spoken(), ["Nine to five."]);
  } finally { await s.close(); }
}

// Fast: the timing of a bot's answer. His last word, the voice's acknowledgement, the answer read out.
{
  const s = setup({ fillerMs: 6000 });
  try {
    await tick(3000);
    s.owner("Can you find the opening hours for the library", 3001); await s.handOver("hours");
    await tick(600); s.voice("One sec."); await tick(600);
    s.finish[0]({ spoken: "Nine to five, weekdays." }); await drain();
    await tick(100); s.voice("Nine to five, weekdays.");
    const timing = records("replied").at(-1);
    assert.equal(timing.by, "brain");
    assert.ok(timing.ms >= 0 && timing.ms < 2000, `first words ${timing.ms} ms after his last word`);
    assert.ok(timing.answer_ms > timing.ms, "the answer came after the acknowledgement");
    assert.equal(timing.words_end_ms, 3002);
    assert.deepEqual(s.spoken(), ["Nine to five, weekdays."]);
    assert.ok(!s.spoken().includes(FILLER));
  } finally { await s.close(); }
}

// The briefing is brought up to date only at a quiet moment (an instruction can cut into speech), and only talking fast.
{
  const s = setup();
  try {
    await tick(3000);
    assert.equal(s.call.brief("(Tavi) Briefing update. Now: 3:44 pm."), true);
    s.owner("Hey Mira, how are you going");
    assert.equal(s.call.brief("(Tavi) Briefing update. Now: 3:45 pm."), false, "not while he is talking");
    s.voice("Good, thanks.");
    assert.equal(s.call.brief("(Tavi) Briefing update. Now: 3:45 pm."), false, "not while the voice is talking");
    await tick(PROMISE_WAIT_MS + 1000);
    assert.equal(s.call.brief("(Tavi) Briefing update. Now: 3:45 pm."), true);
    assert.deepEqual(s.sent.filter(e => e.type === "session.instructions.append").map(e => e.content), ["(Tavi) Briefing update. Now: 3:44 pm.", "(Tavi) Briefing update. Now: 3:45 pm."]);
    assert.equal(records("briefed").length, 2);
  } finally { await s.close(); }
  const off = setup({ fast: false });
  try { await tick(3000); assert.equal(off.call.brief("(Tavi) Briefing update."), false); } finally { await off.close(); }
}

console.log("voice-fast: own lines answered once and kept, every other line reaches the bot once, checks stay quiet unless wrong, timing recorded, off unchanged");

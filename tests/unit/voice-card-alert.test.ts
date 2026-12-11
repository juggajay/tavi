// A command permission card waiting on his phone is said on the call at once (11 December 2026): even while the bot's
// turn waits on it, once he is not mid-sentence; once only (it is that hand-over's one line while it waits, so the
// "Still on it." filler is not said on top); never at a round table, on a resting call or after the call.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { db } from "../../src/store/db.js";
import { VoiceCall, type Answer } from "../../src/gateway/voiceCall.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (ok()) return;
  throw new Error("timed out");
};
const CARD = "Pebble wants to delete some of its own working files. The permission card is waiting on your phone: tap your answer there.";
const commentary = (sent: Record<string, unknown>[]) => sent.filter((e) => e.type === "session.commentary.append");
const alerts = () => (db.prepare("SELECT ref, detail FROM audit_log WHERE event = 'commentary' ORDER BY id").all() as { ref: string; detail: string }[])
  .map((r) => ({ ref: r.ref, ...JSON.parse(r.detail) })).filter((r) => r.kind === "alert");
// (the call's own timers do not hold the process open: a server does)
const alive = setInterval(() => {}, 1000);

/* ---------- while his own request waits on the card: said as that hand-over's line, once, no filler on top ---------- */
{
  const sent: Record<string, unknown>[] = [];
  let release!: (a: Answer) => void;
  const remembered: string[] = [];
  const c = new VoiceCall({ answer: () => new Promise((resolve) => (release = resolve)), fillerMs: 300, settleMs: 10, lineIdleMs: 60, remember: (line) => remembered.push(line) });
  c.attach({ send: (e) => (sent.push(e), `ev_${sent.length}`) });
  c.onEvent({ type: "session.input_transcript.delta", delta: "Make the open day poster on your computer", start_ms: 1000, end_ms: 2000 });
  c.onEvent({ type: "session.delegation.created", delegation: { id: "item_poster" }, offset_ms: 2100 });
  await sleep(50);
  const said = c.alert(CARD, "command:itm_0a", 8000, 20);
  await sleep(900);
  assert.equal(commentary(sent).length, 0, "not over him (he spoke a moment ago), and no filler: the card's line is this turn's one line");
  assert.equal(await said, true);
  assert.deepEqual(commentary(sent).map((e) => [e.delegation_id, e.content]), [["item_poster", CARD]], "said once, as the hand-over's line while it waits");
  assert.ok(remembered.includes(`Assistant: ${CARD}`));
  await sleep(500);
  assert.equal(commentary(sent).length, 1, "nothing else said while the card waits");
  release({ spoken: "The poster is ready." });
  await until(() => commentary(sent).length === 2);
  assert.deepEqual(commentary(sent).at(-1), { type: "session.commentary.append", delegation_id: "item_poster", content: "The poster is ready." }, "the answer still comes after it");
  assert.equal(alerts().length, 1); assert.equal(alerts()[0].text, CARD);
  c.end();
  assert.equal(await c.alert(CARD, "command:itm_0b", 300, 20), false, "nothing to say it to once the call's over");
}

/* ---------- a job's card while nothing is in hand: said for the call as a whole ---------- */
{
  const sent: Record<string, unknown>[] = [];
  const c = new VoiceCall({ answer: async () => ({ spoken: "An answer." }), fillerMs: 0, settleMs: 10, lineIdleMs: 60 });
  c.attach({ send: (e) => (sent.push(e), `ev_${sent.length}`) });
  assert.equal(await c.alert(CARD, "command:itm_0c", 3000, 20), true);
  assert.deepEqual(commentary(sent).map((e) => [e.delegation_id, e.content]), [[null, CARD]]);
  assert.equal(alerts().at(-1)!.ref, "command:itm_0c");
  c.end();
}

/* ---------- at a round table it is not said (the notice and the card stay on his screen) ---------- */
{
  const sent: Record<string, unknown>[] = [];
  const c = new VoiceCall({ answer: async () => ({ spoken: "An answer." }), fillerMs: 0, settleMs: 10, lineIdleMs: 60, table: () => true });
  c.attach({ send: (e) => (sent.push(e), `ev_${sent.length}`) });
  assert.equal(await c.alert(CARD, "command:itm_0d", 300, 20), false);
  assert.equal(commentary(sent).length, 0);
  c.end();
}

clearInterval(alive);
console.log("voice card alert: ok");

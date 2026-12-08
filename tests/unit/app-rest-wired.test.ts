// The rest logic wired to a real call's events (server.ts, appVoice.ts, voiceCall.ts), with the fake voice service: a
// sign-off rests the call once the voice's own sign-off has played; resting mutes his microphone at the voice service's
// end as well, holds the PC's lock, and waking undoes both and makes the voice say nothing; quiet_s from Settings; never
// while a bot works on what he asked; and a web call is never rested.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { mock } from "node:test";
import { rig, until } from "./hq-api-fixture.test.js";
import { startGateway } from "../gateway.js";
import { Sideband } from "../../src/gateway/live.js";
import type { Engine } from "../../src/hq/contract.js";
import { db } from "../../src/store/db.js";
import { makeLinkTicket } from "../../src/gateway/appLink.js";
import { REST_NOTE } from "../../src/gateway/voiceCall.js";
import { updateSettings } from "../../src/store/settings.js";

process.env.LH_V3 = "1";
let slow = false;
const engine: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(bot, _input, on) {
  if (slow) await new Promise((r) => setTimeout(r, 6000)); // a bot working on it for six seconds
  on({ type: "done", text: "It'll be fine all day.", engine: bot.primary });
} };
const r = await rig(engine);
const gw = await startGateway({ seed: false });
const { voiceCall } = await import("../../src/gateway/server.js");
const sent: Record<string, unknown>[] = [];
mock.method(Sideband.prototype, "attach", async () => {});
mock.method(Sideband.prototype, "send", (e: Record<string, unknown>) => { sent.push(e); return `test_${sent.length}`; });
const realFetch = globalThis.fetch;
let sessions = 0;
mock.method(globalThis, "fetch", (async (input, init) => {
  if (String(input) === "https://api.openai.com/v1/live/sessions") return new Response(JSON.stringify({ session: { id: `rest-session-${++sessions}` }, transport: { sdp: "v=0 answer" } }), { status: 201 });
  return realFetch(input, init);
}) as typeof fetch);
const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await realFetch(gw.base + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json() as Record<string, unknown> };
};
type Msg = { id: number; event: string; data: Record<string, unknown>; at: number };
async function stream(path: string, key: string) {
  const res = await realFetch(gw.base + path, { headers: { "X-Tavi-App": key } });
  const got: Msg[] = [];
  void (async () => {
    const reader = res.body!.getReader(), text = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += text.decode(value, { stream: true });
        for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
          const lines = buf.slice(0, i).split("\n");
          buf = buf.slice(i + 2);
          const field = (k: string) => lines.find((l) => l.startsWith(`${k}: `))?.slice(k.length + 2) ?? "";
          got.push({ id: Number(field("id")), event: field("event"), data: JSON.parse(field("data")), at: Date.now() });
        }
      }
    } catch { /* closed */ }
  })();
  return got;
}
const rests = (got: Msg[]) => got.filter((m) => m.event === "rest");
let failed = true;
try {
  process.env.LH_NO_VOICE = "0";
  process.env.OPENAI_API_KEY = "made-up-for-this-test";
  updateSettings({ "app.quiet_s": 5 }, "local");
  const ticket = new URL(decodeURIComponent(makeLinkTicket({ host: "tavi.example" }).link.slice("taviar://link?ticket=".length)));
  const key = String((await post(ticket.pathname, { name: "Test Phone" })).data.key);
  const app = { "X-Tavi-App": key };
  const started = await post("/api/app/voice/session", { sdp: "v=0 offer", client_id: "install-1" }, app);
  assert.equal(started.status, 201);
  assert.equal(started.data.quiet_s, 5);
  const id = String((started.data.session as { id: string }).id);
  const got = await stream(String(started.data.events), key);
  await until(() => got.some((m) => m.event === "hello"));

  /* ---------- asked: after the voice's own sign-off has played ---------- */
  const said = Date.now();
  voiceCall.onEvent({ type: "session.input_transcript.delta", delta: "Thanks Pebble, that's all.", start_ms: 1000, end_ms: 1600 });
  voiceCall.onEvent({ type: "session.output_transcript.delta", delta: "Talk soon.", start_ms: 2000, end_ms: 2700 });
  await until(() => rests(got).length === 1, 6000);
  const asked = rests(got)[0];
  assert.deepEqual(asked.data, { why: "asked" });
  // his words ended at 1.6 s on the call's clock and the sign-off at 2.7 s: it is played 1.1 s after his words arrived
  assert.ok(asked.at - said >= 1800, `not before the sign-off has played (${asked.at - said} ms)`);
  assert.ok(asked.at - said <= 3500, `and soon after (${asked.at - said} ms)`);
  assert.equal(voiceCall.resting, true, "the PC's own lock is on");
  assert.ok(sent.some((e) => e.type === "session.input_audio.mute"), "his microphone's sound is muted at the voice service's end too");
  const state = db.prepare("SELECT detail FROM audit_log WHERE event = 'app.voice.state' ORDER BY id DESC").get() as { detail: string };
  assert.deepEqual(JSON.parse(state.detail), { state: "resting", by: "pc", why: "asked" });

  /* ---------- resting: nothing he says starts a reply ---------- */
  voiceCall.onEvent({ type: "session.input_transcript.delta", delta: "Pebble, email the quote", start_ms: 9000, end_ms: 9800 });
  voiceCall.onEvent({ type: "session.delegation.created", delegation: { id: "resting-1" }, offset_ms: 10_000 });
  assert.deepEqual(sent.at(-1), { type: "session.thinking.append", delegation_id: "resting-1", content: REST_NOTE });
  assert.equal(db.prepare("SELECT 1 FROM jobs WHERE request LIKE '%email the quote%'").get(), undefined, "no bot is asked");

  /* ---------- waking: both locks off, and the voice says nothing first ---------- */
  const from = sent.length;
  const woke = Date.now();
  assert.equal((await post("/api/app/voice/state", { session: id, state: "awake" }, app)).status, 200);
  assert.equal(voiceCall.resting, false);
  assert.deepEqual(sent.slice(from).map((e) => e.type), ["session.input_audio.unmute"], "only the microphone back on: nothing for the voice to say");

  /* ---------- quiet: quiet_s (5 s here, from Settings) after waking ---------- */
  await until(() => rests(got).length === 2, 9000);
  const quiet = rests(got)[1];
  assert.deepEqual(quiet.data, { why: "quiet" });
  assert.ok(quiet.at - woke >= 4900 && quiet.at - woke <= 6500, `quiet after 5 s (${quiet.at - woke} ms)`);
  assert.ok(quiet.id > asked.id);

  /* ---------- never while a bot works on what he asked: the quiet clock starts after its answer is said ---------- */
  assert.equal((await post("/api/app/voice/state", { session: id, state: "awake" }, app)).status, 200);
  slow = true;
  const tl = voiceCall.timeline ?? 0;
  voiceCall.onEvent({ type: "session.input_transcript.delta", delta: "What's the weather tomorrow?", start_ms: tl, end_ms: tl + 600 });
  voiceCall.onEvent({ type: "session.delegation.created", delegation: { id: "work-1" }, offset_ms: tl + 800 });
  await until(() => sent.some((e) => e.type === "session.commentary.append" && String(e.content).includes("fine all day")), 12_000);
  assert.equal(rests(got).length, 2, "no rest while the bot worked (six seconds, longer than quiet_s)");
  const answerAt = Date.now();
  const now = voiceCall.timeline ?? 0;
  voiceCall.onEvent({ type: "session.output_transcript.delta", delta: "It'll be fine all day.", start_ms: now, end_ms: now + 1500 });
  await until(() => rests(got).length === 3, 12_000);
  const afterWork = rests(got)[2];
  assert.deepEqual(afterWork.data, { why: "quiet" });
  assert.ok(afterWork.at - answerAt >= 6300, `quiet_s from the end of the answer as played (${afterWork.at - answerAt} ms)`);
  slow = false;

  /* ---------- a web call is never rested ---------- */
  const web = await post("/api/session", { sdp: "v=0 web", client_id: "web-phone" });
  assert.equal(web.status, 201);
  await until(() => got.some((m) => m.event === "end"));
  const before = sent.length;
  voiceCall.onEvent({ type: "session.input_transcript.delta", delta: "Thanks Pebble, that's all.", start_ms: 1000, end_ms: 1600 });
  voiceCall.onEvent({ type: "session.output_transcript.delta", delta: "Talk soon.", start_ms: 2000, end_ms: 2700 });
  await new Promise((ok) => setTimeout(ok, 3500));
  assert.equal(voiceCall.resting, false);
  assert.equal(sent.slice(before).some((e) => String(e.type).startsWith("session.input_audio")), false, "the web call is as it was");
  failed = false;
  console.log("app-rest-wired: asked after the sign-off played, the locks, waking quietly, quiet_s, never during work and web calls untouched passed");
} finally {
  voiceCall.end();
  await r.close(); mock.restoreAll();
  await gw.stop(failed ? 1 : 0);
}

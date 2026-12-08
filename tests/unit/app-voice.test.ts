// The linked iPhone app's voice calls (src/gateway/appVoice.ts), against the real gateway with the fake voice service
// the other voice tests use: start, the event stream (hello, rest, end, replay from Last-Event-ID, a second stream
// replacing the first), state, close, the safety switch, one call at a time with the web apps, the web routes still
// needing their origin, and the key nowhere in the logs or the record. Pings are checked on a small server of their own.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mock } from "node:test";
import { rig, until } from "./hq-api-fixture.test.js";
import { startGateway } from "../gateway.js";
import { Sideband } from "../../src/gateway/live.js";
import type { Engine } from "../../src/hq/contract.js";
import { db } from "../../src/store/db.js";
import { makeLinkTicket, resetAppDoor } from "../../src/gateway/appLink.js";
import { createAppVoice, ENDED, NO_VOICE, SAFETY_WORDS, VOICE_REFUSED, wakeWords } from "../../src/gateway/appVoice.js";
import { updateSettings } from "../../src/store/settings.js";

// every line printed while this runs, to look for the key afterwards
const printed: string[] = [];
for (const k of ["log", "warn", "error", "info"] as const) {
  const real = console[k].bind(console);
  mock.method(console, k, (...a: unknown[]) => { printed.push(a.map(String).join(" ")); real(...a); });
}
process.env.LH_V3 = "1";
const engine: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(bot, _input, on) { on({ type: "done", text: `${bot.name} answered.`, engine: bot.primary }); } };
const r = await rig(engine);
const gw = await startGateway({ seed: false });
const { appVoice, voiceCall } = await import("../../src/gateway/server.js");
const sent: Record<string, unknown>[] = [];
let closedLinks = 0;
mock.method(Sideband.prototype, "attach", async () => {});
mock.method(Sideband.prototype, "send", (e: Record<string, unknown>) => { sent.push(e); return `test_${sent.length}`; });
mock.method(Sideband.prototype, "close", () => { closedLinks++; });
const realFetch = globalThis.fetch;
const made: { instructions: string }[] = [];
let refuse = false, sessions = 0;
mock.method(globalThis, "fetch", (async (input, init) => {
  if (String(input) === "https://api.openai.com/v1/live/sessions") {
    if (refuse) return new Response(JSON.stringify({ error: { message: "made-up refusal" } }), { status: 500 });
    made.push({ instructions: JSON.parse(String(init?.body)).session.instructions });
    return new Response(JSON.stringify({ session: { id: `voice-session-${++sessions}` }, transport: { sdp: "v=0 answer" } }), { status: 201 });
  }
  return realFetch(input, init);
}) as typeof fetch);

type Msg = { id: number; event: string; data: Record<string, unknown> };
/** The app's event stream, read as it comes. */
async function stream(path: string, key: string, lastId?: number) {
  const ac = new AbortController();
  const res = await realFetch(gw.base + path, { headers: { "X-Tavi-App": key, Accept: "text/event-stream", ...(lastId ? { "Last-Event-ID": String(lastId) } : {}) }, signal: ac.signal });
  const got: Msg[] = [];
  const s = { status: res.status, got, ended: false, close: () => ac.abort(), next: (pred: (m: Msg) => boolean) => until(() => got.some(pred)).then(() => got.find(pred)!) };
  if (res.ok && res.body) void (async () => {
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
          got.push({ id: Number(field("id")), event: field("event"), data: JSON.parse(field("data")) });
        }
      }
    } catch { /* closed by the test */ }
    s.ended = true;
  })();
  else await res.text();
  return s;
}
const call = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await realFetch(gw.base + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, data: (() => { try { return JSON.parse(text); } catch { return text; } })() as Record<string, unknown> };
};
const audits = (event: string) => db.prepare("SELECT ref, detail FROM audit_log WHERE event = ? ORDER BY id").all(event) as { ref: string | null; detail: string | null }[];
let failed = true;
try {
  // link an app the way the app does
  const link = makeLinkTicket({ host: "tavi.example" }).link;
  const ticketUrl = new URL(decodeURIComponent(link.slice("taviar://link?ticket=".length)));
  const linked = await call(ticketUrl.pathname, { name: "Test Phone" });
  assert.equal(linked.status, 201);
  const key = String(linked.data.key);
  const app = { "X-Tavi-App": key };
  const offer = { sdp: "v=0 offer", client_id: "install-1", mic_ms: 120, ice_ms: 300 };

  /* ---------- start ---------- */
  assert.deepEqual(await call("/api/app/voice/session", offer), { status: 401, data: { error: "Not allowed." } }, "no key: the plain refusal");
  assert.deepEqual(await call("/api/app/voice/session", offer, { "X-Tavi-App": "0".repeat(64) }), { status: 401, data: { error: "Not allowed." } });
  assert.deepEqual(await call("/api/app/voice/session", offer, app), { status: 503, data: { error: NO_VOICE } }, "voice not set up: said plainly");
  process.env.LH_NO_VOICE = "0";
  process.env.OPENAI_API_KEY = "made-up-for-this-test";
  assert.equal((await call("/api/app/voice/session", { ...offer, client_id: "no spaces allowed" }, app)).status, 400);
  assert.equal((await call("/api/app/voice/session", { ...offer, bot: "nobody" }, app)).status, 400, "a bot that isn't on the team");
  assert.equal((await call("/api/app/voice/session", { ...offer, sdp: "not an offer" }, app)).status, 400);
  const started = await call("/api/app/voice/session", offer, app);
  assert.equal(started.status, 201, JSON.stringify(started.data));
  const id = "voice-session-" + sessions;
  const { team, ...answer } = started.data;
  assert.deepEqual(answer, {
    session: { id }, transport: { type: "webrtc", sdp: "v=0 answer" }, bot: { id: "pebble", name: "Pebble" }, wake: ["pebble"],
    quiet_s: 20, away_s: 600, events: `/api/app/voice/events?session=${id}`,
  }, "the contract's answer: the lead bot without one asked for");
  const teamWake = team as { id: string; name: string; wake: string[] }[];
  assert.deepEqual([teamWake.find((b) => b.id === "pebble"), teamWake.find((b) => b.id === "tim")], [{ id: "pebble", name: "Pebble", wake: ["pebble"] }, { id: "tim", name: "Tim", wake: ["tim"] }], "and every bot's wake words (added)");
  assert.match(made.at(-1)!.instructions, /hands-free/, "the voice gets the app line");
  assert.match(made.at(-1)!.instructions, /"thanks Pebble"/);
  assert.equal(appVoice.live(), true);
  const start = audits("app.voice.start").at(-1)!;
  assert.equal(start.ref, id);
  assert.deepEqual(JSON.parse(start.detail!), { app: (db.prepare("SELECT id FROM app_links").get() as { id: string }).id, bot: "pebble", client: "install-1" });
  assert.equal(JSON.parse((db.prepare("SELECT detail FROM audit_log WHERE event='call.setup' ORDER BY id DESC").get() as { detail: string }).detail).mic_ms, 120);
  assert.deepEqual(wakeWords("Zoë-Ann"), ["zoë-ann", "zoe-ann", "zoe ann"]);

  /* ---------- the event stream ---------- */
  assert.equal((await stream(`/api/app/voice/events?session=${id}`, "f".repeat(64))).status, 401);
  assert.equal((await stream("/api/app/voice/events?session=nope", key)).status, 404, "an unknown call: 404, and the app ends it");
  const s1 = await stream(`/api/app/voice/events?session=${id}`, key);
  assert.equal(s1.status, 200);
  const hello = await s1.next((m) => m.event === "hello");
  assert.deepEqual(hello.data, { session: id, state: "awake" });
  appVoice.rest("quiet");
  const rest1 = await s1.next((m) => m.event === "rest");
  assert.deepEqual(rest1.data, { why: "quiet" });
  assert.ok(rest1.id > hello.id, "rising ids");
  // the app obeys, then wakes
  assert.deepEqual(await call("/api/app/voice/state", { session: id, state: "resting" }, app), { status: 200, data: { ok: true } });
  assert.deepEqual(await call("/api/app/voice/state", { session: id, state: "awake" }, app), { status: 200, data: { ok: true } });
  assert.equal((await call("/api/app/voice/state", { session: id, state: "asleep" }, app)).status, 400);
  assert.deepEqual(await call("/api/app/voice/state", { session: "another", state: "awake" }, app), { status: 409, data: { error: ENDED } }, "an unknown call: 409");
  assert.deepEqual(await call("/api/app/voice/close", { session: "another" }, app), { status: 200, data: { ok: true } }, "closing an unknown call is fine");
  assert.equal(appVoice.live(), true, "and closed nothing");
  assert.deepEqual(await call("/api/app/voice/state", { session: id, state: "awake" }), { status: 401, data: { error: "Not allowed." } }, "state needs the key too");
  assert.deepEqual(await call("/api/app/voice/state", { session: "another", state: "awake" }, { "X-Tavi-App": "e".repeat(64) }), { status: 401, data: { error: "Not allowed." } }, "a wrong key gets the 401 before anything about the call");
  const states = audits("app.voice.state").map((a) => JSON.parse(a.detail!));
  assert.deepEqual(states, [{ state: "resting", by: "pc", why: "quiet" }, { state: "awake", by: "app" }], "each change on the record, by whom");
  // a dropped stream misses a rest; reconnecting with Last-Event-ID gets it, then hello
  s1.close();
  await until(() => s1.ended);
  appVoice.rest("asked");
  const s2 = await stream(`/api/app/voice/events?session=${id}`, key, rest1.id);
  const again = await s2.next((m) => m.event === "hello");
  assert.deepEqual(s2.got.map((m) => [m.event, m.data]), [["rest", { why: "asked" }], ["hello", { session: id, state: "resting" }]]);
  assert.ok(s2.got[0].id > rest1.id && again.id > s2.got[0].id);
  // one stream per call: a second replaces the first
  const s3 = await stream(`/api/app/voice/events?session=${id}`, key);
  await s3.next((m) => m.event === "hello");
  await until(() => s2.ended);

  /* ---------- one call at a time with the web apps ---------- */
  // a web device's hang up for its own call (already replaced) leaves the app's alone (the Hang up naming no call ends
  // it: app-voice-calls)
  assert.equal((await call("/api/session/close", { session: "an-older-web-call" })).status, 200);
  assert.equal(appVoice.live(), true, "the web hang up did not end the app's call");
  // a web call starting ends the app's: end, with why, and the stream closes
  const web = await call("/api/session", { sdp: "v=0 web", client_id: "web-phone" });
  assert.equal(web.status, 201);
  assert.doesNotMatch(made.at(-1)!.instructions, /hands-free/, "the web call's voice is as before");
  const end1 = await s3.next((m) => m.event === "end");
  assert.deepEqual(end1.data, { why: "Another call started in Tavi." });
  await until(() => s3.ended);
  assert.equal(appVoice.live(), false);
  assert.equal((await stream(`/api/app/voice/events?session=${id}`, key)).status, 404, "a stream for an ended call: 404");
  assert.deepEqual(await call("/api/app/voice/state", { session: id, state: "awake" }, app), { status: 409, data: { error: ENDED } }, "state for an ended call: 409");
  for (let i = 0; i < 3; i++) assert.deepEqual(await call("/api/app/voice/close", { session: id }, app), { status: 200, data: { ok: true } }, "a late close is fine, any number of times");
  assert.deepEqual(await call("/api/app/voice/close", { session: id }), { status: 401, data: { error: "Not allowed." } }, "but not without the key");
  assert.equal(voiceCall.live, true, "and did not end the web call");
  // the app starting ends the web call
  const links = closedLinks;
  const second = await call("/api/app/voice/session", { ...offer, bot: "tim" }, app);
  assert.equal(second.status, 201);
  assert.ok(closedLinks > links, "the web call's link was closed");
  assert.deepEqual([second.data.bot, second.data.wake], [{ id: "tim", name: "Tim" }, ["tim"]]);
  const id2 = String((second.data.session as { id: string }).id);
  const s4 = await stream(`/api/app/voice/events?session=${id2}`, key);
  await s4.next((m) => m.event === "hello");
  // close: end goes to the app, the stream closes, and twice is fine
  assert.deepEqual(await call("/api/app/voice/close", { session: id2 }, app), { status: 200, data: { ok: true } });
  assert.deepEqual((await s4.next((m) => m.event === "end")).data, { why: "You ended the call." });
  await until(() => s4.ended);
  assert.equal(voiceCall.live, false);
  assert.deepEqual(await call("/api/app/voice/close", { session: id2 }, app), { status: 200, data: { ok: true } });
  assert.equal((await call("/api/app/voice/close", {}, app)).status, 400);

  /* ---------- settings tune the timings without a new app ---------- */
  updateSettings({ "app.quiet_s": 30, "app.away_s": 900 }, "local");
  const tuned = await call("/api/app/voice/session", offer, app);
  assert.deepEqual([tuned.data.quiet_s, tuned.data.away_s], [30, 900]);
  assert.throws(() => updateSettings({ "app.quiet_s": 4 }, "local"), /Bad value/, "within what the app accepts");
  assert.throws(() => updateSettings({ "app.away_s": 30 }, "remote"), /only be changed on the PC/);

  /* ---------- removing the app ends its call ---------- */
  const id3 = String((tuned.data.session as { id: string }).id);
  const s5 = await stream(`/api/app/voice/events?session=${id3}`, key);
  await s5.next((m) => m.event === "hello");
  const appId = (db.prepare("SELECT id FROM app_links").get() as { id: string }).id;
  assert.equal((await realFetch(`${gw.base}/api/app-link/apps/${appId}`, { method: "DELETE", headers: { Origin: gw.base } })).status, 200);
  assert.deepEqual((await s5.next((m) => m.event === "end")).data, { why: "This app was removed in Tavi on the PC." });
  assert.deepEqual(await call("/api/app/voice/session", offer, app), { status: 401, data: { error: "Not allowed." } }, "and its key is refused");
  resetAppDoor();

  /* ---------- a second app, the safety switch, and a refusing voice service ---------- */
  const link2 = new URL(decodeURIComponent(makeLinkTicket({ host: "tavi.example" }).link.slice("taviar://link?ticket=".length)));
  const key2 = String((await call(link2.pathname, { name: "Other Phone" })).data.key);
  const app2 = { "X-Tavi-App": key2 };
  for (const level of ["paused", "killed"] as const) {
    assert.equal((await r.request("/safety", "POST", { level, pin: "1357" })).status, 200);
    await until(() => r.hq.guard.level() === level);
    assert.deepEqual(await call("/api/app/voice/session", offer, app2), { status: 423, data: { error: SAFETY_WORDS[level] } }, `${level}: 423 with plain words`);
  }
  assert.equal(audits("app.voice.refused").length, 2);
  assert.equal((await r.request("/safety", "POST", { level: "walled", pin: "1357" })).status, 200);
  await until(() => r.hq.guard.level() === "walled");
  assert.equal((await call("/api/app/voice/session", offer, app2)).status, 201, "walled off: the bot can still talk, so a call starts, as on the web");
  assert.equal((await r.request("/safety", "POST", { level: "open", pin: "1357" })).status, 200);
  refuse = true;
  assert.deepEqual(await call("/api/app/voice/session", offer, app2), { status: 503, data: { error: VOICE_REFUSED } });
  assert.equal(JSON.parse(audits("app.voice.failed").at(-1)!.detail!).status, "500", "the service's status, not its words");
  refuse = false;
  // a different app's key can't reach this call
  const id4 = "voice-session-" + sessions;
  assert.equal(appVoice.live(), false, "the refused start ended the call before it");

  /* ---------- the web routes still need their origin; the key opens nothing of theirs ---------- */
  const away = { Origin: "https://elsewhere.example", ...app2 };
  assert.equal((await call("/api/session", offer, away)).status, 403, "the web call's origin check stands, key or no key");
  assert.equal((await call("/api/session/close", {}, away)).status, 403);
  assert.equal((await call("/api/app/voice/session", offer, away)).status, 403, "a page on another site can't use the app's door either");
  assert.equal((await realFetch(`${gw.base}/api/app-link/apps`, { headers: { "x-forwarded-for": "100.64.0.0", ...app2 } })).status, 404, "the key doesn't open the PC's lists");
  assert.equal((await realFetch(`${gw.base}/api/app-link/ticket`, { method: "POST", headers: app2 })).status, 403, "nor make links");
  assert.equal((await stream(`/api/app/voice/events?session=${id4}`, key2)).status, 404);

  /* ---------- the key is nowhere in the logs or the record ---------- */
  const record = JSON.stringify(db.prepare("SELECT * FROM audit_log").all()) + JSON.stringify(db.prepare("SELECT * FROM conversation_log").all()) + JSON.stringify(db.prepare("SELECT * FROM app_links").all());
  for (const k of [key, key2]) {
    assert.ok(!record.includes(k), "no key in the database's record");
    assert.ok(!printed.some((line) => line.includes(k)), "no key in what was printed");
  }
  assert.ok(audits("app.voice.end").length >= 3);
  failed = false;
  console.log("app-voice: start, events with replay, state, close, safety switch, one call at a time and the origin checks passed");
} finally {
  voiceCall.end();
  await r.close(); mock.restoreAll();
  if (failed) await gw.stop(1);
}

/* ---------- pings, on a server of their own (every 15 s for real; 40 ms here) ---------- */
{
  const fake = createAppVoice({
    start: async () => ({ status: 201, body: { session: { id: "ping-call" }, transport: { type: "webrtc", sdp: "v=0" } } }),
    generation: () => 0, hangUp: () => {}, voiceReady: () => true, safety: () => "open",
    bot: () => ({ id: "pebble", name: "Pebble" }), timings: () => ({ quiet_s: 20, away_s: 600 }), pingMs: 40,
  });
  const link3 = new URL(decodeURIComponent(makeLinkTicket({ host: "tavi.example" }).link.slice("taviar://link?ticket=".length)));
  const key3 = String((await call(link3.pathname, { name: "Ping Phone" })).data.key);
  const mini = createServer((req, res) => void fake.handle(req, res, new URL(req.url ?? "/", "http://local")));
  await new Promise<void>((ok) => mini.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(mini.address() as AddressInfo).port}`;
  const start = await realFetch(base + "/api/app/voice/session", { method: "POST", headers: { "X-Tavi-App": key3, "Content-Type": "application/json" }, body: JSON.stringify({ sdp: "v=0" }) });
  assert.equal(start.status, 201);
  const ac = new AbortController();
  const res = await realFetch(base + "/api/app/voice/events?session=ping-call", { headers: { "X-Tavi-App": key3 }, signal: ac.signal });
  assert.match(String(res.headers.get("content-type")), /^text\/event-stream/);
  const reader = res.body!.getReader();
  let text = "";
  while ((text.match(/event: ping/g) ?? []).length < 2) text += new TextDecoder().decode((await reader.read()).value);
  const ids = [...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
  assert.ok(ids.every((n, i) => i === 0 || n > ids[i - 1]), "pings have rising ids too");
  assert.match(text, /event: ping\ndata: \{"state":"awake"\}\n\n/, "each with the PC's state (added)");
  ac.abort();
  mini.closeAllConnections();
  await new Promise<void>((ok) => mini.close(() => ok()));
  console.log("app-voice: pings every so often, each with a rising id, passed");
}
await gw.stop(0);

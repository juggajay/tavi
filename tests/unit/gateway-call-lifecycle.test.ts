import "../isolate.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

// Evaluate the production handlers without importing server.ts, which starts the app.
const source = readFileSync(new URL("../../src/gateway/server.ts", import.meta.url), "utf8");
const start = source.indexOf('    if (req.method === "POST" && url.pathname === "/api/session") {');
const end = source.indexOf('    if (req.method === "POST" && url.pathname === "/api/session/close") {', start);
const endStart = source.indexOf("function endLive(");
const endEnd = source.indexOf("/* ---------- setup app helpers", endStart);
const liveStart = source.indexOf("const live = {");
const liveEnd = source.indexOf("\n};", liveStart) + 3;
assert.ok(start >= 0 && end > start && endStart >= 0 && endEnd > endStart && liveStart >= 0);
const code = source.slice(liveStart, liveEnd) + source.slice(endStart, endEnd)
  + "async function route(req, res, url) {\n" + source.slice(start, end) + "\n}\n({route, endLive});";
type Session = { id: string; answerSdp: string };
const pending: { resolve: (session: Session) => void; reject: (error: Error) => void; signal?: AbortSignal }[] = [];
const responses: number[] = [];
let attached = 0;
class Sideband { close() {} attach() { return Promise.resolve(); } }
let slowBody: Promise<string> | undefined;
const handlers = runInNewContext(transformSync(code, { loader: "ts", target: "es2022" }).code, {
  sameOrigin: () => true, openaiKey: () => "fixture-only", readBody: () => slowBody ?? Promise.resolve(JSON.stringify({ sdp: "v=0", client_id: "fixture-phone" })),
  hq: undefined, voiceOwner: null, callBot: undefined, callVoiceBot: undefined,
  VOICE: "fixture", Date, AbortController, process: { env: {} },
  createLiveSession: (_key: string, _sdp: string, _voice: string, _team: unknown, signal?: AbortSignal) => new Promise<Session>((resolve, reject) => { pending.push({ resolve, reject, signal }); }),
  Sideband, onLiveEvent() {}, call: { attach() { attached++; }, end() {} }, cards: { started() {} },
  audit() {}, table: { on: false }, toAll() {}, console: { log() {}, warn() {}, error() {} }, appVoice: { ended() {}, lost() {} }, voices: { callEnded() {} },
  send: (_res: unknown, status: number) => { responses.push(status); },
});
const route = () => handlers.route({ method: "POST" }, {}, new URL("http://example.invalid/api/session"));
const tick = () => new Promise(resolve => setImmediate(resolve));
const closing = route();
await tick();
handlers.endLive(undefined, "hung up");
pending[0].resolve({ id: "fixture-abandoned", answerSdp: "v=0" });
await closing;
assert.equal(attached, 0, "Hang up invalidates pending setup");
assert.equal(responses.at(-1), 409);
assert.equal(pending[0].signal?.aborted, true, "Hang up also aborts session creation");
const older = route();
await tick();
const newer = route();
await tick();
pending[2].resolve({ id: "fixture-new", answerSdp: "v=0" });
await newer;
pending[1].resolve({ id: "fixture-old", answerSdp: "v=0" });
await older;
assert.equal(attached, 1, "only the replacement session attaches");
assert.equal(responses.filter(status => status === 201).length, 1);
handlers.endLive();

let releaseBody!: (body: string) => void;
slowBody = new Promise(resolve => { releaseBody = resolve; });
const reading = route();
await tick();
handlers.endLive();
releaseBody(JSON.stringify({ sdp: "v=0" }));
await reading;
slowBody = undefined;
assert.equal(pending.length, 3, "a request still reading its offer cannot start a call after Hang up");
assert.equal(responses.at(-1), 409);

const aborting = route();
await tick();
handlers.endLive();
pending[3].reject(new Error("Fixture request aborted"));
await aborting;
assert.equal(responses.at(-1), 409, "an aborted fetch is reported as an ended call");
assert.equal(attached, 1);

const sockets: Socket[] = [];
class Socket extends EventEmitter {
  static OPEN = 1;
  readyState = 0;
  closeCalls = 0;
  constructor(..._args: unknown[]) { super(); sockets.push(this); }
  send(_raw: string) {}
  close() { this.closeCalls++; this.readyState = 3; }
}
const liveSource = readFileSync(new URL("../../src/gateway/live.ts", import.meta.url), "utf8");
const js = transformSync(liveSource.slice(liveSource.indexOf("export class Sideband")).replace("export class", "class") + "\nSideband;", { loader: "ts", target: "es2022" }).code;
const Transport = runInNewContext(js, { WebSocket: Socket, console, setTimeout, clearTimeout, Date });
let events = 0, closes = 0, retries: (() => void)[] = [];
const link = new Transport("fixture-only", "fixture-session", () => { events++; }, () => { closes++; });
const attaching = link.attach();
link.close();
sockets[0].readyState = Socket.OPEN;
sockets[0].emit("open");
await attaching;
sockets[0].emit("message", Buffer.from('{"type":"fixture-event"}'));
sockets[0].emit("close", 1000, Buffer.from("fixture"));
assert.equal(sockets[0].closeCalls, 1);
assert.equal(events, 0, "late messages cannot reach the ended call");
assert.equal(closes, 0, "intentional close is quiet");
link.close();
await link.attach();
assert.equal(sockets.length, 1, "an ended link cannot reconnect");

// Pause a scheduled retry without a real timer and close before it resumes.
const RetryTransport = runInNewContext(js, { WebSocket: Socket, console, setTimeout: (fn: () => void) => { retries.push(fn); return 1; }, clearTimeout() {}, Date });
const retryLink = new RetryTransport("fixture-only", "fixture-retry", () => { events++; }, () => { closes++; });
const retrying = retryLink.attach();
sockets[1].emit("error", new Error("Fixture refused"));
await tick();
retryLink.close();
for (const resume of retries) resume();
await retrying;
assert.equal(sockets.length, 2, "close prevents a delayed retry opening another socket");
retryLink.close();

const active = new Transport("fixture-only", "fixture-active", () => { events++; }, () => { closes++; });
const opening = active.attach();
sockets[2].readyState = Socket.OPEN;
sockets[2].emit("open");
await opening;
sockets[2].emit("message", Buffer.from('{"type":"fixture-event"}'));
assert.equal(events, 1, "current connections still forward events");
sockets[2].emit("close", 1006, Buffer.from("fixture"));
assert.equal(closes, 1, "unexpected close is reported once");
active.close();
console.log("Hang up cancels setup and connecting sockets; late callbacks and retries stay quiet");

import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { WebSocket } from "ws";
import { childEngine, LiveDictation, liveDictation, modelFiles, tidy, type Heard, type LiveEngine } from "../../src/hq/dictation-live.js";
import { Dictation, dictation } from "../../src/hq/dictation.js";
import { handleHq, handleLiveUpgrade } from "../../src/hq/api.js";
import type { Hq } from "../../src/hq/hq.js";
import { updateSettings } from "../../src/store/settings.js";

// A made-up engine: each piece of sound answers with the next of these lines, in the engine's own capitals.
let lines: string[] = [], finalLine = "", loads = 0, began = 0, dropped = 0, closed = 0, fed: Uint8Array[] = [];
let hold: Promise<void> | undefined, loadFails = false, gone: (() => void) | undefined;
const engine = (): LiveEngine => ({
  loaded: loadFails ? Promise.reject(new Error("no engine")) : Promise.resolve(42),
  begin: () => { began++; },
  feed: async (pcm): Promise<Heard> => { fed.push(Uint8Array.from(pcm)); pcm.fill(0); if (hold) await hold; return { text: lines.shift() ?? "", ms: 5 + fed.length }; },
  finish: async () => ({ text: finalLine, ms: 3 }),
  drop: () => { dropped++; }, close: () => { closed++; },
});
let folder = "C:\\made-up\\live-model", installed = true;
const logs: Record<string, unknown>[] = [];
const limits = { seconds: 1, behind: 0.5, wall: 60_000 };
let service = new LiveDictation({ model: () => folder, installed: () => installed, files: f => f === "C:\\made-up\\live-model" || f === "C:\\made-up\\other" ? { encoder: "e", decoder: "d", third: "j", tokens: "t" } : undefined,
  load: (_files, lost) => { loads++; gone = lost; return engine(); }, log: d => logs.push({ ...d }), limits });
const original = { upgrade: liveDictation.upgrade, handle: dictation.handle };
liveDictation.upgrade = (...args) => service.upgrade(...args);
let speech = true;
const clips = new Dictation({ engine: () => speech ? { async transcribe() {} } : undefined, live: { ready: () => service.ready(), close: async () => {} } });
dictation.handle = clips.handle.bind(clips);

const helpers = { isLocal: () => false, sameOrigin: (req: { headers: Record<string, unknown> }) => req.headers.origin === `http://${req.headers.host}` };
const server = createServer((req, res) => { void handleHq(req, res, new URL(req.url!, "http://local"), { guard: { level: () => "killed" } } as unknown as Hq, helpers); });
server.on("upgrade", (req, socket, head) => { if (!handleLiveUpgrade(req, socket, head, helpers)) socket.destroy(); });
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const host = `127.0.0.1:${(server.address() as { port: number }).port}`, base = `http://${host}`, address = `ws://${host}/api/hq/dictation/live`;
const wait = async (test: () => boolean) => { for (let i = 0; i < 300; i++) { if (test()) return; await new Promise(r => setTimeout(r, 10)); } assert.fail("The test did not finish its step."); };
type Session = { ws: WebSocket; drafts: string[]; code?: number };
function open(options: { origin?: string; headers?: Record<string, string>; path?: string } = { origin: base }) {
  const ws = new WebSocket(options.path ? `ws://${host}${options.path}` : address, { ...(options.origin ? { origin: options.origin } : {}), headers: options.headers });
  const session: Session = { ws, drafts: [] };
  ws.on("message", data => { const m = JSON.parse(String(data)); assert.equal(m.type, "draft"); session.drafts.push(m.text); });
  ws.on("close", code => { session.code = code; });
  ws.on("error", () => {});
  return session;
}
/** 403 for a refused page, 101 for an accepted one, 0 for a socket cut with no answer. */
const answer = (options: Parameters<typeof open>[0]) => new Promise<number>(resolve => {
  const { ws } = open(options);
  ws.on("unexpected-response", (_req, res) => { resolve(res.statusCode ?? 0); res.resume(); });
  ws.on("open", () => { ws.close(); resolve(101); }); ws.on("error", () => resolve(0));
});
const opened = async (session: Session) => { if (session.ws.readyState === WebSocket.CONNECTING) await new Promise(resolve => session.ws.once("open", resolve)); };
const piece = (n: number, size = 3200) => Buffer.alloc(size, n);
try {
  assert.equal(tidy("  HELLO   I'M  HERE  I THINK "), "Hello I'm here I think");
  assert.equal(tidy(""), "");

  // The model's files: the int8 ones when both kinds are there; nothing without its word list or with a relative folder.
  const model = path.join(TEST_DIR, "live-model"); mkdirSync(model);
  for (const name of ["encoder-made-up.onnx", "encoder-made-up.int8.onnx", "decoder-made-up.int8.onnx", "joiner-made-up.int8.onnx"]) writeFileSync(path.join(model, name), "made-up");
  assert.equal(modelFiles(model), undefined, "No word list: not a model.");
  writeFileSync(path.join(model, "tokens.txt"), "made-up");
  assert.deepEqual(modelFiles(model), { encoder: path.join(model, "encoder-made-up.int8.onnx"), decoder: path.join(model, "decoder-made-up.int8.onnx"), third: path.join(model, "joiner-made-up.int8.onnx"), tokens: path.join(model, "tokens.txt") });
  assert.equal(modelFiles("live-model"), undefined); assert.equal(modelFiles(path.join(TEST_DIR, "missing")), undefined);
  // The setting is the PC's own: not from the phone.
  assert.throws(() => updateSettings({ "dictation.live_model": model }, "phone"), /on the PC/);
  assert.equal(new LiveDictation({ installed: () => true }).ready(), false, "No folder set: not ready.");
  updateSettings({ "dictation.live_model": model }, "local");
  assert.equal(new LiveDictation({ installed: () => true }).ready(), true, "The setting points at a model folder.");
  assert.equal(new LiveDictation({ installed: () => false }).ready(), false, "No engine package: not ready.");

  // GET says whether words can show as he speaks; only with the clip's speech program too.
  const get = async () => (await fetch(`${base}/api/hq/dictation`, { headers: { Origin: base } })).json();
  assert.deepEqual(await get(), { ready: true, live: true });
  installed = false; assert.deepEqual(await get(), { ready: true, live: false }); installed = true;
  folder = ""; assert.deepEqual(await get(), { ready: true, live: false });
  folder = "C:\\made-up\\missing"; assert.deepEqual(await get(), { ready: true, live: false });
  folder = "C:\\made-up\\live-model"; speech = false; assert.deepEqual(await get(), { ready: false, live: false }); speech = true;

  // Only a page of his own apps: the same checks as a bot's screen.
  assert.equal(await answer({}), 403, "No Origin: refused.");
  assert.equal(await answer({ origin: "https://other.example.test" }), 403, "Another site: refused.");
  assert.equal(await answer({ origin: base, headers: { "x-tavi-agent": "1" } }), 403, "Tavi's own browser: refused.");
  assert.equal(await answer({ origin: base, path: "/api/hq/dictation/elsewhere" }), 0, "Another address: no socket.");
  assert.equal(loads + logs.length, 0, "A refused page starts nothing.");

  // He speaks: each change to the words comes back at once, in order; the same words are not sent twice.
  lines = ["HELLO", "HELLO", "HELLO THERE I AM"]; finalLine = "HELLO THERE I AM HERE";
  const first = open(); await opened(first);
  for (const n of [1, 2, 3]) first.ws.send(piece(n));
  await wait(() => first.drafts.length === 2);
  assert.deepEqual(first.drafts, ["Hello", "Hello there I am"]);
  first.ws.send(JSON.stringify({ type: "end" }));
  await wait(() => first.code !== undefined);
  assert.deepEqual(first.drafts, ["Hello", "Hello there I am", "Hello there I am here"]); assert.equal(first.code, 1000);
  assert.equal(loads, 1); assert.equal(began, 1);
  assert.deepEqual(fed.map(p => [p.length, p[0], p[3199]]), [[3200, 1, 1], [3200, 2, 2], [3200, 3, 3]], "The sound reaches the engine as sent.");
  let row = logs.at(-1)!;
  assert.deepEqual(Object.keys(row).sort(), ["characters", "elapsed", "failed", "load_ms", "seconds", "step", "worst_ms"]);
  assert.deepEqual({ ...row, elapsed: 0 }, { seconds: 0.3, characters: "Hello there I am here".length, elapsed: 0, load_ms: 42, worst_ms: 8, failed: false, step: "done" });

  // The engine is kept: the next message starts at once. Closing the socket early drops the stream.
  lines = ["ONE"]; fed = [];
  const early = open(); await opened(early); early.ws.send(piece(4));
  await wait(() => early.drafts.length === 1); early.ws.close();
  await wait(() => logs.at(-1)?.step === "closed");
  assert.equal(loads, 1); assert.equal(logs.at(-1)!.load_ms, 0); assert.equal(dropped, 1); assert.equal(logs.at(-1)!.failed, false);

  // One at a time, as one clip at a time: a second socket is closed while the first is open; the first carries on.
  lines = ["FIRST", "FIRST AGAIN"];
  const one = open(); await opened(one); one.ws.send(piece(5)); await wait(() => one.drafts.length === 1);
  const two = open(); await wait(() => two.code !== undefined);
  assert.equal(two.code, 1013); assert.equal(logs.at(-1)!.step, "busy");
  one.ws.send(piece(6)); await wait(() => one.drafts.length === 2); assert.deepEqual(one.drafts, ["First", "First again"]);

  // Shutting down closes the open one and refuses new ones; the engine goes.
  await service.close();
  await wait(() => one.code !== undefined); assert.equal(one.code, 1001); assert.equal(closed, 1); assert.equal(service.ready(), false);
  const late = open(); await wait(() => late.code !== undefined); assert.equal(late.code, 1001); assert.equal(logs.at(-1)!.step, "closing");
  assert.deepEqual(await get(), { ready: true, live: false });

  const fresh = (more: Partial<typeof limits> = {}) => {
    service = new LiveDictation({ model: () => folder, installed: () => true, files: () => ({ encoder: "e", decoder: "d", third: "j", tokens: "t" }),
      load: (_files, lost) => { loads++; gone = lost; return engine(); }, log: d => logs.push({ ...d }), limits: { ...limits, ...more } });
  };
  // Three minutes' worth at most (one second here): then the socket closes and the clip carries on alone.
  fresh({ behind: 5 }); lines = []; const long = open(); await opened(long);
  for (let i = 0; i < 11; i++) long.ws.send(piece(7));
  await wait(() => long.code !== undefined); assert.equal(long.code, 1008); assert.equal(logs.at(-1)!.step, "limit");
  // Not sound: half a sample, or words that are not "end".
  for (const wrong of [Buffer.alloc(3), "hello"]) {
    const bad = open(); await opened(bad); bad.ws.send(wrong);
    await wait(() => bad.code !== undefined); assert.equal(bad.code, 1003); assert.equal(logs.at(-1)!.step, "refused");
  }
  // A PC that falls behind gives up the draft instead of showing old words late.
  fresh(); let free!: () => void; hold = new Promise(resolve => { free = resolve; });
  const slow = open(); await opened(slow);
  for (let i = 0; i < 6; i++) slow.ws.send(piece(8));
  await wait(() => slow.code !== undefined); assert.equal(slow.code, 1013); assert.equal(logs.at(-1)!.step, "behind");
  free(); hold = undefined;
  // A socket left open past its time is closed.
  fresh({ wall: 50 }); const idle = open(); await wait(() => idle.code !== undefined); assert.equal(idle.code, 1008); assert.equal(logs.at(-1)!.step, "limit");

  // An engine that does not load: this socket closes, and the live words say not ready until the folder changes.
  fresh(); loadFails = true; const broken = open(); await wait(() => broken.code !== undefined);
  assert.equal(broken.code, 1011); assert.equal(logs.at(-1)!.step, "load"); assert.equal(service.ready(), false);
  loadFails = false; folder = "C:\\made-up\\other"; assert.equal(service.ready(), true);
  // An engine that stops later: the same.
  fed = []; lines = ["AGAIN"]; const after = open(); await opened(after);
  after.ws.send(piece(9)); await wait(() => after.drafts.length === 1);
  gone!(); assert.equal(service.ready(), false); after.ws.close();
  await wait(() => after.code !== undefined);

  // Nothing he said or sent is in the record.
  for (const words of ["hello", "there", "first", "again"]) assert.equal(JSON.stringify(logs).toLowerCase().includes(words), false);
  for (const value of logs) assert.deepEqual(Object.keys(value).sort(), ["characters", "elapsed", "failed", "load_ms", "seconds", "step", "worst_ms"]);

  // The real engine's own process: one that cannot find its package (or cannot read its model) ends only itself.
  let stopped = false;
  const real = childEngine({ encoder: path.join(model, "none.onnx"), decoder: "none", third: "none", tokens: "none" }, () => { stopped = true; }, path.join(TEST_DIR, "no-engine-here"));
  await assert.rejects(real.loaded); assert.equal(stopped, true);
  await assert.rejects(real.feed(Uint8Array.from([1, 2])), "A stopped engine hears nothing.");
  console.log("Live dictation: drafts in order, one at a time, limits, falling behind, shutdown, failed loads, records and page checks passed.");
} finally {
  await service.close(); liveDictation.upgrade = original.upgrade; dictation.handle = original.handle;
  server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
}

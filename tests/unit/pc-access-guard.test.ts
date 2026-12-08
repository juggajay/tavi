// The safety switch's side of access to his PC (src/guard checkAccessPin and POST /access): no PIN, nothing opens; his
// PIN is checked with the same lock-out as switching back on, shared both ways; it opens only while the switch is open;
// opening and closing are recorded; the PIN is never written anywhere. A made-up runner: no Linux, no real PC.
import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { request } from "node:http";

process.env.LH_V3_DATA = path.join(TEST_DIR, "guard-data");
const { Guard } = await import("../../src/guard/guard.js");
const { GuardError } = await import("../../src/guard/runner.js");
const { createGuardServer } = await import("../../src/guard/http.js");
import type { Clock } from "../../src/guard/guard.js";
import type { Runner } from "../../src/guard/runner.js";

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
class Time implements Clock {
  time = Date.parse("2026-12-08T00:00:00Z");
  tasks: { at: number; fn: () => void; active: boolean }[] = [];
  now = () => this.time;
  later = (fn: () => void, ms: number) => { const task = { at: this.time + ms, fn, active: true }; this.tasks.push(task); return () => { task.active = false; }; };
  async advance(ms: number) {
    this.time += ms;
    for (const task of [...this.tasks]) if (task.active && task.at <= this.time) { task.active = false; task.fn(); }
    for (let i = 0; i < 12; i++) await flush();
  }
}
const runner: Runner = {
  run: async () => ({ code: 0, out: "", err: "" }),
  spawn: () => { throw new Error("Nothing is started in these checks."); },
  terminate: async () => {}, spaceState: async () => "stopped", ownerUbuntuRunning: async () => false,
};
let number = 0;
async function build() {
  const data = path.join(TEST_DIR, `access-guard-${number++}`); mkdirSync(data);
  const time = new Time(), guard = new Guard(runner, { data, clock: time });
  await guard.init();
  return { guard, time, data };
}
const refused = (work: Promise<unknown>, status: number, words?: RegExp) =>
  assert.rejects(work, (error: unknown) => error instanceof GuardError && error.status === status && (!words || words.test(error.message)));
const open = (pin?: string, more: Record<string, unknown> = {}) => ({ action: "open", bot: "pebble", level: 1, minutes: 15, ...(pin === undefined ? {} : { pin }), ...more });
const level = (name: string, pin?: string) => ({ level: name, reason: "Owner used the switch", by: "owner", ...(pin ? { pin } : {}) });
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => { const p = path.join(dir, name); return statSync(p).isDirectory() ? files(p) : [p]; });
const PIN = "86420135";

// No PIN chosen: nothing opens, whatever is sent (the switch's own check lets anything through when no PIN is set).
{
  const { guard } = await build();
  await refused(guard.checkAccessPin(open(), "relay"), 409, /^Choose a PIN first/);
  await refused(guard.checkAccessPin(open("1234"), "local"), 409, /^Choose a PIN first/);
  assert.ok(!guard.store.tail("audit.jsonl", 100).some((l) => l.includes("pc-access-open")));
  await guard.close();
}
// With his PIN: a wrong one is refused and counted, the right one opens and is recorded; bad requests are refused plainly.
{
  const { guard } = await build();
  await guard.setPin(PIN, undefined, "local");
  await refused(guard.checkAccessPin(open("1111"), "relay"), 403, /^The PIN was refused\.$/);
  assert.equal(guard.store.failures, 1);
  assert.deepEqual(await guard.checkAccessPin(open(PIN), "relay"), { ok: true });
  assert.equal(guard.store.failures, 0, "the right PIN clears the count, as switching back on does");
  await refused(guard.checkAccessPin(open(PIN, { bot: "Not A Bot" }), "relay"), 400, /^Choose a bot/);
  await refused(guard.checkAccessPin(open(PIN, { level: 4 }), "relay"), 400, /^Choose Look/);
  await refused(guard.checkAccessPin(open(PIN, { minutes: 30 }), "relay"), 400, /^Choose 15 minutes/);
  await refused(guard.checkAccessPin({ ...open(PIN), action: "maybe" }, "relay"), 400, /^Choose open or close/);
  assert.deepEqual(await guard.checkAccessPin(open(PIN, { level: 3, minutes: null }), "local"), { ok: true });
  assert.deepEqual(await guard.checkAccessPin({ action: "close", bot: "pebble", why: "timer" }, "relay"), { ok: true });
  const audit = guard.store.tail("audit.jsonl", 100);
  assert.ok(audit.some((l) => l.includes('"event":"pc-access-open"') && l.includes("pebble: level 1, 15 minutes")));
  assert.ok(audit.some((l) => l.includes('"event":"pc-access-open"') && l.includes("pebble: level 3, until closed")));
  assert.ok(audit.some((l) => l.includes('"event":"pc-access-close"') && l.includes("pebble: timer")));
  assert.ok(audit.some((l) => l.includes('"event":"pin-failure"')));
  // The safety switch off: nothing opens, even with the right PIN.
  await guard.changeLevel(level("paused"), "relay");
  await refused(guard.checkAccessPin(open(PIN), "relay"), 409, /^The safety switch is on/);
  // The PIN is in no file the switch keeps: not the PIN file, not the record, not the state.
  for (const file of files(guard.store.dir)) assert.ok(!readFileSync(file).includes(PIN), `${path.basename(file)} never holds the PIN`);
  await guard.close();
}
// One lock-out, shared both ways: five wrong PINs for access lock switching back on, and five wrong PINs for switching
// back on lock access. Ten minutes later both work again.
{
  const { guard, time } = await build();
  await guard.setPin(PIN, undefined, "local");
  for (let i = 0; i < 5; i++) await refused(guard.checkAccessPin(open("0000"), "relay"), i === 4 ? 429 : 403);
  await refused(guard.checkAccessPin(open(PIN), "relay"), 429, /locked for ten minutes/);
  await guard.changeLevel(level("paused"), "relay");
  await refused(guard.changeLevel(level("open", PIN), "relay"), 429, /locked for ten minutes/);
  await time.advance(600_000);
  await guard.changeLevel(level("open", PIN), "relay");
  assert.equal(guard.saved.level, "open");

  // A one-minute pause: five wrong PINs trying to switch back on lock it; the pause ends by itself, and then access is
  // locked too, even with the right PIN.
  await guard.changeLevel({ ...level("paused"), minutes: 1 }, "relay");
  for (let i = 0; i < 5; i++) await refused(guard.changeLevel(level("open", "0000"), "relay"), i === 4 ? 429 : 403);
  await time.advance(60_000);
  assert.equal(guard.saved.level, "open", "the pause ended by itself");
  await refused(guard.checkAccessPin(open(PIN), "relay"), 429, /locked for ten minutes/);
  await time.advance(600_000);
  assert.deepEqual(await guard.checkAccessPin(open(PIN), "relay"), { ok: true });
  await guard.close();
}
// The route on the switch's own port: only with one of its keys, refusals plain, the PIN in no answer and no file.
{
  const { guard, data } = await build();
  await guard.setPin(PIN, undefined, "local");
  const server = createGuardServer(guard);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const post = (body: unknown, key: string | null) => new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/access", method: "POST", headers: { Host: "127.0.0.1:3091", "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) } }, (res) => {
      let text = ""; res.setEncoding("utf8"); res.on("data", (d) => { text += d; }); res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on("error", reject); req.end(JSON.stringify(body));
  });
  try {
    assert.equal((await post(open(PIN), null)).status, 401, "no key, no answer");
    assert.equal((await post(open(PIN), "ab".repeat(32))).status, 401, "a wrong key, no answer");
    const wrong = await post(open("2222"), guard.store.relay);
    assert.equal(wrong.status, 403); assert.deepEqual(JSON.parse(wrong.text), { error: "The PIN was refused." });
    const right = await post(open(PIN), guard.store.relay);
    assert.equal(right.status, 200); assert.deepEqual(JSON.parse(right.text), { ok: true });
    assert.ok(!right.text.includes(PIN) && !wrong.text.includes(PIN));
    for (const file of files(data)) assert.ok(!readFileSync(file).includes(PIN), `${path.basename(file)} never holds the PIN`);
  } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); await guard.close(); }
}
console.log("pc-access-guard: no PIN opens nothing; the PIN is checked with the switch's own lock-out, shared both ways; only while open; recorded; never written");

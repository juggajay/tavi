import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import path from "node:path";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { screenPorts } from "../../src/guard/fence.js";
import { Guard, type Clock } from "../../src/guard/guard.js";
import { GuardError, ENGINE_PORT_MS, scripts, type Runner } from "../../src/guard/runner.js";
import { PORTS } from "../../src/hq/contract.js";

// The team's engine takes its port (8650) some seconds after it is started; the real one has taken 99. The check between
// screens (box/screen/probe.sh) holds that same port for its own seconds when nothing listens there yet. On 9 December
// 2026 another bot's screen set-up ran its check while the engine was starting: the engine could not take its port,
// parked itself, and every bot stayed off. The guard now starts the engine on the same line as those checks: never while
// one runs, and none runs until the engine has its port (or has stopped, the switch has left open, or the wait's limit
// has passed). The checks themselves are unchanged and still wall the bots when they fail.
const ports = (n: number) => screenPorts(`bot-test-${n}`, { display: n, vncPort: 5910 + n, cdpPort: 9210 + n });
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const refused = (status: number) => (error: unknown) => error instanceof GuardError && error.status === status;

/** A made-up Linux space that notices the two ever meeting. */
function space() {
  const overlaps: string[] = [];
  const log: string[] = [];
  let checking = 0, failChecks = false;
  let engine: { alive: boolean; listening: boolean } | null = null, endEngine: ((code: number) => void) | null = null, starts = 0;
  const held = new Map<string, { open: () => void; reached: Promise<void>; arrive: () => void; wait: Promise<void> }>();
  const hold = (script: string) => {
    let open!: () => void, arrive!: () => void;
    const gate = { wait: new Promise<void>((r) => { open = r; }), reached: new Promise<void>((r) => { arrive = r; }), open: () => open(), arrive: () => arrive() };
    held.set(script, gate); return gate;
  };
  const pass = async (script: string) => { const gate = held.get(script); if (gate) { held.delete(script); gate.arrive(); await gate.wait; } };
  const runner: Runner = {
    async run(_user, script) {
      if (script === scripts.enginePort) return { code: engine?.alive && engine.listening ? 0 : 1, out: "", err: "" };
      if (script === scripts.screenProbe) {
        checking++; log.push("check");
        if (engine?.alive && !engine.listening) overlaps.push("a check between screens ran while the engine was taking its port");
        try { await pass(script); } finally { checking--; }
        log.push("check done");
        return { code: failChecks ? 1 : 0, out: "", err: "" };
      }
      await pass(script);
      return { code: 0, out: script === scripts.probe ? "ok    not root\n" : "", err: "" };
    },
    spawn(_user, script) {
      const mine = script === scripts.gateway ? { alive: true, listening: false } : null;
      if (mine) { if (checking) overlaps.push("the engine started during a check between screens"); engine = mine; starts++; log.push("engine"); }
      let end!: (code: number) => void;
      const exited = new Promise<number>((r) => { end = r; });
      if (mine) endEngine = end;
      return { pid: 1, write() {}, kill() { if (mine) mine.alive = false; end(0); }, exited };
    },
    async terminate() {}, async spaceState() { return "stopped"; },
  };
  return { runner, overlaps, log, hold, listen() { if (engine) engine.listening = true; }, engine: () => engine, starts: () => starts, crash() { if (engine) engine.alive = false; endEngine?.(1); }, failChecks(on: boolean) { failChecks = on; } };
}
// Ordinary timers, kept for the test (the guard's own let a closing program end); ahead moves the guard's clock on.
let ahead = 0;
const clock: Clock = { now: () => Date.now() + ahead, later(fn, ms) { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); } };
const settled = (work: Promise<unknown>) => { const state = { done: false }; void work.then(() => { state.done = true; }, () => { state.done = true; }); return state; };

{
  const s = space();
  const guard = new Guard(s.runner, { data: path.join(TEST_DIR, "engine-port"), clock });
  try {
    await guard.init();
    await guard.setPorts("bot-test-1", ports(1));

    // 1. The engine is started; while it takes its port, another bot's screen set-up waits for it (what happened).
    await guard.startProcess("lh-team", "gateway");
    assert.equal(s.engine()?.alive, true);
    const adding = guard.setPorts("bot-test-2", ports(2));
    const added = settled(adding);
    await wait(1500);   // longer than one look at the port
    assert.deepEqual(s.overlaps, [], "no check between screens while the engine is taking its port");
    assert.equal(added.done, false, "the other bot's checks wait");
    s.listen();
    await adding;
    assert.equal(guard.fenceState("bot-test-2").applied, true, "then they run in full and pass");
    assert.equal(guard.saved.level, "open");

    // 2. The engine is never started while a check between screens runs.
    await guard.stopProcess("lh-team", "gateway");
    const ownCheck = s.hold(scripts.probe);                  // the engine start's own lock-down check
    const starting = guard.startProcess("lh-team", "gateway");
    await ownCheck.reached;
    const othersCheck = s.hold(scripts.screenProbe);         // meanwhile another bot's check between screens
    const adding3 = guard.setPorts("bot-test-3", ports(3));
    await othersCheck.reached;
    ownCheck.open();
    await wait(200);
    assert.equal(s.engine()?.alive, false, "the engine waits for the check to finish");
    othersCheck.open();
    await starting;
    assert.equal(s.engine()?.alive, true);
    s.listen(); await adding3;
    assert.deepEqual(s.overlaps, []);
    assert.ok(s.log.lastIndexOf("check done") < s.log.lastIndexOf("engine"), "the check finished before the engine started");

    // 3. When the engine stops, the wait ends: the checks go on.
    await guard.stopProcess("lh-team", "gateway");
    await guard.startProcess("lh-team", "gateway");
    const adding4 = guard.setPorts("bot-test-4", ports(4));
    await wait(300);
    await guard.stopProcess("lh-team", "gateway");
    await adding4;
    assert.deepEqual(s.overlaps, []);

    // 4. A check after the wait still walls the bots when it fails: nothing is skipped.
    await guard.startProcess("lh-team", "gateway");
    s.failChecks(true);
    const failing = guard.setPorts("bot-test-5", ports(5));
    const failed = settled(failing);
    await wait(300);
    assert.equal(failed.done, false);
    s.listen();
    await assert.rejects(failing, refused(409));
    assert.equal(guard.saved.level, "walled", "a failing check still walls the bots");
    assert.deepEqual(s.overlaps, []);
  } finally { await guard.close(); }
}
{
  // 5. If the switch leaves open while the engine waits its turn, the engine is not started.
  const s = space();
  const guard = new Guard(s.runner, { data: path.join(TEST_DIR, "engine-refused"), clock });
  try {
    await guard.init();
    await guard.setPorts("bot-test-1", ports(1));
    const ownCheck = s.hold(scripts.probe);
    const starting = guard.startProcess("lh-team", "gateway");
    const result = settled(starting);
    await ownCheck.reached;
    const othersCheck = s.hold(scripts.screenProbe);
    const adding = guard.setPorts("bot-test-2", ports(2)); adding.catch(() => {});
    await othersCheck.reached;
    ownCheck.open();
    await wait(100);
    await guard.changeLevel({ level: "walled", reason: "Test", by: "test" }, "relay");
    othersCheck.open();
    await assert.rejects(starting, refused(409));
    assert.equal(result.done, true);
    assert.equal(s.engine(), null, "never started");
  } finally { await guard.close(); }
}
{
  // 6. The wait has a limit: an engine that never takes its port does not hold every check for ever. After the limit
  // the checks run, in full, and the audit says why.
  const s = space();
  const guard = new Guard(s.runner, { data: path.join(TEST_DIR, "engine-limit"), clock });
  try {
    await guard.init();
    await guard.setPorts("bot-test-1", ports(1));
    await guard.startProcess("lh-team", "gateway");
    const adding = guard.setPorts("bot-test-2", ports(2));
    const added = settled(adding);
    await wait(300);
    assert.equal(added.done, false);
    ahead = ENGINE_PORT_MS + 1000;
    await adding;
    assert.equal(guard.fenceState("bot-test-2").applied, true);
    assert.match(guard.store.tail("audit.jsonl", 20).join("\n"), /had not taken its port after 240 s/);
    assert.equal(ENGINE_PORT_MS, 240_000, "as long as the app waits for the engine (engines/hermes.ts)");
  } finally { ahead = 0; await guard.close(); }
}
{
  // 7. The engine stops by itself and is started again by the guard. While that restart waits its turn behind another
  // bot's check, the owner pauses and reopens. The checks the restart passed were for the earlier opening, so it does
  // not start the engine on them; the reopening's own restart does, after its own checks, and the engine is started
  // once. (Before: it was started on the old checks, and then a second time by the reopening.)
  const s = space();
  const guard = new Guard(s.runner, { data: path.join(TEST_DIR, "engine-restart"), clock });
  try {
    await guard.init();
    await guard.setPorts("bot-test-1", ports(1));
    await guard.startProcess("lh-team", "gateway"); s.listen();
    await wait(1200);                                        // the wait for its port has ended
    assert.equal(s.starts(), 1);
    const ownCheck = s.hold(scripts.probe);                  // the restart's own lock-down check
    s.crash();
    await ownCheck.reached;                                  // (the guard starts it again after two seconds)
    const othersCheck = s.hold(scripts.screenProbe);         // meanwhile another bot's check between screens
    const adding = guard.setPorts("bot-test-2", ports(2)); adding.catch(() => {});
    await othersCheck.reached;
    ownCheck.open();
    await wait(100);                                         // the restart now waits its turn behind that check
    await guard.changeLevel({ level: "paused", reason: "Test", by: "test" }, "local");
    await guard.changeLevel({ level: "open", reason: "Test", by: "test" }, "local");
    const startsAtReopen = s.starts();
    othersCheck.open();
    await wait(2500);
    s.listen();
    await wait(1500);
    assert.equal(startsAtReopen, 1, "not started while it waited");
    assert.equal(s.starts(), 2, "started again once, not twice");
    assert.equal(s.engine()?.alive, true);
    assert.deepEqual(s.overlaps, []);
    assert.equal(guard.saved.level, "open");
  } finally { await guard.close(); }
}

// The look at the port only reads the kernel's list of listening sockets, for the engine's port.
const script = scripts.enginePort;
assert.equal(PORTS.gatewayBase, 8650);
assert.ok(script.includes(`:${PORTS.gatewayBase.toString(16).toUpperCase()} `), "the engine's port, in hex");
assert.ok(script.includes("/proc/net/tcp /proc/net/tcp6") && !/\b(bash|nc|curl|python|socket)\b/.test(script), "it reads; it opens no connection");
const pattern = /'([^']+)'/.exec(script)![1];
const lines = {
  "listening on 127.0.0.1:8650": "   0: 0100007F:21CA 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 23456 1 0000000000000000 100 0 0 10 0",
  "listening on [::1]:8650": "   0: 00000000000000000000000001000000:21CA 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 23457 1 0000000000000000 100 0 0 10 0",
  "a connection to the engine (not listening)": "   1: 0100007F:21CA 0100007F:D2F0 01 00000000:00000000 00:00000000 00000000  1001        0 23458 1 0000000000000000 20 4 30 10 -1",
  "the other end of that connection": "   2: 0100007F:D2F0 0100007F:21CA 01 00000000:00000000 00:00000000 00000000     0        0 23459 1 0000000000000000 20 4 30 10 -1",
  "listening on another port": "   3: 0100007F:21CB 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 23460 1 0000000000000000 100 0 0 10 0",
};
const expect = (label: string) => label.startsWith("listening on 127") || label.startsWith("listening on [::1]");
for (const [label, line] of Object.entries(lines)) assert.equal(new RegExp(pattern).test(line), expect(label), label);
// Run by real grep where there is one: on Windows only Git's own bash (a bare "bash" can start a Linux space).
const gitBash = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
const bashPath = process.platform === "win32" ? (existsSync(gitBash) ? gitBash : null) : "bash";
if (bashPath && spawnSync(bashPath, ["--version"], { windowsHide: true }).status === 0) {
  const sh: string = bashPath;
  const dir = path.join(TEST_DIR, "engine-port-lists"); mkdirSync(dir, { recursive: true });
  for (const [label, line] of Object.entries(lines)) {
    const v4 = path.join(dir, "tcp").replaceAll("\\", "/"), v6 = path.join(dir, "tcp6").replaceAll("\\", "/");
    const header = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
    writeFileSync(v4, `${header}\n${line.includes("00000000000000000000000001000000") ? "" : line + "\n"}`);
    writeFileSync(v6, `${header}\n${line.includes("00000000000000000000000001000000") ? line + "\n" : ""}`);
    const status: number | null = spawnSync(sh, ["-c", script.replace("/proc/net/tcp /proc/net/tcp6", `'${v4}' '${v6}'`)], { windowsHide: true }).status;
    assert.equal(status === 0, expect(label), `grep: ${label}`);
  }
} else console.log("(Git's bash was not found; the look at the port was checked by its pattern only.)");
console.log("Guard: the team's engine and the check between screens never meet; the checks wait for the engine's port, with a limit, and still wall the bots when they fail.");

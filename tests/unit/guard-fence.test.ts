import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import { screenPorts, fenceInput, fenceRules } from "../../src/guard/fence.js";
import { Guard } from "../../src/guard/guard.js";
import { scripts, type Runner } from "../../src/guard/runner.js";

const ports = (n: number) => screenPorts(`bot-test-${n}`, { display: n, vncPort: 5910 + n, cdpPort: 9210 + n });
for (const count of [1, 2, 5]) {
  const bots = Array.from({ length: count }, (_, n) => ports(n + 1));
  const rules = fenceRules(bots);
  assert.equal(rules.length, 9 + 2 * count);
  assert.equal(rules.filter((r) => r.includes("-j REJECT")).length, 8);
  for (const b of bots) {
    assert(rules.includes(`-A LHFENCE -o lo -p tcp -m owner --uid-owner ${b.user} --dport ${b.vncPort} -j RETURN`));
    assert(!rules.some((r) => r.includes(`--uid-owner ${b.user}`) && r.includes(String(b.cdpPort))));
  }
  assert.equal(fenceInput(bots).trim().split("\n").length, count);
}
for (const value of [0, 100, 1.5, "1", null]) assert.throws(() => screenPorts("bot-a", { display: value, vncPort: 5911, cdpPort: 9211 }));
assert.throws(() => screenPorts("lh-team", { display: 1, vncPort: 5911, cdpPort: 9211 }));
assert.throws(() => screenPorts("bot-a", { display: 1, vncPort: 5912, cdpPort: 9211 }));
assert.throws(() => screenPorts("bot-a", { display: 1, vncPort: 5911, cdpPort: 9211, width: 99999 }));
const shell = readFileSync("box/fence.sh", "utf8");
assert(shell.includes("ip6tables-restore")); assert(shell.includes("--noflush"));
assert(shell.includes("-I OUTPUT 1 -j LHFENCE"));
for (const range of ["2222", "5910:6009", "8650:8749", "9210:9309"]) assert(shell.includes(range));

const calls: string[] = [];
let fail = false;
const runner: Runner = {
  async run(_u, script) { calls.push(script); return { code: fail && script === scripts.fence ? 1 : 0, out: script === scripts.probe ? "ok safe\n" : "", err: "" }; },
  spawn() { return { pid: 1, write() {}, kill() {}, exited: new Promise(() => {}) }; },
  async terminate() {}, async spaceState() { return "stopped"; },
};
const guard = new Guard(runner, { data: path.join(TEST_DIR, "fence") });
await guard.init();
await guard.setPorts("bot-test-1", ports(1));
assert.equal(guard.fenceState("bot-test-1").applied, true);
assert(calls.indexOf(scripts.fence) < calls.indexOf(scripts.screenProbe));
await assert.rejects(guard.setPorts("bot-test-2", ports(1)));
fail = true;
await assert.rejects(guard.setPorts("bot-test-2", ports(2)));
assert.equal(guard.fenceState("bot-test-1").applied, false);
assert.equal(guard.saved.level, "walled");
await guard.close();
guard.store.save("screen-ports.json", { damaged: true });
for (const level of ["killed", "paused"] as const) {
  guard.store.save("state.json", { level, since: new Date().toISOString(), until: level === "paused" ? new Date(Date.now() + 60000).toISOString() : null,
    cameFrom: level === "paused" ? "open" : null, reason: "Test", by: "test" });
  const reopened = new Guard(runner, { data: path.join(TEST_DIR, "fence") });
  assert.equal(reopened.saved.level, level === "killed" ? "killed" : "walled");
  assert.equal(reopened.saved.until, null); assert.equal(reopened.saved.cameFrom, null);
}

const processCalls: { name: string; args: string[] }[] = [];
const savedSecrets = new Map<string, string>();
const exits: (() => void)[] = [];
const later: (() => void)[] = [];
const processRunner: Runner = {
  ...runner,
  async run(_user, script, opts) {
    processCalls.push({ name: Object.entries(scripts).find(([, value]) => value === script)?.[0] ?? "unknown", args: opts?.args ?? [] });
    return { code: 0, out: script === scripts.probe ? "ok safe\n" : "", err: "" };
  },
  spawn(_user, script, _line, args) {
    processCalls.push({ name: Object.entries(scripts).find(([, value]) => value === script)?.[0] ?? "unknown", args: args ?? [] });
    let end!: (code: number) => void;
    const exited = new Promise<number>((r) => { end = r; }); exits.push(() => end(1));
    return { pid: exits.length, write() {}, kill() { end(0); }, exited };
  },
};
const second = new Guard(processRunner, { data: path.join(TEST_DIR, "processes"),
  clock: { now: Date.now, later(fn) { later.push(fn); return () => {}; } },
  secrets: { get: (key) => savedSecrets.get(key), put: (key, value) => { savedSecrets.set(key, value); } },
});
await second.init(); await second.setPorts("bot-test-1", ports(1));
await assert.rejects(second.startProcess("bot-test-1", "browser"));
await second.prepareScreen("bot-test-1", { wallpaper: "picture", home: "page" });
assert.equal(savedSecrets.get("bot:test-1:vnc")?.length, 8);
const password = savedSecrets.get("bot:test-1:vnc")!;
await second.prepareScreen("bot-test-1", { wallpaper: "picture", home: "page" });
assert.equal(savedSecrets.get("bot:test-1:vnc"), password);
assert.equal(second.store.clean(password), "[hidden]");
await second.startProcess("bot-test-1", "screen");
await second.startProcess("bot-test-1", "browser");
await second.startProcess("lh-team", "gateway");
assert.deepEqual(processCalls.find((c) => c.name === "screen")?.args, ["1", "5911", "1440", "900"]);
assert.deepEqual(processCalls.find((c) => c.name === "browser")?.args, ["1", "9211"]);
await assert.rejects(second.startProcess("bot-test-1", "gateway"));
await assert.rejects(second.startProcess("lh-team", "screen"));
assert(processCalls.findIndex((c) => c.name === "screen") < processCalls.findIndex((c) => c.name === "browser"));
assert(processCalls.findIndex((c) => c.name === "browser") < processCalls.findIndex((c) => c.name === "gateway"));
// A browser that exits is started again while its screen stays up.
exits[1](); await new Promise<void>((r) => setImmediate(r));
later[later.length - 1]();
for (let n = 0; n < 25; n++) await new Promise<void>((r) => setImmediate(r));
assert.equal(processCalls.filter((c) => c.name === "browser").length, 2);
await second.changeLevel({ level: "paused" }, "local");
await assert.rejects(second.startProcess("bot-test-1", "screen"));
assert.equal(second.fenceState("bot-test-1").applied, false);
await second.changeLevel({ level: "open" }, "local");
processCalls.length = 0;
await second.dropPorts("bot-test-1");
assert.equal(second.ports.size, 0);
assert(processCalls.findIndex((c) => c.name === "stopBrowser") < processCalls.findIndex((c) => c.name === "stopScreen"));
assert(processCalls.some((c) => c.name === "fence"));
assert.equal(second.fenceState("bot-test-1").applied, false);
await second.close();

// Gates let a test hold one step of the Linux work open while something else happens.
function gated() {
  const held = new Map<string, { wait: Promise<void>; open: () => void; reached: Promise<void>; arrive: () => void }>();
  const hold = (script: string) => { let open!: () => void, arrive!: () => void; const wait = new Promise<void>((r) => { open = r; }), reached = new Promise<void>((r) => { arrive = r; }); held.set(script, { wait, open, reached, arrive }); return held.get(script)!; };
  const spawned: string[] = [];
  let stopGate: Promise<void> | undefined;
  const gatedRunner: Runner = {
    async run(_user, script) { const gate = held.get(script); if (gate) { held.delete(script); gate.arrive(); await gate.wait; } return { code: 0, out: script === scripts.probe ? "ok safe\n" : "", err: "" }; },
    spawn(_user, script) { spawned.push(Object.entries(scripts).find(([, value]) => value === script)?.[0] ?? "unknown"); return { pid: 1, write() {}, kill() {}, exited: new Promise(() => {}) }; },
    async terminate() { await stopGate; }, async spaceState() { return "stopped"; },
  };
  return { hold, spawned, runner: gatedRunner, holdStop: () => { let open!: () => void; stopGate = new Promise<void>((r) => { open = r; }); return open; } };
}
{
  // Stopping Tavi part-way through a check cuts the check off. A check that was cut off has not failed, so the switch
  // must stay as the owner left it. (It used to wall itself, and only the owner can reopen it.)
  const g = gated();
  const third = new Guard(g.runner, { data: path.join(TEST_DIR, "cut-off") });
  await third.init();
  const check = g.hold(scripts.screenProbe);
  const adding = third.setPorts("bot-test-1", ports(1)); adding.catch(() => {});
  await check.reached;
  const releaseStop = g.holdStop();
  const stopping = third.stopSpace();
  check.open();
  for (let n = 0; n < 5; n++) await new Promise<void>((r) => setImmediate(r));
  releaseStop();   // the cut-off check finishes shutting the space down itself before it reports
  await assert.rejects(adding, /stopped before they finished/);
  assert.equal(third.saved.level, "open", "a check cut off by a stop does not wall the bots");
  assert.equal(third.fenceState("bot-test-1").applied, false, "and the checks are not counted as passed");
  await stopping;
  assert.equal(third.saved.level, "open");
  // The next start runs every check again, and a check that really fails still walls the bots.
  await third.setPorts("bot-test-1", ports(1));
  assert.equal(third.fenceState("bot-test-1").applied, true);
  await third.close();
}
{
  // One bot's start no longer loses to another bot's checks. Adding any computer takes the answer to "are the checks
  // between bots in place?" away while it runs; a start that asked just then was refused. Now it waits and asks after.
  const g = gated();
  const fourth = new Guard(g.runner, { data: path.join(TEST_DIR, "waits"), secrets: { get: () => "password", put() {} } });
  await fourth.init();
  await fourth.setPorts("bot-test-1", ports(1));
  const ownCheck = g.hold(scripts.probe);                       // the start's own lock-down check, held open
  const start = fourth.startProcess("bot-test-1", "screen");
  await ownCheck.reached;
  const othersCheck = g.hold(scripts.screenProbe);              // meanwhile another bot's computer is being added
  const adding = fourth.setPorts("bot-test-2", ports(2));
  await othersCheck.reached;
  assert.equal(fourth.fenceState("bot-test-1").applied, true, "a bot already checked keeps its answer while another is added");
  assert.equal(fourth.fenceState("bot-test-2").applied, false, "the new bot has no answer until its own check passes");
  ownCheck.open();                                              // the start's own check finishes during it
  for (let n = 0; n < 25; n++) await new Promise<void>((r) => setImmediate(r));
  assert.deepEqual(g.spawned, [], "the start waits; it is neither refused nor let through early");
  othersCheck.open();
  await adding; await start;
  assert.deepEqual(g.spawned, ["screen"]);
  assert.equal(fourth.fenceState("bot-test-2").applied, true);
  // A check of the same list again (every start runs one) takes the answer from nobody while it runs.
  const again = g.hold(scripts.screenProbe);
  const browser = fourth.startProcess("bot-test-1", "browser");
  await again.reached;
  assert.equal(fourth.fenceState("bot-test-1").applied, true); assert.equal(fourth.fenceState("bot-test-2").applied, true);
  again.open(); await browser;
  assert.equal(fourth.saved.level, "open");
  await fourth.close();
}
{
  // Two parts of the app can ask for the same start at once. The second waits for the first and shares its answer:
  // one start, one set of checks, and no refusal. (A refusal here once left every bot's engine stopped.)
  const g = gated();
  const fifth = new Guard(g.runner, { data: path.join(TEST_DIR, "twice"), secrets: { get: () => "password", put() {} } });
  await fifth.init();
  await fifth.setPorts("bot-test-1", ports(1));
  const check = g.hold(scripts.probe);
  const first = fifth.startProcess("bot-test-1", "screen");
  await check.reached;
  const second = fifth.startProcess("bot-test-1", "screen");
  check.open();
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(a, b);
  assert.deepEqual(g.spawned, ["screen"], "started once");
  await fifth.startProcess("bot-test-1", "screen");
  assert.deepEqual(g.spawned, ["screen"], "and a later request finds it already running");
  await fifth.close();
}
console.log("guard fences: ok");

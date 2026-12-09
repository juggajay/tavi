import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import path from "node:path";
import { screenPorts, type ScreenPorts } from "../../src/guard/fence.js";
import { Guard } from "../../src/guard/guard.js";
import { GuardError, scripts, type Runner } from "../../src/guard/runner.js";

// On 9 December 2026 the safety switch walled itself during a trial of a bot's job card, and the trial copy's clean-up
// was refused, because the switch refused every change while walled. Its screen stayed on the switch's saved list until
// it was taken off by hand. Taking a screen off the list only ever takes access away, so it is now allowed while walled
// or killed, as a change to the list alone: no command runs in the Linux space, nothing starts, and the fence is put in
// place from the list, with every check, when the switch is opened. Paused is refused as before, and so is anything that
// gives access.
const ports = (n: number) => screenPorts(`bot-test-${n}`, { display: n, vncPort: 5910 + n, cdpPort: 9210 + n });
const calls: string[] = [];
const fenceLists: string[] = [];
let spawned = 0;
const name = (script: string) => Object.entries(scripts).find(([, text]) => text === script)?.[0] ?? "unknown";
const runner: Runner = {
  async run(_user, script, opts) {
    calls.push(name(script));
    if (script === scripts.fence) fenceLists.push(opts?.stdin ?? "");
    return { code: 0, out: script === scripts.probe ? "ok    not root\n" : "", err: "" };
  },
  spawn() { spawned++; return { pid: spawned, write() {}, kill() {}, exited: new Promise(() => {}) }; },
  async terminate() { calls.push("terminate"); }, async spaceState() { return "stopped"; },
};
const refused = (status: number) => (error: unknown) => error instanceof GuardError && error.status === status;
const saved = (guard: Guard) => (guard.store.read("screen-ports.json") as ScreenPorts[]).map((p) => p.user);
const level = (name: string) => ({ level: name, reason: "Test", by: "test" });
const data = path.join(TEST_DIR, "drop-walled");
const guard = new Guard(runner, { data });
try {
  await guard.init();
  await guard.setPorts("bot-test-1", ports(1));
  await guard.setPorts("bot-test-2", ports(2));
  await guard.changeLevel(level("walled"), "relay");
  assert.equal(guard.saved.level, "walled");

  // Walled: the drop changes the saved list and nothing else.
  calls.length = 0; spawned = 0;
  await guard.dropPorts("bot-test-2");
  assert.deepEqual([...calls], [], "no command runs in the Linux space while walled");
  assert.equal(spawned, 0, "and nothing starts");
  assert.equal(guard.ports.has("bot-test-2"), false);
  assert.deepEqual(saved(guard), ["bot-test-1"], "the saved list no longer has it");
  assert.equal(guard.fenceState("bot-test-1").applied, false, "nothing counts as checked while walled");
  assert.match(guard.store.tail("audit.jsonl", 5).join("\n"), /ports-dropped.*bot-test-2/, "and the change is recorded");
  await guard.dropPorts("bot-test-2"); await guard.dropPorts("bot-test-9");   // not on the list: nothing to do
  assert.deepEqual(saved(guard), ["bot-test-1"]);

  // Nothing that gives access gets through while walled, and none of it touches the list or the space.
  await assert.rejects(guard.setPorts("bot-test-3", ports(3)), refused(409));
  await assert.rejects(guard.setPorts("bot-test-2", ports(2)), refused(409), "not even putting the dropped screen back");
  await assert.rejects(guard.startProcess("bot-test-1", "screen"), refused(409));
  await assert.rejects(guard.startProcess("lh-team", "gateway"), refused(409));
  await assert.rejects(guard.startSpace(), refused(409));
  await assert.rejects(guard.dropPorts("lh-team"), refused(400), "only a bot's computer can be named");
  assert.deepEqual(saved(guard), ["bot-test-1"]);
  assert.deepEqual([...calls], []); assert.equal(spawned, 0);

  // A restarted switch reads the shorter list.
  assert.deepEqual([...new Guard(runner, { data }).ports.keys()], ["bot-test-1"]);

  // Opened again: every check runs, and the fence is put in place from the list without the dropped screen.
  await guard.changeLevel(level("open"), "local");
  calls.length = 0; fenceLists.length = 0;
  await guard.startSpace();
  for (const step of ["boot", "route", "makeTeam", "make", "screenBoot", "fence", "screenProbe", "probe"]) assert.ok(calls.includes(step), `${step} runs`);
  assert.deepEqual(fenceLists, ["bot-test-1 5911 9211\n"], "the fence has the remaining screen only");
  assert.equal(guard.fenceState("bot-test-1").applied, true);
  assert.equal(guard.fenceState("bot-test-2").applied, false);
  await assert.rejects(guard.startProcess("bot-test-2", "screen"), refused(400), "a dropped screen cannot be started");

  // Paused: refused as before (its processes are only frozen), and the list is unchanged.
  await guard.changeLevel(level("paused"), "relay");
  calls.length = 0;
  await assert.rejects(guard.dropPorts("bot-test-1"), refused(409));
  assert.deepEqual(saved(guard), ["bot-test-1"]); assert.deepEqual([...calls], []);

  // Killed: the space is shut down there too, so the list-only drop is allowed.
  await guard.changeLevel(level("killed"), "relay");
  calls.length = 0;
  await guard.dropPorts("bot-test-1");
  assert.deepEqual(saved(guard), []); assert.deepEqual([...calls], []);
  assert.equal(guard.saved.level, "killed", "the drop changes no level");
} finally { await guard.close(); }

// Open: a drop runs as it always did (the screen stopped, then every check).
{
  calls.length = 0;
  const open = new Guard(runner, { data: path.join(TEST_DIR, "drop-open") });
  try {
    await open.init();
    await open.setPorts("bot-test-1", ports(1));
    calls.length = 0;
    await open.dropPorts("bot-test-1");
    assert.ok(calls.includes("stopScreen") && calls.includes("screenProbe") && calls.includes("probe"));
    assert.equal(open.ports.size, 0);
  } finally { await open.close(); }
}
console.log("Guard: a screen can be taken off the list while walled or killed, with no command run; nothing that gives access is allowed.");

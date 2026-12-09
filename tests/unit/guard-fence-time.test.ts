import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import path from "node:path";
import { screenPorts } from "../../src/guard/fence.js";
import { Guard } from "../../src/guard/guard.js";
import { scripts, type Runner } from "../../src/guard/runner.js";

// The check between bots' screens takes longer with every screen (each bot tries every port, and each refused
// IPv6 try waits a quarter of a second): about 25 seconds for four bots and about 40 for six. Under the runner's
// usual 30 seconds, two trial copies of a bot made the check run out of time; the guard walled the bots off, and
// every reopening ran out of time again. The check is given enough time, and running out still counts as a failure.
const limits = new Map<string, number | undefined>();
let slow = false;
const runner: Runner = {
  async run(_user, script, opts) {
    limits.set(script, opts?.timeoutMs);
    // A runner that keeps its usual 30 seconds answers 124 for a check that needs 40.
    if (slow && script === scripts.screenProbe && (opts?.timeoutMs ?? 30_000) < 40_000) return { code: 124, out: "", err: "" };
    return { code: 0, out: script === scripts.probe ? "ok safe\n" : "", err: "" };
  },
  spawn() { return { pid: 1, write() {}, kill() {}, exited: new Promise(() => {}) }; },
  async terminate() {}, async spaceState() { return "stopped"; },
};
const ports = (n: number) => screenPorts(`bot-test-${n}`, { display: n, vncPort: 5910 + n, cdpPort: 9210 + n });
const guard = new Guard(runner, { data: path.join(TEST_DIR, "fence-time") });
await guard.init();
slow = true;
for (let n = 1; n <= 6; n++) await guard.setPorts(`bot-test-${n}`, ports(n));
assert.equal(guard.saved.level, "open", "six screens do not wall the bots off");
assert.equal(guard.fenceState("bot-test-6").applied, true);
const given = limits.get(scripts.screenProbe);
assert.ok(given !== undefined && given >= 90_000 && given <= 120_000, `the check between screens is given 90 to 120 seconds, not ${given}`);
// The other start checks keep the usual limit: only the one that grows with the number of screens is given more.
for (const script of [scripts.boot, scripts.makeTeam, scripts.make, scripts.fence, scripts.screenBoot]) assert.equal(limits.get(script), undefined, "the usual limit");

// Running out of time is still a failure, and still walls the bots off.
const never: Runner = { ...runner, async run(_user, script) { return { code: script === scripts.screenProbe ? 124 : 0, out: script === scripts.probe ? "ok safe\n" : "", err: "" }; } };
const strict = new Guard(never, { data: path.join(TEST_DIR, "fence-time-strict") });
await strict.init();
await assert.rejects(strict.setPorts("bot-test-1", ports(1)));
assert.equal(strict.saved.level, "walled", "a check that never finishes still walls the bots off");
console.log("Guard: the check between screens has time for six screens, and running out of time still walls the bots off.");

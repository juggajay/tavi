import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import { screenPorts } from "../../src/guard/fence.js";
import { Guard } from "../../src/guard/guard.js";
import { GuardError, scripts, type Result, type Runner } from "../../src/guard/runner.js";

// When a start check failed, the safety switch said only "The Linux space could not complete its start checks." and
// walled the bots: finding which step had failed (on 9 December 2026, the check between screens running out of time)
// took timing every step from the audit log. Now the audit line, the start result and the reason name the step in plain
// words, after the same first sentence, and say whether it ran out of time. A failure still walls the bots, and no
// command's own output (which could hold a secret) reaches any of them.
const LEAD = "The Linux space could not complete its start checks.";
const PRIVATE = "PRIVATE-OUTPUT-a1b2c3";
const ports = (n: number) => screenPorts(`bot-test-${n}`, { display: n, vncPort: 5910 + n, cdpPort: 9210 + n });
let number = 0;

/** A made-up Linux space where one step answers badly: failing, or stopped at its time limit. */
function space(bad: string | null, timedOut: boolean, only?: (args: string[]) => boolean) {
  const runner: Runner = {
    async run(_user, script, opts): Promise<Result> {
      if (script === bad && (!only || only(opts?.args ?? []))) return { code: timedOut ? 124 : 1, out: `${PRIVATE}\n`, err: `Traceback ${PRIVATE}`, ...(timedOut ? { timedOut: true } : {}) };
      return { code: 0, out: script === scripts.probe ? "ok    not root\n" : "", err: "" };
    },
    spawn() { return { pid: 1, write() {}, kill() {}, exited: new Promise(() => {}) }; },
    async terminate() {}, async spaceState() { return "stopped"; },
  };
  return runner;
}
async function failedStart(bad: string, timedOut: boolean, fenced: boolean) {
  let fail = false;
  const runner = space(null, false);
  const failing = space(bad, timedOut);
  const guard = new Guard({ ...runner, run: (u, s, o) => (fail ? failing : runner).run(u, s, o) }, { data: path.join(TEST_DIR, `step-${number++}`) });
  await guard.init();
  if (fenced) await guard.setPorts("bot-test-1", ports(1));   // the checks between screens are part of every start from now on
  fail = true;
  await assert.rejects(guard.startSpace(), (error: unknown) => error instanceof GuardError && error.status === 409);
  return guard;
}
function audit(guard: Guard) { return readFileSync(path.join(guard.store.dir, "audit.jsonl"), "utf8"); }
function probeLine(guard: Guard) {
  return audit(guard).trim().split("\n").map((line) => JSON.parse(line) as { event: string; detail: string }).filter((row) => row.event === "probe").at(-1)?.detail;
}

const cases: [script: string, timedOut: boolean, fenced: boolean, words: string][] = [
  [scripts.boot, false, false, "The boot check failed."],
  [scripts.boot, true, false, "The boot check ran out of time (30 s)."],
  [scripts.route, false, false, "The toolbox route failed."],
  [scripts.makeTeam, false, false, "Making the team's home failed."],
  [scripts.make, false, false, "Making a bot's Linux user failed."],
  [scripts.screenBoot, false, true, "The screens' start-up failed."],
  [scripts.fence, false, true, "The fence between bots failed."],
  [scripts.screenProbe, false, true, "The check between screens failed."],
  // the one that walled the bots on 9 December 2026
  [scripts.screenProbe, true, true, "The check between screens ran out of time (100 s)."],
];
for (const [script, timedOut, fenced, words] of cases) {
  const guard = await failedStart(script, timedOut, fenced);
  const full = `${LEAD} ${words}`;
  assert.equal(guard.saved.level, "walled", `${words}: the bots are still walled off`);
  assert.deepEqual(guard.probeResult.failed, [full], "the start result names the step after the sentence it always led with");
  assert.ok(guard.probeResult.failed[0].startsWith(LEAD));
  assert.equal(guard.saved.reason, full, "and so does the reason the bots were walled off");
  assert.equal(probeLine(guard), `The start checks failed. ${words}`, "and the audit line");
  assert.ok(!audit(guard).includes(PRIVATE) && !JSON.stringify(guard.probeResult).includes(PRIVATE) && !guard.saved.reason.includes(PRIVATE), "no command output is kept");
  // still walled: nothing more runs until the owner opens the switch
  await assert.rejects(guard.startSpace(), (error: unknown) => error instanceof GuardError && error.status === 409);
  await guard.close();
}

// The lock-down check (run as a bot) that runs out of time says so; its own failed lines still follow, as before.
{
  const guard = await failedStart(scripts.probe, true, false);
  assert.equal(guard.saved.level, "walled");
  assert.equal(guard.probeResult.failed[0], "The lock-down check ran out of time (120 s).");
  assert.equal(guard.saved.reason, "The lock-down check failed. It ran out of time (120 s).");
  assert.equal(probeLine(guard), "The lock-down check failed. It ran out of time (120 s).");
  await guard.close();
}
// A lock-down check that fails without running out of time reads exactly as it did.
{
  const guard = await failedStart(scripts.probe, false, false);
  assert.equal(guard.saved.reason, "The lock-down check failed.");
  assert.equal(probeLine(guard), "The lock-down check failed.");
  assert.ok(!guard.probeResult.failed.some((line) => line.includes("ran out of time")));
  await guard.close();
}
// A step of adding a computer that fails before its start checks names itself in the reason, and still walls the bots.
{
  const guard = new Guard(space(scripts.make, false, (args) => args[0] === "bot-test-2"), { data: path.join(TEST_DIR, `step-${number++}`) });
  await guard.init();
  await guard.setPorts("bot-test-1", ports(1));
  await assert.rejects(guard.setPorts("bot-test-2", ports(2)), /The checks between bots failed/);
  assert.equal(guard.saved.level, "walled");
  assert.equal(guard.saved.reason, "The checks between bots failed. Making a bot's Linux user failed.");
  assert.ok(!audit(guard).includes(PRIVATE));
  await guard.close();
}
console.log("Guard: a failed start check names its step and whether it ran out of time, still walls the bots, and keeps no command output.");

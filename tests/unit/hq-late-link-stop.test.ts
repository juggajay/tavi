import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import path from "node:path";
import { mock } from "node:test";
import { fakeAccountProtection } from "../fake-hermes.js";
import { GuardClient, type GuardState } from "../../src/hq/guardClient.js";
import { Hq, notReadyWords, type HqOptions } from "../../src/hq/hq.js";
import { createBot, getBot, seedTeam } from "../../src/hq/bots.js";
import type { Engine } from "../../src/hq/contract.js";

// The address of the bots' space missing at the start (hq-late-link.test.ts has it coming later): looking for it is
// only for a looked-up address, never for one turned off on purpose; it stops when Tavi stops or closes; and what he is
// told is true in every case.
fakeAccountProtection();
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (ok: () => boolean) => { const end = Date.now() + 5000; while (!ok()) { assert.ok(Date.now() < end, "it happened in time"); await delay(5); } };
const machinery = /engine|linux|wsl|toolbox|model|hermes|asked it to start/i;
// (a dead local address and no key: no request can leave the test, to the real safety switch or anything else)
const nowhere = "http://127.0.0.1:9";
function switchFor() {
  const guard = new GuardClient({ watch: false, baseUrl: nowhere, secretPath: path.join(TEST_DIR, "no-key") });
  const space = { starts: 0, ready: false };
  mock.method(guard, "level", () => "open");
  mock.method(guard, "seen", async () => {});
  mock.method(guard, "state", async () => ({ level: "open", ready: space.ready } as GuardState));
  mock.method(guard, "startSpace", async () => { space.starts++; space.ready = true; });
  return { guard, space };
}
const engine: Engine = { kind: "hermes", ready: async () => ({ ok: false, reason: "engine_down", why: "Not answering." }),
  run: async (_bot, _input, on) => on({ type: "failed", reason: "engine_down", message: "" }) };
const team = (guard: GuardClient, options: Partial<HqOptions>) => new Hq({ guard, engine, chat: engine, toolboxPort: 0, hermes: { teamGatewayUrl: nowhere }, ...options });
const ask = (hq: Hq) => hq.answer("Are you there?", { via: "typed", origin: { kind: "voice" }, test: true });

seedTeam();
const name = getBot("pebble")!.name;
const screen = createBot({ id: "screen-helper", name: "Helper", computer: true });

// Turned off on purpose (null, as tests and practice runs do): never looked for, the space never asked for, and a
// request is not told that a start was asked for, since none can be.
{
  let looks = 0;
  const { guard, space } = switchFor();
  const hq = team(guard, { toolboxHost: null, linkLookup: { address: () => { looks++; return "127.0.0.1"; }, everyMs: 5, askEveryMs: 5 } });
  try {
    await hq.start();
    await delay(80);
    assert.equal(looks, 0); assert.equal(space.starts, 0); assert.equal(hq.trialState().toolboxAddress, null);
    assert.equal(hq.computer(screen.id).state, "error", "a computer that cannot start says so, as before");
    const said = await ask(hq);
    assert.equal(said.failed, "engine_down");
    assert.equal(said.text, `${name} isn't running, and I can't start it until Tavi is restarted.`);
  } finally { await hq.close(); }
}

// Never there: it keeps looking, asks for the space (and once the space is up, does not start it again), its computer
// is still starting rather than in error, he is told the truth, and closing stops the looking at once.
{
  let looks = 0;
  const { guard, space } = switchFor();
  const hq = team(guard, { linkLookup: { address: () => { looks++; return null; }, everyMs: 5, askEveryMs: 30 } });
  try {
    await hq.start();
    await until(() => looks >= 10 && space.starts === 1);
    assert.equal(hq.trialState().toolboxAddress, null);
    assert.equal(hq.computer(screen.id).state, "starting");
    const said = await ask(hq);
    assert.match(said.text, new RegExp(`^${name} isn't ready yet\\. (The PC restarted, and )?I'm still starting the bots\\. Try again in a minute\\.$`));
    assert.doesNotMatch(said.text, machinery);
    await delay(120);
    assert.equal(space.starts, 1, "asked again, but a space already up is not started again");
  } finally { await hq.close(); }
  const seen = looks; await delay(80);
  assert.equal(looks, seen, "closing stops the looking");
  assert.equal(space.starts, 1);
}

// Stopped by the safety switch's stop while looking: the looking ends, an address that comes afterwards is never taken
// up, and closing afterwards is fine.
{
  let looks = 0, there = false;
  const { guard } = switchFor();
  const hq = team(guard, { linkLookup: { address: () => { looks++; return there ? "127.0.0.1" : null; }, everyMs: 5, askEveryMs: 60_000 } });
  try {
    await hq.start();
    await until(() => looks >= 3);
    await hq.emergencyStop();
    const seen = looks; there = true; await delay(80);
    assert.equal(looks, seen, "stopping ends the looking");
    assert.equal(hq.trialState().toolboxAddress, null, "nothing opens after a stop");
    assert.throws(() => hq.ask("pebble", { text: "Hello", via: "typed", origin: null }), /stopped/);
  } finally { await hq.close(); }
}

// The words: plain, the PC's restart only when it had just started, and after ten minutes that a restart of Tavi should
// fix it.
const words = [
  [{ waitedMs: 0, pcRestarted: true }, "Pebble isn't ready yet. The PC restarted, and I'm still starting the bots. Try again in a minute."],
  [{ waitedMs: 9 * 60_000, pcRestarted: false }, "Pebble isn't ready yet. I'm still starting the bots. Try again in a minute."],
  [{ waitedMs: 10 * 60_000, pcRestarted: true }, "Pebble still isn't ready. The PC restarted, and I haven't been able to start the bots since. Restarting Tavi should fix it."],
  [{ waitedMs: 3 * 24 * 3600_000, pcRestarted: false }, "Pebble still isn't ready. I haven't been able to start the bots. Restarting Tavi should fix it."],
] as const;
for (const [o, expected] of words) { assert.equal(notReadyWords("Pebble", o), expected); assert.doesNotMatch(expected, machinery); }
console.log("hq-late-link-stop: off on purpose is never looked for; stop and close end the looking; the words are true");

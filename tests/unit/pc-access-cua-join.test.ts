// The second set of hands (Cua Driver) joined to the switch. He opens all of it, so with the driver set up a bot has
// both sets (pc.hands "both", which nothing on screen changes), and Tavi's own without it. When access opens the hands
// start at once (Tavi's own screen helper and its sign when they are on; with only Cua Driver's, a choice kept in code,
// its child instead), and every way access closes stops the child as it stops the helper. A change of pc.hands needs
// no restart: both sets stay listed while the driver's place is set and a set switched off refuses, after the switch,
// in plain words. Both programs here are made up; the real ones never start in a test.
import "../isolate.js";
import assert from "node:assert/strict";
import type { Closed } from "../../src/hq/pc/contract.js";
import { CLOSED } from "../../src/hq/pc/words.js";
import { setHandsLaunch } from "../../src/hq/pc/hands/helper.js";
import { handsSessionOf, stopAllHands } from "../../src/hq/pc/hands/session.js";
import { cuaSessionOf, stopAllCua } from "../../src/hq/pc/cua/session.js";
import { handsChoice } from "../../src/hq/pc/cua/choice.js";
import * as W from "../../src/hq/pc/cua/words.js";
import { endBotTurn } from "../../src/hq/toolbox/turns.js";
import { toolNames } from "../../src/hq/toolbox/tools.js";
import { updateSettings } from "../../src/store/settings.js";
import { alive, call, fakeLaunch, launches, MADE_UP_PATH, ownTurn, realSwitch, until } from "./pc-hands-cua-kit.js";
import { FakeHelper } from "./pc-hands-fake.js";

const sw = realSwitch();
let helper = new FakeHelper();
setHandsLaunch(helper.launch);
fakeLaunch();
const settle = () => new Promise((r) => setTimeout(r, 60));

try {
  // As he has it, with nothing to choose: Tavi's own hands until the driver is set up, then both.
  assert.deepEqual(handsChoice(), { tavi: true, cua: false, path: "", mode: "tavi", why: "" });
  updateSettings({ "pc.cua.path": MADE_UP_PATH }, "local");
  assert.deepEqual(handsChoice(), { tavi: true, cua: true, path: MADE_UP_PATH, mode: "both", why: "" });
  updateSettings({ "pc.cua.path": "" }, "local");

  // Kept in code for a later change of mind: without the driver set up, Tavi's own hands stay on whatever pc.hands says.
  updateSettings({ "pc.hands": "cua" }, "local");
  assert.deepEqual(handsChoice(), { tavi: true, cua: false, path: "", mode: "tavi", why: "" });
  updateSettings({ "pc.cua.path": MADE_UP_PATH }, "local");
  assert.equal(handsChoice().mode, "cua");

  // Only Cua Driver's: its child starts the moment Full hands opens, and Tavi's own helper (and sign) does not.
  let n = launches.length;
  sw.open(3);
  assert.ok(await until(() => launches.length === n + 1 && !!cuaSessionOf("pebble")), "the child started at once, before any use");
  assert.equal(helper.launches, 0, "Tavi's own helper did not start");
  // Tavi's own screen tools stay listed, and refuse after the switch, saying which hands to use.
  assert.ok(toolNames("pc").includes("pc_look") && toolNames("pc").includes("pcx_click"));
  ownTurn();
  let r = await call("pc_look");
  assert.deepEqual([r.error, r.text], [true, W.TAVI_OFF]);
  r = await call("pcx_list_apps");
  assert.equal(r.error, false, r.text);
  assert.equal(launches.length, n + 1, "its first use found the child already there");
  endBotTurn("pebble");

  // Every way access closes stops the child.
  const stops = async (cause: Closed, close: () => void) => {
    const before = launches.length;
    sw.open(3);
    assert.ok(await until(() => launches.length === before + 1 && !!cuaSessionOf("pebble")), `${cause}: started at open`);
    const child = launches.at(-1)!.pid;
    close();
    assert.ok(await until(() => !alive(child)), `${cause}: the child is gone`);
    assert.equal(cuaSessionOf("pebble"), null, `${cause}: no session left`);
  };
  await stops("owner", () => sw.s.close("owner"));
  await stops("bot", () => sw.s.close("bot"));
  await stops("timer", () => sw.time.advance(15 * 60_000));
  await stops("safety", () => { sw.state.level = "paused"; sw.s.check(); sw.state.level = "open"; });
  await stops("bot-gone", () => { sw.state.allowed.delete("pebble"); sw.s.check(); sw.state.allowed.add("pebble"); });
  await stops("replaced", () => sw.open(1, "tim"));
  sw.s.close("owner");
  await stops("restart", () => sw.restart());
  assert.equal(helper.launches, 0, "Tavi's own helper never started with only Cua Driver's hands chosen");
  // Closed: Tavi's own screen tools give the switch's words first.
  ownTurn();
  assert.deepEqual([(await call("pc_look")).text], [CLOSED]);
  endBotTurn("pebble");

  // Both: Tavi's own helper and its sign start at open; Cua Driver's child waits for its first use.
  updateSettings({ "pc.hands": "both" }, "local");
  n = launches.length;
  sw.open(3);
  assert.ok(await until(() => helper.alive && helper.ops("sign").length > 0), "Tavi's own helper and its sign are up at once");
  await settle();
  assert.equal(launches.length, n, "Cua Driver's child is not started until it is used");
  ownTurn();
  assert.equal((await call("pcx_list_apps")).error, false);
  assert.equal(launches.length, n + 1);
  endBotTurn("pebble");
  const child = launches.at(-1)!.pid;
  sw.s.close("owner");
  assert.ok(await until(() => !alive(child) && !helper.alive), "Close stops both");

  // Tavi's own (the driver set up but not chosen): the helper only; the pcx_ tools stay listed and refuse.
  updateSettings({ "pc.hands": "tavi" }, "local");
  helper = new FakeHelper(); setHandsLaunch(helper.launch);
  n = launches.length;
  sw.open(3);
  assert.ok(await until(() => helper.alive), "Tavi's own helper started");
  await settle();
  assert.equal(launches.length, n, "no child");
  ownTurn();
  assert.deepEqual([(await call("pcx_list_apps")).text], [W.OFF]);
  endBotTurn("pebble");
  sw.s.close("owner");

  // Look, and Look and change files, start neither.
  updateSettings({ "pc.hands": "cua" }, "local");
  helper = new FakeHelper(); setHandsLaunch(helper.launch);
  n = launches.length;
  for (const level of [1, 2] as const) { sw.open(level); await settle(); }
  assert.deepEqual([launches.length, helper.launches], [n, 0], "nothing below Full hands");
  sw.s.close("owner");
  assert.equal(handsSessionOf("pebble"), null);
  console.log("pc-access-cua-join: both sets once the driver is set up, the hands start at open (Cua Driver's child instead of the helper when only it is on), every close stops it, and a set switched off refuses without a restart");
} finally {
  stopAllCua("test"); stopAllHands("test"); setHandsLaunch(null); sw.close();
}

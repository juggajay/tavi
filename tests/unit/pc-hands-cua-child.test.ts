// The second set of hands' child process: started at the first use under Full hands, one per open access, through the
// same link the real driver would use (a made-up driver program here); stopped at once for every way access closes, at
// Tavi's stop, and when the request that made a call ends mid-call; a call that hangs is cut off; one that crashes the
// child is said plainly, and the hands give up after three failures. The real driver never starts inside a test, and
// its start-up line keeps telemetry, update checks and its script tool off and Tavi's own keys out. The setting is read
// on every turn, and the listed tools stay as they were until Tavi starts again.
import "../isolate.js";
import assert from "node:assert/strict";
import { CLOSED } from "../../src/hq/pc/words.js";
import { NO_TURN } from "../../src/hq/toolbox/calls.js";
import { CUA_ARGS, cuaDeps, cuaEnv, cuaPathOk, realCuaLaunch, setCuaLaunch } from "../../src/hq/pc/cua/child.js";
import { cuaSessionOf, cuaTiming, MAX_FAILURES, stopAllCua } from "../../src/hq/pc/cua/session.js";
import * as W from "../../src/hq/pc/cua/words.js";
import { toolNames } from "../../src/hq/toolbox/tools.js";
import { updateSettings } from "../../src/store/settings.js";
import { endBotTurn } from "../../src/hq/toolbox/turns.js";
import type { Closed } from "../../src/hq/pc/contract.js";
import { alive, call, calledTools, driverLog, fakeLaunch, launches, MADE_UP_PATH, ownTurn, realSwitch, recordLines, until } from "./pc-hands-cua-kit.js";

const sw = realSwitch();
cuaTiming.watchMs = 20;
const SLOW = { pid: 600, window_id: 6001, x: 1, y: 1 }, FRAGILE = { pid: 700, window_id: 7001, x: 1, y: 1 };
const clicks = () => calledTools().filter((n) => n === "click").length;

try {
  /* ---------------- how it is started ---------------- */
  assert.deepEqual([...CUA_ARGS], ["mcp", "--direct", "--embedded", "--grant", "existing-profile"]);
  assert.ok(!CUA_ARGS.some((a) => /serve|autostart|update|install|telemetry|record|extension|config|run_script/.test(a)), "no service, autostart, update, install, telemetry, recording, extension or config");
  process.env.ANTHROPIC_API_KEY = "made-up-key"; process.env.LH_SECRET_SAMPLE = "made-up";
  const env = cuaEnv(process.env, "C:\\Example\\data\\cua-home");
  assert.equal(env.DO_NOT_TRACK, "1");
  assert.equal(env.CUA_DRIVER_RS_TELEMETRY_ENABLED, "false");
  assert.equal(env.CUA_TELEMETRY_ENABLED, "false");
  assert.equal(env.CUA_TELEMETRY, "0");
  assert.equal(env.CUA_DRIVER_RS_UPDATE_CHECK, "false");
  assert.equal(env.CUA_DRIVER_DISABLE_RUN_SCRIPT, "1");
  assert.equal(env.CUA_DRIVER_EMBEDDED, "1");
  assert.equal(env.CUA_DRIVER_PERMISSION_MODE, "standard");
  assert.equal(env["HOME"], "C:\\Example\\data\\cua-home", "its home is in Tavi's data, not his profile");
  assert.ok(!("ANTHROPIC_API_KEY" in env) && !("LH_SECRET_SAMPLE" in env) && !("LH_DATA_DIR" in env), "Tavi's keys and settings stay out");
  assert.ok(!Object.keys(env).some((k) => /DANGEROUS|BYPASS|ALLOW_BRIEF/.test(k)), "no approvals bypassed");
  // Only cua-driver.exe inside Tavi's own data folder (pc-hands-cua-review shows the rest of that rule).
  assert.ok(cuaPathOk(MADE_UP_PATH), MADE_UP_PATH);
  for (const bad of ["cua-driver.exe", "\\\\server\\share\\cua-driver.exe", "C:\\Tools\\..\\cua-driver.exe", "C:\\Tools\\notepad.exe", "C:\\Tools\\cua-driver.exe.bat", "C:\\Tools\\Cua\\cua-driver.exe"])
    assert.ok(!cuaPathOk(bad), bad);

  updateSettings({ "pc.hands": "both", "pc.cua.path": MADE_UP_PATH }, "local");
  const listed = toolNames("pc");
  assert.ok(listed.includes("pcx_click") && listed.includes("pc_click"));

  /* ---------------- the real driver never starts in a test ---------------- */
  const spawned: string[] = [];
  const realSpawn = cuaDeps.spawn;
  cuaDeps.spawn = ((cmd: string) => { spawned.push(cmd); throw new Error("nothing is spawned in a test"); }) as unknown as typeof cuaDeps.spawn;
  assert.throws(() => realCuaLaunch(MADE_UP_PATH), /never runs in a test/);
  setCuaLaunch(null);
  sw.open(3);
  ownTurn();
  let r = await call("pcx_list_windows");
  assert.deepEqual([r.error, r.text], [true, W.NO_START], "with the real driver in place, the hands say they could not start");
  assert.deepEqual(spawned, [], "and nothing was spawned");
  assert.equal(cuaSessionOf("pebble"), null);
  endBotTurn("pebble");
  cuaDeps.spawn = realSpawn;
  sw.s.close("owner");

  /* ---------------- started at the first use, once per access, as described ---------------- */
  fakeLaunch();
  sw.open(3);
  ownTurn();
  r = await call("pcx_list_windows");
  assert.equal(r.error, false, r.text);
  assert.match(r.text, /Tavi's own windows, hands off: 3001 'Tavi'; 4001 'Tavi - Google Chrome'\./);
  r = await call("pcx_list_apps");
  assert.equal(r.error, false, r.text);
  assert.equal(launches.length, 1, "one child for this access");
  const first = driverLog().find((l) => l.started)!;
  assert.deepEqual(first.argv, [...CUA_ARGS], "started with the line above");
  assert.equal(first.env!.DO_NOT_TRACK, "1");
  assert.equal(first.env!.CUA_DRIVER_RS_TELEMETRY_ENABLED, "false");
  assert.equal(first.env!.CUA_DRIVER_RS_UPDATE_CHECK, "false");
  assert.deepEqual(driverLog().filter((l) => l.method).slice(0, 3).map((l) => l.method), ["initialize", "notifications/initialized", "tools/list"], "the MCP handshake, then tools");
  assert.equal(process.listeners("exit").filter((f) => /stopAllCua\(/.test(String(f))).length, 1, "it is stopped when Tavi stops (one hook)");
  const pid = launches[0].pid;
  assert.ok(alive(pid));
  endBotTurn("pebble");

  /* ---------------- every way access closes stops it at once ---------------- */
  const stops = async (cause: Closed, close: () => void) => {
    sw.open(3);
    ownTurn();
    const n = launches.length;
    const answer = await call("pcx_list_apps");
    assert.equal(answer.error, false, `${cause}: ${answer.text}`);
    assert.equal(launches.length, n + 1, `${cause}: a child for the new access`);
    const child = launches.at(-1)!.pid;
    assert.ok(alive(child) && cuaSessionOf("pebble"), cause);
    close();
    assert.ok(await until(() => !alive(child)), `${cause}: the child is gone`);
    assert.equal(cuaSessionOf("pebble"), null, `${cause}: no session left`);
    endBotTurn("pebble");
  };
  await stops("owner", () => sw.s.close("owner"));
  assert.ok(!alive(pid), "opening again stopped the first child too");
  await stops("bot", () => sw.s.close("bot"));
  await stops("timer", () => sw.time.advance(15 * 60_000));
  await stops("safety", () => { sw.state.level = "paused"; sw.s.check(); sw.state.level = "open"; });
  await stops("bot-gone", () => { sw.state.allowed.delete("pebble"); sw.s.check(); sw.state.allowed.add("pebble"); });
  await stops("replaced", () => sw.open(1, "tim"));
  await stops("restart", () => sw.restart());
  // Tavi stopping: every child is stopped (its exit hook calls this).
  sw.open(3); ownTurn();
  await call("pcx_list_apps");
  let child = launches.at(-1)!.pid;
  stopAllCua("restart");
  assert.ok(await until(() => !alive(child)), "stopped with Tavi");
  endBotTurn("pebble");

  /* ---------------- a call still running when the request ends is cut off ---------------- */
  sw.open(3);
  ownTurn();
  let lines = recordLines().length, n = clicks();
  const started = Date.now();
  let pending = call("pcx_click", SLOW);
  assert.ok(await until(() => clicks() > n), "the click reached the driver");
  child = launches.at(-1)!.pid;
  endBotTurn("pebble");
  r = await pending;
  assert.deepEqual([r.error, r.text], [true, NO_TURN], "the toolbox's own words: no request is in progress");
  assert.ok(Date.now() - started < 5000, "at once, not after the call's own time limit");
  assert.ok(await until(() => !alive(child)), "the child was stopped with whatever it was doing");
  let line = recordLines().slice(lines).find((l) => l.tool === "pcx_click")!;
  assert.deepEqual([line.state, line.words], ["failed", "Stopped: the request ended"]);

  /* ---------------- and when access closes ---------------- */
  ownTurn();
  n = clicks();
  pending = call("pcx_click", SLOW);
  assert.ok(await until(() => clicks() > n));
  child = launches.at(-1)!.pid;
  sw.s.close("owner");
  r = await pending;
  assert.deepEqual([r.error, r.text], [true, CLOSED], "the switch's words");
  assert.ok(await until(() => !alive(child)));
  endBotTurn("pebble");

  /* ---------------- a hang, a crash, and giving up ---------------- */
  cuaTiming.callMs = 300;
  sw.open(3);
  ownTurn();
  r = await call("pcx_click", SLOW);
  assert.deepEqual([r.error, r.text], [true, W.STUCK], "a call not answered in time");
  child = launches.at(-1)!.pid;
  assert.ok(await until(() => !alive(child)), "the stuck child is stopped");
  n = launches.length;
  r = await call("pcx_list_apps");
  assert.equal(r.error, false, "the next call starts a fresh child");
  assert.equal(launches.length, n + 1);
  r = await call("pcx_click", FRAGILE);
  assert.deepEqual([r.error, r.text], [true, W.DIED], "a crash is said plainly");
  assert.ok(driverLog().some((l) => l.crashed));
  r = await call("pcx_list_apps");
  assert.equal(r.error, false);
  r = await call("pcx_click", FRAGILE);
  assert.equal(r.text, W.DIED);
  assert.equal(MAX_FAILURES, 3);
  n = launches.length;
  r = await call("pcx_list_apps");
  assert.deepEqual([r.error, r.text], [true, W.TOO_MANY], "after three failures the hands stay off for this access");
  assert.equal(launches.length, n, "nothing more is started");
  endBotTurn("pebble");
  cuaTiming.callMs = 60_000;
  sw.s.close("owner");
  sw.open(3);
  ownTurn();
  assert.equal((await call("pcx_list_apps")).error, false, "a new access starts afresh");
  endBotTurn("pebble");
  sw.s.close("owner");

  /* ---------------- a program that is not Cua Driver, and a driver without a tool ---------------- */
  fakeLaunch({ FAKE_CUA_NAME: "something-else" });
  sw.open(3); ownTurn();
  r = await call("pcx_list_apps");
  assert.deepEqual([r.error, r.text], [true, W.NO_START]);
  child = launches.at(-1)!.pid;
  assert.ok(await until(() => !alive(child)), "and it is stopped");
  endBotTurn("pebble"); sw.s.close("owner");
  fakeLaunch({ FAKE_CUA_WITHOUT: "zoom" });
  sw.open(3); ownTurn();
  r = await call("pcx_zoom", { window_id: 1001, x1: 0, y1: 0, x2: 10, y2: 10 });
  assert.deepEqual([r.error, r.text], [true, W.MISSING("zoom")]);
  endBotTurn("pebble"); sw.s.close("owner");

  /* ---------------- the setting, read on every turn; the list, fixed until Tavi starts again ---------------- */
  fakeLaunch();
  sw.open(3);
  ownTurn();
  assert.equal((await call("pcx_list_apps")).error, false);
  updateSettings({ "pc.hands": "tavi" }, "local");
  r = await call("pcx_list_apps");
  assert.deepEqual([r.error, r.text], [true, W.OFF], "switched off: refused at once, in a request already running");
  endBotTurn("pebble");
  ownTurn();
  assert.deepEqual([(await call("pcx_list_apps")).text], [W.OFF], "and in the next: still listed while the driver's place is set (no restart to choose again), still refused");
  assert.equal((await call("pc_access")).error, false);
  endBotTurn("pebble");
  updateSettings({ "pc.hands": "both", "pc.cua.path": "" }, "local");
  ownTurn();
  assert.match((await call("pcx_list_apps")).text, /not available here/, "no driver path: no pcx_ tools");
  endBotTurn("pebble");
  assert.deepEqual(toolNames("pc"), listed, "the list the engine is given stays as it was until Tavi starts again");
  console.log("pc-hands-cua-child: start line and environment, never real in a test, one child per access, every close cause, Tavi stopping, the request ending mid-call, access closing mid-call, a hang, a crash, giving up, the setting per turn");
} finally {
  stopAllCua("test");
  sw.close();
}

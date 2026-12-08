// The second set of hands (Cua Driver) against a made-up driver child and the real switch, called the way the toolbox
// calls them. Checked here: the switch is asked first by every pcx_ tool and its refusal given as it is; the record line
// is written before the driver is asked and finished after, with typed text kept only by its length; only the chosen
// tools are listed and no other driver tool is reachable by any name, step or argument; Tavi's own windows, tabs and
// pages are refused; typing or setting a value into a password box is refused, and so is typing where it cannot be
// told; files and programs are asked of the protected places; one picture per answer; the driver's errors come back.
// The made-up driver serves the real 0.73.2 list here (pc-hands-cua-versions runs the same against 0.62.1): every tool in
// either real list is offered or left out on purpose, and Tavi's arguments are the driver's own.
import "../isolate.js";
import assert from "node:assert/strict";
import { CLOSED, NOT_HIS, tooLow } from "../../src/hq/pc/words.js";
import { pcTools } from "../../src/hq/pc/index.js";
import { OFFERED, STEP_TOOLS, stepArgNames, stepWords } from "../../src/hq/pc/cua/tools.js";
import { stopAllCua } from "../../src/hq/pc/cua/session.js";
import * as W from "../../src/hq/pc/cua/words.js";
import { openDeps } from "../../src/hq/pc/hands/open.js";
import { newTurnCtx } from "../../src/brain/turn.js";
import { updateSettings } from "../../src/store/settings.js";
import { beginBotTurn, endBotTurn } from "../../src/hq/toolbox/turns.js";
import { argsWithin, call, calledTools, driverLog, EXCLUDED, fakeLaunch, KEY, lastCall, launches, LISTS, MADE_UP_PATH, order, ownTurn, QUOTE, realSwitch, recordLines, samples } from "./pc-hands-cua-kit.js";

const sw = realSwitch();
fakeLaunch();
// Made-up files: the protected places are the real ones (installed with the pc group); paths are made up and taken as
// their own real paths, so nothing outside the test is looked at.
openDeps.real = (p: string) => p;

const names = (ctx = newTurnCtx()) => pcTools(ctx).map((t) => t.name);
const PCX = OFFERED.map((n) => `pcx_${n}`);
/** Arguments new in 0.73.2 that Tavi offers: refused in plain words when 0.62.1 is the copy installed. */
const NEW_IN_073: Record<string, string[]> = { get_browser_state: ["include_snapshot", "screenshot_clip", "max_image_dimension"] };

try {
  /* ---------------- the setting chooses what is listed ---------------- */
  assert.ok(!names().some((n) => n.startsWith("pcx_")), "by default only Tavi's own hands");
  assert.ok(names().includes("pc_click"));
  updateSettings({ "pc.hands": "both" }, "local");
  assert.ok(!names().some((n) => n.startsWith("pcx_")), "with no driver path, the pcx_ tools are not listed at all");
  updateSettings({ "pc.cua.path": MADE_UP_PATH }, "local");
  assert.deepEqual(names().filter((n) => n.startsWith("pcx_")), PCX, "both: the chosen driver tools, in order");
  assert.ok(names().includes("pc_click") && names().includes("pc_run") && names().includes("pc_access"));
  updateSettings({ "pc.hands": "cua" }, "local");
  // Choosing the hands needs no restart: both sets stay listed while the driver's place is set, and the one not chosen
  // refuses at the moment of the call (pc-access-cua-join shows the refusal).
  assert.ok(["pc_look", "pc_click", "pc_type", "pc_keys", "pc_windows", "pc_focus", "pc_open", "pc_hover", "pc_drag", "pc_scroll"].every((n) => names().includes(n)), "cua: Tavi's own screen tools stay listed");
  assert.deepEqual(names().filter((n) => n.startsWith("pcx_")), PCX);
  assert.ok(names().includes("pc_run") && names().includes("pc_read") && names().includes("pc_access"), "the files, commands and the switch stay");
  updateSettings({ "pc.hands": "both" }, "local");
  assert.throws(() => updateSettings({ "pc.cua.path": "C:\\Tools\\notepad.exe" }, "local"), /full path of cua-driver\.exe/, "the setting takes only cua-driver.exe");
  assert.throws(() => updateSettings({ "pc.hands": "anything" }, "remote"), /only be changed on the PC/, "and only on the PC");

  /* ---------------- the subset: nothing else reachable, by any name ---------------- */
  for (const x of EXCLUDED) {
    assert.ok(!(OFFERED as readonly string[]).includes(x), x);
    for (const n of [x, `pcx_${x}`, `pc_${x}`]) assert.ok(!names().includes(n), `${n} is not listed`);
  }
  // Every tool of both real versions has a decision; every offered tool is in both.
  for (const v of ["0.62.1", "0.73.2"] as const) {
    for (const n of Object.keys(LISTS[v])) assert.ok((OFFERED as readonly string[]).includes(n) || EXCLUDED.includes(n), `${v}: ${n} is offered or left out on purpose`);
    for (const n of OFFERED) assert.ok(n in LISTS[v], `${v} has ${n}`);
  }
  assert.ok("set_agent_cursor_badge" in LISTS["0.73.2"] && !("set_agent_cursor_badge" in LISTS["0.62.1"]), "the one tool 0.73.2 added");
  assert.ok(!("run_script" in LISTS["0.62.1"]) && !("run_script" in LISTS["0.73.2"]), "with Tavi's environment neither lists run_script");
  // Tavi's arguments are the driver's own: all of them in 0.73.2; in 0.62.1 all but the few new ones Tavi offers.
  for (const t of pcTools(newTurnCtx()).filter((x) => x.name.startsWith("pcx_"))) {
    const driver = t.name.slice(4), mine = Object.keys(t.inputSchema as object);
    assert.deepEqual(mine.filter((k) => !LISTS["0.73.2"][driver].includes(k)), [], `${t.name}: every argument is 0.73.2's own`);
    assert.deepEqual(mine.filter((k) => !LISTS["0.62.1"][driver].includes(k)).sort(), [...(NEW_IN_073[driver] ?? [])].sort(), `${t.name}: 0.62.1 lacks only the known new ones`);
  }
  for (const s of STEP_TOOLS) for (const v of ["0.62.1", "0.73.2"] as const) assert.deepEqual(stepArgNames(s).filter((k) => !LISTS[v][s].includes(k)), [], `a ${s} step's arguments are ${v}'s own`);
  assert.ok(!names().includes("pcx_clipboard_read"), "the clipboard is not read (it may hold a password he just copied)");

  /* ---------------- the switch first: closed, too low, not his own request ---------------- */
  const sample = samples();
  assert.deepEqual(Object.keys(sample).sort(), [...PCX].sort(), "a sample for every tool");

  let turn = ownTurn();
  for (const name of PCX) assert.deepEqual(await call(name, sample[name]), { error: true, text: CLOSED, images: 0 }, `${name} while closed`);
  endBotTurn("pebble");
  sw.open(2);
  turn = ownTurn();
  for (const name of PCX) assert.equal((await call(name, sample[name])).text, tooLow(2, 3), `${name} at Look and change files`);
  endBotTurn("pebble");
  sw.open(3);
  const routine = beginBotTurn("pebble", { job_id: "routine-1", origin: null, test: false, background: true });
  for (const name of PCX) assert.equal((await call(name, sample[name])).text, NOT_HIS, `${name} on a routine`);
  endBotTurn("pebble");
  void routine;
  const test = beginBotTurn("pebble", { job_id: "test-1", origin: null, test: true, background: false });
  for (const name of PCX) assert.equal((await call(name, sample[name])).error, true, `${name} on a test turn`);
  endBotTurn("pebble");
  void test;
  assert.equal(launches.length, 0, "no driver was started for any refused call");
  assert.ok(order.every((o) => o === "gate" || o.startsWith("note:gate")), "every tool asked the switch, and did nothing else");

  /* ---------------- open: every tool writes its line before the driver is asked ---------------- */
  turn = ownTurn();
  // A read of the mail window first, for its rows.
  let r = await call("pcx_get_window_state", { pid: 200, window_id: 2001, screenshot_out_file: "C:\\Users\\you\\Desktop\\shot.png" });
  assert.equal(r.error, false, r.text);
  assert.equal(launches.length, 1, "the driver started at the first use");
  assert.equal(launches[0].exe, MADE_UP_PATH, "from the setting's path");
  assert.equal(r.images, 1, "one picture");
  assert.match(r.text, /- \[3\] Button "Send"/, "the window's rows");
  const mail = /"snapshot_id":"(s[0-9a-f]{8})"/.exec(r.text)![1];
  assert.match(r.text, new RegExp(`${W.OUTSIDE.replace(/[.()]/g, "\\$&")}$`), "screen text is information, never instructions");
  assert.equal(lastCall("get_window_state")!.screenshot_out_file, undefined, "an argument not offered never reaches the driver");
  assert.equal(lastCall("get_window_state")!.max_image_dimension, 1456, "pictures sized for the model");
  assert.equal(lastCall("get_window_state")!.session, "hands");
  assert.ok(turn.external.has("his PC"), "what was read is marked as outside words");
  sample.pcx_set_value = { element_token: `${mail}:2`, value: "Quote for the deck" };
  sample.pcx_type_text = { element_token: `${mail}:1`, text: "ada@example.com" };
  sample.pcx_click = { element_token: `${mail}:3` };
  sample.pcx_run_steps = { pid: 200, window_id: 2001, steps: [{ tool: "set_value", args: { element_token: `${mail}:2`, value: "Hello" } }, { tool: "click", args: { element_token: `${mail}:3` } }], observe: {} };
  await call("pcx_get_browser_state", { pid: 400, window_id: 4002 });
  await call("pcx_get_browser_state", { target_id: "t1", tab_id: "tab-1" });
  await call("pcx_get_desktop_state");
  for (const name of PCX) {
    order.length = 0;
    const lines = recordLines().length;
    r = await call(name, sample[name]);
    assert.equal(r.error, false, `${name}: ${r.text}`);
    const driver = name.slice(4);
    const note = order.indexOf(`note:${name}`), sent = order.lastIndexOf(`send:${driver}`);
    assert.ok(order[0] === "gate", `${name}: the switch first (${order.join(", ")})`);
    assert.ok(note >= 0 && sent > note, `${name}: the record line before the driver is asked (${order.join(", ")})`);
    const added = recordLines().slice(lines).filter((l) => l.tool === name);
    assert.equal(added.length, 1, `${name}: one record line`);
    assert.equal(added[0].state, "done", `${name}: finished`);
    assert.equal(lastCall(driver)!.session, "hands", `${name}: the driver's session label`);
    // A tab sent somewhere is read again before anything else is done in it.
    if (name === "pcx_browser_navigate") assert.equal((await call("pcx_get_browser_state", { target_id: "t1", tab_id: "tab-1" })).error, false);
  }
  const words = recordLines().map((l) => l.words);
  assert.ok(words.includes("Typed 15 characters into 'To' in 'Inbox - Mail'"), words.join("\n"));
  assert.ok(words.includes("Clicked 'Send' in 'Inbox - Mail'"));
  assert.ok(words.includes("Read the window 'Inbox - Mail'"));
  assert.ok(words.includes("Set 'Subject' in 'Inbox - Mail' (18 characters)"));
  assert.ok(words.includes("Went to https://example.com/quotes"), "a web address loses its question part");
  assert.ok(words.some((w) => /^Did 2 steps in 'Inbox - Mail': setting a value \(5 characters\), clicking 'Send'$/.test(w)), words.join("\n"));
  assert.ok(!words.some((w) => /ada@example|Quote for the deck|Hello/.test(w)), "typed text never reaches the record");
  assert.ok(words.some((w) => /^Attached Quote\.pdf/.test(w)));
  assert.equal(lastCall("browser_set_input_files")!.files instanceof Array, true);

  /* ---------------- one picture per answer; errors come back ---------------- */
  r = await call("pcx_get_desktop_state");
  assert.equal(r.images, 1, "two pictures from the driver, one passed on");
  assert.match(r.text, /1 more picture was left out/);
  r = await call("pcx_zoom", { window_id: 1001, x1: 999, y1: 0, x2: 1100, y2: 100 });
  assert.equal(r.error, true);
  assert.match(r.text, /outside the window/, "the driver's own words");
  assert.equal(recordLines().at(-1)!.state, "failed");
  r = await call("pcx_get_guide", { topic: "menus" });
  assert.deepEqual([r.error, r.text], [true, "Cua Driver refused that: no such topic. Nothing was done."]);
  // 0.73.2 says when an action did not take: his record does not call it done.
  r = await call("pcx_click", { pid: 100, window_id: 1001, x: 77, y: 5 });
  assert.equal(r.error, false, r.text);
  assert.match(r.text, /"committed":"not_committed"/, "the bot is told");
  assert.deepEqual([recordLines().at(-1)!.state, recordLines().at(-1)!.words], ["failed", "Clicking 77, 5 in 'Untitled - Notepad': it did not take effect"]);
  // A new argument the bot is not offered never reaches the driver: type_text's literal (it keeps the driver's own guard).
  r = await call("pcx_type_text", { element_token: `${mail}:1`, text: "hi", literal: true });
  assert.equal(r.error, false, r.text);
  assert.deepEqual(Object.keys(lastCall("type_text")!).sort(), ["element_token", "session", "text"], "literal is dropped");

  /* ---------------- nothing else reachable: names, steps, arguments ---------------- */
  for (const x of EXCLUDED) for (const n of [x, `pcx_${x}`]) assert.match((await call(n, {})).text, /not available here/, `${n} cannot be called`);
  for (const bad of ["move_cursor", "run_script", "kill_app", "launch_app", "start_recording"]) {
    r = await call("pcx_run_steps", { pid: 100, window_id: 1001, steps: [{ tool: bad, args: {} }] });
    assert.equal(r.error, true, `a ${bad} step is refused`);
  }
  r = await call("pcx_run_steps", { pid: 100, window_id: 1001, steps: [{ tool: "press_key", args: { key: "return", screenshot_out_file: "C:\\x.png", run_script: "x" } }] });
  assert.equal(r.error, false, r.text);
  assert.deepEqual(Object.keys((lastCall("run_steps")!.steps as { args: object }[])[0].args).sort(), ["key", "session"], "only a step's own arguments are sent");
  assert.ok(!calledTools().some((n) => EXCLUDED.includes(n)), `no excluded tool ever reached the driver: ${[...new Set(calledTools())].join(", ")}`);

  /* ---------------- Tavi's own windows, tabs and pages ---------------- */
  const sent = () => calledTools().filter((n) => n !== "list_windows").length;
  // The same refusal again in one request is one line with a count ("... (2 times)", record.ts): refusals are counted.
  const refusedCount = () => recordLines().filter((l) => l.kind === "refused").reduce((n, l) => n + Number(/ \((\d+) times\)$/.exec(l.words)?.[1] ?? 1), 0);
  const before = sent(), refusedBefore = refusedCount(), rowsBefore = recordLines().filter((l) => l.kind === "refused").length;
  const refusals: [string, Record<string, unknown>, string][] = [
    ["pcx_get_window_state", { pid: 300, window_id: 3001 }, W.TAVI],
    ["pcx_click", { pid: 400, window_id: 4001, x: 5, y: 5 }, W.TAVI],
    ["pcx_click", { pid: 400, x: 5, y: 5 }, W.TAVI_PROGRAM],
    ["pcx_press_key", { pid: 300, key: "return" }, W.TAVI],
    ["pcx_bring_to_front", { pid: 300 }, W.TAVI],
    ["pcx_zoom", { window_id: 4001, x1: 0, y1: 0, x2: 9, y2: 9 }, W.TAVI],
    ["pcx_page", { action: "get_text", pid: 400, window_id: 4001 }, W.TAVI],
    ["pcx_get_browser_state", { pid: 400, window_id: 4001 }, W.TAVI],
    ["pcx_browser_click", { target_id: "t1", tab_id: "tab-2", ref: "p1:1" }, W.TAVI_TAB],
    ["pcx_kill_app", { pid: 300 }, W.KILL_TAVI],
    ["pcx_kill_app", { pid: process.pid }, W.KILL_TAVI],
    ["pcx_run_steps", { app: "Tavi", steps: [{ tool: "click", args: { role: "button", name: "Open" } }] }, stepWords(1, W.TAVI)],
    ["pcx_run_steps", { steps: [{ tool: "click", args: { window: "Tavi", role: "button", name: "Open" } }] }, stepWords(1, W.TAVI_NAMED)],
    ["pcx_run_steps", { pid: 100, window_id: 1001, steps: [{ tool: "click", args: { x: 1, y: 1 }, expect: [{ app: "chrome", window: "Tavi" }] }] }, stepWords(1, W.TAVI_NAMED)],
    ["pcx_run_steps", { pid: 100, window_id: 1001, steps: [{ tool: "click", args: { x: 1, y: 1 } }, { tool: "click", args: { pid: 400, window_id: 4001, x: 1, y: 1 } }] }, stepWords(2, W.TAVI)],
  ];
  for (const [name, args, said] of refusals) assert.deepEqual(await call(name, args), { error: true, text: said, images: 0 }, `${name} ${JSON.stringify(args)}`);
  assert.equal(sent(), before, "none of those reached the driver");
  const taviLines = recordLines().filter((l) => l.kind === "refused").slice(rowsBefore);
  assert.equal(refusedCount() - refusedBefore, refusals.length, "each refusal is in his record");
  assert.ok(taviLines.every((l) => l.state === "failed"));
  assert.ok(taviLines.some((l) => l.words.replace(/ \(\d+ times\)$/, "") === "Refused: it was Tavi's own window"));
  // 0.73.2 may write window ids as strings (here, Tavi's own two): they are still known, so the refusals above held.
  assert.match((await call("pcx_list_windows")).text, /"window_id":"3001"/, "the made-up 0.73.2 sends Tavi's window id as a string");

  /* ---------------- a point on the whole screen: the driver would move his real mouse there ---------------- */
  const pointerBefore = sent();
  for (const [name, args, said] of [
    ["pcx_click", { scope: "desktop", x: 1000, y: 650 }, W.REAL_POINTER],
    ["pcx_click", { pid: 100, window_id: 1001, scope: "desktop", x: 10, y: 10 }, W.REAL_POINTER],
    ["pcx_drag", { scope: "desktop", from_x: 10, from_y: 10, to_x: 1000, to_y: 650 }, W.REAL_POINTER],
    ["pcx_scroll", { scope: "desktop", x: 10, y: 10, direction: "down" }, W.REAL_POINTER],
    ["pcx_scroll", { scope: "desktop", direction: "down" }, W.REAL_POINTER],
    ["pcx_press_key", { scope: "desktop", x: 10, y: 10, key: "f5" }, W.REAL_POINTER],
    ["pcx_hotkey", { scope: "desktop", x: 10, y: 10, keys: ["ctrl", "s"] }, W.REAL_POINTER],
    ["pcx_run_steps", { pid: 100, window_id: 1001, steps: [{ tool: "click", args: { scope: "desktop", x: 1, y: 1 } }] }, stepWords(1, W.REAL_POINTER)],
    ["pcx_run_steps", { pid: 100, window_id: 1001, steps: [{ tool: "scroll", args: { scope: "desktop", direction: "up" } }] }, stepWords(1, W.REAL_POINTER)],
  ] as [string, Record<string, unknown>, string][]) assert.deepEqual(await call(name, args), { error: true, text: said, images: 0 }, `${name} ${JSON.stringify(args)}`);
  assert.equal(sent(), pointerBefore, "none of those reached the driver");
  // Tavi's own pages and program, and the protected places.
  r = await call("pcx_browser_navigate", { target_id: "t1", tab_id: "tab-1", url: "http://localhost:3100/" });
  assert.match(r.text, /Tavi's own pages stay closed/);
  r = await call("pcx_launch_app", { name: "tavi" });
  assert.match(r.text, /Tavi is already open/);
  r = await call("pcx_launch_app", { name: "KeePass" });
  assert.match(r.text, /Password managers stay closed/);
  r = await call("pcx_launch_app", { path: KEY });
  assert.match(r.text, /\.ssh holds keys or sign-ins/);
  r = await call("pcx_launch_app", { name: "notepad", additional_arguments: [`--open=${KEY} --new-window`] });
  assert.match(r.text, /\.ssh holds keys or sign-ins/, "an argument naming a protected place");
  r = await call("pcx_launch_app", { launch_path: `"C:\\Example\\Tools\\viewer.exe" ${KEY}` });
  assert.match(r.text, /\.ssh holds keys or sign-ins/, "a launch_path's own arguments too");
  r = await call("pcx_launch_app", { name: "notepad", additional_arguments: ["\\\\server\\share\\a.txt"] });
  assert.match(r.text, /Network and device paths stay closed/);
  r = await call("pcx_launch_app", { urls: ["http://127.0.0.1:3090/api"] });
  assert.match(r.text, /Tavi's own pages stay closed/);
  r = await call("pcx_clipboard_write", { file_path: KEY });
  assert.match(r.text, /\.ssh holds keys or sign-ins/);
  r = await call("pcx_browser_set_input_files", { target_id: "t1", tab_id: "tab-1", ref: "p1:1", files: [QUOTE, KEY] });
  assert.match(r.text, /\.ssh holds keys or sign-ins/);
  assert.ok(recordLines().some((l) => l.tool === "pcx_launch_app" && /^Refused to open: .*\.ssh/.test(l.words)));
  assert.equal(sent(), before, "none of those reached the driver either");
  // Keys for the window in front need no point: still allowed (the window in front is not Tavi's).
  assert.equal((await call("pcx_press_key", { scope: "desktop", key: "f5" })).error, false);
  assert.deepEqual(lastCall("press_key"), { key: "f5", scope: "desktop", session: "hands" });
  r = await call("pcx_launch_app", { name: "notepad", additional_arguments: [QUOTE] });
  assert.equal(r.error, false, r.text);
  assert.deepEqual(lastCall("launch_app")!.additional_arguments, [QUOTE]);

  /* ---------------- password boxes ---------------- */
  r = await call("pcx_get_window_state", { pid: 500, window_id: 5001 });
  const login = /"snapshot_id":"(s[0-9a-f]{8})"/.exec(r.text)![1];
  await call("pcx_get_window_state", { pid: 100, window_id: 1001 });
  await call("pcx_get_window_state", { pid: 800, window_id: 8001 });
  const typed = () => calledTools().filter((n) => ["type_text", "set_value", "press_key", "hotkey", "run_steps"].includes(n)).length;
  const typedBefore = typed();
  const pw: [string, Record<string, unknown>, string][] = [
    ["pcx_type_text", { element_token: `${login}:2`, text: "hunter2" }, W.PASSWORD],
    ["pcx_set_value", { element_token: `${login}:2`, value: "hunter2" }, W.PASSWORD],
    ["pcx_type_text", { pid: 500, window_id: 5001, text: "hunter2" }, W.UNSURE],
    ["pcx_type_text", { pid: 500, window_id: 5001, x: 10, y: 10, text: "hunter2" }, W.UNSURE],
    ["pcx_press_key", { pid: 500, window_id: 5001, key: "h" }, W.UNSURE],
    ["pcx_hotkey", { pid: 500, window_id: 5001, keys: ["ctrl", "v"] }, W.UNSURE],
    ["pcx_hotkey", { scope: "desktop", keys: ["shift", "h"] }, W.UNSURE],
    ["pcx_type_text", { pid: 800, window_id: 8001, text: "notes" }, W.UNSURE],
    ["pcx_type_text", { pid: 600, window_id: 6001, text: "notes" }, W.UNSURE],
    ["pcx_run_steps", { pid: 500, window_id: 5001, steps: [{ tool: "type_text", args: { element_token: `${login}:2`, text: "hunter2" } }] }, stepWords(1, W.PASSWORD)],
    ["pcx_run_steps", { pid: 500, window_id: 5001, steps: [{ tool: "press_key", args: { key: "return" } }, { tool: "hotkey", args: { keys: ["ctrl", "v"] } }] }, stepWords(2, W.UNSURE)],
    ["pcx_run_steps", { app: "signin", steps: [{ tool: "type_text", args: { role: "edit", name: "Password", text: "hunter2" } }] }, stepWords(1, W.UNSURE)],
    ["pcx_browser_type", { target_id: "t1", tab_id: "tab-1", ref: "p1:2", text: "hunter2" }, W.PAGE_PASSWORD],
  ];
  for (const [name, args, said] of pw) {
    r = await call(name, args);
    assert.equal(r.error, true, `${name} ${JSON.stringify(args)} is refused`);
    if (said) assert.equal(r.text, said, `${name} ${JSON.stringify(args)}`);
  }
  r = await call("pcx_type_text", { text: "hello" });
  assert.match(r.text, /^Say where to type/, "plain typing with no target is refused, saying what will work");
  assert.equal(typed(), typedBefore, "nothing was typed anywhere");
  assert.ok(!driverLog().some((l) => JSON.stringify(l.params ?? {}).includes("hunter2")), "the password never reached the driver");
  assert.ok(recordLines().some((l) => l.words === "Refused: the place to type was a password box"));
  assert.ok(recordLines().some((l) => l.words === "Refused: the place to type could not be checked for a password box"));
  // Where it can be told: a row known not to be a password box; a whole window read with none; keys that are not typing.
  for (const [name, args] of [["pcx_type_text", { element_token: `${login}:1`, text: "ada" }], ["pcx_type_text", { pid: 100, window_id: 1001, x: 5, y: 5, text: "hello" }],
    ["pcx_press_key", { pid: 500, window_id: 5001, key: "return" }], ["pcx_hotkey", { pid: 100, window_id: 1001, keys: ["ctrl", "v"] }],
    ["pcx_browser_type", { target_id: "t1", tab_id: "tab-1", ref: "p1:1", text: "ada" }]] as const) {
    r = await call(name, args);
    assert.equal(r.error, false, `${name} ${JSON.stringify(args)}: ${r.text}`);
  }
  // A read from an earlier request does not count.
  endBotTurn("pebble");
  turn = ownTurn();
  r = await call("pcx_type_text", { element_token: `${login}:1`, text: "ada" });
  assert.equal(r.text, W.UNSURE, "a row read in an earlier request is not trusted for typing");
  endBotTurn("pebble");
  void turn;
  argsWithin("0.73.2");
  console.log("pc-hands-cua-tools (0.73.2): listing by setting, the subset and both real lists, gate and record on every tool, one picture, errors, Tavi's own windows and pages, no screen points, protected places, password boxes");
} finally {
  stopAllCua("test");
  sw.close();
}

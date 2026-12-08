// Shared parts of the second hands' tests: the real switch with a made-up clock, a made-up Cua Driver child (a Node
// program, pc-hands-cua-fake-driver.mjs) started through the same link the real one uses, and one log of the order things
// happened in (the switch asked, the record line written, a message sent to the child). Import ../isolate.js first.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TEST_DIR } from "../isolate.js";
import type { Gate } from "../../src/hq/pc/contract.js";
import { installPc, pcSwitch } from "../../src/hq/pc/access.js";
import { setPcAccess } from "../../src/hq/pc/contract.js";
import { CUA_ARGS, cuaEnv, setCuaLaunch, spawnLink, type CuaLink } from "../../src/hq/pc/cua/child.js";
import { runTool } from "../../src/hq/toolbox/calls.js";
import { beginBotTurn } from "../../src/hq/toolbox/turns.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { setHandsLaunch } from "../../src/hq/pc/hands/helper.js";
import { db } from "../../src/store/db.js";

export const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "pc-hands-cua-fake-driver.mjs");
export const LOG = path.join(TEST_DIR, "fake-cua.jsonl");
/** A made-up driver inside the test's own data folder (where the setting must point): an empty file, never started. */
export const MADE_UP_PATH = path.join(TEST_DIR, "cua", "cua-driver.exe");
mkdirSync(path.dirname(MADE_UP_PATH), { recursive: true });
writeFileSync(MADE_UP_PATH, "");

/** The real driver's tool lists (names and argument names), as served by the made-up driver. */
export const LISTS = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "pc-hands-cua-lists.json"), "utf8")) as Record<"0.62.1" | "0.73.2", Record<string, string[]>>;
/** Every driver tool Tavi does not offer, each left out on purpose (NOTES.md says why). */
export const EXCLUDED = ["run_script", "check_for_update", "install_extension", "install_ffmpeg", "set_config", "get_config", "start_recording", "stop_recording", "get_recording_state",
  "replay_trajectory", "move_cursor", "set_agent_cursor_enabled", "set_agent_cursor_motion", "set_agent_cursor_theme", "set_agent_cursor_badge", "get_agent_cursor_state", "start_session",
  "end_session", "get_session", "list_sessions", "check_permissions", "health_report", "debug_window_info", "get_accessibility_tree", "browser_download", "browser_motion_policy",
  "parse_visual_regions", "set_window_frame", "get_screen_size", "get_cursor_position", "clipboard_read"];
export const QUOTE = "C:\\Example\\Jobs\\Quote.pdf", KEY = "C:\\Example\\.ssh\\id_rsa";
/** A call for every pcx_ tool that does its job against the made-up driver (some are filled in after a read). */
export function samples(): Record<string, Record<string, unknown>> {
  return {
    pcx_list_apps: {}, pcx_list_windows: {}, pcx_get_window_state: { pid: 200, window_id: 2001 }, pcx_get_desktop_state: {},
    pcx_zoom: { window_id: 1001, x1: 0, y1: 0, x2: 100, y2: 100 },
    pcx_verify_state: { pid: 200, window_id: 2001, expect: [{ element: { selector: { role: "Button", label_contains: "Send" }, exists: true } }] },
    pcx_page: { action: "get_text", pid: 400, window_id: 4002 }, pcx_click: { pid: 100, window_id: 1001, x: 10, y: 10 }, pcx_double_click: { pid: 100, window_id: 1001, x: 10, y: 10 },
    pcx_right_click: { pid: 100, window_id: 1001, x: 10, y: 10 }, pcx_drag: { pid: 100, window_id: 1001, from_x: 1, from_y: 1, to_x: 50, to_y: 50 },
    pcx_scroll: { pid: 100, window_id: 1001, direction: "down" }, pcx_type_text: { pid: 100, window_id: 1001, text: "hello" }, pcx_press_key: { pid: 100, window_id: 1001, key: "return" },
    pcx_hotkey: { pid: 100, window_id: 1001, keys: ["ctrl", "s"] }, pcx_set_value: { element_token: "s00000000:1", value: "x" },
    pcx_invoke_menu: { pid: 100, window_id: 1001, path: ["File", "Save"] }, pcx_bring_to_front: { pid: 100, window_id: 1001 }, pcx_launch_app: { name: "notepad" },
    pcx_kill_app: { pid: 800 }, pcx_clipboard_write: { text: "hello" },
    pcx_run_steps: { pid: 100, window_id: 1001, steps: [{ tool: "press_key", args: { key: "return" } }] },
    pcx_get_browser_state: { pid: 400, window_id: 4002 }, pcx_browser_prepare: { pid: 400, window_id: 4002, strategy: { kind: "existing_profile" } },
    pcx_browser_navigate: { target_id: "t1", tab_id: "tab-1", url: "https://example.com/quotes?id=7" }, pcx_browser_click: { target_id: "t1", tab_id: "tab-1", ref: "p1:1" },
    pcx_browser_type: { target_id: "t1", tab_id: "tab-1", ref: "p1:1", text: "ada@example.com" }, pcx_browser_pointer: { target_id: "t1", tab_id: "tab-1", action: "hover", ref: "p1:1" },
    pcx_browser_select: { target_id: "t1", tab_id: "tab-1", ref: "p1:1", label: "Large" }, pcx_browser_dialog: { target_id: "t1", tab_id: "tab-1", action: "inspect" },
    pcx_browser_set_input_files: { target_id: "t1", tab_id: "tab-1", ref: "p1:1", files: [QUOTE] }, pcx_get_guide: { topic: "overview" },
  };
}
/** Every call the made-up driver was given used only arguments its own tool has (it refuses others anyway). */
export function argsWithin(version: "0.62.1" | "0.73.2") {
  for (const l of driverLog()) if (l.method === "tools/call") {
    const extra = Object.keys(l.params!.arguments ?? {}).filter((k) => !LISTS[version][l.params!.name!]?.includes(k));
    if (extra.length) throw new Error(`${l.params!.name} was sent ${extra.join(", ")}, which ${version} does not have`);
  }
}

/** Everything in order: "gate", "note:<tool>", "send:<method or tool>". */
export const order: string[] = [];
export const launches: { exe: string; pid: number | null }[] = [];

/** The made-up driver, through the real link. Every message sent to it is noted in order. */
export function fakeLaunch(extra: Record<string, string> = {}) {
  setCuaLaunch((exe) => {
    const home = path.join(TEST_DIR, "cua-home");
    mkdirSync(home, { recursive: true });
    const link = spawnLink(process.execPath, [FAKE, ...CUA_ARGS], { cwd: TEST_DIR, env: { ...cuaEnv(process.env, home), FAKE_CUA_LOG: LOG, ...extra } });
    launches.push({ exe, pid: link.pid });
    const wrapped: CuaLink = {
      get pid() { return link.pid; },
      send: (line) => { const m = JSON.parse(line); order.push(`send:${m.method === "tools/call" ? m.params.name : m.method}`); link.send(line); },
      onLine: (fn) => link.onLine(fn), onExit: (fn) => link.onExit(fn), kill: () => link.kill(),
    };
    return wrapped;
  });
}

/** What the made-up driver was asked, and said about itself. */
export type Logged = { started?: number; argv?: string[]; env?: Record<string, string>; method?: string; params?: { name?: string; arguments?: Record<string, unknown> }; ended?: string; crashed?: boolean };
export const driverLog = (): Logged[] => (existsSync(LOG) ? readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Logged) : []);
export const calledTools = () => driverLog().filter((l) => l.method === "tools/call").map((l) => l.params!.name!);
export const lastCall = (name: string) => driverLog().filter((l) => l.method === "tools/call" && l.params?.name === name).at(-1)?.params?.arguments ?? null;

export const alive = (pid: number | null | undefined) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
export async function until(ok: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  return ok();
}

export class Time {
  time = Date.parse("2026-12-08T09:00:00Z");
  tasks: { at: number; fn: () => void; active: boolean }[] = [];
  now = () => this.time;
  later = (fn: () => void, ms: number) => { const task = { at: this.time + ms, fn, active: true }; this.tasks.push(task); return () => { task.active = false; }; };
  advance(ms: number) { this.time += ms; for (const task of [...this.tasks]) if (task.active && task.at <= this.time) { task.active = false; task.fn(); } }
}

/** The real switch, with a made-up clock and safety level, watched so the order log shows the gate and each record line. */
export function realSwitch() {
  const time = new Time();
  const state = { level: "open" as "open" | "paused", allowed: new Set(["pebble", "tim"]) };
  // The Tavi screen helper starts with Full hands; here it never starts (it refuses inside a test anyway).
  setHandsLaunch(() => { throw new Error("not in this test"); });
  let installed = installPc({ now: time.now, later: time.later, level: () => state.level, allowed: (b) => state.allowed.has(b), pinSet: () => true, changed: () => {}, onLevel: () => () => {} });
  const watch = () => {
    const w = pcSwitch()!;
    setPcAccess({
      current: () => w.current(), onClose: (fn) => w.onClose(fn),
      gate: (ctx, need): Gate => { order.push("gate"); return w.gate(ctx, need); },
      note: (g, ctx, tool, kind, words) => { order.push(`note:${tool}`); return w.note(g, ctx, tool, kind, words); },
    });
  };
  watch();
  return {
    time, state,
    get s() { return pcSwitch()!; },
    open(level: 1 | 2 | 3 = 3, bot = "pebble") { return pcSwitch()!.open({ bot, level, minutes: 15, from: "pc" }); },
    restart() { installed.close(); installed = installPc({ now: time.now, later: time.later, level: () => state.level, allowed: (b) => state.allowed.has(b), pinSet: () => true, changed: () => {}, onLevel: () => () => {} }); watch(); },
    close() { installed.close(); },
  };
}

/** A request he made himself, on the chat lane. */
export function ownTurn(bot = "pebble") {
  const job = `lh-${bot}-${randomUUID()}`;
  noteRequester(job, true);
  return beginBotTurn(bot, { job_id: job, origin: null, test: false, background: false });
}

export type Answer = { error: boolean; text: string; images: number };
/** A pc tool called the way the toolbox calls it. */
export async function call(name: string, args: Record<string, unknown> = {}, bot = "pebble", lane: "chat" | "work" = "chat"): Promise<Answer> {
  const r = await runTool(bot, "pc", name, args, () => "open", lane) as { isError?: boolean; content: { type: string; text?: string }[] };
  return { error: r.isError === true, text: r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n"), images: r.content.filter((c) => c.type === "image").length };
}

export type Line = { tool: string; kind: string; words: string; state: string };
export const recordLines = (): Line[] => db.prepare("SELECT tool, kind, words, state FROM pc_access_log ORDER BY id").all() as Line[];

// Shared parts of the second hands' tests: the real switch with a made-up clock, a made-up Cua Driver child (a Node
// program, pc-hands-cua-fake-driver.mjs) started through the same link the real one uses, and one log of the order things
// happened in (the switch asked, the record line written, a message sent to the child). Import ../isolate.js first.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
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
/** A made-up place for the driver: nothing is ever started from it. */
export const MADE_UP_PATH = "C:\\Tools\\Cua\\cua-driver.exe";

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

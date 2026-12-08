// Cua Driver as a child of the gateway: started as a stdio MCP server that owns its own runtime (`mcp --direct`, so no
// background service is started or reached), with telemetry, update checks and its script tool off for that process
// only, its home folder inside Tavi's data, and only the usual Windows settings from Tavi's environment (never Tavi's
// keys). One JSON-RPC message per line each way. Tests play a fake child through the same link; the real one refuses
// to start inside a test, as the screen helper does.
import { spawn } from "node:child_process";
import { mkdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../../../store/db.js";
import { inTest } from "../hands/helper.js";
import { commandEnv } from "../run/runner.js";
import * as W from "./words.js";

/**
 * How it is started. `mcp`: the stdio MCP server; `--direct`: it owns the runtime itself and never starts or reaches a
 * background service (`serve`) or its autostart task, and ends when its standard input closes; `--embedded`: an
 * embedding host owns it (also CUA_DRIVER_EMBEDDED=1), which stops it relaunching an installed copy; `--grant
 * existing-profile`: its browser tools may attach to his own running Chrome, Edge or Brave when a bot asks
 * (browser_prepare), as he asked for full use of his PC. The agent cursor it draws is left on: it shows where the hands
 * are working, since they never move his mouse.
 */
export const CUA_ARGS = ["mcp", "--direct", "--embedded", "--grant", "existing-profile"] as const;

/** Its own home: config, caches and any state it keeps stay in Tavi's data (protected from the bots), not in his profile. */
export const cuaHome = () => path.join(DATA_DIR, "cua-home");

/**
 * Its environment. Telemetry: DO_NOT_TRACK wins over every other setting in the driver (telemetry.rs), and
 * CUA_DRIVER_RS_TELEMETRY_ENABLED=false overrides a saved setting for this process only; with telemetry off it never
 * makes an installation id. Update checks: CUA_DRIVER_RS_UPDATE_CHECK=false (separate from telemetry). The script tool
 * (run_script) is switched off in the driver too, so it refuses even if asked. The permission mode is fixed here, never
 * by a bot.
 */
export function cuaEnv(base: NodeJS.ProcessEnv, home = cuaHome()): Record<string, string> {
  return {
    ...commandEnv(base),
    HOME: home,
    CUA_HOME: path.join(home, ".cua"),
    CUA_DRIVER_TELEMETRY_HOME: path.join(home, ".cua-driver"),
    DO_NOT_TRACK: "1",
    CUA_DRIVER_RS_TELEMETRY_ENABLED: "false",
    CUA_TELEMETRY_ENABLED: "false",
    CUA_TELEMETRY: "0",
    CUA_DRIVER_RS_UPDATE_CHECK: "false",
    CUA_DRIVER_DISABLE_RUN_SCRIPT: "1",
    CUA_DRIVER_EMBEDDED: "1",
    CUA_DRIVER_PERMISSION_MODE: "standard",
  };
}

/**
 * Why the setting can't be used, or null when it can. It must be the full path of cua-driver.exe on a drive of this PC
 * (no network path, no ".."), and the file it really is (links followed) must be cua-driver.exe inside Tavi's own data
 * folder, which the bots' file tools can't change: a copy anywhere else could be swapped for another program.
 */
export function cuaPathWhy(p: string): string | null {
  if (!/^[a-z]:\\/i.test(p) || p.length > 500 || /[\u0000-\u001f"*?<>|]/.test(p.slice(2))) return W.PATH_FORM;
  if (p.split(/[\\/]/).some((part) => part === "..") || path.win32.basename(p).toLowerCase() !== "cua-driver.exe") return W.PATH_FORM;
  const real = cuaRealPath(p);
  if (!real) return W.PATH_MISSING;
  let data: string;
  try { data = realpathSync.native(DATA_DIR); } catch { data = DATA_DIR; }
  const inside = real.toLowerCase().startsWith(`${data.replace(/[\\/]+$/, "").toLowerCase()}\\`);
  return inside && path.win32.basename(real).toLowerCase() === "cua-driver.exe" ? null : W.PATH_OUTSIDE(DATA_DIR);
}
export const cuaPathOk = (p: string) => cuaPathWhy(p) === null;
/** The file the setting really names (links followed), or null when there is none. */
function cuaRealPath(p: string): string | null {
  try { const real = realpathSync.native(p); return statSync(real).isFile() ? real : null; } catch { return null; }
}

/** Lines in, lines out. */
export interface CuaLink {
  send(line: string): void;
  onLine(fn: (line: string) => void): void;
  onExit(fn: (why: string) => void): void;
  /** Ends the driver process at once (its standard input is closed first). Programs it opened for him keep running. */
  kill(): void;
  readonly pid: number | null;
}
export type CuaLaunch = (exe: string) => CuaLink;

/** One message may carry a full-size picture. */
const MAX_LINE = 48 * 1024 * 1024;

/** Replaceable in tests, which prove the real launch never spawns anything. */
export const cuaDeps = { spawn };

/** Any program speaking JSON lines on its standard input and output. Its error output is read and dropped (it may hold private words). */
export function spawnLink(exe: string, args: readonly string[], o: { cwd: string; env: Record<string, string> }): CuaLink {
  const child = cuaDeps.spawn(exe, [...args], { cwd: o.cwd, env: o.env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let lineFn: (line: string) => void = () => {}, exitFn: (why: string) => void = () => {}, buffer = "", ended = false;
  const end = (why: string) => { if (!ended) { ended = true; exitFn(why); } };
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (d: string) => {
    buffer += d;
    if (buffer.length > MAX_LINE) { buffer = ""; try { child.kill(); } catch { /* gone */ } end("too much"); return; }
    let i: number;
    while ((i = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, i).replace(/\r$/, "");
      buffer = buffer.slice(i + 1);
      if (line.trim()) lineFn(line);
    }
  });
  child.stderr!.on("data", () => { /* dropped */ });
  child.stdin!.on("error", () => end("stdin"));
  child.on("error", () => end("start"));
  child.on("exit", () => end("exit"));
  return {
    pid: child.pid ?? null,
    send: (line) => { if (!ended && child.stdin!.writable) child.stdin!.write(`${line}\n`); },
    onLine: (fn) => { lineFn = fn; },
    onExit: (fn) => { exitFn = fn; },
    kill: () => {
      try { child.stdin!.end(); } catch { /* closed */ }
      try { child.kill(); } catch { /* already gone */ }
      end("killed");
    },
  };
}

/** The real driver, from the setting's path (the file it really is). Never inside a test, never off Windows, never a program that is not cua-driver.exe in Tavi's data. */
export const realCuaLaunch: CuaLaunch = (exe) => {
  if (inTest()) throw new Error("The real Cua Driver never runs in a test.");
  if (process.platform !== "win32") throw new Error("Cua Driver runs here only on Windows.");
  const why = cuaPathWhy(exe), real = cuaRealPath(exe);
  if (why || !real) throw new Error(why ?? W.PATH_MISSING);
  const home = cuaHome();
  mkdirSync(home, { recursive: true });
  return spawnLink(real, CUA_ARGS, { cwd: home, env: cuaEnv(process.env, home) });
};

let launch: CuaLaunch = realCuaLaunch;
export const cuaLaunch = () => launch;
/** Tests: play a fake driver. null: the real one again. */
export function setCuaLaunch(l: CuaLaunch | null) { launch = l ?? realCuaLaunch; }

/** What a tool call gives back (MCP CallToolResult). */
export type McpResult = { isError?: boolean; content?: unknown; structuredContent?: unknown; [k: string]: unknown };
export type Answer = { ok: true; result: Record<string, unknown> } | { ok: false; why: "dead" | "stuck" | "error"; message?: string };

/** The MCP conversation over one link. A request not answered in time means the driver is stuck: it is stopped. */
export class CuaClient {
  private seq = 0;
  private waiting = new Map<number, { resolve: (a: Answer) => void; timer: ReturnType<typeof setTimeout> }>();
  dead: string | null = null;
  constructor(private link: CuaLink, private onDead: (why: string) => void) {
    link.onLine((line) => this.line(line));
    link.onExit((why) => this.die(why));
  }
  get pid() { return this.link.pid; }
  request(method: string, params: unknown, ms: number): Promise<Answer> {
    if (this.dead) return Promise.resolve({ ok: false, why: "dead" });
    const id = ++this.seq;
    return new Promise<Answer>((resolve) => {
      const timer = setTimeout(() => { this.waiting.delete(id); resolve({ ok: false, why: "stuck" }); this.kill("stuck"); }, ms);
      timer.unref?.();
      this.waiting.set(id, { resolve, timer });
      try { this.link.send(JSON.stringify({ jsonrpc: "2.0", id, method, params })); } catch { this.die("send"); }
    });
  }
  notify(method: string, params?: unknown) {
    if (this.dead) return;
    try { this.link.send(JSON.stringify({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) })); } catch { this.die("send"); }
  }
  kill(why: string) {
    if (this.dead) return;
    this.dead = why;
    try { this.link.kill(); } catch { /* gone */ }
    this.finish(why);
  }
  private line(line: string) {
    let msg: unknown;
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) return;
    const m = msg as Record<string, unknown>;
    const id = typeof m.id === "number" ? m.id : NaN;
    const w = this.waiting.get(id);
    if (!w) return; // notifications and requests from the driver are not answered: none is needed for tools
    this.waiting.delete(id);
    clearTimeout(w.timer);
    if (m.error && typeof m.error === "object") {
      const e = m.error as { message?: unknown };
      w.resolve({ ok: false, why: "error", message: typeof e.message === "string" ? e.message.slice(0, 500) : undefined });
    } else w.resolve({ ok: true, result: m.result && typeof m.result === "object" && !Array.isArray(m.result) ? m.result as Record<string, unknown> : {} });
  }
  private die(why: string) {
    if (this.dead) return;
    this.dead = why;
    this.finish(why);
  }
  private finish(why: string) {
    for (const [, w] of this.waiting) { clearTimeout(w.timer); w.resolve({ ok: false, why: why === "stuck" ? "stuck" : "dead" }); }
    this.waiting.clear();
    this.onDead(why);
  }
}

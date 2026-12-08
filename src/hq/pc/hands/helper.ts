// The screen helper behind the hands: one hidden Windows PowerShell process (helper.ps1, which compiles hands.cs) in his
// own session, talking in JSON lines: one request per line in, one answer per line out, and a few events of its own
// (a heartbeat, his own input, the screen locking). Everything goes through HelperLink, so tests play a fake helper and
// never start the real one; the real one refuses to start inside a test. It is started by Windows PowerShell's full
// path with only the usual Windows settings, never Tavi's own keys: every program pc_open starts inherits them from it.
import { spawn, type SpawnOptions } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Env } from "../files/drivers.js";
import { commandEnv, powershellPath } from "../run/env.js";

export const HANDS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const HELPER_PS1 = path.join(HANDS_DIR, "helper.ps1");

/** How the real helper is started: hidden, single-threaded apartment (the sign and the reading of password boxes need it). */
export function helperCommand(env: Env = process.env): { file: string; args: string[]; options: SpawnOptions } {
  return {
    file: powershellPath(env),
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", HELPER_PS1],
    options: { windowsHide: true, stdio: ["pipe", "pipe", "ignore"], env: commandEnv(env) },
  };
}

/** After "bye", how long the helper has to let go of anything it holds and end by itself before it is ended. */
export const BYE_MS = 500;
let exiting = false;
process.once("exit", () => { exiting = true; });
type Ending = { exitCode: number | null; signalCode: NodeJS.Signals | string | null; once(event: "exit", fn: () => void): unknown; kill(): boolean };
/** Ends the helper once it has had its moment (at once when Tavi itself is ending: there is no later then). */
export function stopGently(child: Ending, ms = BYE_MS): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const end = () => { try { child.kill(); } catch { /* already gone */ } };
  if (exiting) { end(); return; }
  const timer = setTimeout(end, ms);
  child.once("exit", () => clearTimeout(timer));
}

/** Lines in, lines out. */
export interface HelperLink {
  send(line: string): void;
  onLine(fn: (line: string) => void): void;
  onExit(fn: (why: string) => void): void;
  kill(): void;
}
export type Launch = () => HelperLink;

/** A request's answer. ok false carries why: a short code the hands turn into words. */
export type Reply = { ok: boolean; why?: string; [k: string]: unknown };
/** Something the helper says by itself. */
export type HelperEvent = { event: string; [k: string]: unknown };

const MAX_LINE = 16 * 1024 * 1024;

/** True inside a test: the data folder is a throwaway one (tests/isolate.ts). The real helper never starts there. */
export const inTest = () => /(^|[\\/])lh-test-[^\\/]*$/.test(process.env.LH_DATA_DIR ?? "");

/** The real helper. */
export const realLaunch: Launch = () => {
  if (inTest()) throw new Error("The real screen helper never runs in a test.");
  const how = helperCommand();
  const child = spawn(how.file, how.args, how.options);
  let lineFn: (line: string) => void = () => {}, exitFn: (why: string) => void = () => {}, buffer = "", ended = false;
  const end = (why: string) => { if (!ended) { ended = true; exitFn(why); } };
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (d: string) => {
    buffer += d;
    if (buffer.length > MAX_LINE) { buffer = ""; child.kill(); end("too much"); return; }
    let i: number;
    while ((i = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, i).replace(/\r$/, "");
      buffer = buffer.slice(i + 1);
      if (line.trim()) lineFn(line);
    }
  });
  child.stdin!.on("error", () => end("stdin"));
  child.on("error", () => end("start"));
  child.on("exit", () => end("exit"));
  return {
    send: (line) => { if (!ended && child.stdin!.writable) child.stdin!.write(`${line}\n`); },
    onLine: (fn) => { lineFn = fn; },
    onExit: (fn) => { exitFn = fn; },
    // "bye" has just been sent: the helper lets go of any button or key it holds and ends; if it has not within half a
    // second, it is ended. Tavi stops listening at once either way.
    kill: () => { stopGently(child); end("killed"); },
  };
};

let launch: Launch = realLaunch;
export const helperLaunch = () => launch;
/** Tests: play a fake helper. null: the real one again. */
export function setHandsLaunch(l: Launch | null) { launch = l ?? realLaunch; }

/** JSON with everything past plain ASCII written as \u escapes, so the line reaches the helper unchanged. */
export const asciiJson = (v: unknown) => JSON.stringify(v).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** Requests and answers over one link. A request that is not answered in time means the helper is stuck: it is stopped. */
export class HelperClient {
  private seq = 0;
  private waiting = new Map<number, { resolve: (r: Reply) => void; timer: ReturnType<typeof setTimeout> }>();
  dead: string | null = null;
  constructor(private link: HelperLink, private onEvent: (e: HelperEvent) => void, private onDead: (why: string) => void) {
    link.onLine((line) => this.line(line));
    link.onExit((why) => this.die(why));
  }
  request(req: Record<string, unknown>, ms = 15_000): Promise<Reply> {
    if (this.dead) return Promise.resolve({ ok: false, why: "dead" });
    const id = ++this.seq;
    return new Promise<Reply>((resolve) => {
      const timer = setTimeout(() => { this.waiting.delete(id); resolve({ ok: false, why: "dead" }); this.kill("stuck"); }, ms);
      timer.unref?.();
      this.waiting.set(id, { resolve, timer });
      try { this.link.send(asciiJson({ ...req, id })); } catch { this.die("send"); }
    });
  }
  kill(why: string) {
    if (this.dead) return;
    try { this.link.send(asciiJson({ op: "bye" })); } catch { /* going anyway */ }
    this.link.kill();
    this.die(why);
  }
  private line(line: string) {
    let msg: unknown;
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    const m = msg as Record<string, unknown>;
    if (typeof m.event === "string") { this.onEvent(m as HelperEvent); return; }
    const id = typeof m.id === "number" ? m.id : NaN;
    const w = this.waiting.get(id);
    if (!w) return;
    this.waiting.delete(id);
    clearTimeout(w.timer);
    w.resolve({ ...m, ok: m.ok === true });
  }
  private die(why: string) {
    if (this.dead) return;
    this.dead = why;
    for (const [, w] of this.waiting) { clearTimeout(w.timer); w.resolve({ ok: false, why: "dead" }); }
    this.waiting.clear();
    this.onDead(why);
  }
}

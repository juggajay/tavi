// The screen helper behind the hands: one hidden Windows PowerShell process (helper.ps1, which compiles hands.cs) in his
// own session, talking in JSON lines: one request per line in, one answer per line out, and a few events of its own
// (a heartbeat, his own input, the screen locking). Everything goes through HelperLink, so tests play a fake helper and
// never start the real one; the real one refuses to start inside a test.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HANDS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const HELPER_PS1 = path.join(HANDS_DIR, "helper.ps1");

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

/** The real helper: hidden, single-threaded apartment (the sign and the reading of password boxes need it). */
export const realLaunch: Launch = () => {
  if (inTest()) throw new Error("The real screen helper never runs in a test.");
  const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", HELPER_PS1],
    { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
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
    kill: () => { try { child.kill(); } catch { /* already gone */ } end("killed"); },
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

// One Cua Driver child for each open Full hands access, started at the bot's first use of these tools and stopped the
// moment access closes for any reason (onClose), when another access opens, when Tavi stops, and when the request that
// made a call ends before the call does. A call that is not answered in time stops the child too. Each call waits for
// the one before it.
import type { TurnCtx } from "../../../brain/turn.js";
import { pcAccess, type Grant } from "../contract.js";
import { turnAlive } from "../hands/session.js";
import { CuaClient, cuaLaunch, realCuaLaunch, type Answer } from "./child.js";
import { Know } from "./know.js";
import * as W from "./words.js";

/** Timings, replaceable in tests. */
export const cuaTiming = {
  /** Starting: the driver answers its first question within this. */
  startMs: 30_000,
  /** A call; the slow ones (a batch of steps, a check that waits) get longMs. */
  callMs: 60_000,
  longMs: 130_000,
  /** How often a running call checks that its request and access are still there. */
  watchMs: 250,
};
/** Starts that fail, or children that die or hang, per access before the hands stay off. */
export const MAX_FAILURES = 3;
/** The label given to the driver's own session on every call: browser tabs and page fields belong to it. */
export const SESSION = "hands";

export type Stop = { code: "closed" | "turn" | "dead" | "stuck" | "error" | "missing"; words: string };
export type Called = { ok: true; result: Record<string, unknown> } | ({ ok: false } & Stop);

export class CuaSession {
  readonly bot: string;
  client!: CuaClient;
  know = new Know();
  tools = new Set<string>();
  /** Each tool's argument names, from the driver's own list (null: its list did not say, so none is refused here). */
  args = new Map<string, Set<string> | null>();
  version = "";
  stopped: string | null = null;
  /** It answered who it is and what tools it has: a death after this counts towards giving up. */
  private started = false;
  private queue: Promise<unknown> = Promise.resolve();
  private offClose: () => void = () => {};

  constructor(readonly grant: Grant, readonly exe: string) { this.bot = grant.bot; }

  /** One call at a time: a second waits for the first to finish. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Start the child and ask it who it is and what tools it has. Plain words when it cannot be had. */
  async start(): Promise<string | null> {
    let link;
    try { link = cuaLaunch()(this.exe); } catch { return W.NO_START; }
    this.client = new CuaClient(link, (why) => this.died(why));
    this.offClose = pcAccess().onClose((g) => { if (g.id === this.grant.id) this.stop("closed"); });
    const hello = await this.client.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tavi", version: "1" } }, cuaTiming.startMs);
    const info = hello.ok && typeof hello.result.serverInfo === "object" && hello.result.serverInfo ? hello.result.serverInfo as { name?: unknown; version?: unknown } : null;
    if (!hello.ok || this.stopped || info?.name !== "cua-driver") { this.stop("failed"); return W.NO_START; }
    this.version = typeof info.version === "string" ? info.version.slice(0, 40) : "";
    this.client.notify("notifications/initialized");
    const list = await this.client.request("tools/list", {}, cuaTiming.startMs);
    if (!list.ok || this.stopped || !Array.isArray(list.result.tools)) { this.stop("failed"); return W.NO_START; }
    for (const t of list.result.tools) {
      if (!t || typeof t !== "object" || typeof (t as { name?: unknown }).name !== "string") continue;
      const { name, inputSchema } = t as { name: string; inputSchema?: { properties?: unknown } };
      this.tools.add(name);
      const props = inputSchema?.properties;
      this.args.set(name, props && typeof props === "object" && !Array.isArray(props) ? new Set(Object.keys(props)) : null);
    }
    this.started = true;
    return null;
  }

  /** Does this copy's tool take that argument? (An older copy lacks some; its own list says which.) */
  knows(tool: string, arg: string): boolean {
    const a = this.args.get(tool);
    return !a || a.has(arg);
  }

  /** May this request carry on here? Asked before a call is sent, after anything that waited. */
  stopWhy(ctx: TurnCtx): Stop | null {
    const gate = pcAccess().gate(ctx, 3);
    if (!gate.ok) return { code: "closed", words: gate.why };
    if (gate.grant.id !== this.grant.id) return { code: "closed", words: W.REOPENED };
    if (!turnAlive(ctx)) return { code: "turn", words: W.TURN_ENDED };
    if (this.stopped) return { code: "dead", words: W.DIED };
    return null;
  }

  /**
   * One tool call. While it runs, the request and access are watched: if the request ends or access closes, the child
   * is stopped at once (whatever it was doing stops with it) and the call ends.
   */
  async call(ctx: TurnCtx, name: string, args: Record<string, unknown>, ms = cuaTiming.callMs): Promise<Called> {
    const stop = this.stopWhy(ctx);
    if (stop) return { ok: false, ...stop };
    if (!this.tools.has(name)) return { ok: false, code: "missing", words: W.MISSING(name) };
    const unknown = Object.keys(args).filter((k) => !this.knows(name, k));
    if (unknown.length) return { ok: false, code: "missing", words: W.OLD_COPY(name, unknown, this.version) };
    let cut: "turn" | "closed" | null = null;
    const watch = setInterval(() => {
      if (this.stopped) return;
      if (!turnAlive(ctx)) { cut = "turn"; this.stop("turn"); return; }
      if (pcAccess().current()?.id !== this.grant.id) { cut = "closed"; this.stop("closed"); }
    }, cuaTiming.watchMs);
    watch.unref?.();
    let a: Answer;
    try { a = await this.client.request("tools/call", { name, arguments: args }, ms); } finally { clearInterval(watch); }
    if (a.ok) return a;
    if (a.why === "error") return { ok: false, code: "error", words: `Cua Driver refused that: ${a.message ?? "no reason given"}. Nothing was done.` };
    if (cut === "turn" || this.stopped === "turn") return { ok: false, code: "turn", words: W.TURN_ENDED };
    if (cut === "closed" || this.stopped === "closed" || this.stopped === "replaced") {
      const gate = pcAccess().gate(ctx, 3);
      return { ok: false, code: "closed", words: gate.ok ? W.REOPENED : gate.why };
    }
    return a.why === "stuck" ? { ok: false, code: "stuck", words: W.STUCK } : { ok: false, code: "dead", words: W.DIED };
  }

  /** Access closed, another opened, the request ended mid-call, or Tavi is stopping: the child is ended at once. */
  stop(why: string) {
    if (this.stopped) return;
    this.stopped = why;
    this.end();
    this.client?.kill(why);
  }
  /** The child ended by itself (crashed, or was stopped for not answering). */
  private died(why: string) {
    if (this.stopped) return;
    this.stopped = why === "stuck" ? "stuck" : "dead";
    // Counted towards giving up for this access; a start that fails is counted where it is started.
    if (this.started) failures.set(this.grant.id, (failures.get(this.grant.id) ?? 0) + 1);
    this.end();
  }
  private end() {
    this.offClose();
    if (sessions.get(this.grant.id) === this) sessions.delete(this.grant.id);
  }
}

const sessions = new Map<string, CuaSession>();
const starting = new Map<string, Promise<CuaSession | string>>();
const failures = new Map<string, number>();
let exitHook = false;

/** The child for this access, started if need be. Plain words when it cannot be had. */
export async function cuaFor(grant: Grant, exe: string): Promise<CuaSession | string> {
  for (const [id, s] of sessions) if (id !== grant.id || s.exe !== exe) s.stop("replaced");
  for (const id of failures.keys()) if (id !== grant.id) failures.delete(id);
  const live = sessions.get(grant.id);
  if (live && !live.stopped) return live;
  const pending = starting.get(grant.id);
  if (pending) return pending;
  if (process.platform !== "win32" && cuaLaunch() === realCuaLaunch) return W.NO_WINDOWS;
  if ((failures.get(grant.id) ?? 0) >= MAX_FAILURES) return W.TOO_MANY;
  if (!exitHook) { exitHook = true; process.once("exit", () => stopAllCua("restart")); }
  const s = new CuaSession(grant, exe);
  const p = s.start().then((failed) => {
    if (failed) { if (s.stopped !== "closed") failures.set(grant.id, (failures.get(grant.id) ?? 0) + 1); return failed; }
    if (s.stopped) return W.DIED;
    sessions.set(grant.id, s);
    return s;
  }).finally(() => starting.delete(grant.id));
  starting.set(grant.id, p);
  return p;
}

/** The running child for a bot, if any (tests). */
export const cuaSessionOf = (bot: string) => [...sessions.values()].find((s) => s.bot === bot) ?? null;

/** Stop every child: Tavi is stopping, or a test is done. */
export function stopAllCua(why = "restart") {
  for (const s of [...sessions.values()]) s.stop(why);
  failures.clear();
}

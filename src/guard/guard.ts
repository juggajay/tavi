import { EventEmitter } from "node:events";
import { WAY_NAME, WAY_ACTION, wayList, wayText } from "../ways/shape.js";
import { randomUUID, randomBytes } from "node:crypto";
import { screenPorts, fenceInput, type ScreenPorts } from "./fence.js";
import { ScreenSecrets } from "./screenSecrets.js";
import { LOGIN_INPUT, HANDLE, siteOrigin, loginList } from "../logins/shape.js";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Store } from "./store.js";
import { linuxUser, profileId, GuardError, scripts, RUN_LIMIT_MS, ENGINE_PORT_MS, type Handle, type Runner, type Session } from "./runner.js";

export const levels = ["open", "paused", "walled", "killed"] as const;
export type Level = typeof levels[number];
export type Who = "local" | "relay";
type Saved = { level: Level; since: string; until: string | null; cameFrom: Level | null; reason: string; by: string };
type Proc = { user: string; kind: string; state: "running" | "stopped" | "waiting" | "failed"; pid: number | null; startedAt: string | null; restarts: number; lines: string[]; handle?: Handle; cancel?: () => void; wanted: boolean };
export type Clock = { now(): number; later(fn: () => void, ms: number): () => void };
const realClock: Clock = { now: Date.now, later(fn, ms) { const timer = setTimeout(fn, ms); timer.unref(); return () => clearTimeout(timer); } };
const kinds: Record<string, { script: string; stop: string }> = {
  gateway: { script: scripts.gateway, stop: scripts.stop },
  screen: { script: scripts.screen, stop: scripts.stopScreen },
  browser: { script: scripts.browser, stop: scripts.stopBrowser },
};
const backoff = [2000, 5000, 15000, 60000];
class StartupCancelled extends GuardError {
  constructor() { super(409, "The start was cancelled before its checks finished. Try again when the safety switch is ready."); }
}

/** The time the check between bots' screens may take. It stays inside the 120 seconds the app waits for the guard. */
const SCREEN_CHECK_MS = 100_000;
/** The time the lock-down check may take. */
const LOCKDOWN_MS = 120_000;
/** How often the guard looks whether the team's engine has taken its port, while the checks between screens wait. */
const ENGINE_POLL_MS = 1000;
/** The sentence a failed start check has always led with. The app and the owner's screens may match on it, so it stays
 *  first; the step that failed follows it. */
const START_FAILED = "The Linux space could not complete its start checks.";
/** Each start check's step, in plain words, for the audit line and the reason the bots were walled off. */
const STEP_NAMES = new Map<string, string>([
  [scripts.boot, "The boot check"], [scripts.route, "The toolbox route"], [scripts.makeTeam, "Making the team's home"],
  [scripts.make, "Making a bot's Linux user"], [scripts.screenBoot, "The screens' start-up"], [scripts.fence, "The fence between bots"],
  [scripts.screenProbe, "The check between screens"],
]);
/** A step in the Linux space that did not succeed: which one, in plain words, and whether it ran out of time. The
 *  status and message are the ones every caller already knows. Its words never carry a command's output (it could hold
 *  a secret). */
class StepFailed extends GuardError {
  constructor(readonly step: string, readonly timedOut: boolean, readonly limitMs: number) { super(503, "A step in the Linux space could not be completed."); }
  words() { return this.timedOut ? `${this.step} ran out of time (${Math.round(this.limitMs / 1000)} s).` : `${this.step} failed.`; }
}
const stepWords = (error: unknown) => error instanceof StepFailed ? error.words() : "A start check could not run.";
export class Guard extends EventEmitter {
  readonly store: Store;
  saved: Saved;
  ready = false;
  probeResult: { ok: boolean; at: string | null; failed: string[] } = { ok: false, at: null, failed: [] };
  readonly processes = new Map<string, Proc>();
  readonly sessions = new Map<string, Session>();
  readonly bots = new Set<string>();
  readonly ports = new Map<string, ScreenPorts>();
  // The bots whose walls were in the last list that was put in place and then checked. The list is swapped in one
  // step, so a bot already in it stays walled while the list is checked again or another bot is added. The answer
  // used to be taken away from every bot for those seconds, and whatever asked just then was refused: a screen that
  // "did not finish opening", a start that was turned away. A new bot still has no answer until its own check passes,
  // and one failed check takes the answer away from all of them.
  private fencedUsers = new Set<string>();
  private fenceManaged = false;
  private fenceQueue: Promise<unknown> = Promise.resolve();
  private fenceApplyQueue: Promise<unknown> = Promise.resolve();
  private version = 0;
  private clock: Clock;
  private cancelTick?: () => void;
  private untilCancel?: () => void;
  private seen: number;
  private deadmanHours = 0;
  private closing = false;
  private starting = new Map<string, Promise<unknown>>();
  private signing = new Set<string>();
  private processVersions = new Map<string, number>();
  private stopping = false;
  private initialized = false;
  private pinQueue: Promise<unknown> = Promise.resolve();
  private loginQueue: Promise<void> = Promise.resolve();
  constructor(readonly runner: Runner, private options: { data?: string; clock?: Clock; secrets?: { get(name: string): string | undefined; put(name: string, value: string): void } } = {}) {
    super();
    this.clock = options.clock ?? realClock;
    this.store = new Store(options.data);
    this.seen = this.clock.now();
    this.saved = { level: "open", since: this.iso(), until: null, cameFrom: null, reason: "First start. The Linux space stays stopped.", by: "guard" };
    try {
      const saved = this.store.read("state.json") as Saved | undefined;
      if (saved !== undefined) {
        this.fenceManaged = true;
        if (!saved || !levels.includes(saved.level) || !Number.isFinite(Date.parse(saved.since)) || typeof saved.reason !== "string" || typeof saved.by !== "string" ||
          (saved.until !== null && (typeof saved.until !== "string" || !Number.isFinite(Date.parse(saved.until)))) ||
          (saved.cameFrom !== null && !levels.includes(saved.cameFrom)) ||
          (saved.until !== null && (!(saved.level === "paused" || saved.level === "walled") || saved.cameFrom === null || levels.indexOf(saved.cameFrom) >= levels.indexOf(saved.level)))) throw new Error();
        this.saved = saved;
      }
    } catch { this.saved = { ...this.saved, level: "walled", reason: "The saved safety level is damaged or cannot be read. The bots are walled off." }; }
    if (this.store.pinBroken && this.saved.level === "open") this.saved = { ...this.saved, level: "walled", reason: "The saved PIN cannot be read. The bots are walled off." };
    try {
      const settings = this.store.read("settings.json") as { deadmanHours?: number } | undefined;
      if (settings?.deadmanHours !== undefined) {
        if (!Number.isFinite(settings.deadmanHours) || settings.deadmanHours < 0) throw new Error();
        this.deadmanHours = settings.deadmanHours;
      }
    } catch { this.saved = { ...this.saved, level: this.saved.level === "killed" ? "killed" : "walled", until: null, cameFrom: null, reason: "The guard settings cannot be read. The bots must stay shut down." }; }
    try {
      const saved = this.store.read("screen-ports.json");
      if (saved !== undefined) {
        if (!Array.isArray(saved)) throw new Error();
        for (const p of saved) {
          const port = screenPorts(p.user, p);
          if (this.ports.has(port.user) || [...this.ports.values()].some((b) => b.display === port.display)) throw new Error();
          this.ports.set(port.user, port);
        }
      }
    } catch { this.saved = { ...this.saved, level: this.saved.level === "killed" ? "killed" : "walled", until: null, cameFrom: null,
      reason: "The saved screen numbers cannot be read. The bots must stay shut down." }; }
  }
  private iso() { return new Date(this.clock.now()).toISOString(); }
  audit(event: string, by: string, detail: string) { this.store.audit(event, by, detail); }
  private persist() { this.store.save("state.json", this.saved); }
  private announce(event: string, detail: unknown) { this.emit("change", { event, detail }); }
  async init() {
    // This guard has no trusted process map yet. A saved open level cannot authorize
    // surviving children from the previous guard; contain them before reopening anything.
    if (this.saved.level === "open" || this.saved.level === "paused") {
      const stopped = await this.step("stop the Linux space before initialization", () => this.terminate());
      if (!stopped && (this.saved.level === "open" || this.saved.level === "paused")) {
        this.saved = { ...this.saved, level: "walled", until: null, cameFrom: null, reason: "Could not confirm the Linux space was stopped during startup. The bots are walled off." };
        this.version++;
      }
    }
    await this.enforce(this.saved.level, this.version);
    this.persist(); this.initialized = true; this.armUntil(); this.armTick();
    this.announce("initialized", { initialized: true });
    return this;
  }
  private armTick() { this.cancelTick = this.clock.later(() => { void this.tick().catch(() => {}).finally(() => { if (!this.closing) this.armTick(); }); }, 1000); }
  async tick() {
    if (this.deadmanHours > 0 && this.saved.level === "open" && this.clock.now() - this.seen >= this.deadmanHours * 3600_000) {
      await this.changeLevel({ level: "paused", reason: "no word from the owner", by: "guard" }, "local", true);
    }
  }
  markSeen() { this.seen = this.clock.now(); }
  private armUntil() {
    this.untilCancel?.(); this.untilCancel = undefined;
    if (!this.saved.until || !this.saved.cameFrom || this.saved.level === "killed") return;
    const version = this.version, target = this.saved.cameFrom;
    this.untilCancel = this.clock.later(() => {
      if (version !== this.version || this.closing) return;
      if (this.saved.until && this.clock.now() < Date.parse(this.saved.until)) { this.armUntil(); return; }
      void this.changeLevel({ level: target, reason: "The set time has ended.", by: "timer" }, "local", true).catch(() => {});
    }, Math.min(2_147_000_000, Math.max(0, Date.parse(this.saved.until) - this.clock.now())));
  }
  assertOpen(version = this.version) {
    if (!this.initialized || this.closing || this.stopping || this.saved.level !== "open" || version !== this.version) throw new GuardError(409, "The guard must be ready and its safety switch open before starting the Linux space or doing work in it.");
  }
  private assertStartup(signal?: AbortSignal, version = this.version) {
    this.assertOpen(version);
    if (signal?.aborted) throw new StartupCancelled();
  }
  private async command(user: string, script: string, args: string[] = [], stdin?: string, timeoutMs?: number) {
    const result = await this.runner.run(user, script, { args, stdin, timeoutMs });
    if (result.code !== 0) throw new StepFailed(STEP_NAMES.get(script) ?? "A step in the Linux space", result.timedOut === true, timeoutMs ?? RUN_LIMIT_MS);
    return result;
  }
  private async step(name: string, fn: () => Promise<unknown>): Promise<boolean> {
    try { await fn(); return true; }
    catch { try { this.audit("step-failed", "guard", `Could not ${name}.`); } catch {} return false; }
  }
  private async checked(user: string, script: string, args: string[] = [], stdin?: string, timeoutMs?: number) {
    const version = this.version; this.assertOpen(version);
    const result = await this.command(user, script, args, stdin, timeoutMs);
    if (version !== this.version || this.saved.level !== "open" || this.stopping) {
      // A command that was already on its way must not undo a safety raise.
      if (this.saved.level === "open") await this.step("finish stopping the Linux space", () => this.terminate());
      else await this.enforce(this.saved.level, this.version);
      this.assertOpen(version);
    }
    return result;
  }
  private onePin<T>(fn: () => Promise<T>): Promise<T> {
    const pending = this.pinQueue.then(fn); this.pinQueue = pending.catch(() => {}); return pending;
  }
  async setPin(pin: unknown, old: unknown, who: Who) {
    if (who !== "local") throw new GuardError(403, "Only this PC can change the PIN.");
    return this.onePin(() => this.store.setPin(pin, old, this.clock.now()));
  }
  async changeLevel(body: { level: unknown; reason?: unknown; by?: unknown; minutes?: unknown; pin?: unknown }, who: Who, timed = false) {
    if (!levels.includes(body.level as Level)) throw new GuardError(400, "Choose open, paused, walled or killed.");
    if (typeof body.pin === "string") this.store.hide(body.pin);
    const target = body.level as Level, old = this.saved.level, version = this.version;
    const raising = levels.indexOf(target) > levels.indexOf(old);
    if (body.minutes !== undefined && (!raising || !(target === "paused" || target === "walled") || typeof body.minutes !== "number" || !Number.isFinite(body.minutes) || body.minutes <= 0 || body.minutes > 525600)) throw new GuardError(400, "A pause or wall can have a time from above zero to one year, in minutes.");
    if (!raising && target !== old && !timed) {
      if ((old === "killed" || (!this.store.pin && !this.store.pinBroken)) && who !== "local") throw new GuardError(403, "Use the safety switch on this PC to lower this level.");
      await this.onePin(() => this.store.checkPin(body.pin, this.clock.now()));
      if (version !== this.version) throw new GuardError(409, "The safety level changed. Check it before trying again.");
    }
    if (target === old) return this.saved;
    this.version++;
    this.saved = { level: target, since: this.iso(), until: body.minutes ? new Date(this.clock.now() + (body.minutes as number) * 60_000).toISOString() : null,
      cameFrom: body.minutes ? old : null, reason: this.store.clean(typeof body.reason === "string" ? body.reason.slice(0, 1000) : "The safety switch was used."), by: this.store.clean(typeof body.by === "string" ? body.by.slice(0, 100) : who) };
    const changed = this.saved;
    this.untilCancel?.();
    if (target !== "open") this.ready = false;
    // Save before touching WSL, so a crash cannot quietly undo a raise.
    await this.step("save the safety level", async () => this.persist());
    await this.step("record the safety change", async () => this.audit("level", changed.by, `${old} to ${target}: ${changed.reason}`));
    this.announce("level", { ...changed });
    await this.enforce(target, version + 1);
    this.armUntil();
    return this.saved;
  }
  private async enforce(level: Level, version: number) {
    if (version !== this.version) return;
    if (level === "open") {
      if (await this.runner.spaceState().catch(() => "stopped") === "running" && version === this.version) {
        const thawed = await this.step("continue the bots", () => this.command("root", scripts.freeze, ["continue"]));
        const opened = version === this.version ? await this.step("open the toolbox route", () => this.command("root", scripts.route, ["open"])) : false;
        if (version !== this.version) await this.enforce(this.saved.level, this.version);
        else if (!thawed || !opened) await this.changeLevel({ level: "walled", by: "guard", reason: "Could not safely reopen the Linux space." }, "local");
      }
      if (version === this.version) for (const proc of this.processes.values()) {
        if (proc.wanted && !proc.handle) { proc.cancel?.(); proc.cancel = this.clock.later(() => { void this.restart(proc); }, 0); }
      }
      return;
    }
    // Paused sign-ins keep their place, just like the gateway. Higher levels end them.
    if (level !== "paused") for (const session of this.sessions.values()) if (!session.ended) this.endSignIn(session);
    const steps: [string, () => Promise<unknown>][] = level === "paused" ? [
      ["freeze the bots", () => this.command("root", scripts.freeze, ["stop"])],
      ["close the toolbox route", () => this.command("root", scripts.route, ["close"])],
    ] : level === "walled" ? [
      ["stop the bots", () => this.stopAll()],
      ["close the toolbox route", () => this.command("root", scripts.route, ["close"])],
      ["shut down the Linux space", () => this.terminate()],
    ] : [
      ["close the toolbox route", () => this.command("root", scripts.route, ["close"])],
      ["freeze the bots", () => this.command("root", scripts.freeze, ["stop"])],
      ["keep the evidence", () => this.evidence()],
      ["withdraw sign-ins", async () => {
        const withdrawn = await this.step("withdraw sign-ins; sign-ins were NOT withdrawn", () => this.command("root", scripts.withdraw));
        this.audit("withdraw", "guard", withdrawn ? "Sign-ins withdrawn." : "Sign-ins were NOT withdrawn.");
      }],
      ["stop the bots", () => this.stopAll()],
      ["shut down the Linux space", () => this.terminate()],
    ];
    for (const [name, action] of steps) {
      if (version !== this.version) return;
      await this.step(name, action);
      if (version !== this.version) { await this.enforce(this.saved.level, this.version); return; }
    }
  }
  async terminate() {
    this.fencedUsers.clear();
    this.ready = false;
    try { await this.runner.terminate(); }
    catch (error) { this.announce("space", { space: await this.runner.spaceState().catch(() => "missing"), ready: false }); throw error; }
    const space = await this.runner.spaceState();
    if (space === "running") throw new GuardError(503, "Could not confirm that the Linux space stopped.");
    this.announce("space", { space, ready: false });
  }
  async withdrawSignIns() { await this.command("root", scripts.withdraw); }
  async freeze(on: boolean) {
    if (!on && this.saved.level !== "open") throw new GuardError(409, "Open the safety switch before continuing the bots.");
    await this.command("root", scripts.freeze, [on ? "stop" : "continue"]);
  }
  async toolboxRoute(open: boolean) {
    if (open && this.saved.level !== "open") throw new GuardError(409, "Open the safety switch before opening the toolbox route.");
    await this.command("root", scripts.route, [open ? "open" : "close"]);
  }
  async stopSpace() {
    this.version++; this.stopping = true;
    try {
      const stopped = await this.step("stop the bots", () => this.stopAll());
      const terminated = await this.step("shut down the Linux space", () => this.terminate());
      if (!stopped || !terminated) throw new GuardError(503, "Could not confirm that the bots stopped. Check the safety switch on this PC.");
    } finally { this.stopping = false; this.armUntil(); }
  }
  async startSpace(signal?: AbortSignal) { this.assertStartup(signal); return this.probe(signal); }
  /** True when a stop, a shutdown or a change of level arrived after `version` was read. A check that was cut off
   *  this way has not failed, and must not wall the bots: stopping Tavi during a check used to do exactly that, and
   *  only the owner can reopen the switch. The next start runs every check again before any bot runs. */
  private cutOff(version: number) { return this.closing || this.stopping || version !== this.version; }
  async probe(signal?: AbortSignal) {
    this.assertStartup(signal); this.ready = false;
    const began = this.version;
    const prerequisite = async (script: string, args: string[] = []) => {
      this.assertStartup(signal, began);
      await this.checked("root", script, args);
      this.assertStartup(signal, began);
    };
    try {
      await prerequisite(scripts.boot);
      await prerequisite(scripts.route, ["open"]);
      await prerequisite(scripts.makeTeam);
      await prerequisite(scripts.make, ["bot-probe"]);
      if (this.fenceManaged) await this.applyFence();
      this.assertStartup(signal, began);
    } catch (error) {
      if (this.saved.level !== "open" || this.cutOff(began) || error instanceof StartupCancelled) throw error;
      // Which step failed, and whether it ran out of time, after the sentence it has always led with (9 December 2026:
      // finding the step took timing them from the audit log). Fixed words only, never a command's output.
      const step = stepWords(error), why = `${START_FAILED} ${step}`;
      this.probeResult = { ok: false, at: this.iso(), failed: [why] };
      this.audit("probe", "guard", `The start checks failed. ${step}`); this.announce("probe", this.probeResult);
      await this.changeLevel({ level: "walled", by: "guard", reason: why }, "local");
      throw new GuardError(409, "The start checks failed. The bots are walled off.", this.probeResult.failed);
    }
    this.bots.add("bot-probe");
    const version = this.version;
    let lines: string[], ok: boolean, late = false;
    try {
      const r = await this.runner.run("bot-probe", scripts.probe, { timeoutMs: LOCKDOWN_MS });
      late = r.timedOut === true;
      lines = (r.out + "\n" + r.err).split(/\r?\n/).filter(Boolean).map((line) => this.store.clean(line));
      ok = r.code === 0 && lines.some((line) => /^ok\s/.test(line)) && !lines.some((line) => /^FAIL\b/.test(line));
    } catch { ok = false; lines = ["The lock-down check could not run."]; }
    this.assertOpen(version);
    // Cancellation cannot hide an actual failed check. A cancelled successful check
    // grants no readiness; a failed one still walls the space exactly as before.
    if (ok) this.assertStartup(signal, version);
    const ranOut = `It ran out of time (${LOCKDOWN_MS / 1000} s).`;
    this.probeResult = { ok, at: this.iso(), failed: ok ? [] : [...(late ? [`The lock-down check ran out of time (${LOCKDOWN_MS / 1000} s).`] : []), ...lines.filter((line) => !/^ok\s|^info\s/.test(line))] };
    if (!ok && !this.probeResult.failed.length) this.probeResult.failed = ["The lock-down check did not pass."];
    this.audit("probe", "guard", ok ? "The lock-down check passed." : late ? `The lock-down check failed. ${ranOut}` : "The lock-down check failed.");
    this.announce("probe", this.probeResult); this.ready = ok;
    this.announce("space", { space: "running", ready: ok });
    if (!ok) {
      await this.changeLevel({ level: "walled", reason: late ? `The lock-down check failed. ${ranOut}` : "The lock-down check failed.", by: "guard" }, "local");
      throw new GuardError(409, "The lock-down check failed. The bots are walled off.", this.probeResult.failed);
    }
    return { ok, lines };
  }
  async makeTeam() {
    await this.checked("root", scripts.makeTeam);
    return { home: "/srv/lh/team" };
  }
  async makeBot(id: unknown) {
    profileId(id); this.assertOpen();
    await this.makeTeam();
    await this.checked("lh-team", scripts.makeProfile, [id]);
    const profiles = this.knownProfiles(); profiles.add(id); this.store.save("login-profiles.json", [...profiles]);
    return { home: `/srv/lh/team/profiles/${id}` };
  }
  private knownProfiles(): Set<string> {
    try {
      const value = this.store.read("login-profiles.json") ?? [];
      if (!Array.isArray(value)) throw new Error();
      for (const id of value) profileId(id);
      return new Set(value);
    } catch { throw new GuardError(503, "The bot profile list could not be read."); }
  }
  private loginBot(id: unknown): asserts id is string {
    profileId(id);
    if (!this.knownProfiles().has(id)) throw new GuardError(404, "Start this bot once before using saved logins.");
    if (!this.initialized || this.closing || this.saved.level === "killed") throw new GuardError(409, "Saved logins are unavailable while the safety switch is killed.");
  }
  private oneLogin<T>(run: () => Promise<T>) {
    // Keep profile removal behind saves, and let a walled request shut the space down before the next.
    const work = this.loginQueue.then(run);
    this.loginQueue = work.then(() => {}, () => {});
    return work;
  }
  private async loginCommand(script: string, args: string[], stdin?: string) {
    try { return await this.runner.run("lh-team", script, { args, stdin }); }
    finally { if (this.saved.level === "walled") await this.terminate(); }
  }
  async logins(id: unknown, action: "list" | "add" | "rm", value?: unknown) {
    profileId(id);
    return this.oneLogin(() => this.loginAction(id, action, value));
  }
  async ways(id: unknown, action: unknown, name?: unknown) {
    profileId(id);
    if (action !== "list" && action !== "read" && !WAY_ACTION.safeParse(action).success) throw new GuardError(400, "Choose a saved way action.");
    if ((action === "list" && name !== undefined) || (action !== "list" && (typeof name !== "string" || !WAY_NAME.test(name)))) throw new GuardError(400, "Choose a saved way by its name.");
    return this.oneLogin(async () => {
      profileId(id);
      if (!this.knownProfiles().has(id)) throw new GuardError(404, "Start this bot once before opening its saved ways.");
      if (!this.initialized || this.closing || this.saved.level === "killed") throw new GuardError(409, "Saved ways are unavailable while the safety switch is killed.");
      const writing = action !== "list" && action !== "read";
      if (writing) this.assertOpen();
      const version = this.version;
      let value;
      try {
        const result = await this.loginCommand(scripts.ways, [id, action as string, ...(name === undefined ? [] : [name as string])]);
        if (result.code) throw new Error();
        value = action === "list" ? wayList(JSON.parse(result.out)) : action === "read" ? wayText(JSON.parse(result.out)) : { ok: /^curator:/m.test(result.out) };
        if (writing && !(value as { ok: boolean }).ok) throw new Error();
      } catch { throw new GuardError(503, "The saved ways could not be read or changed. Start this bot once and try again."); }
      if (writing) this.assertOpen(version);
      // Looking is not recorded; keeping, freeing, putting away and bringing back are.
      if (writing) this.audit(`way-${action}`, "owner", `${id}: ${name}`);
      return value;
    });
  }
  private async loginAction(id: string, action: "list" | "add" | "rm", value?: unknown) {
    this.loginBot(id);
    let input: string | undefined, origin: string | undefined;
    if (action === "add") {
      this.assertOpen();
      const parsed = LOGIN_INPUT.safeParse(value);
      if (!parsed.success) throw new GuardError(400, "Use a label of 1 to 80 characters, a sign-in value of 1 to 200 and a password of 1 to 500, without line breaks. Choose Email, Phone number or User name.");
      try { origin = siteOrigin(parsed.data.origin); }
      catch { throw new GuardError(400, "Use a secure site address with a host name and no sign-in details."); }
      input = JSON.stringify({ ...parsed.data, origin });
    }
    if (action === "rm" && (typeof value !== "string" || !HANDLE.test(value))) throw new GuardError(400, "Choose a saved login to remove.");
    let list;
    try {
      const result = await this.loginCommand(scripts.logins, [id, action, ...(action === "rm" ? [value as string] : [])], input);
      if (result.code) throw new Error();
      list = loginList(JSON.parse(result.out));
    } catch { throw new GuardError(503, "The saved login store could not finish. Start the bot once and try again."); }
    if (action === "add") {
      // The runner has confirmed the write. A later pause cannot undo that write,
      // and must not turn a saved login into a refusal. New saves still check above.
      this.audit("login-saved", "owner", `${id}: a login was saved for ${origin}`);
    } else if (action === "rm") this.audit("login-removed", "owner", `${id}: a login was removed`);
    return list;
  }
  async removeBotProfile(id: unknown) {
    profileId(id);
    return this.oneLogin(() => this.removeLoginProfile(id));
  }
  private async removeLoginProfile(id: string) {
    // A bot that never started has no store made through these doors.
    if (!this.knownProfiles().has(id)) return;
    this.loginBot(id);
    try {
      const result = await this.loginCommand(scripts.removeProfile, [id]);
      if (result.code) throw new Error();
    } catch { throw new GuardError(503, "The saved logins could not be removed. Try again before removing the bot."); }
    const profiles = this.knownProfiles(); profiles.delete(id); this.store.save("login-profiles.json", [...profiles]);
    this.audit("profile-removed", "owner", `${id}: its saved logins were removed`);
  }
  /**
   * A bot's browser tools work in a tab that usually sits behind the tab its screen is showing, so an owner watching
   * a bot fill a shopping trolley for ten minutes saw a still screen and asked whether it was stuck. This brings the
   * bot's web page to the front. It changes nothing on the page and never fails a turn.
   */
  async showTab(user: unknown) {
    const port = typeof user === "string" ? this.ports.get(user) : undefined;
    if (!port || !this.fencedUsers.has(port.user) || this.saved.level !== "open" || this.closing) return { shown: false };
    try { return { shown: (await this.runner.run("lh-team", scripts.showTab, { args: [String(port.cdpPort)], timeoutMs: 10_000 })).code === 0 }; }
    catch { return { shown: false }; }
  }
  fenceState(user: unknown) {
    const port = typeof user === "string" ? this.ports.get(user) : undefined;
    return { applied: !!port && this.fencedUsers.has(port.user) && this.saved.level === "open", ports: port ?? null };
  }
  async setPorts(user: unknown, value: unknown, signal?: AbortSignal) {
    const port = screenPorts(user, value);
    const work = this.fenceQueue.then(async () => {
      this.assertStartup(signal);
      const began = this.version;
      const previous = this.ports.get(port.user);
      if (previous && JSON.stringify(previous) !== JSON.stringify(port)) throw new GuardError(409, "A bot's screen numbers stay fixed.");
      if ([...this.ports.values()].some((b) => b.user !== port.user && b.display === port.display)) throw new GuardError(409, "That screen number already belongs to another bot.");
      this.fenceManaged = true;
      this.ports.set(port.user, port);
      this.store.save("screen-ports.json", [...this.ports.values()]);
      try {
        await this.checked("root", scripts.make, [port.user]);
        this.assertStartup(signal, began);
        await this.probe(signal);
      } catch (error) {
        this.fencedUsers.clear();
        if (this.saved.level === "open" && (this.cutOff(began) || error instanceof StartupCancelled)) throw new GuardError(409, "The checks between bots were stopped before they finished.");
        // (A failed start check has already walled the bots, with its own step named; this names a step before it.)
        if (this.saved.level === "open") await this.changeLevel({ level: "walled", by: "guard", reason: `The checks between bots failed. ${stepWords(error)}` }, "local");
        throw new GuardError(409, "The checks between bots failed. The bots are walled off.");
      }
      return this.fenceState(port.user);
    });
    this.fenceQueue = work.catch(() => {}); return work;
  }
  /** Walled or killed: the Linux space has been shut down, and nothing may start in it until the owner opens the switch. */
  private shut() { return this.initialized && !this.closing && (this.saved.level === "walled" || this.saved.level === "killed"); }
  async dropPorts(user: unknown, signal?: AbortSignal) {
    if (typeof user !== "string" || !/^bot-[a-z0-9][a-z0-9-]{0,24}$/.test(user)) throw new GuardError(400, "Choose a bot's computer.");
    const work = this.fenceQueue.then(async () => {
      // Taking a screen off the list only ever takes access away, so it is allowed while walled or killed, as a change
      // to the saved list alone: no command runs in the Linux space (which is shut down), nothing starts, and the fence
      // is put in place from the list, with every check, when the switch is next opened (probe). Before this, a trial
      // bot's clean-up refused while walled left its screen on the list until it was removed by hand (9 December
      // 2026). Paused is refused as before: its processes are only frozen, so a screen could still be running. Nothing
      // that gives access (setPorts, a start) is allowed at any level but open.
      if (this.shut()) {
        if (!this.ports.delete(user)) return;
        this.fencedUsers.delete(user);
        this.store.save("screen-ports.json", [...this.ports.values()]);
        this.audit("ports-dropped", "guard", `${user}: its screen was taken off the list while the switch is ${this.saved.level}. Every check runs when it is opened.`);
        return;
      }
      this.assertStartup(signal);
      const began = this.version;
      if (!this.ports.has(user)) return;
      await this.stopProcess(user, "screen");
      this.assertStartup(signal, began);
      this.fencedUsers.delete(user); this.ports.delete(user);
      this.store.save("screen-ports.json", [...this.ports.values()]);
      try { await this.probe(signal); }
      catch (error) {
        if (this.saved.level === "open" && (this.cutOff(began) || error instanceof StartupCancelled)) throw new GuardError(409, "The checks between bots were stopped before they finished.");
        if (this.saved.level === "open") await this.changeLevel({ level: "walled", reason: "The checks between bots failed.", by: "guard" }, "local");
        throw new GuardError(409, "The checks between bots failed. The bots are walled off.");
      }
    });
    this.fenceQueue = work.catch(() => {}); return work;
  }
  /** Adding any bot's computer, and every start's own check, takes the answer to "are the checks between bots in
   *  place?" away for the seconds it runs. A start that asked during another's seconds was refused, the app took the
   *  refusal for a walled switch, and the starts then kept knocking each other over. So a start waits for whatever is
   *  running to finish and then asks. Nothing is skipped: a check that failed still leaves the answer at no. */
  private async fenceSettled() {
    for (let turn = 0; turn < 20; turn++) {
      const adding = this.fenceQueue, applying = this.fenceApplyQueue;
      await adding; await applying;
      if (adding === this.fenceQueue && applying === this.fenceApplyQueue) return;
    }
  }
  private async applyFence() {
    const work = this.fenceApplyQueue.then(async () => {
      const listed = [...this.ports.values()];
      try {
        await this.checked("root", scripts.screenBoot);
        await this.checked("root", scripts.fence, [], fenceInput(listed));
        // This check takes longer with every screen: each bot tries every port, and each refused try in the second
        // address family waits a quarter of a second. Four bots take about 25 seconds and six about 40, so the
        // usual 30 ran out when two trial copies of a bot were being tried; the bots were walled off, and every
        // reopening ran out again. Running out of time is still a failure.
        await this.checked("root", scripts.screenProbe, [], undefined, SCREEN_CHECK_MS);
      } catch (error) { this.fencedUsers.clear(); throw error; }
      // Only bots still on the list: one taken off while this ran is not given its answer back.
      this.fencedUsers = new Set(listed.map((p) => p.user).filter((user) => this.ports.has(user)));
    });
    this.fenceApplyQueue = work.catch(() => {}); return work;
  }
  async prepareScreen(user: unknown, value: { wallpaper?: unknown; home?: unknown }) {
    if (typeof user !== "string" || !this.fenceState(user).applied) throw new GuardError(409, "The checks between bots must pass first.");
    if (typeof value.wallpaper !== "string" || typeof value.home !== "string" || value.wallpaper.length > 32768 || value.home.length > 32768) throw new GuardError(400, "Send the screen picture and home page.");
    const key = `bot:${user.slice(4)}:vnc`;
    const secrets = this.options.secrets ?? new ScreenSecrets(this.store.dir);
    let password = secrets.get(key);
    if (!password) { password = randomBytes(6).toString("base64"); secrets.put(key, password); }
    if (!/^[A-Za-z0-9+/]{8}$/.test(password)) throw new GuardError(503, "The screen's saved access key cannot be read.");
    this.store.hide(password);
    await this.checked("root", scripts.screenPrepare, [user], JSON.stringify({ password, wallpaper: value.wallpaper, home: value.home }));
    await this.checked("root", scripts.screenKeyProbe, [user]);
    this.audit("screen-ready", "guard", user);
  }
  getScreenPassword(user: unknown): string {
    this.assertOpen();
    if (typeof user !== "string" || !this.fenceState(user).applied) throw new GuardError(409, "The checks between bots must pass first.");
    const value = (this.options.secrets ?? new ScreenSecrets(this.store.dir)).get(`bot:${user.slice(4)}:vnc`);
    if (!value) throw new GuardError(409, "The screen has no saved access key.");
    this.store.hide(value); return value;
  }
  /**
   * Access to his PC (src/hq/pc): opening it needs his PIN, checked here with the same lockout as switching back on, and
   * nothing opens while no PIN has been chosen (checkPin itself lets anything through then). Opening and closing are
   * both recorded. The access itself is kept by the app, in memory only.
   */
  async checkAccessPin(body: { action?: unknown; pin?: unknown; bot?: unknown; level?: unknown; minutes?: unknown; why?: unknown }, who: Who) {
    if (typeof body.pin === "string") this.store.hide(body.pin);
    if (typeof body.bot !== "string" || !/^[a-z0-9][a-z0-9-]{0,24}$/.test(body.bot)) throw new GuardError(400, "Choose a bot.");
    if (body.action === "close") {
      const why = typeof body.why === "string" && /^[a-z-]{1,20}$/.test(body.why) ? body.why : "closed";
      this.audit("pc-access-close", who, `${body.bot}: ${why}`); return { ok: true };
    }
    if (body.action !== "open") throw new GuardError(400, "Choose open or close.");
    if (body.level !== 1 && body.level !== 2 && body.level !== 3) throw new GuardError(400, "Choose Look, Look and change files, or Full hands.");
    if (body.minutes !== null && body.minutes !== 15 && body.minutes !== 60) throw new GuardError(400, "Choose 15 minutes, an hour, or until it is closed.");
    if (this.saved.level !== "open") throw new GuardError(409, "The safety switch is on. Switch it back on before opening access to this PC.");
    if (!this.store.pin && !this.store.pinBroken) throw new GuardError(409, "Choose a PIN first. Access to this PC opens only with your PIN.");
    await this.onePin(() => this.store.checkPin(body.pin, this.clock.now()));
    if (this.saved.level !== "open") throw new GuardError(409, "The safety switch is on. Switch it back on before opening access to this PC.");
    this.audit("pc-access-open", who, `${body.bot}: level ${body.level}, ${body.minutes ? `${body.minutes} minutes` : "until closed"}`);
    return { ok: true };
  }
  private checkFile(name: unknown, content: unknown, team = false): asserts name is string {
    if (typeof name !== "string" || !(team ? ["config.yaml", ".env"] : ["config.yaml", ".env", "SOUL.md"]).includes(name)) throw new GuardError(400, "That file cannot be written here.");
    if (typeof content !== "string" || Buffer.byteLength(content) > 256 * 1024) throw new GuardError(400, "The file must be text, no more than 256 KB.");
    this.store.hide(content);
  }
  async writeTeamFile(name: unknown, content: unknown) {
    this.checkFile(name, content, true);
    await this.makeTeam();
    await this.checked("lh-team", scripts.write, ["", name], content as string);
  }
  async writeBotFile(id: unknown, name: unknown, content: unknown) {
    profileId(id); this.checkFile(name, content);
    await this.makeBot(id);
    await this.checked("lh-team", scripts.write, [id, name], content as string);
  }
  async readBotFile(id: unknown, name: unknown) {
    profileId(id);
    if (typeof name !== "string" || !["config.yaml", "SOUL.md"].includes(name)) throw new GuardError(400, "Only config.yaml and SOUL.md can be read here.");
    const result = await this.checked("lh-team", scripts.read, [id, name]); this.store.hide(result.out); return { content: result.out };
  }
  private processKey(user: unknown, kind: unknown) {
    if (typeof kind !== "string" || !Object.hasOwn(kinds, kind)) throw new GuardError(400, "Choose the gateway process.");
    if (kind === "gateway") { if (user !== "lh-team") throw new GuardError(400, "The gateway belongs to the whole team."); }
    else if (typeof user !== "string" || !this.ports.has(user)) throw new GuardError(400, "Set up this bot's screen numbers first.");
    return `${user}-${kind}`;
  }
  async startProcess(user: unknown, kind: unknown, signal?: AbortSignal) {
    const key = this.processKey(user, kind); this.assertStartup(signal);
    // Two parts of the app can ask for the same start at once (the engine's own set-up, and the restart that
    // re-asks for every computer). The second used to be refused, and that refusal abandoned the engine's restart.
    // It now waits for the first and shares its answer: one start, one set of checks.
    const underWay = this.starting.get(key);
    if (underWay) return underWay as ReturnType<Guard["startOnce"]>;
    const previous = this.processes.get(key);
    if (previous?.wanted) return this.procView(previous);
    const work = this.startOnce(user, kind, key, previous, signal);
    this.starting.set(key, work);
    try { return await work; } finally { if (this.starting.get(key) === work) this.starting.delete(key); }
  }
  private async startOnce(user: unknown, kind: unknown, key: string, previous: Proc | undefined, signal?: AbortSignal) {
    const version = this.version;
    const processVersion = this.processVersions.get(key) ?? 0;
    try {
      // Recheck every start: WSL may have been stopped and restarted outside the guard.
      await this.probe(signal); this.assertStartup(signal, version);
      if (kind !== "gateway") { await this.fenceSettled(); this.assertStartup(signal, version); }
      if (kind === "browser" && !this.processes.get(`${user}-screen`)?.handle) throw new GuardError(409, "Start the screen before its browser.");
      const stillWanted = () => { if ((this.processVersions.get(key) ?? 0) !== processVersion) throw new GuardError(409, "That process was stopped while it was starting."); };
      stillWanted();
      const proc: Proc = { user: user as string, kind: kind as string, state: "stopped", pid: null, startedAt: null, restarts: 0, lines: previous?.lines ?? [], wanted: true };
      const begin = () => { this.processes.set(key, proc); this.bots.add(proc.user); this.launch(proc); return proc; };
      // The engine waits its turn on the line of checks between screens, and is checked again when its turn comes.
      if (kind === "gateway") await this.engineLaunch(() => { this.assertOpen(version); stillWanted(); return begin(); });
      else begin();
      return this.procView(proc);
    } finally { /* startProcess clears the record of this start */ }
  }
  /**
   * The team's engine takes its port (8650) some seconds after it is started (99 have been seen), and the check between
   * screens holds that same port for its own seconds when nothing listens there yet (box/screen/probe.sh). When the two
   * met, the engine could not take its port and parked itself, and every bot stayed off (9 December 2026). So the engine
   * is started on the same line as the checks between screens (applyFence): never while one runs, and none runs after it
   * until the engine has taken its port, has stopped, the switch has left open, or ENGINE_PORT_MS has passed. No check
   * is changed or shortened; they wait. Resolves once the engine is started (or refused); the line is held after that.
   */
  private engineLaunch(launch: () => Proc | null): Promise<void> {
    return new Promise<void>((launched, refused) => {
      const work = this.fenceApplyQueue.then(async () => {
        let proc: Proc | null;
        const version = this.version;
        try { proc = launch(); } catch (error) { refused(error); return; }
        launched();
        if (proc) await this.enginePort(proc, proc.handle, version);
      });
      this.fenceApplyQueue = work.catch(() => {});
    });
  }
  private async enginePort(proc: Proc, handle: Handle | undefined, version: number) {
    const end = this.clock.now() + ENGINE_PORT_MS;
    const starting = () => !!handle && proc.handle === handle && !this.cutOff(version) && this.saved.level === "open";
    while (starting()) {
      try { if ((await this.runner.run("root", scripts.enginePort, { timeoutMs: 10_000 })).code === 0) return; }
      catch { /* looked at again */ }
      if (!starting()) return;
      if (this.clock.now() >= end) {
        this.audit("engine-port", "guard", `The team's engine had not taken its port after ${ENGINE_PORT_MS / 1000} s. The checks between screens go on.`);
        return;
      }
      await new Promise<void>((resolve) => { this.clock.later(resolve, ENGINE_POLL_MS); });
    }
  }
  private launch(proc: Proc) {
    this.assertOpen();
    let handle: Handle;
    const p = this.ports.get(proc.user);
    const args = proc.kind === "screen" && p ? [p.display, p.vncPort, p.width, p.height].map(String) : proc.kind === "browser" && p ? [p.display, p.cdpPort].map(String) : [];
    if (proc.kind !== "gateway" && !this.fenceState(proc.user).applied) throw new GuardError(409, "The checks between bots must pass first.");
    try { handle = this.runner.spawn(proc.user, kinds[proc.kind].script, (line, stream) => this.logLine(proc, line, stream), args); }
    catch {
      proc.state = "failed"; proc.wanted = false;
      this.audit("process-exit", "guard", `${proc.user} ${proc.kind}: could not start`); this.announce("proc", this.procView(proc));
      throw new GuardError(503, "The bot process could not start.");
    }
    proc.handle = handle; proc.pid = handle.pid; proc.state = "running"; proc.startedAt = this.iso();
    this.audit("process-start", "guard", `${proc.user} ${proc.kind}`); this.announce("proc", this.procView(proc));
    void handle.exited.then(() => {
      this.audit("process-exit", "guard", `${proc.user} ${proc.kind}`);
      if (proc.handle !== handle) return;
      proc.handle = undefined; proc.pid = null; proc.state = "stopped";
      if (proc.wanted && this.saved.level === "open" && !this.closing) {
        const delay = backoff[proc.restarts];
        if (delay === undefined) { proc.state = "failed"; proc.wanted = false; }
        else {
          proc.state = "waiting"; proc.restarts++;
          proc.cancel = this.clock.later(() => { void this.restart(proc); }, delay);
        }
      }
      this.announce("proc", this.procView(proc));
    }).catch(() => {});
  }
  private async restart(proc: Proc) {
    if (!proc.wanted || this.saved.level !== "open" || this.closing) return;
    try {
      if (proc.kind === "browser" && !this.processes.get(`${proc.user}-screen`)?.handle) {
        proc.cancel = this.clock.later(() => { void this.restart(proc); }, 2000); return;
      }
      const version = this.version;
      await this.probe();
      // The engine's turn on the line can come after the switch has been away from open and back (a pause and a reopen
      // while it waited behind another bot's check). The checks it passed were for the earlier opening, so it is not
      // started on them: the reopening asks for its own restart of every wanted process that is not running (enforce),
      // and that one runs every check for this opening. It is never started twice: a restart that finds the engine
      // already running does nothing.
      if (proc.kind === "gateway") await this.engineLaunch(() => {
        if (!proc.wanted || proc.handle || this.version !== version) return null;
        this.launch(proc); return proc;
      });
      else if (proc.wanted && !proc.handle) this.launch(proc); // (two restarts can be under way after a reopen: one start)
    }
    catch { proc.state = "failed"; proc.wanted = false; this.announce("proc", this.procView(proc)); }
  }
  private logLine(proc: Proc, line: string, stream: "out" | "err") {
    const clean = this.store.clean(line.slice(0, 16384));
    const row = `${this.iso()} ${stream}: ${clean}`;
    proc.lines.push(row); if (proc.lines.length > 400) proc.lines.shift();
    const file = path.join(this.store.dir, "logs", `${proc.user}-${proc.kind}.log`);
    try {
      if (existsSync(file) && statSync(file).size + Buffer.byteLength(row) + 1 > 2 * 1024 * 1024) renameSync(file, file + ".1");
      appendFileSync(file, row + "\n", { mode: 0o600 });
    } catch { this.audit("log-failure", "guard", "Could not save a process log."); }
  }
  async stopProcess(user: unknown, kind: unknown) {
    const key = this.processKey(user, kind);
    if (kind === "screen") await this.stopProcess(user, "browser");
    this.processVersions.set(key, (this.processVersions.get(key) ?? 0) + 1);
    const proc = this.processes.get(key);
    if (proc) this.stopHandle(proc);
    // This stage has one kind. Later kinds can add their own process selectors here.
    let failed = false;
    try { await this.command("root", kinds[kind as string].stop, [user as string]); }
    catch { failed = true; if (proc) proc.state = "failed"; this.audit("step-failed", "guard", "Could not confirm the bot process has stopped."); }
    this.audit("process-stop", "guard", `${user} ${kind}`);
    if (proc) this.announce("proc", this.procView(proc));
    if (this.saved.level === "walled" || this.saved.level === "killed") await this.step("shut down the Linux space", () => this.terminate());
    if (failed) throw new GuardError(503, "Could not confirm the bot process has stopped. Use wall or kill to shut down the Linux space.");
  }
  private stopHandle(proc: Proc) {
    proc.wanted = false; proc.cancel?.();
    const handle = proc.handle; proc.handle = undefined; proc.state = "stopped"; proc.pid = null;
    try { handle?.kill(); } catch { try { this.audit("step-failed", "guard", "Could not close a process handle."); } catch {} }
  }
  private async stopAll() {
    const order = ["gateway", "browser", "screen"];
    for (const proc of [...this.processes.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) { this.stopHandle(proc); this.audit("process-stop", "guard", `${proc.user} ${proc.kind}`); this.announce("proc", this.procView(proc)); }
    for (const session of this.sessions.values()) if (!session.ended) this.endSignIn(session);
    this.ready = false;
    await this.command("root", scripts.stopAll);
  }
  logs(user: unknown, kind: unknown, lines: number) {
    const key = this.processKey(user, kind);
    return (this.processes.get(key)?.lines ?? this.store.tail(`logs/${key}.log`, Math.min(lines, 400))).slice(-Math.min(lines, 400));
  }
  private provider(provider: unknown): asserts provider is string {
    if (provider !== "openai-codex" && provider !== "anthropic") throw new GuardError(400, "Choose OpenAI Codex or Anthropic.");
  }
  async signOut(provider: unknown) {
    this.provider(provider); this.assertOpen();
    if (this.signing.has(provider)) throw new GuardError(409, "This subscription is being changed. Try again when it has finished.");
    this.signing.add(provider);
    try {
      for (const session of this.sessions.values()) if (session.provider === provider && !session.ended) this.endSignIn(session);
      await this.makeTeam();
      await this.checked("lh-team", scripts.signOut, [provider]);
    } finally { this.signing.delete(provider); }
  }
  async signIn(provider: unknown) {
    this.provider(provider);
    const user = "lh-team";
    this.assertOpen();
    if (this.signing.has(provider) || [...this.sessions.values()].some((s) => s.provider === provider && !s.ended)) throw new GuardError(409, "That subscription already has a sign-in open.");
    this.signing.add(provider);
    try {
      await this.probe(); this.assertOpen();
      const id = randomUUID(), events = new EventEmitter(), lines: string[] = [];
      const handle = this.runner.spawn(user, scripts.signIn, (raw) => {
        // Hermes wraps the link and the code in colour codes even when told not to. Left in, they are invisible on the
        // screen but travel with a copy or a click, and the link then fails (the owner hit this on his OpenAI sign-in).
        const line = raw.replace(new RegExp(String.fromCharCode(27) + "\\[[0-9;?]*[ -/]*[@-~]", "g"), "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
        this.store.hide(line); lines.push(line); if (lines.length > 400) lines.shift(); events.emit("line", line);
      }, [provider]);
      const cancel = this.clock.later(() => { const session = this.sessions.get(id); if (session) this.endSignIn(session); }, 15 * 60_000);
      const session: Session = { id, user, provider, handle, lines, events, cancel, ended: false };
      this.sessions.set(id, session);
      this.audit("sign-in-start", "guard", `${user} ${provider}`);
      void handle.exited.then(() => this.endSignIn(session, false));
      return { session: id };
    } finally { this.signing.delete(provider); }
  }
  session(id: string) { const session = this.sessions.get(id); if (!session) throw new GuardError(404, "That sign-in has ended or was not found."); return session; }
  signInInput(id: string, text: unknown) {
    this.assertOpen(); const session = this.session(id);
    if (session.ended) throw new GuardError(409, "That sign-in has ended.");
    if (typeof text !== "string" || /[\r\n\0]/.test(text) || Buffer.byteLength(text) > 8192) throw new GuardError(400, "Send one line, no more than 8 KB.");
    this.store.hide(text); session.handle.write(text + "\n");
  }
  endSignIn(session: Session, kill = true) {
    if (session.ended) return;
    session.ended = true; session.cancel();
    try { if (kill) session.handle.kill(); } catch {}
    this.audit("sign-in-end", "guard", `${session.user} ${session.provider}`); session.events.emit("ended", {});
    // A caller can collect the end notice for a short time; no sign-in output survives on disk.
    this.clock.later(() => { session.lines.length = 0; this.sessions.delete(session.id); }, 60_000);
  }
  private procView(proc: Proc) { return { user: proc.user, kind: proc.kind, state: proc.state, pid: proc.pid, startedAt: proc.startedAt, restarts: proc.restarts }; }
  async state() {
    const space = await this.runner.spaceState().catch(() => "missing" as const);
    if (space !== "running") this.ready = false;
    return { ...this.saved, pinSet: !!this.store.pin || this.store.pinBroken, pinLockedUntil: this.store.lockedUntil ? new Date(this.store.lockedUntil).toISOString() : null,
      space, initialized: this.initialized, ready: this.ready, probe: this.probeResult, bots: [...this.bots].map((user) => ({ user, procs: [...this.processes.values()].filter((proc) => proc.user === user).map((proc) => this.procView(proc)) })),
      ownerUbuntuRunning: await this.runner.ownerUbuntuRunning?.().catch(() => false) ?? false };
  }
  private async evidence() {
    const dir = path.join(this.store.dir, "evidence", `${this.iso().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const notes = ["Evidence kept when the safety switch was set to killed."];
    const copy = (from: string, to: string) => { try { copyFileSync(from, to); } catch { notes.push(`Missing or unreadable: ${path.basename(from)}.`); } };
    copy(path.join(this.store.dir, "audit.jsonl"), path.join(dir, "audit.jsonl"));
    copy(path.join(this.store.dir, "state.json"), path.join(dir, "state.json"));
    mkdirSync(path.join(dir, "logs"));
    for (const name of readdirSync(path.join(this.store.dir, "logs"))) if (/^(?:lh-team|bot-[a-z0-9-]+)-gateway\.log(?:\.1)?$/.test(name)) copy(path.join(this.store.dir, "logs", name), path.join(dir, "logs", name));
    try {
      if (await this.runner.spaceState() === "running") {
        const result = await this.command("root", scripts.users);
        for (const user of result.out.split(/\r?\n/).filter(Boolean)) {
          try {
            linuxUser(user);
            if (user === "root") throw new Error();
            const archive = await this.command("root", scripts.evidence, [user], undefined, 30_000);
            if (!/^[A-Za-z0-9+/=\s]+$/.test(archive.out)) throw new Error();
            writeFileSync(path.join(dir, `${user}.tar.gz`), Buffer.from(archive.out, "base64"), { mode: 0o600 });
            if (archive.err.trim()) notes.push("Part of a bot's logs or sessions was missing. The available folders were kept.");
          } catch { notes.push("A bot's logs and sessions could not be copied in full."); }
        }
      } else notes.push("The Linux space was stopped. Its logs and sessions could not be copied.");
    } catch { notes.push("The Linux space could not supply its logs and sessions."); }
    writeFileSync(path.join(dir, "README.txt"), notes.join("\n") + "\n", { mode: 0o600 });
    const seal = (folder: string) => { for (const name of readdirSync(folder)) { const file = path.join(folder, name); if (statSync(file).isDirectory()) seal(file); else chmodSync(file, 0o444); } chmodSync(folder, 0o555); };
    seal(dir);
  }
  async close() {
    this.closing = true; this.version++; this.cancelTick?.(); this.untilCancel?.();
    await this.step("stop the bots as the guard closes", () => this.stopAll());
    // Termination also covers child processes that outlived a Windows handle.
    await this.step("shut down the Linux space as the guard closes", () => this.terminate());
    this.emit("closed"); this.removeAllListeners();
  }
  emergencyClose() {
    this.closing = true;
    for (const proc of this.processes.values()) { try { this.stopHandle(proc); } catch {} }
    for (const session of this.sessions.values()) if (!session.ended) { try { this.endSignIn(session); } catch {} }
  }
}

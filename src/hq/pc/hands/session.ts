// One screen helper for each Full hands access, started on the bot's first use and stopped the moment access closes.
// It knows what the helper has said: his screens, whether he has taken the mouse and keyboard, whether the PC is locked,
// and when it last heard the heartbeat that proves his own input is being watched. It tells the rest of Tavi on
// pcEvents "hands", and gives control back on pcEvents "hand-back" (his tap on Hand back, or his next own message).
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { TurnCtx } from "../../../brain/turn.js";
import { colours } from "../../../shared/faces/shapes.js";
import { DATA_DIR } from "../../../store/db.js";
import { getBot } from "../../bots.js";
import { botTurn } from "../../toolbox/turns.js";
import type { TurnLane } from "../../toolbox/lanes.js";
import { pcAccess, pcEvents, type Grant } from "../contract.js";
import { HelperClient, helperLaunch, realLaunch, type HelperEvent, type Reply } from "./helper.js";
import { cleanMonitors, numberScreens, type Screen } from "./screens.js";
import * as W from "./words.js";

/** Timings, replaceable in tests. */
export const handsTiming = {
  now: () => Date.now(),
  /** How long after an action its fresh picture is taken. */
  settleMs: 400,
  /** With no heartbeat for this long, the hands stay off. The helper beats every second. */
  beatMs: 3_000,
  /** Starting the helper compiles it first: allow for a slow PC. */
  helloMs: 60_000,
  requestMs: 20_000,
  /** How often the sign's minutes are brought up to date. */
  signMs: 30_000,
  /** After an input action, how long the glow round the screen keeps pulsing before it settles. */
  actingMs: 3_000,
  /** The helper put its hooks back but could not prove them yet: the request is tried once more after this long. */
  againMs: 300,
};
export const MAX_STARTS = 3;

/** The helper's own small log (times, event codes and numbers only), in Tavi's data folder. */
export const handsLogPath = () => path.join(DATA_DIR, "pc-hands", "hands.log");
/** The accesses he has already been told in the bot's conversation that Tavi lost track of his mouse: once for each. */
const lostTold = new Set<string>();

/** The glow's colour when the bot's colour is not one Tavi knows: the old frame's orange. */
export const GLOW_ORANGE = "#f28c28";
/**
 * The glow round the screen takes the bot's own colour, as "#rrggbb": halfway between the two shades of its look's colour
 * (shared/faces/shapes.ts), which reads on a dark screen and a light one alike (orange comes out at the old frame's
 * orange, near enough). A colour it does not know keeps the old orange.
 */
export function glowColour(name: unknown): string {
  if (typeof name !== "string" || !Object.hasOwn(colours, name)) return GLOW_ORANGE;
  const [base, tint] = colours[name as keyof typeof colours];
  const half = (i: number) => Math.round((parseInt(base.slice(i, i + 2), 16) + parseInt(tint.slice(i, i + 2), 16)) / 2).toString(16).padStart(2, "0");
  return `#${half(1)}${half(3)}${half(5)}`;
}

/** How Tavi's own windows are known: its desktop program, or a browser showing a page called Tavi. */
export const TAVI_WINDOWS = {
  programs: ["tavi"],
  browsers: ["chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "chromium", "iexplore", "arc", "librewolf", "waterfox", "thorium"],
  title: "\\bTavi\\b",
};

export type Stop = { code: string; words: string };
const LANES: TurnLane[] = ["chat", "work", "finds"];
/** The turn is still the bot's current one on some lane: it has not ended or been stopped. */
export const turnAlive = (ctx: TurnCtx) => !!ctx.bot && LANES.some((lane) => botTurn(ctx.bot!, lane) === ctx);

export class HandsSession {
  readonly bot: string;
  client!: HelperClient;
  screens: Screen[] = [];
  mark = "";
  watch = "";
  locked = false;
  driving = false;
  alive = false;
  lastBeat = 0;
  /** His takeovers, as the helper counts them, and the last one handed back. */
  takenSeq = 0;
  handedSeq = 0;
  /** Hand-backs on their way to the helper. */
  private handingBack = 0;
  /** The screen last driven (the sign's frame goes round it), and the one last looked at. */
  lastScreen: number | null = null;
  lastLooked: number | null = null;
  stopped: string | null = null;
  private looked = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private offClose: () => void = () => {};
  private signTimer?: ReturnType<typeof setInterval>;
  private published = "";
  /** An input action ended less than handsTiming.actingMs ago, and the one timer that ends that. */
  private recent = false;
  private quiet?: ReturnType<typeof setTimeout>;

  constructor(readonly grant: Grant) { this.bot = grant.bot; }

  get ownerHasControl() { return this.takenSeq > this.handedSeq; }

  /** The bot is acting: an input action is under way or ended moments ago (a look is not one), and he has not taken
   *  over. The glow round the screen pulses gently while it is. */
  get acting() { return !this.stopped && !this.ownerHasControl && (this.driving || this.recent); }

  /** Starts or ends the moments after an action; when they end, the sign is brought up to date so the pulse stops. */
  private settle(recent: boolean) {
    if (this.quiet) { clearTimeout(this.quiet); this.quiet = undefined; }
    this.recent = recent && !this.stopped;
    if (!this.recent) return;
    this.quiet = setTimeout(() => {
      this.quiet = undefined;
      const was = this.acting;
      this.recent = false;
      if (this.acting !== was) this.sign();
    }, handsTiming.actingMs);
    this.quiet.unref?.();
  }

  /** One action at a time: a second waits for the first to finish. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * One request to the helper. When it refused with "watch" having just put its hooks back (rehooked), the hooks may need
   * a moment before they can be proved: the same request goes once more, a moment later. Nothing was sent before the
   * refusal, so trying again cannot do anything twice.
   */
  async request(req: Record<string, unknown>, ms = handsTiming.requestMs): Promise<Reply> {
    if (this.stopped) return { ok: false, why: "dead" };
    const r = await this.client.request(req, ms);
    if (r.ok || r.why !== "watch" || r.rehooked !== true) return r;
    await new Promise((done) => setTimeout(done, handsTiming.againMs));
    if (this.stopped) return { ok: false, why: "dead" };
    return this.client.request(req, ms);
  }

  // ---------------- what the helper says ----------------

  hear(e: HelperEvent) {
    if (this.stopped) return;
    if (e.event === "beat") {
      this.lastBeat = handsTiming.now();
      this.alive = e.alive === true;
      if (typeof e.watch === "string") this.watch = e.watch;
      if (typeof e.seq === "number") this.took(e.seq);
      this.setLocked(e.locked === true);
    } else if (e.event === "owner" && typeof e.seq === "number") this.took(e.seq);
    this.publish();
  }

  /** He has used his own mouse or keyboard: the helper counts each takeover. An old one already handed back is ignored. */
  took(seq: number) {
    if (seq <= this.takenSeq) return;
    const had = this.ownerHasControl;
    this.takenSeq = seq;
    if (this.ownerHasControl !== had) { this.settle(false); this.publish(); this.sign(); }
  }

  /**
   * The helper refused because it still has his takeover (its count: seq). A count Tavi took as handed back means the
   * hand-back never reached the helper, or a move came in the middle of it: he is offered Hand back again, so he is
   * never left with the hands paused and nothing to tap. (An event with an old count is still ignored: only a refusal
   * says the helper has his takeover now.)
   */
  stillHas(seq: number) {
    if (seq > this.takenSeq) { this.took(seq); return; }
    if (this.ownerHasControl || this.handingBack > 0) return;
    this.handedSeq = Math.min(this.handedSeq, seq - 1);
    this.settle(false);
    this.publish();
    this.sign();
  }

  /** His tap on Hand back, or his next own message: the helper forgets his takeover, and the bot may carry on. */
  async handBack() {
    if (this.stopped) return;
    this.handedSeq = Math.max(this.handedSeq, this.takenSeq);
    this.publish();
    this.sign();
    this.handingBack++;
    let r: Reply;
    try { r = await this.request({ op: "hand-back" }); } finally { this.handingBack--; }
    if (r.ok && typeof r.seq === "number") { this.handedSeq = Math.max(this.handedSeq, r.seq); this.takenSeq = Math.max(this.takenSeq, r.seq); }
    this.publish();
  }

  setLocked(locked: boolean) { if (this.locked !== locked) { this.locked = locked; this.publish(); } }
  /** An input action starts (true) or ends (false), on a screen when it is known. The sign is brought up to date when the
   *  screen it is on changes, or when the bot starts or stops acting. */
  setDriving(driving: boolean, screen?: number) {
    const was = this.acting;
    const moved = screen !== undefined && screen !== this.lastScreen;
    if (moved) this.lastScreen = screen;
    if (this.driving !== driving) {
      this.driving = driving;
      this.settle(!driving && !this.ownerHasControl);
      this.publish();
    }
    if (moved || this.acting !== was) this.sign();
  }

  /** The helper's screens and their mark. A changed layout forgets which screens the bot has looked at. */
  layout(r: Reply) {
    const monitors = cleanMonitors(r.monitors);
    const mark = typeof r.mark === "string" ? r.mark : "";
    if (mark !== this.mark || !this.screens.length) this.looked.clear();
    this.mark = mark;
    this.screens = numberScreens(monitors);
  }
  sawScreen(n: number) { this.looked.add(`${this.mark}#${n}`); }
  hasLooked(n: number) { return this.looked.has(`${this.mark}#${n}`); }
  screen(n: number): Screen | string {
    return this.screens.find((s) => s.n === n) ?? W.noScreen(n, this.screens.length || 1);
  }

  fresh() { return this.alive && handsTiming.now() - this.lastBeat <= handsTiming.beatMs; }

  /** Before anything: not stopped, he has not taken over, not locked; and before input, his own use is being watched. */
  precheck(input: boolean): Stop | null {
    if (this.stopped) return { code: "dead", words: W.DIED };
    if (this.ownerHasControl) return { code: "owner", words: W.OWNER };
    if (this.locked) return { code: "locked", words: W.LOCKED };
    if (input && !this.fresh()) return { code: "watch", words: W.NO_WATCH };
    return null;
  }

  /** Asked between steps of an action (each piece of typing): may it carry on? */
  stopWhy(ctx: TurnCtx, input: boolean): Stop | null {
    const gate = pcAccess().gate(ctx, 3);
    if (!gate.ok) return { code: "closed", words: gate.why };
    if (gate.grant.id !== this.grant.id) return { code: "closed", words: W.REOPENED };
    if (!turnAlive(ctx)) return { code: "turn", words: W.TURN_ENDED };
    return this.precheck(input);
  }

  /** A refusal from the helper, in words; what it says about him, the lock or the screens is kept. */
  why(r: Reply): Stop {
    switch (r.why) {
      case "owner": if (typeof r.seq === "number") this.stillHas(r.seq); else this.took(this.takenSeq + 1); return { code: "owner", words: W.OWNER };
      case "locked": this.setLocked(true); return { code: "locked", words: W.LOCKED };
      case "watch": this.alive = false; return { code: "watch", words: this.lost() ? `${W.NO_WATCH} ${W.LOST_TOLD}` : W.NO_WATCH };
      case "send-refused": return { code: "send-refused", words: W.SEND_REFUSED };
      case "tavi": return { code: "tavi", words: W.TAVI };
      case "password": return { code: "password", words: W.PASSWORD };
      case "unsure": return { code: "unsure", words: W.UNSURE };
      case "blocked": return { code: "blocked", words: W.BLOCKED };
      case "layout": this.layout(r); return { code: "layout", words: W.LAYOUT };
      case "dead": return { code: "dead", words: W.DIED };
      default: return { code: String(r.why ?? "failed"), words: "" };
    }
  }

  /**
   * The helper could not prove it sees his own input, even after putting its hooks back: he is told in the bot's
   * conversation, once for each access (a helper started again for the same access does not tell him again). True when
   * he was told just now.
   */
  private lost(): boolean {
    if (lostTold.has(this.grant.id)) return false;
    lostTold.add(this.grant.id);
    let name = this.bot;
    try { name = getBot(this.bot)?.name ?? this.bot; } catch { /* the name is only for the words */ }
    pcEvents.emit("hands-notice", { bot: this.bot, grant: this.grant.id, text: W.lostWords(name) });
    return true;
  }

  // ---------------- telling the rest of Tavi ----------------

  publish() {
    const state = { bot: this.bot, driving: !this.stopped && this.driving, ownerHasControl: !this.stopped && this.ownerHasControl, locked: !this.stopped && this.locked, watch: this.watch };
    const key = JSON.stringify(state);
    if (key === this.published) return;
    this.published = key;
    pcEvents.emit("hands", state);
  }

  /** The sign on his screen: on the screen last driven (or the main one), with a glow in the bot's colour round it once
   *  the bot has used it, pulsing while the bot is acting. */
  sign() {
    if (this.stopped || !this.client) return;
    const s = this.screens.find((x) => x.n === (this.lastScreen ?? 1)) ?? this.screens[0];
    if (!s) return;
    let name = this.bot, colour = GLOW_ORANGE;
    try { const bot = getBot(this.bot); name = bot?.name ?? this.bot; colour = glowColour(bot?.look?.colour); } catch { /* the name and colour are only for the sign */ }
    const rect = { left: s.left, top: s.top, width: s.width, height: s.height, dpi: s.dpi };
    void this.request({ op: "sign", text: W.signWords(name, this.grant.until, handsTiming.now(), this.ownerHasControl), at: rect, frame: this.lastScreen ? rect : null,
      colour, acting: this.acting });
  }

  // ---------------- starting and stopping ----------------

  async start(): Promise<string | null> {
    let link;
    try { link = helperLaunch()(); } catch { return W.NO_START; }
    this.client = new HelperClient(link, (e) => this.hear(e), () => this.died());
    this.offClose = pcAccess().onClose((g) => { if (g.id === this.grant.id) this.stop("closed"); });
    let log: string | undefined = handsLogPath();
    try { mkdirSync(path.dirname(log), { recursive: true }); } catch { log = undefined; }
    const hello = await this.request({ op: "hello", tavi: TAVI_WINDOWS, ...(log ? { log } : {}) }, handsTiming.helloMs);
    if (!hello.ok || this.stopped) { this.stop("dead"); return W.NO_START; }
    this.layout(hello);
    this.watch = typeof hello.watch === "string" ? hello.watch : "";
    this.alive = hello.alive === true;
    this.lastBeat = handsTiming.now();
    if (typeof hello.seq === "number") { this.takenSeq = hello.seq; this.handedSeq = hello.seq; }
    this.setLocked(hello.locked === true);
    this.sign();
    this.signTimer = setInterval(() => this.sign(), handsTiming.signMs);
    this.signTimer.unref?.();
    this.publish();
    return null;
  }

  /** Access closed, another access opened, or Tavi is stopping: the helper is killed at once. */
  stop(why: string) {
    if (this.stopped) return;
    this.stopped = why;
    this.end();
    this.client?.kill(why);
  }
  /** The helper ended by itself: it crashed, hung, or Windows stopped it. */
  private died() {
    if (this.stopped) return;
    this.stopped = "dead";
    this.end();
  }
  private end() {
    this.offClose();
    if (this.signTimer) clearInterval(this.signTimer);
    this.settle(false);
    if (sessions.get(this.grant.id) === this) sessions.delete(this.grant.id);
    this.driving = false;
    this.publish();
  }
}

const sessions = new Map<string, HandsSession>();
const starting = new Map<string, Promise<HandsSession | string>>();
const starts = new Map<string, number>();
let exitHook = false;

/** The helper for this access, started if need be. Plain words when it cannot be had. */
export async function handsFor(grant: Grant): Promise<HandsSession | string> {
  for (const [id, s] of sessions) if (id !== grant.id) s.stop("replaced");
  for (const id of starts.keys()) if (id !== grant.id) starts.delete(id);
  const live = sessions.get(grant.id);
  if (live && !live.stopped) return live;
  const pending = starting.get(grant.id);
  if (pending) return pending;
  if (process.platform !== "win32" && helperLaunch() === realLaunch) return W.NO_WINDOWS;
  const count = (starts.get(grant.id) ?? 0) + 1;
  if (count > MAX_STARTS) return W.TOO_MANY_STARTS;
  starts.set(grant.id, count);
  if (!exitHook) { exitHook = true; process.once("exit", () => stopAllHands("restart")); }
  const s = new HandsSession(grant);
  const p = s.start().then((failed) => {
    if (failed) return failed;
    if (s.stopped) return W.DIED;
    sessions.set(grant.id, s);
    return s;
  }).finally(() => starting.delete(grant.id));
  starting.set(grant.id, p);
  return p;
}

/** The running helper for a bot, if any (tests and the band). */
export const handsSessionOf = (bot: string) => [...sessions.values()].find((s) => s.bot === bot) ?? null;

/** Stop every helper: Tavi is stopping, or a test is done. */
export function stopAllHands(why = "restart") {
  for (const s of [...sessions.values()]) s.stop(why);
  starts.clear();
}

pcEvents.on("hand-back", (e: { bot?: unknown } | undefined) => {
  for (const s of sessions.values()) if (s.bot === e?.bot) void s.handBack();
});

/**
 * For the switch, if it wants the sign up the moment he opens Full hands rather than at the bot's first use: watches
 * the access and starts the helper for a Full hands grant. Returns the way to stop watching.
 */
export function watchForFullHands(everyMs = 2_000): () => void {
  const timer = setInterval(() => {
    const g = pcAccess().current();
    if (g && g.level === 3 && !sessions.has(g.id) && !starting.has(g.id) && (starts.get(g.id) ?? 0) === 0) void handsFor(g);
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

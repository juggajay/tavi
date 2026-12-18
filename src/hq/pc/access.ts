// The switch: access to his PC, opened with his PIN for one bot at a time, kept only in this gateway's memory. Nothing
// here is saved as permission: a restart starts closed, and the record (record.ts) is history only. It closes when he
// taps Close, when the bot closes it, when its time runs out, when Tavi restarts, when the safety switch leaves open,
// when he opens it for another bot, and when the bot leaves the team or loses its PC tools. Its time is also checked on
// every call. Whatever is running stops at once: the file, command and hands parts listen with onClose.
//
// Lasting the task (11 December 2026: "If it's doing something on my computer and I have to give it permission, I want to
// give permission for the whole task"): when its time runs out while a request of his own is still running for that bot
// (his conversation turn, or work he asked for), it is not cut off halfway. It stays open for those requests only, and
// closes the moment none of them is still running, or at the latest when as long again as he chose has passed (30
// minutes at most). Nothing else gets in: a new message, new work, a routine or another bot finds it closed. If nothing
// of his is running when the time is up, it closes then, as before. It never opens by itself, and "Until I close it" is
// unchanged.
import { randomBytes } from "node:crypto";
import type { TurnCtx } from "../../brain/turn.js";
import type { SafetyLevel } from "../contract.js";
import { botTurn } from "../toolbox/turns.js";
import { pcEvents, setPcAccess, type Closed, type Gate, type Grant, type Kind, type Level, type PcAccess } from "./contract.js";
import { gateFor } from "./gate.js";
import { handsFor } from "./hands/session.js";
import { handsChoice } from "./cua/choice.js";
import { cuaPathOk } from "./cua/child.js";
import { cuaFor } from "./cua/session.js";
import * as record from "./record.js";
import { askWords, type Minutes } from "./words.js";
import { needHandlers, needSource, needsChanged, wasShown, whereShown } from "../needs.js";
import type { Need } from "../../shared/needs.js";

export type Hands = { driving: boolean; ownerHasControl: boolean; locked: boolean };
/** A bot asking him to open access (pc_ask_for_access), on the card at the top of both apps with Open and No. Open
 *  opens all of it (level 3, as every ask is now); level stays for the record and code. */
export type Asked = { id: string; bot: string; level: Level; minutes: Minutes; why: string; at: number };
/** What both apps are told (hq_access, and the state's access): never a PIN, never anything a bot could use. */
export type AccessView = { grant: Grant | null; asked: Asked | null; hands: Hands; pinSet: boolean; recorded: number; left: number | null;
  /** Which hands a bot has while access is open (pc.hands, in effect), and whether Cua Driver is set up and found, for
   *  the band's line that moving the mouse does not stop Cua Driver's hands. */
  handsMode: "tavi" | "cua" | "both"; cuaReady: boolean };
/** moved-on: he sent the bot a new message of his own while it waited; spoken: on a call the voice passed on his words
 *  (a no, or something else) while it waited (gateway/voiceCall.ts). Neither opens anything. */
export type AskEnd = "opened" | "declined" | "timeout" | "ended" | "replaced" | "safety" | "moved-on" | "spoken";

export type SwitchDeps = {
  now(): number;
  later(fn: () => void, ms: number): () => void;
  level(): SafetyLevel;
  /** The bot is live on the team and has the pc group. */
  allowed(bot: string): boolean;
  pinSet(): boolean;
  /** Something both apps show has changed. */
  changed(): void;
  /** Access closed: tell him in the bot's conversation and the safety switch's own record. */
  closed?(g: Grant, why: Closed): void;
  /** A line in the bot's conversation (an ask, or his taking the mouse and keyboard). */
  notice?(bot: string, text: string): void;
  name?(bot: string): string;
  /** The bot's requests of his own running now (his conversation turn, work he asked for), for lasting the task. None
   *  given: access closes when its time is up, whatever is running. */
  ownTasks?(bot: string): TurnCtx[];
};

/** Lasting the task: how often it looks whether his task is done, and the most it may run on past his chosen time. */
export const finishTimes = { pollMs: 1_000, maxMs: 30 * 60_000 };

/** Tests move these; nothing else does. Five minutes (18 December 2026: two minutes ran out while he looked for the card). */
export const askTimes = { waitMs: 300_000, pollMs: 500 };
const idle: Hands = { driving: false, ownerHasControl: false, locked: false };
const clean = (words: string, max: number) => words.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

export class PcSwitch implements PcAccess {
  private grant: Grant | null = null;
  private cancelTimer?: () => void;
  private closers = new Set<(g: Grant, why: Closed) => void>();
  private openers = new Set<(g: Grant) => void>();
  private waiting: { id: string; end: (why: AskEnd) => void; mine: boolean } | null = null;
  /** Whether the last ask that ended was ever up on an app of his (hq/needs.ts), for the bot's words. */
  private lastAsk: { id: string; shown: boolean } | null = null;
  private lines = 0;
  /** Its time ran out while these requests of his were running: open for them only, until cap at the latest. */
  private finishing: { held: Set<TurnCtx>; cap: number } | null = null;
  hands: Hands = { ...idle };
  /** When he took the mouse and keyboard (for oldest first in the layer). */
  private handsSince: number | null = null;
  asked: Asked | null = null;
  constructor(private deps: SwitchDeps) {}

  /** Close it now if its time has run out, the safety switch has left open, or the bot can no longer have it. */
  check(): void {
    const g = this.grant;
    if (!g) return;
    if (this.deps.level() !== "open") this.close("safety");
    else if (!this.deps.allowed(g.bot)) this.close("bot-gone");
    else if (g.until !== null && this.deps.now() >= g.until && !this.stillFinishing(g)) this.close("timer");
  }
  /**
   * Its time is up: whether it stays open a little longer for his task. Only for requests of his that were already
   * running when the time ran out (held then, never added to), only while at least one of them is still running and his
   * own, and never past the cap.
   */
  private stillFinishing(g: Grant): boolean {
    if (g.until === null) return false;
    const now = this.deps.now();
    if (!this.finishing) {
      const running = this.deps.ownTasks?.(g.bot) ?? [];
      if (!running.length) return false;
      const cap = g.until + Math.min(g.until - g.openedAt, finishTimes.maxMs);
      if (now >= cap) return false;
      this.finishing = { held: new Set(running), cap };
      try { record.finish(record.line(g, { bot: g.bot, job: null, tool: "access", kind: "look", words: "Its time ran out while his task was running: kept open for that task only, then it closes", at: now }), true, 0); }
      catch { /* the record is history */ }
      this.deps.notice?.(g.bot, `Its time with your PC is up, so ${this.deps.name?.(g.bot) ?? "the bot"} is only finishing the task it was doing. Access closes the moment that is done.`);
      this.cancelTimer?.();
      const look = () => { if (this.grant === g) { this.check(); if (this.grant === g) this.cancelTimer = this.deps.later(look, finishTimes.pollMs); } };
      this.cancelTimer = this.deps.later(look, finishTimes.pollMs);
      this.deps.changed();
      return true;
    }
    if (now >= this.finishing.cap) return false;
    const live = new Set(this.deps.ownTasks?.(g.bot) ?? []);
    return [...this.finishing.held].some((ctx) => live.has(ctx));
  }
  current(): Grant | null { this.check(); return this.grant ? { ...this.grant, ...(this.finishing ? { finishing: true } : {}) } : null; }
  /** The switch's own clock, for the words about time left. */
  now(): number { return this.deps.now(); }

  /** Only after the safety switch has checked his PIN (routes.ts). One bot at a time: opening replaces what was open. */
  open(o: { bot: string; level: Level; minutes: Minutes; from: "pc" | "phone" }): Grant {
    if (this.deps.level() !== "open") throw new Error("The safety switch is on, so access to this PC stays closed.");
    if (!this.deps.allowed(o.bot)) throw new Error("That bot cannot be given access to this PC. Choose a bot with the PC tools.");
    if (![1, 2, 3].includes(o.level)) throw new Error("That cannot be opened. Open access from the shield.");
    if (this.grant) this.close("replaced");
    const now = this.deps.now();
    const g: Grant = { id: `acc_${randomBytes(8).toString("hex")}`, bot: o.bot, level: o.level, openedAt: now, until: o.minutes ? now + o.minutes * 60_000 : null, from: o.from };
    record.opened(g);
    this.grant = g; this.hands = { ...idle }; this.lines = 0; this.finishing = null;
    if (g.until !== null) this.cancelTimer = this.deps.later(() => { if (this.grant === g) this.check(); }, g.until - now);
    if (this.asked?.bot === g.bot) this.endAsk("opened");
    this.deps.changed();
    for (const fn of [...this.openers]) { try { fn({ ...g }); } catch { /* access is open whatever a listener does */ } }
    return { ...g };
  }
  /** Told each time access opens (the hands start their sign at once for Full hands). Returns the way to stop listening. */
  onOpen(fn: (g: Grant) => void): () => void { this.openers.add(fn); return () => { this.openers.delete(fn); }; }

  close(why: Closed): Grant | null {
    const g = this.grant;
    if (!g) return null;
    this.grant = null; this.cancelTimer?.(); this.cancelTimer = undefined; this.hands = { ...idle }; this.finishing = null;
    try { record.closed(g, why, this.deps.now()); } catch { /* the record failing never keeps access open */ }
    for (const stop of [...this.closers]) { try { stop({ ...g }, why); } catch { /* every listener is told */ } }
    try { this.deps.closed?.({ ...g }, why); } catch { /* as above */ }
    this.deps.changed();
    return g;
  }

  gate(ctx: TurnCtx, need: Level): Gate {
    this.check();
    // While finishing, only the requests that were running when its time ran out get in: for them, until the cap.
    const grant = this.grant && this.finishing?.held.has(ctx) ? { ...this.grant, until: this.finishing.cap, finishing: true } : this.grant;
    const result = gateFor(grant, ctx, need, { now: this.deps.now(), safety: this.deps.level() });
    // A refusal while access is open goes in the record, so he can see what was turned away. Never for a test turn.
    if (!result.ok && this.grant && !ctx.test && result.refusal !== "safety") {
      const words = result.refusal === "not-his" ? "Refused: not his own request (a routine, a quiet look or another bot)"
        : result.refusal === "too-low" ? "Refused: it needs more than was opened"
        : this.finishing && this.grant.bot === ctx.bot ? "Refused: its time is up; it was open only to finish the task already running"
        : "Refused: access is open for another bot";
      try { this.note(this.grant, ctx, "gate", "refused", words).done(true); } catch { /* the refusal stands */ }
    }
    return result.ok ? { ok: true, grant: { ...result.grant } } : { ok: false, why: result.why };
  }

  note(g: Grant, ctx: TurnCtx, tool: string, kind: Kind, words: string) {
    // A test turn never saves anything (its actions are refused anyway).
    if (ctx.test) return { done() {} };
    const at = this.deps.now();
    const id = record.line(g, { bot: ctx.bot ?? g.bot, job: ctx.turn.job_id, tool, kind, words, at });
    if (this.grant?.id === g.id) { this.lines++; this.deps.changed(); }
    let finished = false;
    return { done: (ok: boolean, after?: string) => {
      if (finished) return;
      finished = true;
      record.finish(id, ok, this.deps.now() - at, after);
      if (this.grant?.id === g.id) this.deps.changed();
    } };
  }

  onClose(fn: (g: Grant, why: Closed) => void): () => void { this.closers.add(fn); return () => { this.closers.delete(fn); }; }

  /** A bot's ask: shown on both apps until he opens access for it, says no, five minutes pass, or its request ends. His
   *  own new message to that bot ends an ask from his conversation (not from work in the background), as it does a
   *  command card; on a call, his talking ends it only when the voice passes his words on (a no, or something else). */
  async ask(ctx: TurnCtx, a: { level: Level; minutes: Minutes; why: string }): Promise<AskEnd> {
    const bot = ctx.bot!;
    if (this.waiting) this.endAsk("replaced");
    const asked: Asked = { id: randomBytes(6).toString("hex"), bot, level: a.level, minutes: a.minutes, why: clean(a.why, 300) || "no reason given", at: this.deps.now() };
    this.asked = asked;
    this.deps.notice?.(bot, askWords(this.deps.name?.(bot) ?? "A bot", asked));
    this.deps.changed();
    return await new Promise<AskEnd>((resolve) => {
      let stopTimer = () => {};
      const poll = setInterval(() => {
        if (this.deps.level() !== "open") this.endAsk("safety");
        else if (!(["chat", "work"] as const).some((lane) => botTurn(bot, lane) === ctx)) this.endAsk("ended");
      }, askTimes.pollMs);
      poll.unref();
      this.waiting = { id: asked.id, end: (why) => { clearInterval(poll); stopTimer(); resolve(why); }, mine: !ctx.background && !ctx.turn.background };
      stopTimer = this.deps.later(() => { if (this.waiting?.id === asked.id) this.endAsk("timeout"); }, askTimes.waitMs);
    });
  }
  private endAsk(why: AskEnd) {
    const waiting = this.waiting;
    if (this.asked) this.lastAsk = { id: this.asked.id, shown: wasShown(this.asked.id) || whereShown(this.asked.id).length > 0 };
    this.waiting = null; this.asked = null;
    waiting?.end(why);
    this.deps.changed();
  }
  /** He tapped No. */
  decline(): boolean { if (!this.asked) return false; this.endAsk("declined"); return true; }
  /** Was the ask that just ended ever up on an app of his? */
  askWasShown(id?: string): boolean { return !!this.lastAsk && (id === undefined || this.lastAsk.id === id) && this.lastAsk.shown; }
  /** His own new message to this bot while its ask from his conversation waited: it closes, he did not say no. */
  movedOn(bot: string): boolean { if (!this.asked || this.asked.bot !== bot || !this.waiting?.mine) return false; this.endAsk("moved-on"); return true; }
  /** On a call the voice passed on his words while this bot's ask from his conversation waited. Returns its line. */
  spokeOver(bot: string): string[] {
    const a = this.asked;
    if (!a || a.bot !== bot || !this.waiting?.mine) return [];
    const line = askWords(this.deps.name?.(bot) ?? "A bot", a);
    this.endAsk("spoken");
    return [line];
  }
  /** What waits for his tap here, for the "needs you" layer (hq/needs.ts): the ask, and Hand back while he has the mouse. */
  needs(): Need[] {
    const out: Need[] = [], name = (bot: string) => this.deps.name?.(bot) ?? "A bot";
    if (this.asked) out.push({ id: this.asked.id, kind: "pc-ask", bot: this.asked.bot, botName: name(this.asked.bot), line: askWords(name(this.asked.bot), this.asked),
      at: this.asked.at, minutes: this.asked.minutes, blocking: !!this.waiting?.mine });
    const g = this.grant;
    if (g && this.hands.ownerHasControl) out.push({ id: `hands-${g.id}`, kind: "hands", bot: g.bot, botName: name(g.bot),
      line: `You have the mouse and keyboard, so ${name(g.bot)} has stopped. Hand them back when it may carry on.`, at: this.handsSince ?? this.deps.now() });
    return out;
  }
  /** The gateway is stopping: an ask still waiting is taken down. */
  dropAsk(): void { if (this.asked || this.waiting) this.endAsk("ended"); }

  /** The hands report what they are doing; the card at the top offers Hand back while he has the mouse and keyboard. */
  hearHands(h: { bot?: unknown; driving?: unknown; ownerHasControl?: unknown; locked?: unknown }): void {
    const g = this.grant;
    if (!g || h.bot !== g.bot) return;
    const took = !this.hands.ownerHasControl && h.ownerHasControl === true;
    this.hands = { driving: h.driving === true, ownerHasControl: h.ownerHasControl === true, locked: h.locked === true };
    if (took) this.handsSince = this.deps.now();
    if (took) this.deps.notice?.(g.bot, `You took the mouse and keyboard, so ${this.deps.name?.(g.bot) ?? "the bot"} stopped. Tap Hand back when it may carry on.`);
    this.deps.changed();
  }
  /**
   * The hands could not prove they see his own mouse, even after putting their watch on it back (hands/session.ts): their
   * line goes in the bot's conversation. Only for the access open now and its bot; the hands send it once per access.
   */
  handsNotice(e: { bot?: unknown; grant?: unknown; text?: unknown }): void {
    const g = this.grant;
    if (!g || e.bot !== g.bot || e.grant !== g.id || typeof e.text !== "string" || !e.text) return;
    this.deps.notice?.(g.bot, clean(e.text, 300));
  }
  /** He handed the mouse and keyboard back: by the card's tap, or by his next own message to that bot. */
  handBack(bot?: string): boolean {
    const g = this.grant;
    if (!g || !this.hands.ownerHasControl || (bot !== undefined && bot !== g.bot)) return false;
    this.hands = { ...this.hands, ownerHasControl: false };
    pcEvents.emit("hand-back", { bot: g.bot });
    this.deps.changed();
    return true;
  }

  view(): AccessView {
    this.check();
    const left = this.grant?.until != null ? Math.max(0, (this.finishing?.cap ?? this.grant.until) - this.deps.now()) : null;
    const choice = handsChoice();
    return { grant: this.grant ? { ...this.grant, ...(this.finishing ? { finishing: true } : {}) } : null, asked: this.asked ? { ...this.asked } : null, hands: { ...this.hands }, pinSet: this.deps.pinSet(), recorded: this.lines, left,
      handsMode: choice.mode, cuaReady: choice.path !== "" && cuaPathOk(choice.path) };
  }
}

let installed: PcSwitch | null = null;
/** The switch while the gateway runs; null before it starts and after it stops. */
export const pcSwitch = () => installed;

export type InstallDeps = Omit<SwitchDeps, "now" | "later"> & Partial<Pick<SwitchDeps, "now" | "later">> & {
  /** Called when the safety level may have changed (the guard's own events). Returns the way to stop listening. */
  onLevel(fn: () => void): () => void;
};
/** When the gateway starts: close what the last run left open in the record, and install the real switch. */
export function installPc(deps: InstallDeps): { switch: PcSwitch; close(): void } {
  const now = deps.now ?? Date.now;
  const later = deps.later ?? ((fn: () => void, ms: number) => { const t = setTimeout(fn, Math.min(ms, 2_147_000_000)); t.unref(); return () => clearTimeout(t); });
  try { record.closeLeftOpen(now()); } catch { /* the record is history; access starts closed whatever it says */ }
  // Every change both apps show is also a change to what waits for his tap (the "needs you" layer, hq/needs.ts).
  const s = new PcSwitch({ ...deps, now, later, changed: () => { deps.changed(); needsChanged(); } });
  installed = s;
  const offNeeds = needSource("pc", () => s.needs());
  const offHandlers = needHandlers("pc", { movedOn: (bot) => { s.movedOn(bot); }, spokeOver: (bot) => s.spokeOver(bot) });
  setPcAccess(s);
  const offLevel = deps.onLevel(() => s.check());
  const hands = (h: Parameters<PcSwitch["hearHands"]>[0]) => s.hearHands(h ?? {});
  pcEvents.on("hands", hands);
  const handsNotice = (e: Parameters<PcSwitch["handsNotice"]>[0]) => s.handsNotice(e ?? {});
  pcEvents.on("hands-notice", handsNotice);
  // All of it (level 3): the hands start the moment he opens it, not at the bot's first use. Tavi's own screen helper (and
  // with it the sign on his screen, "move the mouse to take over") whenever they are on, as they are unless pc.hands is
  // changed in code to Cua Driver's only; then its child instead (it works in the background, so the band says moving the
  // mouse won't pause it). With both, Cua Driver's starts at its first use. Each stops for every close cause (their
  // sessions listen with onClose). Neither real program ever starts inside a test, and a start that fails is tried again
  // at the bot's first use.
  const offOpen = s.onOpen((g) => {
    if (g.level !== 3) return;
    const hands = handsChoice();
    if (hands.tavi) void handsFor(g).catch(() => undefined);
    else if (hands.cua && cuaPathOk(hands.path)) void cuaFor(g, hands.path).catch(() => undefined);
  });
  return { switch: s, close() {
    offLevel(); offOpen(); offNeeds(); offHandlers(); pcEvents.off("hands", hands); pcEvents.off("hands-notice", handsNotice);
    s.dropAsk();
    s.close("restart");
    if (installed === s) { installed = null; setPcAccess(null); }
  } };
}

import { connectionsService } from "../connections/service.js";
import { installWays } from "../ways/service.js";
import { wireWatches } from "../watches/wiring.js";
// The team joins the existing server here. With the switch off this file is never loaded.
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";
import type { Bot, Engine, EngineEvent, TurnInput } from "./contract.js";
import type { Origin, HqSafety, HqEngine } from "../shared/protocol.js";
import { GuardClient, type GuardState } from "./guardClient.js";
import { listBots, getBot, leadBot, botGroups, seedTeam, toolboxToken, newConversation, createBot, updateBot, removeBot, teamGatewayKey } from "./bots.js";
import { currentCard, saveCard, dangerousThree, type JobCard } from "./cards/index.js";
import { installTeam, minutesWords, teamService, type HandOverRun, type TrialResult } from "./team/index.js";
import { isActive, trialOnly, TRIAL_ID } from "./team/state.js";
import { readEngineOptions } from "./team/engines.js";
import { HermesEngine, BuiltinEngine, limits, standingFor } from "./engines/index.js";
import type { HermesOptions } from "./engines/hermes.js";
import { hermesPin } from "./engines/pin.js";
import { endJobAllow } from "./engines/approvals.js";
import { expiredNotice, onExpired, onExpiryChange, onSignInChange, serviceName, signInSentence, withExpiry } from "./engines/signins.js";
import { helperWatch } from "./engines/helper.js";
import { setFreshNightTeam } from "./engines/fresh-night.js";
import { setTaskSwitch } from "../broker/broker.js";
import { ownersOwnRequest } from "./toolbox/turns.js";
import type { TurnCtx } from "../brain/turn.js";
import { getSettings } from "../store/settings.js";
import { audit, logConversation } from "../store/log.js";
import { uptime } from "node:os";
import { toolboxAccess } from "./toolbox/access.js";
import { startToolbox, wslHostAddress, hermesMcpServers, ALL_SERVERS, beginBotTurn, endBotTurn, botTurn, noteBuiltinTool } from "./toolbox/index.js";
import { createTurns, type Ask, type TurnResult } from "./turns/index.js";
import { deepChoice, turnChoice } from "./turns/effort.js";
import { sentPictures, picturesGiven } from "./turns/pictures.js";

/** The engine version this app is set up and checked against: read from box/install-hermes.sh, which installs exactly
 *  this one (engines/pin.ts). */
const HERMES_VERSION = hermesPin().version;
import { bus } from "../events.js";
import { rowsOf, rewriteRow } from "./rows.js";
import { adequacyClaim, RESAY, withoutClaimSentences } from "../brain/claims.js";
import { setTaskRunner, onSteer, workDoing, workLimits, turnFinished, type TaskSpec } from "../brain/tasks.js";
import { WORK_GO } from "../brain/rules.js";
import { addUsage } from "./turns/usage.js";
import { LimitStop, turnRecorder } from "./turns/record.js";
import { ourToolName } from "./toolbox/config.js";
import { toolsListing } from "./toolbox/core.js";
import { limitSentence } from "../brain/limit.js";
import { progressLabel } from "../brain/brain.js";
import { db } from "../store/db.js";
import { startJob, finishJob, failJob } from "../store/jobs.js";
import { queueNotification, deliverDue } from "../proactive/notify.js";
import { connectScreens, type ScreenGuardClient } from "./screens/index.js";
import { Computers } from "./screens/service.js";
import { fenceApplied } from "./screens/computer.js";
import { setProactiveRunner } from "../proactive/runner.js";
import { teamProactive } from "./proactive.js";
import { installLooks } from "./toolbox/looks.js";
import { installHomeOrders } from "../home/orders.js";
import { PageHolds } from "./holds/page-hold.js";
import { ownerControl, forgetPasses } from "./holds/passes.js";
import { installLogins } from "../logins/service.js";
import { twinName, twinSecret, separateWork, workLane, conversationLane, laneKey, type TurnLane } from "./toolbox/lanes.js";
import { wireFinds, voiceOn } from "./finds/wiring.js";
import { installCompany } from "../company/index.js";
import { installSpaces } from "../spaces/index.js";
import { signInCheck } from "./engines/signin-check.js";
import { devAllows } from "../dev.js";
import { installWebLevel } from "../web/index.js";
import { createQuietTurns } from "./turns/quiet.js";
import { updateState } from "../updates/check.js";
import { problemsThisWeek } from "../store/problems.js";
import { onModelRefused, refusedWords } from "../guest/openaiModels.js";
/** How many problems the bots reported this week, for the desktop's quiet line; never a reason for the state to fail. */
const weekProblems = () => { try { return problemsThisWeek(); } catch { return 0; } };
import { installBringIn } from "../drawings/bringIn.js";
import { installPc } from "./pc/access.js";
import { needEvents, waitingNeeds } from "./needs.js";
import { mayHaveAccess } from "./pc/routes.js";
import { CLOSED_WORDS } from "./pc/words.js";
import { withoutMedia } from "./turns/media.js";

/** How long the clean-up of trial copies leaves one alone after its removal left the safety switch looking shut. */
const TRIAL_REST_MS = 60_000;
/** The address the bots' space reaches the PC by, when it is missing at the start (lookForLink): how often it is looked
 *  for again (cheap: the PC's own list of addresses), the gaps before the safety switch is asked to start the space
 *  (the address may come only once the space runs; each ask can run the switch's start checks, so they spread out),
 *  and how long before he is told that restarting Tavi should fix it. */
const LINK_LOOK_MS = 5_000, LINK_ASK_GAPS = [60_000, 5 * 60_000, 15 * 60_000], LINK_LONG_MS = 10 * 60_000;

/** What he is told while a bot can't start because that address is still being looked for: plain and true, with no
 *  machinery. pcRestarted: the PC itself had only just started when it was missed. */
export function notReadyWords(name: string, o: { waitedMs: number; pcRestarted: boolean }): string {
  if (o.waitedMs < LINK_LONG_MS) return `${name} isn't ready yet. ${o.pcRestarted ? "The PC restarted, and I'm" : "I'm"} still starting the bots. Try again in a minute.`;
  return `${name} still isn't ready. ${o.pcRestarted ? "The PC restarted, and I haven't been able to start the bots since." : "I haven't been able to start the bots."} Restarting Tavi should fix it.`;
}

export const publicBot = ({ box: _box, ...bot }: Bot) => bot;
export type HqCall = { type: "hq_call"; bot: string };
export function safetyOf(state?: GuardState): HqSafety {
  return { level: state?.level ?? "walled", until: state?.until ?? null, pinSet: state?.pinSet ?? false,
    ownerUbuntuRunning: state?.ownerUbuntuRunning ?? false };
}
export type HqOptions = {
  guard?: GuardClient;
  /** undefined: looked up (linkLookup), and looked for again while missing; null: off on purpose, never looked for. */
  toolboxHost?: string | null;
  /** Tests' own look-up (toolbox/config.ts wslHostAddress otherwise) and gaps, in ms: between looks, between asks. */
  linkLookup?: { address?: () => string | null; everyMs?: number; askEveryMs?: number };
  toolboxPort?: number;
  hermes?: Omit<HermesOptions, "guard">;
  engine?: Engine;
  chat?: Engine;
  screenGuard?: ScreenGuardClient;
  screenReady?: (bot: Bot) => Promise<void>;
  /** The quiet sign-in check's own timing (engines/signin-check.ts): on in the real app, off in tests and practice unless
   *  a test turns it on. A test can always run a check itself (signinCheck.run). */
  signInChecks?: boolean;
  /** The page hold on each bot's browser (holds/page-hold.ts): on in the real app, off in tests and practice unless asked
   *  for (it links to the browsers on this PC's screen ports, which in a test could be the live bots'). */
  pageHolds?: boolean;
};

// Hold answer words until the strength check has passed, including words meant for speech.
// This wrapper is shared by the conversation and work queues, whichever engine is selected.
export function checkedEngine(engine: Engine): Engine {
  return { kind: engine.kind, ready: (bot) => engine.ready(bot), async run(bot, input, on, signal) {
    let done: Extract<EngineEvent, { type: "done" }> | undefined;
    let failed = false;
    const take = (e: EngineEvent) => {
      // (held back until the check below; passed on only as a draft, which is never shown, for a call's answer said as it
      // is written: AsWritten says no sentence that could be a claim)
      if (e.type === "text") { on({ type: "draft", delta: e.delta }); return; }
      if (e.type === "done") { done = e; return; }
      if (e.type === "failed") failed = true;
      on(e);
    };
    await engine.run(bot, input, take, signal);
    if (signal.aborted || failed || !done) return;
    const first = done;
    const claim = adequacyClaim(first.text);
    if (claim) {
      done = undefined;
      // The second answer gets the same conversation and toolbox turn, once only.
      await engine.run(bot, { ...input, text: RESAY(claim) }, (e) => {
        if (e.type === "done") done = e;
        else if (e.type !== "text" && e.type !== "failed") on(e);
      }, signal).catch(() => undefined);
      done ??= first;
    }
    if (signal.aborted) return;
    const answer = done as Extract<EngineEvent, { type: "done" }>;
    const text = adequacyClaim(answer.text) ? withoutClaimSentences(answer.text) : answer.text;
    on({ type: "text", delta: text });
    on({ ...answer, text });
  } };
}

/**
 * A piece of work is asked to end with what to say and the facts behind it (the built-in brain returns those as two
 * fields). A Hermes bot writes them as plain text, "Spoken: … Facts: …", and all of it was shown to the owner. Only the
 * part meant to be said is his answer.
 */
/** Why a bot's computer did not start, for the log only: our own short reasons, never a request's words. */
function whyNot(bot: string, why: unknown) {
  const text = why instanceof Error ? why.message : typeof why === "string" ? why : "no reason given";
  console.warn(`[computer] ${bot}: ${text.replace(/\s+/g, " ").slice(0, 200)}`);
}
export function saidPart(text: string): string {
  const lower = text.toLowerCase();
  const start = lower.search(/^[\s*]*spoken[\s*]*:/);
  if (start < 0) return text.trim();
  const from = text.indexOf(":", start) + 1;
  const facts = lower.slice(from).search(/[\s*]facts[\s*]*:/);
  return text.slice(from, facts < 0 ? undefined : from + facts).replace(/^[\s*]+|[\s*]+$/g, "");
}
type WorkRun = { bot: string; computer: boolean; spec: TaskSpec; controller: AbortController; test: boolean; messages: string[]; total: number; done: Promise<void>; started: boolean; doing: string | null; since: string; steps: number };
type BotTurn = Parameters<typeof beginBotTurn>[1] & { given_items?: string[]; question?: boolean };
type ManagedTurn = { job?: string; signal?: AbortSignal; brief?: string; background?: boolean; bot?: string; text?: string; title?: string; test?: boolean; firstSeq?: number; given_items?: string[]; event?: (e: EngineEvent) => void };
/**
 * The request's details as the bot is given them. The line that names his photos ("Sent with this message: photo doc_…
 * (look with view_file).") goes when every one of them is attached to this very message as a picture, named there
 * (turns/pictures.ts: "Attached to this message as a picture: [doc_…] a photo …"); a line that names a sketch carries its
 * sizes in words and stays. Nothing left: no details at all.
 */
export function detailsFor(details: string | undefined, instructions: string): string {
  if (!details) return "";
  const at = instructions.lastIndexOf("Attached to this message as ");
  const attached = at >= 0 ? instructions.slice(at) : "";
  const out = details.replace(/(^|\n\n)Sent with this message: photos? ([^;\n]+?) \(look with view_file\)\.(?=\n\n|$)/, (line, _gap: string, ids: string) =>
    attached && ids.split(", ").every((id) => attached.includes(`[${id}]`)) ? "" : line);
  return out.trim();
}

export class Hq extends EventEmitter {
  readonly guard: GuardClient;
  readonly hermes: HermesEngine;
  readonly computers: Computers;
  /** Holds order presses and typed passwords and card numbers in the bots' browsers (18 December 2026). */
  readonly pageHolds?: PageHolds;
  private screens?: ReturnType<typeof connectScreens>;
  readonly turns: ReturnType<typeof createTurns> & { work: (bot: string, spec: TaskSpec, signal?: AbortSignal) => Promise<void> };
  private toolbox?: Awaited<ReturnType<typeof startToolbox>>;
  private sockets = new Set<WebSocket>();
  private offGuard: () => void;
  private seenAt = -Infinity;
  private state?: GuardState;
  private starting = new Set<string>();
  private pendingBots = new Map<string, Bot>();
  private closed = false;
  private stopped = false;
  private turnBots = new Map<string, { bot: string; test: boolean; given_items?: string[] }>();
  private workRuns = new Map<string, WorkRun>();
  private workTails = new Map<string, Promise<void>>();
  readonly quietTurns: ReturnType<typeof createQuietTurns>;
  private busyBots = new Set<string>();
  private chatLanes = new Map<string, TurnLane>();
  private pendingComputers = new Map<string, boolean>();
  private engineStops = new Set<AbortController>();
  private changed = new EventEmitter();
  private hermesSetup: HermesOptions;
  private offTeam?: () => void;
  private offLooks: () => void;
  private offHome: () => void;
  private offWays: () => void;
  private offModels: () => void;
  private offExpired: () => void;
  /** The quiet sign-in check (engines/signin-check.ts). Runs by itself only in the real app (not in tests or practice). */
  readonly signinCheck: ReturnType<typeof signInCheck>;
  /** Sets bots with a computer up again when his OpenAI sign-in changes their coding helper (engines/helper.ts). */
  private helpers: ReturnType<typeof helperWatch>;
  private offSignIns: () => void;
  private get signinChecksOn() { return this.options.signInChecks ?? (process.env.LH_V3 === "1" && devAllows("SCHEDULER")); }
  private offLogins: () => void;
  private offProactive?: () => void;
  private offFreshNight?: () => void;
  private offFinds?: () => Promise<void>;
  private offWatches?: () => Promise<void>;
  /** The company line's loop (src/company): only when this Tavi is on one. */
  private offCompany?: () => Promise<void>;
  /** Shared workspaces (src/spaces): the sync program and the looks run only while he is in one. */
  private offSpaces?: () => Promise<void>;
  private offWeb?: () => void;
  private offBringIn?: () => void;
  private pc?: ReturnType<typeof installPc>;
  private offNeeds?: () => void;
  private booted = false;
  private spaceReady?: Promise<void>;
  private setups = new Map<string, Promise<void>>();
  private managed = new Map<string, ManagedTurn>();
  private testJobs = new Map<string, { bot: string; generation: number; owner?: string; shownGeneration?: number; until: number; timer?: ReturnType<typeof setTimeout> }>();
  /** Trials running now, and the trial copies (try-…) they are using: the clean-up of leftovers keeps away from both. */
  private trialsRunning = 0;
  private trialCopies = new Set<string>();
  private clearing?: Promise<void>;
  private clearAgain = false;
  /** When a trial copy's removal last left the safety switch looking shut. The clean-up leaves that copy alone for
   *  TRIAL_REST_MS, then tries it again at the next start or opening. */
  private trialRemovalFailed = new Map<string, number>();

  constructor(readonly options: HqOptions = {}) {
    super();
    this.offLooks = installLooks({ changed: bot => { this.botsChanged(); void this.ensure(bot); } });
    this.guard = options.guard ?? new GuardClient();
    connectionsService().safety(() => !this.closed && !this.stopped && this.guard.level() === "open");
    this.offWays = installWays(this.guard);
    // OpenAI refused a model it no longer offers on his plan (src/guest/openaiModels.ts, once for each name): one line in
    // the lead's conversation saying what happened and what is used now, and every bot's engine settings written again
    // with the model offered (they take effect when every bot is quiet, as for any settings change).
    this.offModels = onModelRefused((heard) => {
      if (this.closed) return;
      const lead = leadBot();
      if (lead) this.turns.post(lead.id, { kind: "message", from: "system", text: refusedWords(heard.model, heard.instead) });
      // (a bot with a computer names an OpenAI model for its coding helper too: engines/helper.ts)
      for (const bot of this.members()) if (bot.computer || [bot.primary, ...bot.fallbacks].some((c) => c.provider === "openai-codex")) void this.ensure(bot);
    });
    // A subscription's sign-in was found expired (engines/signins.ts, once for each expiry, by the turn that found it): one
    // notice in that bot's conversation with the sign-in button, when another subscription answered in its place (with
    // none, that turn's own notice says it: turns/index.ts), and the same once to his phone, the way anything that needs
    // him goes (proactive/notify.ts: a push, and on a call said once when he isn't mid-sentence). Nothing more each turn.
    this.offExpired = onExpired((found) => {
      if (this.closed) return;
      const text = found.answering ? expiredNotice(found.botName, found.provider, found.answering) : signInSentence(found.botName, found.provider);
      // (found by the quiet check with nothing else to answer with: no turn of his says it, so this notice does)
      if (found.answering || found.by === "check") this.turns.post(found.bot, { kind: "notice", tone: "warn", action: "sign_in", text });
      try {
        queueNotification({ title: `${serviceName(found.provider)}'s sign-in has expired`, spoken: text, priority: "normal", source: `sign-in:${found.provider}` });
        void deliverDue(new Date()).catch(() => undefined);
      } catch { /* the notice in the conversation and the Subscriptions page still say it */ }
    });
    // (found or forgotten: every bot's engine line, and with it the apps' Subscriptions, shows it at once)
    // (and forgotten by a finished turn, which is not proof, or by a sign-in's end: the quiet check looks again soon)
    const offFound = this.offExpired, offChange = onExpiryChange((change) => {
      if (this.closed) return;
      for (const member of this.members()) void this.engineState(member).then((engine) => this.publish({ type: "hq_engine", bot: member.id, engine }), () => undefined);
      if (!change.marked && (change.how === "turn" || change.how === "sign-in") && this.signinChecksOn) this.signinCheck.soon();
      // (a new expiry of OpenAI's sign-in moves the coding helper to the bot's own model; a finished turn's clearing is no
      // proof and changes nothing here, and a sign-in or sign-out comes through onSignInChange below)
      if (change.provider === "openai-codex" && change.marked) this.helpers.changed();
    });
    this.helpers = helperWatch({
      quiet: () => this.teamQuiet(),
      stale: () => this.hermes.staleHelpers(this.members().filter((b) => b.engine === "hermes" && b.computer)),
      apply: (bot) => { const now = getBot(bot.id); if (now && !this.closed && !this.stopped) void this.ensure(now); },
    });
    this.offSignIns = onSignInChange((provider) => { if (provider === "openai-codex" && !this.closed) this.helpers.changed(); });
    this.signinCheck = signInCheck({
      bots: () => this.members().filter((b) => b.engine === "hermes"),
      signedIn: () => this.hermes.signedIn(),
      check: (bot, choice, ms) => this.hermes.checkSignIn(bot, choice, ms),
      quiet: () => this.teamQuiet(),
    });
    this.offExpired = () => { offFound(); offChange(); };
    this.offLogins = installLogins(this.guard);
    this.offHome = installHomeOrders((bot, origin) => {
      if (this.closed || this.stopped || this.guard.level() !== "open") return false;
      // The app's words on his tap (byApp): still the request his tap made, never his own words for his PC.
      try { this.ask(bot, { text: "Place the grocery order I just approved.", via: "typed", origin, byApp: true }); return true; }
      catch { return false; }
    });
    const guard = this.guard;
    this.pageHolds = (options.pageHolds ?? (process.env.LH_V3 === "1" && devAllows("BROWSER"))) ? new PageHolds() : undefined;
    this.computers = new Computers(guard, (bot, computer) => {
      if (!computer.has || computer.state === "error" || computer.state === "stopped") this.screens?.invalidate(bot);
      // The page hold links to a ready computer's browser and lets go of one that stopped; while he has the screen,
      // nothing in it is held.
      const held = getBot(bot);
      if (held && computer.has && computer.state === "ready") this.pageHolds?.watch(held); else this.pageHolds?.unwatch(bot);
      if (!computer.has) forgetPasses(bot); else ownerControl(bot, computer.controlledBy === "owner");
      this.publish({ type: "hq_computer", bot, computer });
    }, options.screenGuard, options.screenReady);
    this.hermesSetup = { ...options.hermes, guard: new Proxy(guard, { get: (target, key) => {
      if (key === "makeTeam") return async () => { await this.waitForSpace(); return guard.makeTeam(); };
      if (key === "writeBotFile") return async (id: string, name: Parameters<GuardClient["writeBotFile"]>[1], content: string) => {
        await guard.writeBotFile(id, name, content);
        if (name === "config.yaml") await this.computers.start(id);
      };
      if (key === "startProcess") return async (user: string, kind?: string) => {
        if (user === "lh-team") await this.computers.start();
        return guard.startProcess(user, kind);
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    } }),
      busy: () => this.busyBots.size > 0,
      computer: (bot) => this.computers.prepare(bot),
      computerFenced: async (user) => {
        const applied = await fenceApplied((u) => this.computers.screens.fence(u), user);
        if (!applied) { const bot = getBot(user.slice(4)); if (bot) this.computers.error(bot, "The checks between bots have not passed. Its computer tools are off."); }
        return applied;
      },
      computerStop: (bot) => this.computers.stop(bot),
      hermesMcpServers, allServers: ALL_SERVERS };
    this.hermes = new HermesEngine(this.hermesSetup);
    const builtin = (bot: Bot) => this.builtinFor(bot);
    const chat = checkedEngine(options.chat ?? new BuiltinEngine({ guard: this.guard, chatOnly: true }));
    const chosen = new Map<Engine, Engine>();
    const wrap = (engine: Engine) => {
      let safe = chosen.get(engine);
      if (!safe) { safe = checkedEngine(engine); chosen.set(engine, safe); }
      return safe;
    };
    const base = createTurns({
      engineFor: (bot) => {
        const engine = wrap(options.engine ?? (bot.engine === "hermes" ? this.hermes : builtin(bot)));
        return { kind: engine.kind, ready: async (b) => {
          if (b.engine === "hermes") this.ensure(b);
          return engine.ready(b);
        }, run: async (b, input, on, signal) => {
          const job = this.pendingTurns.get(b.id)?.job_id;
          if (job && this.cancelled.has(job)) { on({ type: "failed", reason: "stopped", message: "Stopped." }); return; }
          const details = job ? this.requestContext.get(job) : undefined;
          const managed = job ? this.managed.get(job) : undefined;
          const stop = new AbortController(); this.engineStops.add(stop);
          const together = AbortSignal.any([signal, stop.signal, ...(managed?.signal ? [managed.signal] : [])]);
          try {
            await this.setups.get(b.id);
            const current = getBot(b.id);
            if (current) { b = { ...b, computer: current.computer, primary: current.primary, fallbacks: current.fallbacks }; input = { ...input, choice: current.primary }; }
            // How hard it thinks (turns/effort.ts), from the bot as it is now: his own line thinks at medium at most with
            // conversation.quick_thinking on, and at the most it can when the line asks to think harder; work taken away,
            // hand-overs and routines keep the bot's own effort.
            if (current && !managed) input = { ...input, choice: turnChoice(current, { own: input.own, deeper: input.deeper }) };
            const lane = conversationLane(b, [...this.workRuns.values()].some((r) => r.bot === b.id));
            this.chatLanes.set(b.id, lane);
            if (lane === "work") this.quietTurns.stop(b.id);
            // (The recent conversation and the current work are in the turn's own instructions, once: turns/index.ts. Until
            // 11 December they were added here a second time, in every step.)
            input = { ...input, lane, instructions: input.instructions +
              (lane === "work" && b.computer ? "\nYour computer is busy with the running job. You have no computer tools here; offer to wait for that job or stop it first." : "") };
            // One record per engine turn (turns/record.ts), in the lane it belongs to.
            const pending = this.pendingTurns.get(b.id);
            const record = turnRecorder({ bot: b.id, choice: input.choice, test: !!pending?.test, ref: managed?.job ?? job ?? null,
              lane: pending?.question ? "question" : managed?.brief ? "hand-over" : managed?.background || pending?.background ? "routine" : "chat" });
            let ran = false;
            const given = detailsFor(details, input.instructions);
            await this.withBot(b.id, together, () => { ran = true; return engine.run(b, { ...input,
              ...(managed?.background ? { conversation: `lh-${b.id}-routine-${managed.job}`, instructions: input.instructions + "\nThis is separate scheduled work. Return the requested decision." } :
                managed?.brief ? { conversation: `lh-${b.id}-brief-${managed.job}`, instructions: "This is a separate job from another bot. Use only this brief and your job card.\n" + managed.brief } :
                // (longer work is said once, in the standing words: engines/standing.ts START_WORK; until 18 December the
                // brain's own rule was added here on every conversation turn as well)
                { instructions: input.instructions + (given ? `\n\nDetails supplied with this request:\n${given}` : "") }),
            }, (event) => { record.event(event); managed?.event?.(event); on(event); }, together); },
              managed?.job && !managed.background ? { ...this.pendingTurns.get(b.id)!, job_id: managed.job, given_items: managed.given_items } : undefined, lane);
            if (ran) record.end(together);
            if (together.aborted) on({ type: "failed", reason: "stopped", message: "Stopped." });
          } finally { this.chatLanes.delete(b.id); this.engineStops.delete(stop); }
        } };
      },
      chatOnlyEngine: () => ({ kind: chat.kind, ready: (b) => chat.ready(b), run: async (b, input, on, signal) => {
        const job = this.pendingTurns.get(b.id)?.job_id;
        if (job && this.managed.has(job)) { on({ type: "failed", reason: "stopped", message: "Stopped by the safety switch." }); return; }
        const stop = new AbortController(); this.engineStops.add(stop);
        try { await chat.run(b, input, on, AbortSignal.any([signal, stop.signal])); }
        finally { this.engineStops.delete(stop); }
      } }), getBot: (id) => getBot(id) ?? null,
      level: () => this.stopped ? "killed" : this.guard.level(),
      // The queue reserves the toolbox before it calls run. Work uses this same lock.
      beginBotTurn: (id, t) => {
        this.turnBots.set(t.job_id!, { bot: id, test: t.test, given_items: t.given_items });
        // The engine starts the context after it has obtained the bot's lock.
        this.pendingTurns.set(id, t);
        return null;
      },
      endBotTurn: (id) => { this.pendingTurns.delete(id); },
      noteBuiltinTool: (id, name) => noteBuiltinTool(id, name, this.chatLanes.get(id) ?? "chat"),
      notStartable: (bot) => this.notStartable(bot),
      sentPictures, picturesGiven,
      stopWork: (id) => { this.quietTurns.stop(id); for (const run of this.workRuns.values()) if (run.bot === id) run.controller.abort(); },
    });
    this.turns = Object.assign(base, { work: (bot: string, spec: TaskSpec, signal?: AbortSignal) => this.work(bot, spec, signal) });
    this.quietTurns = createQuietTurns({
      available: (bot) => !this.closed && !this.stopped && this.guard.level() === "open" && separateWork(bot)
        && !this.busyBots.has(laneKey(bot.id, "work")) && this.chatLanes.get(bot.id) !== "work"
        && (bot.computer ? ![...this.workRuns.values()].some((r) => r.bot === bot.id) || !this.pendingTurns.has(bot.id) && !base.live(bot.id).queued : !this.workTails.has(bot.id)
          && ![...this.workRuns.values()].some((r) => r.bot === bot.id)),
      engine: (bot) => options.engine ?? (bot.engine === "hermes" ? this.hermes : builtin(bot)),
      context: (bot, text) => base.quietInstructions(bot, text),
      run: async (bot, signal, body, request) => {
        await this.setups.get(bot.id);
        await this.withBot(bot.id, signal, body, {
          job_id: request.id, origin: null, background: true, test: request.test, unasked: true,
        }, "work");
      },
      turn: (bot) => botTurn(bot.id, "work"),
      live: (id) => base.live(id), show: (id, work) => base.workState(id, work),
    });
    this.screens = connectScreens(this.turns, guard, { screens: this.computers.screens, control: (id, on) => this.computers.control(id, on), computer: id => this.computer(id) });
    // After each browser step, the page the bot is working on comes to the front of its screen (see the guard's showTab).
    const lastShown = new Map<string, number>();
    base.on("row", (row) => {
      if (row.body.kind !== "step" || row.body.state === "running" || !row.body.tool.startsWith("browser_")) return;
      const bot = getBot(row.bot);
      if (!bot?.computer || !bot.box.user || this.closed || this.stopped || this.guard.level() !== "open" || this.computers.get(bot).controlledBy) return;
      const now = Date.now();
      if (now - (lastShown.get(bot.id) ?? 0) < 1500) return;
      lastShown.set(bot.id, now);
      const user = bot.box.user;
      void Promise.resolve().then(() => this.computers.screens.showTab(user)).catch(() => {});
    });
    base.on("row", (row) => {
      if (!isActive(row.bot)) return;
      const routine = [...this.managed.entries()].find(([job, m]) => m.background && m.bot === row.bot &&
        (this.pendingTurns.get(row.bot)?.job_id === job || (m.firstSeq !== undefined && row.seq >= m.firstSeq) ||
          (row.body.kind === "message" && row.body.from === "system" && row.body.text === m.text)));
      if (routine && row.body.kind === "message") {
        if (row.body.streaming) return;
        const [job, m] = routine;
        m.firstSeq ??= row.seq;
        let text = m.title ?? "Scheduled work";
        if (row.body.from === "bot") {
          try { const answer = JSON.parse(row.body.text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")); text = typeof answer.spoken === "string" ? answer.spoken : "The routine did not return an answer."; }
          catch { text = "The routine did not return a usable answer."; }
        }
        row = rewriteRow(row.bot, row.generation, row.seq, { ...row.body, text }, { test: !!m.test, scope: job });
      }
      this.publish({ type: "hq_row", row });
    });
    base.on("row-dropped", ({ bot, generation, seq }) => { if (isActive(bot)) this.publish({ type: "hq_row_dropped", bot, generation, seq }); });
    base.on("live", (live) => { if (isActive(live.bot)) this.publish({ type: "hq_live", live }); });
    base.on("turn-ended", (e) => {
      turnFinished(e.job_id, null); this.changed.emit("free");
      this.requestContext.delete(e.job_id); this.cancelled.delete(e.job_id);
      this.managed.delete(e.job_id);
      const test = this.testJobs.get(e.job_id);
      if (test) {
        test.until = Date.now() + 10 * 60_000;
        test.timer = setTimeout(() => this.testJobs.delete(e.job_id), 10 * 60_000); test.timer.unref();
      }
      if (this.turnBots.size > 100) this.turnBots.delete(this.turnBots.keys().next().value!);
      this.applyWaitingComputers();
    });
    this.changed.on("free", () => this.applyWaitingComputers());
    this.offGuard = this.guard.events((event) => {
      if (event.event === "proc") this.computers.process(event.data);
      this.computers.refresh(this.members());
      if (event.event === "initialized" && this.booted && this.guard.level() === "open") {
        for (const bot of this.members()) void this.ensure(bot);
      }
      if (event.event === "level") {
        const level = this.guard.level();
        base.levelChanged(level);
        if (level !== "open") for (const run of this.workRuns.values()) run.controller.abort();
        if (level !== "open") for (const bot of this.members()) this.quietTurns.stop(bot.id);
        this.publish({ type: "hq_safety", safety: { ...safetyOf(this.state), level } });
        void this.refreshSafety();
        if (level === "open" && this.booted) { for (const bot of this.members()) void this.ensure(bot); void this.clearTrialLeftovers(); }
        if (level === "open") this.applyWaitingComputers();
      }
    });
  }
  private pendingTurns = new Map<string, BotTurn>();
  private requestContext = new Map<string, string>();
  private cancelled = new Set<string>();
  private builtinEngines = new Map<string, Engine>();
  private builtinFor(bot: Bot) {
    let engine = this.builtinEngines.get(bot.id);
    if (!engine) {
      engine = new BuiltinEngine({ guard: this.guard, ask: async (request, options) => {
        const ctx = botTurn(bot.id);
        return (await import("../brain/brain.js")).think(standingFor(bot) + "\n\n" + request, { ...options, test: ctx?.test ?? true, turn: ctx?.turn });
      } });
      this.builtinEngines.set(bot.id, engine);
    }
    return engine;
  }
  async start() {
    seedTeam();
    // His yes for the whole task on Tavi's own cards holds only while the safety switch is open (broker.ts TaskWide).
    setTaskSwitch(() => this.guard.level() === "open");
    // Drawings a bot brought in and the owner had not answered before a restart are removed now (drawings/bringIn.ts).
    // A result that arrives after the bot's request has ended goes into its conversation as a short line.
    this.offBringIn = installBringIn({
      post: (bot, text) => { if (!this.closed) this.turns.post(bot, { kind: "notice", tone: "info", text }); },
      level: () => this.closed || this.stopped ? "killed" : this.guard.level(),
    });
    this.installPc();
    // What waits for his tap from any bot (hq/needs.ts): the "needs you" layer on both apps, and its pulse when he spoke on
    // a call and the card stays.
    const needs = () => { if (!this.closed) this.publish({ type: "hq_needs", needs: waitingNeeds() }); };
    const pulse = () => { if (!this.closed) this.publish({ type: "hq_needs_pulse" }); };
    needEvents.on("changed", needs); needEvents.on("pulse", pulse);
    this.offNeeds = () => { needEvents.off("changed", needs); needEvents.off("pulse", pulse); };
    await this.guard.state().then((s) => { this.state = s; }).catch(() => undefined);
    const lookedUp = this.options.toolboxHost === undefined;
    const host = lookedUp ? this.linkAddress() : this.options.toolboxHost;
    const opened = !!host && await this.openToolbox(host);
    // A looked-up address missing (straight after a Windows restart), or one the toolbox could not open on yet, is
    // looked for again for as long as Tavi runs (lookForLink). null is off on purpose: never looked for.
    if (!opened && lookedUp) this.lookForLink(host ? "could_not_open" : "missing");
    else if (!opened) console.warn(host ? "The bots' toolbox could not open. The team cannot use tools yet." : "The Linux space is off, so the bots' toolbox is off.");
    this.offTeam = installTeam({
      isActive,
      makeBot: async ({ trialOnly: _trial, card, ...input }) => {
        // The owner has approved this exact card, including any named information.
        const bot = createBot({ ...input, ...(card && !dangerousThree(card) ? { card } : {}) });
        trialOnly(bot.id, true);
        if (card && dangerousThree(card)) saveCard(bot.id, card, "owner", "Approved first job card.", { acknowledgedRisk: true });
        await this.ensure(getBot(bot.id)!);
        return getBot(bot.id)!;
      },
      activateBot: async (id) => {
        if (this.closed || this.stopped) throw new Error("The team is stopped.");
        const card = currentCard(id);
        if (card) updateBot(id, { role: card.purpose.slice(0, 500) });
        trialOnly(id, false); this.turns.live(id); this.botsChanged();
        await this.ensure(getBot(id)!);
      },
      runTrial: (input) => this.runTrial(input),
      startHandOver: (input) => this.startHandOver(input),
      askBot: (input) => {
        if (this.closed || this.stopped || !isActive(input.to)) throw new Error("That bot is not live on the team.");
        return this.turns.askBot(input);
      },
      message: (bot, text, o) => { if (!this.closed && !this.stopped) this.ask(bot, { text, via: "bot", from: "other-bot", who: "Team", origin: null, ...(o?.unasked ? { unasked: true } : {}) }); },
      // A line in the bot's own conversation, read with its next turn: a handed-over job it was doing stopped at a limit.
      note: (bot, text) => { if (!this.closed && getBot(bot)) this.turns.post(bot, { kind: "message", from: "system", text }); },
      askOwner: async ({ bot, question, why, unasked }) => {
        this.publish({ type: "hq_question", bot, question, why });
        const lead = leadBot();
        if (lead) this.ask(lead.id, { text: `${getBot(bot)?.name ?? bot} asks: ${question}\nWhy: ${why}`, via: "bot", from: "other-bot", who: getBot(bot)?.name, origin: null, ...(unasked ? { unasked: true } : {}) });
      },
      live: (id) => { const live = this.turns.live(id); return { busy: live.state !== "idle", queued: live.queued }; },
      engineOptions: () => this.engineOptions(),
      // The model and effort travel on each request. A settings-only change needs no gateway restart.
      engineChanged: async () => { this.botsChanged(); },
      computerChanged: (id, on) => this.setComputer(id, on),
    });
    this.booted = true;
    for (const bot of this.members()) { this.turns.live(bot.id); void this.ensure(bot); }
    // Trial copies an earlier run could not remove (never blocks the start: each is tried in the background).
    void this.clearTrialLeftovers();
    setTaskRunner((spec, signal) => {
      const from = spec.fromTurn ? this.turnBots.get(spec.fromTurn) : undefined;
      return this.turns.work(from?.bot ?? leadBot()!.id, spec, signal);
    });
    if (process.env.LH_V3 === "1") {
      this.offProactive = setProactiveRunner(teamProactive(this));
      // Each night, a fresh engine session for each bot's main conversation once the team is quiet (engines/fresh-night.ts).
      this.offFreshNight = setFreshNightTeam({ quiet: () => this.teamQuiet(true), bots: () => this.members().filter((b) => b.engine === "hermes") });
      this.offWeb = installWebLevel(() => this.closed || this.stopped ? "killed" : this.guard.level());
      this.offFinds = wireFinds(this, () => this.closed || this.stopped ? "killed" : this.guard.level());
      this.offWatches = wireWatches(this, this.options.chat);
      // Colleagues' messages on the company line, into the lead's conversation word for word (src/company). Off, and so
      // nothing at all, unless the company.line setting names the line and this person.
      const company = installCompany({ lead: () => this.closed || this.stopped ? undefined : leadBot(), post: (bot, body) => this.closed ? null : this.turns.post(bot, body) });
      if (company.on) this.offCompany = company.close;
      // Shared workspaces with people who have their own Tavi (src/spaces). With none, nothing runs and nothing is reached;
      // making or joining one starts the sync program, which stops with Tavi.
      try {
        const spaces = installSpaces({ lead: () => this.closed || this.stopped ? undefined : leadBot(), post: (bot, body) => this.closed ? null : this.turns.post(bot, body) });
        this.offSpaces = spaces.close;
      } catch (error) { console.warn(`[spaces] Shared workspaces could not start: ${error instanceof Error ? error.message : String(error)}`); }
    }
    return this;
  }
  /**
   * Access to his PC (src/hq/pc): the real switch, in memory only, so a restart starts closed. It closes itself when the
   * safety switch leaves open (its own listener on the guard's events, beside the one above) and tells both apps.
   */
  private installPc() {
    let publishing = false;
    this.pc = installPc({
      level: () => this.closed || this.stopped ? "killed" : this.guard.level(),
      onLevel: (fn) => this.guard.events((event) => { if (event.event === "level") fn(); }),
      allowed: mayHaveAccess,
      pinSet: () => safetyOf(this.state).pinSet,
      name: (bot) => getBot(bot)?.name ?? "The bot",
      // Lasting the task: his own requests running now for this bot (access.ts stillFinishing).
      ownTasks: (bot) => (["chat", "work"] as const).map((lane) => botTurn(bot, lane)).filter((ctx): ctx is TurnCtx => !!ctx && !ctx.test && ownersOwnRequest(ctx)),
      changed: () => {
        if (publishing) return;
        publishing = true;
        queueMicrotask(() => { publishing = false; if (!this.closed && this.pc) this.publish({ type: "hq_access", access: this.pc.switch.view() }); });
      },
      notice: (bot, text) => { if (!this.closed) try { this.turns.post(bot, { kind: "notice", tone: "info", text }); } catch { /* the band still shows it */ } },
      closed: (g, why) => {
        if (!this.closed && why !== "replaced") try { this.turns.post(g.bot, { kind: "notice", tone: "info", text: `Access to your PC closed: ${CLOSED_WORDS[why].toLowerCase()}.` }); } catch { /* as above */ }
        // The safety switch keeps its own record of opening and closing.
        void import("./api.js").then((api) => api.guardRequest("/access", "POST", { action: "close", bot: g.bot, why }, { baseUrl: this.guard.baseUrl })).catch(() => undefined);
      },
    });
  }
  private hermesAddress?: string;
  /** The bots' toolbox on the address their space reaches the PC by, and everything a start sets from it. False when it
   *  could not open, or Tavi stopped meanwhile (then it is closed again). */
  private async openToolbox(host: string): Promise<boolean> {
    let toolbox: Awaited<ReturnType<typeof startToolbox>>;
    try {
      toolbox = await startToolbox({ host, port: this.options.toolboxPort ?? 3090,
        // (a work twin keeps its key while its bot is on the team, so the right key for a twin not in use is told
        // apart from a wrong one: toolbox/access.ts)
        tokenFor: (id) => toolboxAccess(id).token,
        resolveAddress: (id) => { const target = this.toolboxTarget(id); return target ? { bot: target.bot.id, lane: target.lane } : null; },
        serversFor: (id) => {
          const target = this.toolboxTarget(id);
          if (!target) return [];
          const groups = botGroups(target.bot);
          return target.lane === "work" ? (groups === "all" ? [...ALL_SERVERS] : groups).filter((s) => s !== "computers") : groups;
        }, level: () => this.stopped ? "killed" : this.guard.level(), listing: toolsListing() });
    } catch { return false; }
    if (this.closed || this.stopped) { toolbox.server.closeAllConnections(); await toolbox.close().catch(() => undefined); return false; }
    this.toolbox = toolbox;
    // The address is chosen only after the listener has opened, including a random port in tests.
    this.hermesAddress = toolbox.baseUrl;
    this.hermesSetup.toolboxBaseUrl = toolbox.baseUrl;
    return true;
  }
  private linkAddress() { return (this.options.linkLookup?.address ?? wslHostAddress)(); }
  /** Looking for that address after a start that found none (lookForLink). */
  private linkWait?: { since: number; pcRestarted: boolean; timer?: ReturnType<typeof setTimeout>; lastAsk: number; asks: number; firstAsk: number | null };
  /**
   * Found 15 December 2026: Windows restarted itself for an update, and Tavi started two minutes later, before the
   * address of the bots' space was there (toolbox/config.ts wslHostAddress); it said so once and never looked again. For
   * three days nothing could start a bot, and every request was told a start had been asked for. Now the address is
   * looked for every few seconds for as long as Tavi runs. The space may give the PC that address only once it runs, and
   * the only start of the space was the bots' own set-up (ensure, which needs the address), so while it is missing and
   * the switch is open the switch is asked to start the space as any start asks (waitForSpace): after a minute (it may
   * come by itself, and a PC that has just started gets time to settle before the start checks), then after 5 and every
   * 15 minutes. When it comes, the toolbox opens and every bot starts as at a start, with no restart.
   */
  private lookForLink(why: "missing" | "could_not_open") {
    const now = Date.now();
    this.linkWait = { since: now, pcRestarted: uptime() < 30 * 60, lastAsk: now, asks: 0, firstAsk: null };
    audit("system", "team.link_missing", null, { why, pc_up_s: Math.round(uptime()) });
    console.warn(why === "missing" ? "The Linux space's address is not there yet. Tavi keeps looking and starts the bots when it comes."
      : "The bots' toolbox could not open yet. Tavi keeps trying and starts the bots when it opens.");
    this.nextLook();
  }
  private nextLook() {
    const wait = this.linkWait;
    if (!wait || this.closed || this.stopped) return;
    wait.timer = setTimeout(() => void this.lookAgain(wait), this.options.linkLookup?.everyMs ?? LINK_LOOK_MS);
    wait.timer.unref();
  }
  private async lookAgain(wait: NonNullable<Hq["linkWait"]>) {
    if (this.linkWait !== wait || this.closed || this.stopped) return;
    // (start() sets the bots going straight after it looked first, so the first look after that waits for it)
    const host = this.booted ? this.linkAddress() : null;
    if (host && await this.openToolbox(host)) {
      this.linkWait = undefined;
      const s = (at: number) => Math.round((at - wait.since) / 1000);
      audit("system", "team.late_start", null, { waited_s: s(Date.now()), space_asked_after_s: wait.firstAsk === null ? null : s(wait.firstAsk), asks: wait.asks });
      console.info("The Linux space's address has come. The bots' toolbox is open and the bots are starting.");
      for (const bot of this.members()) void this.ensure(bot);
      return;
    }
    if (this.linkWait !== wait) return;
    const now = Date.now(), gap = this.options.linkLookup?.askEveryMs ?? LINK_ASK_GAPS[Math.min(wait.asks, LINK_ASK_GAPS.length - 1)];
    if (this.booted && now - wait.lastAsk >= gap && this.guard.level() === "open") {
      wait.lastAsk = now; wait.asks++; wait.firstAsk ??= now;
      void this.waitForSpace().catch(() => undefined);
    }
    this.nextLook();
  }
  /** Plain words for a bot that can't be started now, as no start can be asked for (the toolbox is not open), said in
   *  place of the turn's "I've asked it to start"; null when a start can be asked for. */
  private notStartable(bot: Bot): string | null {
    if (bot.engine !== "hermes" || this.hermesAddress || this.closed || this.stopped) return null;
    const wait = this.linkWait;
    return wait ? notReadyWords(bot.name, { waitedMs: Date.now() - wait.since, pcRestarted: wait.pcRestarted })
      : `${bot.name} isn't running, and I can't start it until Tavi is restarted.`;
  }
  private toolboxTarget(address: string): { bot: Bot; lane: TurnLane } | null {
    return toolboxAccess(address).target;
  }
  members() { return listBots().filter((bot) => isActive(bot.id)); }
  team() { return teamService(); }
  private waitForSpace(): Promise<void> {
    if (this.spaceReady) return this.spaceReady;
    const waiting = (async () => {
      let state = await this.guard.state();
      const initializedBy = Date.now() + 90_000;
      while (state.initialized === false && !this.closed && !this.stopped && state.level === "open") {
        if (Date.now() >= initializedBy) throw new Error("The safety switch did not finish starting.");
        await new Promise(resolve => setTimeout(resolve, 100));
        state = await this.guard.state();
      }
      if (state.level !== "open" || this.closed || this.stopped) throw new Error("The safety switch is on.");
      if (!state.ready) await this.guard.startSpace();
      const end = Date.now() + 90_000;
      while (!state.ready) {
        if (this.closed || this.stopped || this.guard.level() !== "open") throw new Error("The safety switch is on.");
        state = await this.guard.state();
        if (state.ready) break;
        if (Date.now() >= end) throw new Error("The Linux space did not finish its start checks.");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      this.state = state;
    })();
    this.spaceReady = waiting;
    void waiting.finally(() => { if (this.spaceReady === waiting) this.spaceReady = undefined; }).catch(() => undefined);
    return waiting;
  }
  /** Nothing going on that the engine may not get in the way of: no call, no bot thinking, working, queued or with work,
   *  nothing starting, the engine settled and the switch open. The quiet sign-in check and the helper watch both wait for it.
   *  tapOk: a bot only waiting for his tap on a card (its turn over, nothing queued, no work) counts as quiet too; the
   *  nightly fresh start (engines/fresh-night.ts) leaves that bot for the next night and goes on with the others. */
  private teamQuiet(tapOk = false): boolean {
    return !this.closed && !this.stopped && this.guard.level() === "open" && !voiceOn() && !this.starting.size && !this.pendingTurns.size
      && this.hermes.settled() && this.members().every((b) => {
        const live = this.turns.live(b.id);
        // (a turn stopped at a command question also reads "waiting_for_owner": never quiet while a turn is in hand)
        return (live.state === "idle" || tapOk && live.state === "waiting_for_owner") && !live.queued && !live.work?.length && !this.turns.inHand(b.id);
      });
  }
  ensure(bot: Bot) {
    // Older settings forms save first. Keep the job's arrangement until its work has ended.
    const working = [...this.workRuns.values()].find((r) => r.bot === bot.id);
    if (working && working.computer !== bot.computer) {
      this.pendingComputers.set(bot.id, bot.computer);
      bot = updateBot(bot.id, { computer: working.computer });
      this.botsChanged();
      this.publish({ type: "hq_computer", bot: bot.id, computer: this.computer(bot.id) });
      return Promise.resolve();
    }
    if (bot.engine !== "hermes" || this.closed || this.stopped || !this.hermesAddress) {
      // (while the space's address is still looked for, its computer is still starting, as at any start: not an error
      // that sets re-checks going for a screen that cannot start yet, and that the late start would find still there)
      const awaited = bot.engine === "hermes" && !this.stopped && !!this.linkWait;
      if (bot.computer && !this.closed && !awaited) this.computers.error(bot, "Its computer needs Hermes and the bots' toolbox to be available.");
      return Promise.resolve();
    }
    this.pendingBots.set(bot.id, bot);
    if (this.starting.has(bot.id)) return this.setups.get(bot.id)!;
    this.starting.add(bot.id);
    const setup = (async () => {
      try {
        await this.waitForSpace();
        while (this.pendingBots.has(bot.id) && !this.closed && !this.stopped) {
          const next = this.pendingBots.get(bot.id)!; this.pendingBots.delete(bot.id);
          if (getBot(bot.id)) try {
            const result = await this.hermes.ensure(next);
            const waiting = result.why === "The team's settings will take effect when every bot is quiet.";
            if (next.computer && !result.ok && !waiting && this.computers.get(next).state !== "error") { whyNot(next.id, result.why); this.computers.error(next); }
            if (next.computer && this.computers.get(next).state === "error") {
              const why = this.computers.get(next).why;
              // Remove any earlier computer tools while the switch still allows settings to be written.
              await this.hermes.ensure({ ...next, computer: false });
              this.computers.error(next, why);
            } else if (next.computer) {
              await this.computers.start(next.id);
              if (!result.ok && this.computers.get(next).state !== "ready") this.computers.error(next);
            }
          } catch (err) { whyNot(next.id, err); this.computers.error(next); }
        }
      } finally {
        this.starting.delete(bot.id);
        // (the team's engine ready after a start: the quiet sign-in check's first look, a few minutes on)
        if (!this.closed && !this.starting.size && this.signinChecksOn) this.signinCheck.ready();
        // (and a set-up made while the engine could not say whether OpenAI is signed in is looked at again: helper.ts)
        if (!this.closed && !this.starting.size) this.helpers.changed();
        if (!this.closed) for (const member of this.members())
          void this.engineState(member).then((engine) => this.publish({ type: "hq_engine", bot: member.id, engine }));
      }
    })().catch((err) => { if (bot.computer) { whyNot(bot.id, err); this.computers.error(bot); } });
    this.setups.set(bot.id, setup);
    return setup;
  }
  computer(id: string) {
    const bot = getBot(id); if (!bot) throw new Error("That bot is no longer on the team.");
    const computer = this.computers.get(bot);
    return this.pendingComputers.has(id) ? { ...computer, why: "The team's settings will take effect when every bot is quiet." } : computer;
  }
  async setComputer(id: string, on: boolean) {
    if (this.guard.level() !== "open") throw new Error("The safety switch is on.");
    const bot = getBot(id); if (!bot) throw new Error("That bot is no longer on the team.");
    if (bot.engine !== "hermes") throw new Error("Choose the Hermes engine before giving this bot a computer.");
    this.pendingComputers.set(id, on);
    this.applyWaitingComputers();
    const computer = this.computer(id);
    this.publish({ type: "hq_computer", bot: id, computer });
    return computer;
  }
  async checkComputer(id: string) {
    const bot = getBot(id); if (!bot) throw new Error("That bot is no longer on the team.");
    return this.computers.checkAgain(bot);
  }
  private applyWaitingComputers() {
    if (this.closed || this.stopped || this.guard.level() !== "open") return;
    for (const [id, on] of this.pendingComputers) {
      const bot = getBot(id);
      if (!bot || bot.engine !== "hermes") { this.pendingComputers.delete(id); continue; }
      if ([...this.workRuns.values()].some((r) => r.bot === id) || this.pendingTurns.has(id)
        || this.busyBots.has(laneKey(id)) || this.busyBots.has(laneKey(id, "work"))
        || this.turns.live(id).state !== "idle" || this.turns.live(id).queued) continue;
      this.pendingComputers.delete(id);
      this.quietTurns.stop(id);
      this.applyComputer(bot, on);
    }
  }
  private applyComputer(bot: Bot, on: boolean) {
    const id = bot.id;
    const card = currentCard(id);
    if (card && card.computer !== on) saveCard(id, { ...card, computer: on, choice: bot.primary, fallbacks: bot.fallbacks }, "owner", "Changed its computer.", { acknowledgedRisk: true });
    const next = updateBot(id, { computer: on, servers: bot.servers });
    this.computers.begin(next);
    this.botsChanged(); this.computers.refresh([next]);
    void this.ensure(next);
  }
  seen() {
    if (Date.now() - this.seenAt < 60000 || this.closed) return;
    this.seenAt = Date.now();
    void this.guard.seen().catch(() => undefined);
  }
  attach(socket: WebSocket) { this.sockets.add(socket); socket.once("close", () => this.sockets.delete(socket)); }
  publish(message: Record<string, unknown>) {
    for (const socket of this.sockets) if (socket.readyState === 1) socket.send(JSON.stringify(message));
  }
  botsChanged() { this.pc?.switch.check(); this.publish({ type: "hq_bots", bots: this.members().map(publicBot) }); }
  callChanged(bot: string) { this.publish({ type: "hq_call", bot } satisfies HqCall); }
  pick(text: string, id?: string) {
    if (id !== undefined) {
      const bot = getBot(id);
      if (!bot || !isActive(id)) throw new Error("That bot is no longer on the team.");
      return { bot, text };
    }
    const match = /^\s*([^,:]+)[,:]\s*([\s\S]*)$/.exec(text);
    const named = match && this.members().find((b) => b.name.toLowerCase() === match[1].trim().toLowerCase());
    return { bot: named || leadBot()!, text: named ? match![2] : text };
  }
  switchCall(text: string): Bot | undefined {
    const name = /^\s*let me talk to\s+(.+?)[.!?]?\s*$/i.exec(text)?.[1];
    if (name) return this.members().find((b) => b.name.toLowerCase() === name.toLowerCase());
    return this.members().find((b) => {
      const start = text.trimStart().slice(0, b.name.length);
      return start.toLowerCase() === b.name.toLowerCase() && /^[\s,:]/.test(text.trimStart().slice(b.name.length));
    });
  }
  background(bot: string, text: string, title = "Scheduled work") {
    return this.managedTurn(bot, { text, via: "routine", background: true, origin: { kind: "routine" } }, { job: randomUUID(), background: true, title }).done;
  }
  async room(bot: string, ask: Ask, signal?: AbortSignal) {
    if (signal?.aborted) return { ok: false, text: "Stopped.", spoken: "Stopped.", failed: "stopped" as const };
    return this.managedTurn(bot, ask, { signal }).done;
  }
  ask(bot: string, ask: Ask) {
    if (this.stopped || this.closed) throw new Error("The team is stopped. Restart the server after checking the safety switch.");
    if (!ask.background && ask.via !== "routine" && ask.via !== "bot" && ask.from !== "system" && ask.from !== "other-bot") this.seen();
    if (!isActive(bot)) throw new Error("That bot is still waiting for its trials to pass.");
    // His own next message to the bot gives back the mouse and keyboard he took on his PC (never words the app wrote).
    if (!ask.test && !ask.byApp && (!ask.from || ask.from === "owner") && ["typed", "voice", "siri"].includes(ask.via)) this.pc?.switch.handBack(bot);
    const queued = this.turns.ask(bot, ask);
    if (ask.test) this.keepTest(bot, queued.job_id);
    return queued;
  }
  private keepTest(bot: string, job: string) {
    this.testJobs.set(job, { bot, generation: getBot(bot)!.generation, until: Infinity });
  }
  testRows(bot: string, job: string) {
    const test = this.testJobs.get(job);
    if (!test || (test.owner ?? test.bot) !== bot || Date.now() >= test.until) return [];
    return rowsOf(test.bot, test.generation, { test: true, scope: job }).map((row) => ({ ...row, bot, generation: test.shownGeneration ?? row.generation }));
  }
  private managedTurn(bot: string, ask: Ask, managed: ManagedTurn = {}) {
    if (this.closed || this.stopped || this.guard.level() !== "open") throw new Error("The safety switch has stopped this job.");
    let job = "";
    const done = new Promise<TurnResult>((resolve) => {
      // Enqueue publishes the saved opening row synchronously. Register its display rules first.
      const pending = randomUUID();
      const details = { ...managed, bot, text: ask.text, test: ask.test };
      this.managed.set(pending, details);
      try {
        const queued = this.turns.ask(bot, { ...ask, onDone: resolve });
        job = queued.job_id;
        this.managed.set(job, details);
        if (ask.test) this.keepTest(bot, job);
      } finally { this.managed.delete(pending); }
    });
    return { job, done };
  }
  private async runTrial(input: { bot: string; card: JobCard; trial: JobCard["trials"][number]; test: true }): Promise<TrialResult> {
    this.trialsRunning++;
    try { return await this.runTrialOnce(input); }
    finally { this.trialsRunning--; }
  }
  private async runTrialOnce(input: { bot: string; card: JobCard; trial: JobCard["trials"][number]; test: true }): Promise<TrialResult> {
    const started = Date.now();
    const ownerBot = getBot(input.bot);
    if (!ownerBot) throw new Error("That bot is no longer on the team.");
    let bot = ownerBot;
    let preview = false;
    const same = (card: JobCard | null) => card && JSON.stringify({ ...card, version: 1 }) === JSON.stringify({ ...input.card, version: 1 });
    // A changed card is tried with its own tools and information, without changing the live bot.
    const copy = !same(currentCard(bot.id)) || JSON.stringify(bot.primary) !== JSON.stringify(input.card.choice) || JSON.stringify(bot.fallbacks) !== JSON.stringify(input.card.fallbacks)
      ? `try-${randomUUID().replaceAll("-", "").slice(0, 20)}` : undefined;
    if (copy) this.trialCopies.add(copy);
    try {
      if (copy) {
        bot = createBot({ id: copy, name: ownerBot.name, role: input.card.purpose, primary: input.card.choice, fallbacks: input.card.fallbacks,
          servers: [...new Set([...input.card.servers, "team"])], computer: input.card.computer,
          ...(!dangerousThree(input.card) ? { card: input.card } : {}) });
        trialOnly(bot.id, true); preview = true;
        if (dangerousThree(input.card)) saveCard(bot.id, input.card, "owner", "Trial of an approved card.", { acknowledgedRisk: true });
      }
      await this.ensure(bot);
      let usage = 0;
      const tools = new Set<string>();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5 * 60_000);
      try {
        const turn = this.managedTurn(bot.id, { text: input.trial.ask, test: true, origin: null, via: "bot", from: "system" }, {
          signal: controller.signal,
          event: (e) => {
            if (e.type === "usage") { usage += e.input + e.output; if (usage >= 1_500_000) controller.abort(); } // a trial is one short job; see the note on tokenLimit
            if (e.type === "tool" && e.phase === "start") tools.add(ourToolName(e.name));
          },
        });
        const result = await turn.done;
        const kept = this.testJobs.get(turn.job);
        if (kept) { kept.owner = input.bot; kept.shownGeneration = ownerBot.generation; }
        return { ok: result.ok, answer: result.text, usage, ms: Date.now() - started, tools: [...tools], job: turn.job };
      } finally { clearTimeout(timer); }
    } finally {
      // A refused removal (the safety switch walled itself during the trial, 9 December 2026) no longer throws the
      // trial's result away: the copy is left for clearTrialLeftovers, which tries again at the next start and when
      // the switch is opened again.
      if (preview) await this.removeTrialCopy(bot.id).catch(() => console.warn(`[trial] ${bot.id} could not be removed yet. It is tried again at the next start and when the safety switch is opened.`));
      if (copy) this.trialCopies.delete(copy);
    }
  }
  /**
   * Removes a trial copy of a bot the way the team's own remove does (api.ts, DELETE /bots/:id): its screen off the
   * safety switch's list and the engine's records for it (hermes.remove), its engine profile's saved logins
   * (removeBotProfile), and only then its row, so a copy the switch refused stays findable by the next clean-up. Its
   * Linux user and engine profile folder stay in the Linux space, as they do for any removed bot.
   */
  private async removeTrialCopy(id: string) {
    const found = getBot(id);
    if (!found) return;
    if (!TRIAL_ID.test(id) || isActive(id) || found.lead) throw new Error("That is not a trial copy.");
    // Both steps ask the safety switch for work in the Linux space, so never while the switch is not open.
    if (this.closed || this.stopped || this.guard.level() !== "open") throw new Error("The safety switch is not open.");
    try {
      await this.hermes.remove(found);
      if (this.closed || this.stopped || this.guard.level() !== "open") throw new Error("The safety switch is not open.");
      await this.guard.removeBotProfile(id);
    } catch (error) {
      // A removal the switch could not complete (not a plain refusal) makes the app treat the switch as walled for a
      // moment and then open again. That "open" starts the clean-up; without this it would ask for the same removal
      // again, round and round, cutting off every bot's work each time. So this copy is left alone for a while.
      if (this.guard.level() !== "open") this.trialRemovalFailed.set(id, Date.now());
      throw error;
    }
    this.trialRemovalFailed.delete(id);
    removeBot(id);
  }
  /**
   * Trial copies left behind: their removal was refused (the switch walled itself during a trial, 9 December 2026), or
   * Tavi stopped part-way through a trial. Each is removed as runTrial's own clean-up does. It runs at the start and when
   * the safety switch is opened; it does nothing while the switch is not open or while any trial is running, and a copy
   * that cannot be removed is logged and left for next time while the rest are still tried. It never touches a real bot:
   * only a bot with a trial copy's id (TRIAL_ID, a name real bots cannot have) that is still marked trial-only and is
   * not the lead.
   */
  clearTrialLeftovers(): Promise<void> {
    // Asked again while a pass runs (the switch opened again during it): one more pass follows it.
    if (this.clearing) { this.clearAgain = true; return this.clearing; }
    const usable = () => !this.closed && !this.stopped && this.guard.level() === "open" && this.trialsRunning === 0;
    const run = (async () => {
      if (!usable()) return;
      const resting = (id: string) => Date.now() - (this.trialRemovalFailed.get(id) ?? -Infinity) < TRIAL_REST_MS;
      const left = listBots().filter((b) => TRIAL_ID.test(b.id) && !isActive(b.id) && !b.lead && !this.trialCopies.has(b.id) && !resting(b.id));
      for (const bot of left) {
        if (!usable()) return;
        try { await this.removeTrialCopy(bot.id); console.info(`[trial] A trial copy left behind (${bot.id}) was removed.`); }
        catch { console.warn(`[trial] ${bot.id} could not be removed yet. It is tried again at the next start.`); }
      }
    })().catch(() => undefined);
    this.clearing = run;
    void run.finally(() => {
      if (this.clearing !== run) return;
      this.clearing = undefined;
      if (this.clearAgain) { this.clearAgain = false; void this.clearTrialLeftovers(); }
    });
    return run;
  }
  private async startHandOver(input: HandOverRun) {
    const brief = JSON.stringify(input.brief, null, 2);
    // The job's real limits, in plain words where it starts (harness audit, 9 December 2026).
    const limits = `This job may take up to ${minutesWords(input.brief.minutes)}, then it stops and both of you are told. It can ask up to five questions in all with ask_bot (with any jobs it hands on); each waits up to two minutes for an answer.`;
    let usage = 0;
    const turn = this.managedTurn(input.to, { text: brief, via: "bot", from: "other-bot", who: getBot(input.from)?.name ?? input.from, origin: null, ...(input.unasked ? { unasked: true } : {}) }, {
      job: input.job, signal: input.signal, brief: brief + "\n" + limits, given_items: input.given_items,
      event: (event) => { input.activity?.(event); if (event.type === "usage") { usage += event.input + event.output; input.progress(usage); } },
    });
    await turn.done;
  }
  async engineOptions() {
    const response = await fetch((this.options.hermes?.teamGatewayUrl ?? "http://127.0.0.1:8650") + "/api/model/options", {
      headers: { Authorization: `Bearer ${teamGatewayKey()}` }, redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("The team's known models could not be read. Try again when the engine is running.");
    return readEngineOptions(await response.json());
  }
  /** voiceSaid: talking fast, what the call's voice already answered by itself; the bot may reply that it has nothing to
   * add (gateway/fastTalk.ts), and then the result is quiet and the conversation keeps what the voice said. */
  async answer(text: string, o: { bot?: string; via: Ask["via"]; origin: Origin; test?: boolean; request?: string; signal?: AbortSignal; onProgress?: (label: string, tool?: string) => void; onSpoken?: (text: string) => void; byApp?: boolean; voiceSaid?: string; speak?: Ask["speak"]; photos?: string[] }) {
    const picked = this.pick(text, o.bot);
    if (o.signal?.aborted) return { ok: false, text: "Stopped.", spoken: "Stopped.", failed: "stopped" as const };
    let jobId: string | undefined;
    const row = (r: import("./contract.js").Row) => {
      if (r.bot !== picked.bot.id || this.pendingTurns.get(r.bot)?.job_id !== jobId) return;
      if (r.body.kind === "step" && r.body.state === "running") o.onProgress?.(r.body.label, r.body.tool);
    };
    const live = (l: import("./contract.js").Live) => { if (l.bot === picked.bot.id && this.pendingTurns.get(l.bot)?.job_id === jobId && l.doing) o.onProgress?.(l.doing); };
    this.turns.on("row", row); this.turns.on("live", live);
    const stop = () => {
      if (jobId) this.cancelled.add(jobId);
      if (this.pendingTurns.get(picked.bot.id)?.job_id === jobId) this.turns.stopChat(picked.bot.id);
    };
    o.signal?.addEventListener("abort", stop, { once: true });
    try {
      const result = await new Promise<TurnResult>((resolve) => {
        const queued = this.ask(picked.bot.id, { text: picked.text, via: o.via, origin: o.origin, test: o.test, onDone: resolve, ...(o.byApp ? { byApp: true } : {}), ...(o.voiceSaid ? { voiceSaid: o.voiceSaid } : {}), ...(o.speak ? { speak: o.speak } : {}), ...(o.photos?.length ? { photos: o.photos } : {}) });
        jobId = queued.job_id;
        if (o.request) this.requestContext.set(jobId, o.request);
      });
      o.onSpoken?.(result.spoken);
      return result;
    } finally {
      this.turns.off("row", row); this.turns.off("live", live); o.signal?.removeEventListener("abort", stop);
    }
  }
  /**
   * Talking fast (voice.fast_talk): a line of a call that the call's voice answered by itself, kept in the bot's own
   * conversation as his spoken words and its answers are, so the bot reads it with the rest: one memory.
   */
  callLine(botId: string, from: "owner" | "bot", text: string) {
    const t = text.replace(/\s+/g, " ").trim();
    if (!t || this.closed || !getBot(botId)) return;
    this.turns.post(botId, { kind: "message", from, text: t, ...(from === "owner" ? { via: "voice" as const } : {}) });
    logConversation(from === "owner" ? "user" : "assistant", "voice", t, null, botId);
  }
  /** Talking fast: what the call's voice is told about a bot (gateway/briefing.ts): who it is, its conversation's latest
   * messages (oldest first; only those after afterSeq when given) and its work in progress. */
  callFacts(botId: string, afterSeq = 0) {
    const bot = getBot(botId);
    if (!bot) return null;
    const messages = rowsOf(bot.id, bot.generation, { afterSeq }).filter((r) => r.body.kind === "message");
    // (an answer still being written at the end is for next time; an older one never finished is left out)
    let end = messages.length;
    while (end > 0 && messages[end - 1].body.kind === "message" && (messages[end - 1].body as { streaming?: boolean }).streaming) end--;
    const exchanges: { seq: number; from: string; via?: string; text: string }[] = [];
    for (const r of messages.slice(0, end)) if (r.body.kind === "message" && !r.body.streaming) exchanges.push({ seq: r.seq, from: r.body.from, ...(r.body.via ? { via: r.body.via } : {}), text: r.body.text });
    return { name: bot.name, role: bot.role, persona: bot.soul, exchanges: exchanges.slice(-40), work: (this.turns.live(bot.id).work ?? []).map((w) => ({ title: w.title, doing: w.doing })) };
  }
  fresh(id: string) { this.turns.stop(id); const bot = newConversation(id); this.turns.cancelQueued(id); this.botsChanged(); return publicBot(bot); }
  stopBot(id: string) {
    this.turns.stop(id);
    for (const run of this.workRuns.values()) if (run.bot === id) run.controller.abort();
  }
  async snapshot() {
    await this.guard.state().then((s) => { this.state = s; }).catch(() => { this.state = undefined; });
    return { on: true as const, bots: this.members().map(publicBot), live: this.turns.liveAll().filter((l) => isActive(l.bot) && !!getBot(l.bot)), safety: safetyOf(this.state),
      guard: this.guard.guardDown() ? "down" : "up", toolbox: this.toolbox ? "up" : "off", limits: limits(), update: updateState(), access: this.pc?.switch.view() ?? null, needs: waitingNeeds(), problems: weekProblems() };
  }
  async refreshSafety() {
    await this.guard.state().then((state) => { this.state = state; }).catch(() => { this.state = undefined; });
    if (!this.closed) this.publish({ type: "hq_safety", safety: safetyOf(this.state) });
  }
  trialState() { return { probe: this.state?.probe ?? null, toolboxAddress: this.toolbox?.baseUrl ?? null }; }
  async engineState(bot: Bot): Promise<HqEngine> {
    let signedIn: Record<string, boolean> = {}, expired: HqEngine["expired"] = [];
    // (a sign-in a real turn found expired is not signed in, whatever the engine's flag says: engines/signins.ts)
    if (bot.engine === "hermes" && this.guard.level() === "open") ({ signedIn, expired } = withExpiry(await this.hermes.signedIn().catch(() => ({}))));
    const ready = await (this.options.engine ?? (bot.engine === "hermes" ? this.hermes : new BuiltinEngine({ guard: this.guard }))).ready(bot);
    // (the space's address still being looked for: starting, in the words a request is answered with)
    const waiting = this.linkWait && !ready.ok && this.guard.level() === "open" ? this.notStartable(bot) : null;
    const starting = !!waiting || bot.engine === "hermes" && this.guard.level() === "open" && this.starting.has(bot.id) && !ready.ok && ready.reason === "engine_down";
    const computer = this.computers.get(bot);
    const marked = expired?.length ? { expired } : {};
    if (bot.computer && computer.state === "error") return { status: "error", why: computer.why, version: HERMES_VERSION, primary: bot.primary, fallbacks: bot.fallbacks, signedIn, ...marked, limits: [], usage: this.turns.usage(bot.id) };
    return { status: starting ? "starting" : ready.ok ? "ready" : ready.reason === "not_signed_in" ? "not_signed_in" : ready.reason === "stopped" ? "stopped" : "error",
      why: waiting ?? (starting ? "The team is starting. Wait a moment." : ready.why ?? ""), version: bot.engine === "hermes" ? HERMES_VERSION : "built-in", primary: bot.primary, fallbacks: bot.fallbacks,
      signedIn, ...marked, limits: limits().filter((l) => l.bot === bot.id), usage: this.turns.usage(bot.id) };
  }
  async subscriptions() {
    const subscriptions = await this.hermes.subscriptions().catch(() => ([
      { provider: "anthropic", name: "Claude", signedIn: false, limitedUntil: null },
      { provider: "openai-codex", name: "OpenAI", signedIn: false, limitedUntil: null },
    ]));
    // The models each subscription offers, read from the engine itself so the app can list them (never guessed). Kept
    // for a minute; if the engine cannot say just now, the last list stands.
    if (!this.knownModels || Date.now() - this.knownModels.at > 60_000) {
      try { this.knownModels = { at: Date.now(), value: await this.engineOptions() }; } catch { /* keep what we had */ }
    }
    const offered = (provider: string) => (this.knownModels?.value.find((o) => o.provider === provider)?.models ?? []).map((id) => ({ id, name: id }));
    return subscriptions.map((s) => ({ ...s, models: offered(s.provider), usedBy: this.members().filter((b) => [b.primary, ...b.fallbacks].some((c) => c.provider === s.provider)).map((b) => b.id) }));
  }
  private knownModels?: { at: number; value: Awaited<ReturnType<Hq["engineOptions"]>> };
  private async withBot(id: string, signal: AbortSignal, run: () => Promise<void>, context?: BotTurn, lane: TurnLane = "chat") {
    const key = laneKey(id, lane);
    while (this.busyBots.has(key) && !signal.aborted) await new Promise<void>((resolve) => {
      const wake = () => { this.changed.off("free", wake); signal.removeEventListener("abort", wake); resolve(); };
      this.changed.once("free", wake); signal.addEventListener("abort", wake, { once: true });
    });
    if (signal.aborted || !getBot(id)) return;
    this.busyBots.add(key);
    let began = false;
    try {
      const details = context ?? this.pendingTurns.get(id)!;
      const ctx = beginBotTurn(id, details, lane);
      began = true;
      ctx.given_items = details.given_items;
      ctx.turn.bot = id;
      ctx.turn.given_items = details.given_items;
      if (details.job_id) this.turnBots.set(details.job_id, { bot: id, test: details.test, given_items: details.given_items });
      await run();
    }
    finally { if (began) endBotTurn(id, lane); this.busyBots.delete(key); this.changed.emit("free"); }
  }
  private publishWork(bot: string) {
    const looking = (this.turns.live(bot).work ?? []).filter((w) => this.quietTurns.owns(bot, w.id));
    this.turns.workState(bot, [...looking, ...[...this.workRuns.values()].filter((r) => r.bot === bot).map((r) => ({
      id: r.spec.id, title: r.spec.title, state: r.started ? "working" as const : "queued" as const, doing: r.doing, since: r.since, steps: r.steps,
    }))]);
  }
  async work(botId: string, spec: TaskSpec, signal: AbortSignal = new AbortController().signal) {
    const bot = getBot(botId);
    if (!bot) throw new Error("That bot is no longer on the team.");
    if (this.workRuns.has(spec.id)) throw new Error("That piece of work is already queued.");
    if (workLane(bot) === "work") this.quietTurns.stop(botId);
    const ahead = this.workTails.get(botId);
    const from = spec.fromTurn ? this.turnBots.get(spec.fromTurn) : undefined;
    const lim = workLimits();
    // Hermes reports tokens, not money, and counts the whole standing text and every tool description again on each
    // step (about 35,000 tokens a step). The first ceiling here was 100,000 tokens, which stopped a real job after three
    // steps and 38 seconds (the owner's coffee table, given to Tim). The owner's setting is in dollars per job; one
    // dollar is taken as a million tokens, which is roughly what a subscription's mixed, mostly re-read, tokens come to.
    // That too was far too low: the owner's first real job after it (Tim counting doors across a drawing set, 19 November)
    // was cut off unfinished after six minutes at "about 6 million tokens", every one of its steps re-reading the same
    // cached text. Hermes gives no split of re-read and new tokens and a subscription has no price per token, so tokens
    // cannot stand in for money. A job's real limit is the owner's time limit (work.max_minutes); the token count is
    // only a far backstop against a runaway loop: twenty million for each dollar of his per-job setting.
    const tokenLimit = Math.max(20_000_000, Math.round(lim.usd * 20_000_000));
    // What the work puts on his screen goes into the bot's conversation as it happens, and its closing words when it ends.
    const shown = new Set<string>();
    const onItem = (event: { item: { id: string; title: string; job_id?: string | null }; turn?: { job_id: string | null } | null }) => {
      if ((event.turn?.job_id ?? event.item.job_id) !== spec.id || shown.has(event.item.id)) return;
      shown.add(event.item.id);
      this.turns.post(botId, { kind: "card", card: "item", ref: event.item.id, title: event.item.title }, { test: from?.test ?? false, scope: spec.fromTurn ?? undefined });
    };
    bus.on("item", onItem as never);
    let finished!: () => void;
    const done = new Promise<void>((resolve) => { finished = resolve; });
    // A cancelled waiting job can disappear at once without letting the next one pass earlier work.
    const tail = (ahead ?? Promise.resolve()).then(() => done);
    this.workTails.set(botId, tail);
    void tail.then(() => { if (this.workTails.get(botId) === tail) this.workTails.delete(botId); });
    const run: WorkRun = { bot: botId, computer: bot.computer, spec, controller: new AbortController(), test: from?.test ?? false, messages: [], total: 0, done, started: false, doing: null, since: new Date().toISOString(), steps: 0 };
    this.workRuns.set(spec.id, run);
    const summary = db.prepare("SELECT summary FROM jobs WHERE id=?").get(spec.id) as { summary: string | null } | undefined;
    const kept = summary?.summary ? JSON.parse(summary.summary) as Record<string, unknown> : {};
    db.prepare("UPDATE jobs SET summary=? WHERE id=?").run(JSON.stringify({ ...kept, bot: botId }), spec.id);
    // Whether the engine's command questions in this job reach him as a card (engines/approvals.ts): said to the bot up
    // front, so it never takes an automatic refusal for his "no".
    // His own job runs them with no card (11 December 2026), unless he has asked to be asked each time.
    const commandWords = run.test ? "This is a practice job, so a command the engine asks about is refused automatically, with no card: the owner is not asked and has not said no."
      : kept.owner_asked === true && !getSettings()["commands.ask_each_time"] ? "He asked for this job, so a command on your own computer needs no permission: do the work, then check it."
      : kept.owner_asked === true ? "A command the engine asks about in this job goes to the owner as a permission card, on his phone too (Allow for this job, Just this once, or No): wait for his answer. If no answer comes in time, the command did not run and he did not say no."
      : "The owner did not start this job himself, so a command the engine asks about is refused automatically, with no card: he is not asked and has not said no. Do what you can without it, and say in your answer what you wanted to run.";
    this.publishWork(botId);
    const progress = (line: string) => { run.doing = line; workDoing(spec.id, line); this.publishWork(botId); };
    const abort = () => run.controller.abort();
    // A limit stops the job with its own name, so the turn record says which limit it was.
    const stopAt = (limit: "time" | "steps" | "usage") => run.controller.abort(new LimitStop(limit));
    signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) abort();
    // What he adds reaches the job when its turn ends. "The quick version, now" (actionTools.ts) does not wait: that
    // turn is stopped and the next is given it at once, as the built-in engine's work does (brain.ts).
    let turnStop: AbortController | null = null, hurried = false;
    const offSteer = onSteer(spec.id, (text) => {
      run.messages.push(text);
      if (/^\(Tavi\) He wants it now/.test(text) && turnStop && !turnStop.signal.aborted) { hurried = true; turnStop.abort(); }
    });
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let recent = "";
    const conversation = `lh-${botId}-work-${spec.id}`;
    let text = "";
    let choice = bot.primary;
    let reported = false;
    let failure: string | undefined;
    let steps = 0;
    let heldLimit: string | undefined;
    let begun = Date.now();
    const started = Date.now();
    const tools = new Map<string, { name: string; label: string; at: number; ms: number }>();
    let workSteps: ReturnType<typeof this.turns.workSteps> | undefined;
    try {
      if (ahead) await new Promise<void>((resolve) => {
        const wake = () => { run.controller.signal.removeEventListener("abort", wake); resolve(); };
        run.controller.signal.addEventListener("abort", wake, { once: true });
        void ahead.then(wake);
        if (run.controller.signal.aborted) wake();
      });
      if (signal.aborted) return;
      if (!run.controller.signal.aborted) await this.setups.get(botId);
      if (!getBot(botId) || this.closed || this.stopped || this.guard.level() !== "open") abort();
      if (!run.controller.signal.aborted) {
        run.started = true; run.since = new Date().toISOString(); this.publishWork(botId);
        workSteps = this.turns.workSteps(botId, spec.id, spec.title, run.since, run.test);
        begun = Date.now();
        timer = setTimeout(() => { timedOut = true; stopAt("time"); }, lim.ms);
        startJob(spec.id, { current: false });
      }
      // One run under the job's own limits (the harness audit, third build, 11 December 2026): its time limit, the
      // engine's silence rule, and the step and usage backstops. The [MORE] rounds (a fresh turn for each small part,
      // up to 250 of them) are gone. Words the owner adds while it runs reach it in one more turn when that one ends,
      // inside the same time limit. Wait for the parent turn and give messages already queued by the owner first place.
      for (let step = 0; !run.controller.signal.aborted; step++) {
        const current = getBot(botId);
        if (!current) break;
        const lane = workLane(current);
        const base = checkedEngine(this.options.engine ?? (current.engine === "hermes" ? this.hermes : this.builtinFor(current)));
        while ((this.busyBots.has(laneKey(botId, lane)) || !separateWork(current) && ["thinking", "working", "queued"].includes(this.turns.live(botId).state) ||
          step === 0 && !!spec.fromTurn && this.pendingTurns.get(botId)?.job_id === spec.fromTurn) && !run.controller.signal.aborted)
          await new Promise((resolve) => setTimeout(resolve, 10));
        if (run.controller.signal.aborted || this.guard.level() !== "open" || this.stopped) break;
        recent = rowsOf(botId, bot.generation, run.test && spec.fromTurn ? { test: true, scope: spec.fromTurn } : {}).slice(-20)
          .map((r) => r.body.kind === "message" ? `${r.body.from}: ${r.body.text}` : "").join("\n");
        // The real time limit, said at the start and at each round with what is used and left (harness audit, 9 December).
        const minutes = Math.max(1, Math.round(lim.ms / 60_000)), used = Math.floor((Date.now() - begun) / 60_000);
        const clock = `Time so far: ${used} of about ${minutes} minutes used, about ${Math.max(0, minutes - used)} left.`;
        const commands = current.engine === "hermes" && getSettings()["engine.route"] === "sessions" ? `${commandWords}\n` : "";
        const instructions = `${recent}\n\n${WORK_GO(spec.title, spec.understood ?? spec.brief, minutes)}\n\n${clock}\n${commands}Do the whole job in this turn, then give the finished result in plain words, including the key facts.\n${run.messages.splice(0).map((s) => `The owner added: ${s}`).join("\n")}`;
        let ended = false, ran = false;
        // Work started from a request that asked to think harder thinks at the most the bot can (turns/effort.ts); other
        // work keeps the bot's own effort. The record keeps the effort it used.
        const asked = kept.think_harder === true ? deepChoice(current) : current.primary;
        const record = turnRecorder({ bot: botId, lane: "work", choice: asked, test: run.test, ref: spec.id, round: step + 1 });
        // This turn's own stop: the job's (a limit keeps its name) or "the quick version, now".
        const stopTurn = new AbortController(), passOn = () => stopTurn.abort(run.controller.signal.reason);
        turnStop = stopTurn; hurried = false;
        run.controller.signal.addEventListener("abort", passOn, { once: true });
        await this.withBot(botId, stopTurn.signal, () => { ran = true; return base.run(current, {
          text: step ? "The owner added to this job while you worked (above). Take it in, then give the finished result." : spec.brief,
          instructions, conversation, choice: asked, lane, jobMs: lim.ms,
        }, (e) => {
          record.event(e);
          const stepLabel = e.type === "tool" ? workSteps?.tool({ ...e, id: `${step}:${e.id}` }) : undefined;
          if (e.type === "tool" && e.phase === "start") {
            if (tools.has(`${step}:${e.id}`)) return;
            if (["tool_search", "tool_describe", "mcp__team__find_tools"].includes(ourToolName(e.name))) return;
            // A far backstop like the token count: a real job ran about twenty tool steps a minute, so 250 would have ended
            // a twelve-minute job. The owner's time limit is what ends a job.
            if (++steps >= 3000) { heldLimit = "I stopped at this job's limit of 3,000 tool steps."; stopAt("steps"); }
            run.steps = steps;
            const name = ourToolName(e.name);
            if (!name.startsWith("mcp__")) noteBuiltinTool(botId, name, lane);
            const label = stepLabel ?? (name.startsWith("mcp__") ? progressLabel(name) : name === "web_search" ? "Searching the web" : "Working on " + spec.title);
            tools.set(`${step}:${e.id}`, { name, label, at: Date.now(), ms: 0 });
            progress(label);
          }
          if (e.type === "tool" && e.phase === "end") { const tool = tools.get(`${step}:${e.id}`); if (tool) tool.ms = Date.now() - tool.at; }
          if (e.type === "status") progress(e.text);
          // its command card opened or closed: the bot shows Needs your OK on both apps while it is open
          if (e.type === "status" && (e.text === "Waiting for your OK" || e.text === "The permission question has closed.")) this.turns.engineWait(botId);
          if (e.type === "usage") {
            choice = e.engine;
            // Token totals come from Hermes. The subscription has no dollar price per token.
            run.total += e.input + e.output;
            if (!run.test) addUsage(botId, e.engine.provider, e.input, e.output, new Date());
            if (run.total >= tokenLimit) { heldLimit = `I stopped at this job's usage limit (about ${Math.round(tokenLimit / 1_000_000)} million tokens).`; stopAt("usage"); }
          }
          if (e.type === "done") { text = withoutMedia(e.text.replace(/\s*\[MORE\]\s*$/, "")); choice = e.engine; ended = true; }
          if (e.type === "failed" && hurried && !run.controller.signal.aborted) ended = true; // stopped for "now": the next turn answers
          else if (e.type === "failed") {
            // (a sign-in: the same sentence as a conversation turn's, turns/index.ts)
            failure = e.reason === "limit" ? limitSentence({ resets: e.resetsAt ?? null }).replace("Claude plan", `${current.primary.provider === "anthropic" ? "Claude" : "OpenAI"} plan`) : e.reason === "not_signed_in" ? signInSentence(current.name, e.provider ?? current.primary.provider)
              : e.reason === "engine_down" && this.notStartable(current) || e.message || "The work could not finish.";
            ended = true;
          }
        }, stopTurn.signal); }, { job_id: spec.id, origin: spec.open ? spec.origin : null, test: run.test, background: true, given_items: from?.given_items, note: progress }, lane);
        // A limit that stopped it is read from the run's own signal (time, steps, usage).
        run.controller.signal.removeEventListener("abort", passOn); turnStop = null;
        if (hurried && !run.controller.signal.aborted && !failure) ended = true;
        if (ran) record.end(stopTurn.signal);
        if (failure || !ended || !run.messages.length) break;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (signal.aborted) return;
      if (heldLimit) failure = heldLimit + " " + text;
      else if (timedOut) failure = `I stopped at this job's time limit of ${Math.round(lim.ms / 60_000)} minutes. ` + text;
      else if (run.controller.signal.aborted || this.guard.level() !== "open" || this.stopped) failure = this.guard.level() !== "open" || this.stopped ? "Stopped by the safety switch." : "Stopped.";
      const spoken = failure ?? (saidPart(text) || "The work ended without an answer.");
      const limit = heldLimit ? heldLimit.includes("usage") ? "usage" : "steps" : timedOut ? "time" : undefined;
      const saved = db.prepare("SELECT summary FROM jobs WHERE id=?").get(spec.id) as { summary: string | null } | undefined;
      db.prepare("UPDATE jobs SET summary=?, result=? WHERE id=?").run(JSON.stringify({ ...(saved?.summary ? JSON.parse(saved.summary) : {}),
        bot: botId, tools: [...tools.values()].map(({ at: _at, ...tool }) => tool), ms: Date.now() - started,
        model: choice.model, tokens: run.total, ...(limit ? { limit } : {}) }), JSON.stringify({ spoken, ...(limit ? { limit } : {}) }), spec.id);
      if (failure && !limit) failJob(spec.id, spoken); else finishJob(spec.id, { spoken, ...(limit ? { limit } : {}) });
      workSteps?.finish(!failure);
      bus.off("item", onItem as never);
      if (failure) {
        const end = spoken.search(/(?<=[.!?])\s/);
        const reason = end < 0 ? spoken : spoken.slice(0, end);
        const rest = end < 0 ? "" : spoken.slice(end).trim();
        this.turns.post(botId, { kind: "notice", tone: "info", text: `${spec.title}: ${reason}` }, { test: run.test, scope: spec.fromTurn ?? undefined });
        if (rest) this.turns.post(botId, { kind: "message", from: "bot", text: rest, engine: choice }, { test: run.test, scope: spec.fromTurn ?? undefined });
      }
      else this.turns.post(botId, { kind: "message", from: "bot", text: spoken, engine: choice }, { test: run.test, scope: spec.fromTurn ?? undefined });
      reported = true;
      if (!run.test) {
        queueNotification({ title: spec.title, spoken, priority: "normal", source: `task:${spec.id}` });
        await deliverDue(new Date());
      }
    } catch {
      if (!signal.aborted && !reported) {
        const spoken = "I couldn't finish that work. Something went wrong on my side. Ask me again and I'll pick it up.";
        failJob(spec.id, spoken);
        this.turns.post(botId, { kind: "notice", tone: "warn", text: `${spec.title}: ${spoken}` }, { test: run.test, scope: spec.fromTurn ?? undefined });
        if (!run.test) { queueNotification({ title: spec.title, spoken, priority: "normal", source: `task:${spec.id}` }); await deliverDue(new Date()); }
      }
    } finally {
      // Allow for this job ends with the job.
      endJobAllow(spec.id);
      workSteps?.finish(false);
      bus.off("item", onItem as never);
      clearTimeout(timer); offSteer(); signal.removeEventListener("abort", abort);
      this.workRuns.delete(spec.id);
      this.publishWork(botId);
      finished();
      this.applyWaitingComputers();
    }
  }
  async emergencyStop() {
    this.stopped = true;
    clearTimeout(this.linkWait?.timer); this.linkWait = undefined;
    this.pc?.switch.close("safety");
    this.computers.close();
    await this.offFinds?.();
    await this.offWatches?.();
    await this.offCompany?.();
    await this.offSpaces?.();
    this.screens?.close();
    for (const stop of this.engineStops) stop.abort();
    try { this.turns.stopAll(); } catch { /* The toolbox still closes if the turn queue has broken. */ }
    for (const run of this.workRuns.values()) run.controller.abort();
    const toolbox = this.toolbox; this.toolbox = undefined;
    if (toolbox) { toolbox.server.closeAllConnections(); await toolbox.close().catch(() => undefined); }
  }
  async close() {
    this.pageHolds?.close();
    this.offLooks();
    this.offHome();
    this.offWays();
    this.offModels();
    this.offExpired(); this.signinCheck.close(); this.offSignIns(); this.helpers.close();
    this.offLogins();
    this.closed = true; this.offGuard(); this.offTeam?.(); this.offProactive?.(); this.offFreshNight?.(); this.offBringIn?.(); setTaskSwitch(null);
    this.pc?.close(); this.pc = undefined; this.offNeeds?.();
    await connectionsService().close();
    await this.emergencyStop();
    this.offWeb?.();
    this.guard.close();
    await this.turns.close();
    await Promise.all([...this.workRuns.values()].map((run) => run.done));
    for (const test of this.testJobs.values()) clearTimeout(test.timer);
    this.testJobs.clear();
    this.sockets.clear();
  }
}
let active: Promise<Hq> | undefined;
export function startHq(options: HqOptions = {}) {
  if (!active) {
    const hq = new Hq(options);
    active = hq.start().catch(async (error) => { await hq.close(); active = undefined; throw error; });
  }
  return active;
}
export async function stopHq() { const current = active; active = undefined; if (current) await (await current).close(); }

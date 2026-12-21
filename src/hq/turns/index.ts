// Chat requests take turns per bot. Longer work has its own queue in HQ.
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import type { Bot, Engine, EngineChoice, EngineEvent, FailReason, Live, Row, RowBody, SafetyLevel, TurnInput } from "../contract.js";
import type { Origin } from "../../shared/protocol.js";
import { appendRow, dropRow, rewriteRow, rowsOf, type DroppedRow, type RowOptions } from "../rows.js";
import { buildContext } from "../../brain/context.js";
import { getBot } from "../bots.js";
import { progressLabel } from "../../brain/brain.js";
import { AsWritten, cleanSpoken, stripOpening, shortenSpoken } from "../../brain/spoken.js";
import { SPOKEN_AFTER_HANDOVER } from "../../brain/rules.js";
import { limitIn, limitSentence, noteMissedForLimit } from "../../brain/limit.js";
import { audit, logConversation, type Channel } from "../../store/log.js";
import { db } from "../../store/db.js";
import { bus } from "../../events.js";
import { onBrokerEvent, type ApprovalView, type BrokerEvent, type Outcome } from "../../broker/broker.js";
import { needSource, needsChanged, ownerMovedOnNeeds } from "../needs.js";
import { addUsage, usageOf } from "./usage.js";
import { ourToolName } from "../toolbox/config.js";
/** Looking up a tool (toolbox/core.ts) is not a step of the work: no step row, as for the engine's own tool search. */
const FINDER = "mcp__team__find_tools";
import { screenItem } from "../ownership.js";
import { describeScreen } from "../../gateway/surface.js";
import { mayBeQuiet, quietReply } from "../../gateway/fastTalk.js";
import { laneReason } from "../toolbox/lanes.js";
import { noteRequester, forgetRequester } from "./requester.js";
import { asksToThinkHarder, forgetDeeper, noteDeeper, turnChoice } from "./effort.js";
import { dropJobAllows, endJobAllow, ownerMovedOn, waitingForEngine } from "../engines/approvals.js";
import { signInSentence } from "../engines/signins.js";
import { withoutMedia } from "./media.js";
import { colleagueWordsIn } from "../../company/inbox.js";

export type TurnDeps = {
  engineFor(bot: Bot): Engine;
  chatOnlyEngine(): Engine;
  getBot(id: string): Bot | null;
  level(): SafetyLevel;
  /** question: this turn answers another bot's ask_bot (for the turn record's lane). */
  /** outside: the kinds of outside words the turn is given with its recent conversation (a colleague's message:
   *  src/company), marked on its context from the start (brain/turn.ts ctx.external). */
  beginBotTurn(botId: string, t: { job_id: string | null; origin: Origin | null; test: boolean; background: boolean; unasked?: boolean; question?: boolean; given_items?: string[]; outside?: string[]; said?: string; note?: (line: string) => void }): unknown;
  endBotTurn(botId: string): void;
  noteBuiltinTool(botId: string, toolName: string): void;
  /** The owner's newly sent photos, as pictures to pass on with his message (see turns/pictures.ts). photos: those of
   *  them he sent from his apps, which his message then shows. */
  sentPictures?(bot: string, conversation: string, room: number): Promise<{ ids: string[]; images: string[]; words: string; photos?: string[] }>;
  picturesGiven?(conversation: string, ids: string[]): void;
  now?: () => Date;
  stopWork?(bot: string): void;
  /** Plain words when no start can be asked for this bot just now (hq.ts notStartable), said in place of "I've asked it
   *  to start"; null when one can. */
  notStartable?(bot: Bot): string | null;
};
/** quiet: talking fast, the bot had nothing to add to what the call's voice already answered (Ask.voiceSaid). */
export type TurnResult = { ok: boolean; text: string; spoken: string; failed?: FailReason; quiet?: boolean };
export type BotQuestion = {
  from: string; to: string; question: string; instructions: string; test: boolean;
  /** The asking turn was a routine or other background work, or a quiet look nobody asked for: so is the answering turn. */
  background?: boolean; unasked?: boolean;
  signal?: AbortSignal; started(id: string): void; progress(used: number): void;
};
export type Ask = {
  /** His words; empty for a message of photos alone (photos then says which). */
  text: string;
  images?: string[];
  /** The file ids of his own photos that went with his words: kept with his message, so the apps show them. */
  photos?: string[];
  via: "typed" | "voice" | "siri" | "routine" | "bot";
  origin: Origin | null;
  test?: boolean;
  background?: boolean;
  /** Started by a quiet look nobody asked for (a question it asked, a job it handed over): never owner-asked. */
  unasked?: boolean;
  /** Words the app wrote itself on his behalf (his tap on Approve, an onboarding button), not his own typing or speech:
   *  never his own request for his PC, and they never hand the mouse and keyboard back (requester.ts madeByApp). */
  byApp?: boolean;
  onScreen?: string | null;
  given_items?: string[];
  from?: "owner" | "other-bot" | "system";
  who?: string;
  question?: string;
  onUsage?: (used: number) => void;
  onDone?: (result: TurnResult) => void;
  /** Talking fast on a call (gateway/fastTalk.ts): what the call's voice already answered by itself. If the bot replies
   *  that it has nothing to add, those words are its answer in the conversation and the result is quiet. */
  voiceSaid?: string;
  /** His own words on a call, said as the answer is written (voice.speak_as_written, brain/spoken.ts AsWritten): each
   *  whole sentence goes to say() as soon as the one after it has begun; false back stops it for the rest of the turn.
   *  stepped(): words were said and then a step began. */
  speak?: { say: (sentence: string) => boolean; stepped?: () => void };
};
export type TurnEnded = { bot: string; job_id: string; generation: number; test: boolean; background: boolean; result: TurnResult };
type Events = { row: [Row]; "row-dropped": [DroppedRow]; live: [Live]; "turn-ended": [TurnEnded] };
type Job = { id: string; bot: Bot; ask: Ask; rows: RowOptions; hops: number; chain?: string[]; contextSeq?: number };
type Active = { job: Job; abort: AbortController; safety: boolean };
type Lane = { queue: Job[]; active?: Active; live: Live; draining: boolean };
/** row: the card in the conversation; none for one his yes for the whole task covered (broker.ts TaskWide), whose
 *  result still reaches the bot. */
/** view, at: a card waiting for his tap, for the "needs you" layer (hq/needs.ts). */
type Approval = { job: Job; row: Row | null; settled: boolean; title?: string; view?: ApprovalView; at?: number };
const providerName = (p: EngineChoice["provider"]) => p === "anthropic" ? "Claude" : p === "openrouter" ? "OpenRouter" : "OpenAI";
/** "[a photo]", "[3 photos]": his photos in a line of the recent conversation, or his whole message when it had no words. */
const photoWords = (photos?: string[]) => photos?.length ? `[${photos.length === 1 ? "a photo" : `${photos.length} photos`}]` : "";
/** His words as the bot and the records read them: a message of photos alone is said to be one. */
const askWords = (a: Pick<Ask, "text" | "photos">) => a.text || (a.photos?.length ? `${photoWords(a.photos)} (no words)` : "");
const switched = (text: string) => /\b(switch(?:ed|ing)?|carrying on with|fall(?:ing)? back|using .* instead|changed? (?:engine|model|provider))\b/i.test(text);
function label(name: string) {
  if (name === "engine_approval") return "Waiting for your OK";
  if (name.startsWith("mcp__")) return progressLabel(name);
  if (name.startsWith("browser_")) return "Using its browser";
  if (name.startsWith("skill")) return "Checking how it's done";
  return ({ web_search: "Searching the web", web_extract: "Reading a web page", terminal: "Running a command on its computer", read_file: "Working on a file on its computer", write_file: "Working on a file on its computer", patch: "Working on a file on its computer", execute_code: "Running some code", todo: "Planning the steps" } as Record<string, string>)[name] ?? "Working";
}

/**
 * What a bot is told when its answer will be said aloud. On the owner's first real calls (19 November) a simple question
 * ("how many people are coming") got ten sentences read out over half a minute, and "the club weekend" got a recap of
 * everything done so far. A person on a call wants the answer, then to be able to ask for more.
 */
// On a call the whole answer is read out. It used to be cut after about two sentences ("The rest is in the
// conversation."), and the owner found he had been missing most of what was said without knowing it.
/** Added to his call turns when the answer is said as it is written. */
export const AS_WRITTEN = "On this call your words are read out as you write them, a sentence at a time. Before a step (a look, a search, any tool), write nothing; write the answer once you have what it needs, and never say something is so before you know it.";
export const ALOUD = "You are being read aloud on a call, and to the owner the voice is you: one person. Any hello, how-are-you or thanks has already been answered in your voice, so do not greet, do not answer or ask a pleasantry, and do not ask how their day is; go straight to what they asked. Everything you write is read out, all of it, and it is the only part the owner is sure to take in: he may not be looking at the screen. So write for the ear: the answer first, then whatever else he needs to hear, in plain spoken sentences, as long as that takes and no longer. Leave nothing he needs for the text alone. Write nothing you would not want read out: no headings, bullet marks, tables or web addresses (say who it is from and put the address on screen). Something to look at rather than hear (a long list, a table, many exact figures, a picture) goes on screen with a show tool: say its main points aloud and say that the rest is on screen. Do not recap earlier work unless asked. If they only name a job or a thing without asking anything, say in a sentence that you have it and ask what they need. One question back at most.";
/** Siri reads a short answer and hands the phone back, so its answers are still kept to a sentence or two. */
export const ALOUD_SHORT = "You are being read aloud on a call, and to the owner the voice is you: one person. Any hello, how-are-you or thanks has already been answered in your voice, so do not greet, do not answer or ask a pleasantry, and do not ask how their day is; go straight to what they asked. Answer the way a person would across a table: the answer first, in one or two short sentences, about ten seconds of speech. More than two short sentences will be cut off when read out; the rest only shows as text. If more is worth having (exact figures, several items, a list, your reasoning, what you are unsure of), put it on screen with a show tool and say in a few words that it is there; do not read it out and do not recap earlier work unless asked. If they only name a job or a thing without asking anything, say in a sentence that you have it and ask what they need. One question back at most.";
/** Said as it is written: his own words on a call, never a check of what the call's voice said (that may still be
 *  "nothing to add" or a correction, known only from the whole reply), never a question between bots. */
const asWritten = (a: Ask) => !!a.speak && a.via === "voice" && !a.voiceSaid && !a.background && a.question === undefined && (!a.from || a.from === "owner");
/**
 * A bot's own words reach us a few letters at a time. Shown as they came, the "what it's doing" line flickered through
 * half-words ("I'm sett", "leaners clos"). Keep what has arrived and show the sentence it is on, cut at a whole word.
 */
export function inWords(said: { text: string }, piece: string): string | null {
  said.text = (said.text + piece).slice(-600);
  const sentence = said.text.replace(/\s+/g, " ").split(/(?<=[.!?:])\s+/).filter((part) => part.trim()).at(-1) ?? "";
  // The last word may still be arriving: leave it off until a space or a full stop follows it.
  // (A status line from the engine arrives whole, several words at once: that is shown as it is.)
  const arrivedWhole = piece.trim().split(/\s+/).length >= 3;
  const whole = arrivedWhole || /\s$/.test(said.text) || /[.!?:,;]$/.test(sentence) ? sentence : sentence.replace(/\s*\S*$/, "");
  const line = whole.trim().replace(/^[#*\->\s]+/, "");
  return line.length < 3 ? null : line.length > 110 ? line.slice(0, 110).replace(/\s+\S*$/, "") + "…" : line;
}
/**
 * A spoken turn thinks at medium at most: on a call he is waiting in silence, and anything that needs longer thought is
 * taken away as longer work, which runs at the bot's full setting. (His main bot at high took 14 to 35 seconds a reply.)
 */
export { quickChoice } from "./effort.js";

export class TurnQueues extends EventEmitter<Events> {
  private lanes = new Map<string, Lane>();
  private jobs = new Map<string, Job>();
  private approvals = new Map<string, Approval>();
  private questions = new Set<{ from: string; to: string; cancel(reason: string): void }>();
  private wallNotices = new Map<string, string>();
  private closed = false;
  private lastLevel: SafetyLevel;
  private unsubscribe: () => void;
  private offNeeds: () => void;
  private now: () => Date;
  constructor(private deps: TurnDeps) {
    super();
    this.now = deps.now ?? (() => new Date());
    this.lastLevel = deps.level();
    this.unsubscribe = onBrokerEvent((event) => this.broker(event));
    // Tavi's own approvals waiting in a bot's conversation are in the "needs you" layer on both apps, answered as before.
    this.offNeeds = needSource("approval", () => [...this.approvals.values()].filter((a) => !a.settled && a.row && a.view).map((a) => ({
      id: a.view!.id, kind: "approval" as const, bot: a.job.bot.id, botName: a.job.bot.name, line: a.view!.subject || "Waiting for your tap", at: a.at ?? 0,
      approval: { nonce: a.view!.nonce, ...(a.view!.task ? { task: a.view!.task } : {}) } })));
    bus.on("item", this.item);
    this.restore();
  }
  private save(job: Job, state: string) {
    if (!job.ask.test) db.prepare("INSERT INTO turn_requests(id,state,job_json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,job_json=excluded.job_json")
      .run(job.id, state, JSON.stringify(job));
  }
  private startDrain(bot: string) {
    const lane = this.lane(bot);
    if (lane.draining || this.closed) return;
    lane.draining = true;
    queueMicrotask(() => { void this.drain(bot); });
  }
  private restore() {
    const saved = db.prepare(`SELECT state,job_json FROM turn_requests t WHERE state IN ('queued','running') OR EXISTS (
      SELECT 1 FROM approvals a JOIN bot_rows r ON json_extract(r.body_json,'$.ref')=a.id
      WHERE a.job_id=t.id AND r.kind='card' AND json_extract(r.body_json,'$.card')='approval' AND json_extract(r.body_json,'$.state')='waiting'
    ) ORDER BY rowid`).all() as { state: string; job_json: string }[];
    for (const record of saved) {
      const job = JSON.parse(record.job_json) as Job;
      const bot = this.deps.getBot(job.bot.id);
      if (!bot) continue;
      this.jobs.set(job.id, job);
      if (record.state === "running") {
        for (const row of rowsOf(job.bot.id, job.bot.generation)) {
          if (row.seq <= (job.contextSeq ?? 0)) continue;
          if (row.body.kind === "step" && !row.body.job && row.body.state === "running") this.rewrite(job, row, { ...row.body, state: "failed" });
          if (row.body.kind === "message" && row.body.streaming) this.rewrite(job, row, { ...row.body, streaming: false });
        }
        this.add(job, { kind: "notice", tone: "warn", text: "The app restarted before this request finished. Check any changes before asking me to try again." });
        this.save(job, "interrupted");
      }
      if (record.state !== "queued") continue;
      if (job.bot.generation !== bot.generation || job.ask.question !== undefined) { this.save(job, "cancelled"); continue; }
      this.lane(bot.id).queue.push(job);
    }
    // Approval rows and their broker job ids survive even if the app closed before hearing the decision.
    const cards = db.prepare("SELECT bot,generation,seq FROM bot_rows WHERE kind='card' AND json_extract(body_json,'$.card')='approval' AND json_extract(body_json,'$.state')='waiting'").all() as { bot: string; generation: number; seq: number }[];
    const decisions: { event: BrokerEvent; followUp: boolean }[] = [];
    for (const card of cards) {
      const row = rowsOf(card.bot, card.generation).find(r => r.seq === card.seq)!;
      if (row.body.kind !== "card") continue;
      const a = db.prepare("SELECT id,job_id,status,outcome_json,expires_at,decided_at FROM approvals WHERE id=?").get(row.body.ref) as { id: string; job_id: string; status: string; outcome_json: string | null; expires_at: string; decided_at: string | null } | undefined;
      if (!a) continue;
      const bot = this.deps.getBot(card.bot);
      if (!bot) continue;
      this.lane(bot.id);
      const job = this.jobs.get(a.job_id) ?? { id: a.job_id, bot: { ...bot, generation: card.generation }, ask: { text: "", via: "bot" as const, origin: null }, rows: {}, hops: 0 };
      this.jobs.set(job.id, job);
      this.approvals.set(a.id, { job, row, settled: false });
      if (a.status === "pending" && a.expires_at > this.now().toISOString()) continue;
      if (a.status === "pending") db.prepare("UPDATE approvals SET status='expired' WHERE id=? AND status='pending'").run(a.id);
      const action = db.prepare("SELECT status,error,updated_at FROM actions WHERE approval_id=? ORDER BY created_at DESC LIMIT 1").get(a.id) as { status: Outcome["status"]; error: string | null; updated_at: string } | undefined;
      const outcome: Outcome = a.outcome_json ? JSON.parse(a.outcome_json) : {
        approvalId: a.id, terminal: true,
        status: a.status === "rejected" ? "rejected" : a.status === "expired" || a.status === "pending" ? "expired" : action && !["executing", "pending"].includes(action.status) ? action.status : "unknown",
        message: action?.error || "The saved approval decision was recovered after the app restarted. Check the result before trying again.",
      };
      // Expiry is when the grant stopped being live, even if a later tap recorded decided_at.
      // For consumed grants the owner's decision is authoritative; an old action is a fallback only.
      const endedAt = outcome.status === "expired" ? a.expires_at : a.decided_at ?? action?.updated_at;
      const age = this.now().getTime() - Date.parse(endedAt ?? "");
      decisions.push({ event: { type: "outcome", outcome }, followUp: age >= 0 && age <= 30 * 60_000 });
    }
    for (const decision of decisions) this.broker(decision.event, decision.followUp);
    for (const [id, lane] of this.lanes) {
      this.update(id, { state: lane.queue.length ? "queued" : this.waiting(id) ? "waiting_for_owner" : "idle" });
      if (lane.queue.length) this.startDrain(id);
    }
    for (const [id, job] of this.jobs) if (![...this.approvals.values()].some(a => a.job === job)) this.jobs.delete(id);
  }
  private lane(bot: string): Lane {
    let lane = this.lanes.get(bot);
    if (!lane) {
      lane = { queue: [], draining: false, live: { bot, state: "idle", doing: null, since: null, steps: 0, queued: 0 } };
      this.lanes.set(bot, lane);
    }
    return lane;
  }
  live(bot: string): Live {
    const current = this.deps.getBot(bot);
    return { ...this.lane(bot).live, ...(current ? { reason: laneReason(current) } : {}) };
  }
  workState(bot: string, work: NonNullable<Live["work"]>) { this.update(bot, { work }); }
  /**
   * A piece of work's command question opened or closed (engines/approvals.ts). Work runs outside this queue, so the bot
   * is marked here: Needs your OK on both apps while its card is open, as for a question in his own conversation.
   */
  engineWait(botId: string) {
    const lane = this.lane(botId), waiting = this.waiting(botId), live = lane.live;
    if (waiting) { this.update(botId, { state: "waiting_for_owner", doing: "Waiting for your OK", waitingSince: live.waitingSince ?? this.now().toISOString() }); return; }
    if (live.state !== "waiting_for_owner") return;
    this.update(botId, lane.active ? { state: "working", waitingSince: null } : { state: lane.queue.length ? "queued" : "idle", doing: null, waitingSince: null });
  }
  /** A turn of this bot's is in hand (from the moment the queue takes it to the moment it lets go), whatever its state
   *  reads: a turn stopped at a command question reads "waiting_for_owner" and is still running. */
  inHand(bot: string): boolean { return !!this.lanes.get(bot)?.active; }
  liveAll(): Live[] { return [...this.lanes.keys()].map((id) => this.live(id)); }
  usage(bot: string) { return usageOf(bot, this.now()); }
  /**
   * A row that belongs to no running turn: what a longer piece of work made, or said when it finished. Without this a
   * job's model and its closing words never reached the conversation (the owner's first table: made, and not shown).
   */
  post(botId: string, body: RowBody, opts: { test?: boolean; scope?: string } = {}): Row | null {
    const bot = this.deps.getBot(botId);
    if (!bot) return null;
    const row = appendRow(bot.id, bot.generation, body, { test: !!opts.test, ...(opts.scope ? { scope: opts.scope } : {}), now: this.now() });
    this.emit("row", row);
    return row;
  }
  workSteps(botId: string, job: string, title: string, since: string, test = false) {
    const bot = this.deps.getBot(botId);
    const steps = new Map<string, { row: Row; at: number }>();
    let finished = false;
    const rewrite = (step: { row: Row; at: number }, patch: Partial<Extract<RowBody, { kind: "step" }>>) => {
      if (step.row.body.kind !== "step") return;
      step.row = rewriteRow(step.row.bot, step.row.generation, step.row.seq, { ...step.row.body, ...patch });
      this.emit("row", step.row);
    };
    return {
      tool: (event: Extract<EngineEvent, { type: "tool" }>) => {
        const name = ourToolName(event.name);
        if (test || !bot || finished) return label(name);
        if (name === "tool_search" || name === "tool_describe" || name === FINDER) return;
        const step = steps.get(event.id);
        if (event.phase === "start") {
          if (step) return label(name);
          const row = appendRow(bot.id, bot.generation, { kind: "step", id: `${job}:${event.id}`, job, jobTitle: title, jobSince: since, tool: name, label: label(name), state: "running" }, { now: this.now() });
          steps.set(event.id, { row, at: this.now().getTime() });
          this.emit("row", row);
        } else if (step?.row.body.kind === "step" && step.row.body.state === "running") {
          rewrite(step, { state: event.ok === false ? "failed" : "ok", ms: Math.max(0, this.now().getTime() - step.at) });
        }
        return label(name);
      },
      finish: (ok: boolean) => {
        if (finished) return;
        finished = true;
        for (const step of steps.values()) if (step.row.body.kind === "step" && step.row.body.state === "running") rewrite(step, { state: ok ? "ok" : "failed", ms: Math.max(0, this.now().getTime() - step.at) });
        const last = [...steps.values()].at(-1);
        if (last) rewrite(last, { jobEndedAt: this.now().toISOString() });
      },
    };
  }
  private update(bot: string, patch: Partial<Live>) {
    const lane = this.lane(bot);
    Object.assign(lane.live, patch, { queued: lane.queue.length });
    this.emit("live", this.live(bot));
  }
  ask(botId: string, ask: Ask): { job_id: string; position: number } { return this.enqueue(botId, ask, 0); }
  private enqueue(botId: string, ask: Ask, hops: number, chain?: string[]) {
    if (this.closed) throw new Error("The turn queue is closed.");
    const bot = this.deps.getBot(botId);
    if (!bot) throw new Error("That bot could not be found.");
    const lane = this.lane(botId);
    const id = `lh-${botId}-${randomUUID()}`;
    const job: Job = { id, bot: structuredClone(bot), ask: structuredClone({ ...ask, onDone: undefined, onUsage: undefined, speak: undefined }), rows: { test: !!ask.test, scope: id }, hops, chain };
    if (!ask.background && ["typed", "voice", "siri"].includes(ask.via) && (!ask.from || ask.from === "owner")) {
      const open = screenItem({ origin: ask.origin });
      job.ask.given_items = open ? [open] : [];
      const client = ask.origin && "client" in ask.origin ? ask.origin.id : null;
      if (ask.onScreen === undefined && client) job.ask.onScreen = describeScreen(client);
    }
    job.ask.background = ask.background || ask.via === "routine";
    db.exec("SAVEPOINT enqueue_turn");
    let message: Row | undefined;
    try {
      if (ask.question === undefined) message = appendRow(bot.id, bot.generation, { kind: "message", from: ask.from ?? (ask.via === "routine" ? "system" : "owner"), ...(ask.who ? { who: ask.who } : {}), text: ask.text, via: ask.via, ...(ask.images ? { images: ask.images } : {}), ...(ask.photos?.length ? { photos: ask.photos } : {}) }, { ...job.rows, now: this.now() });
      job.contextSeq = message?.seq ?? rowsOf(bot.id, bot.generation, job.rows).at(-1)?.seq ?? 0;
      this.save(job, "queued");
      db.exec("RELEASE enqueue_turn");
    } catch (error) { db.exec("ROLLBACK TO enqueue_turn; RELEASE enqueue_turn"); throw error; }
    if (message) this.emit("row", message);
    job.ask.onDone = ask.onDone;
    job.ask.onUsage = ask.onUsage;
    if (ask.speak) job.ask.speak = ask.speak;
    const position = lane.queue.length + (lane.active ? 1 : 0);
    const owner = !ask.from || ask.from === "owner";
    const question = owner ? lane.queue.findIndex((j) => j.ask.question !== undefined) : -1;
    if (question >= 0) lane.queue.splice(question, 0, job);
    else lane.queue.push(job);
    this.update(botId, lane.active ? {} : { state: "queued" });
    // His own new words while this bot's turn waits on a command card of his conversation: the card closes as "You moved
    // on" (engines/approvals.ts), so his message is not held behind it for the engine's ten minutes. (On a call, words
    // said while the bot works stop that turn and start one with all his words: the card has closed with it already.)
    // So does a bot's ask to open his PC from the turn that is running (pc/access.ts): his new message is not held for it.
    if (lane.active && owner && !ask.test && !ask.background && !ask.byApp && ask.question === undefined && ["typed", "voice", "siri"].includes(ask.via)) { ownerMovedOn(botId); ownerMovedOnNeeds(botId); }
    this.startDrain(botId);
    return { job_id: id, position };
  }
  private async drain(botId: string) {
    const lane = this.lane(botId);
    try {
      while (lane.queue.length && !this.closed) {
        const level = this.deps.level();
        if (level !== this.lastLevel) this.levelChanged(level);
        const job = lane.queue.shift()!;
        this.save(job, "running");
        const active: Active = { job, abort: new AbortController(), safety: false };
        if (this.closed) active.abort.abort();
        lane.active = active;
        this.jobs.set(job.id, job);
        this.update(botId, { state: "thinking", doing: null, steps: 0, since: this.now().toISOString() });
        let result: TurnResult;
        try { result = await this.run(active); }
        catch { result = this.result(job, false, "Something went wrong on my side: I couldn't finish that request.", "error"); }
        this.save(job, "done");
        lane.active = undefined;
        if (![...this.approvals.values()].some((a) => a.job === job && !a.settled)) this.jobs.delete(job.id);
        this.update(botId, { state: lane.queue.length ? "queued" : this.waiting(botId) ? "waiting_for_owner" : "idle", doing: null, since: null });
        // A callback belongs to the caller. A faulty callback must not hold up this bot's next request.
        try { job.ask.onDone?.(result); } catch {}
        this.emit("turn-ended", { bot: botId, job_id: job.id, generation: job.bot.generation, test: !!job.ask.test, background: !!job.ask.background, result });
      }
    } finally { lane.draining = false; }
  }
  stopChat(botId: string) { this.lanes.get(botId)?.active?.abort.abort(); }
  cancelQueued(botId: string) {
    const lane = this.lane(botId);
    const cancelled = lane.queue.splice(0);
    for (const job of cancelled) {
      this.save(job, "cancelled");
      const result = this.result(job, false, "Stopped because a new conversation was started.", "stopped");
      try { job.ask.onDone?.(result); } catch {}
      this.emit("turn-ended", { bot: botId, job_id: job.id, generation: job.bot.generation, test: !!job.ask.test, background: !!job.ask.background, result });
    }
    this.update(botId, lane.active ? {} : { state: this.waiting(botId) ? "waiting_for_owner" : "idle" });
  }
  stop(botId: string) {
    for (const q of [...this.questions]) if (q.from === botId || q.to === botId) q.cancel("The owner stopped one of the bots. Ask the owner before trying again.");
    this.stopChat(botId); this.deps.stopWork?.(botId);
  }
  stopAll() { for (const id of this.lanes.keys()) this.stop(id); }
  levelChanged(level: SafetyLevel) {
    if (level === this.lastLevel) return;
    this.wallNotices.clear();
    this.lastLevel = level;
    // every allowance for a request or a task ends when the switch leaves open (each engine also does this itself)
    if (level !== "open") dropJobAllows();
    if (level !== "open") for (const q of [...this.questions]) q.cancel("The safety switch stopped the question.");
    if (level !== "open") for (const lane of this.lanes.values()) if (lane.active) {
      lane.active.safety = true;
      lane.active.abort.abort();
    }
  }
  private add(job: Job, body: RowBody) {
    const row = appendRow(job.bot.id, job.bot.generation, body, { ...job.rows, now: this.now() });
    this.emit("row", row);
    return row;
  }
  private rewrite(job: Job, row: Row, body: RowBody) {
    const next = rewriteRow(row.bot, row.generation, row.seq, body, job.rows);
    this.emit("row", next);
    return next;
  }
  /** His own message (the turn's opening line) gains the photos that went with it: their ids only, at most eight. */
  private showPhotos(job: Job, ids: string[]) {
    if (!job.contextSeq) return;
    const [row] = rowsOf(job.bot.id, job.bot.generation, { ...job.rows, afterSeq: job.contextSeq - 1, limit: 1 });
    if (row?.seq !== job.contextSeq || row.body.kind !== "message" || row.body.from !== "owner") return;
    const photos = [...new Set([...(row.body.photos ?? []), ...ids])].slice(0, 8);
    if (photos.length > (row.body.photos?.length ?? 0)) this.rewrite(job, row, { ...row.body, photos });
  }
  private result(job: Job, ok: boolean, text: string, failed?: FailReason): TurnResult {
    const full = job.ask.via === "voice" || job.ask.via === "siri" ? stripOpening(cleanSpoken(text), job.ask.text) : text;
    // A call hears the whole answer. Only Siri's is shortened.
    const spoken = job.ask.via === "siri" && job.ask.from !== "system" && !job.ask.background ? shortenSpoken(full) : full;
    if (spoken !== full) audit("voice", "spoken.shortened", job.id, { bot: job.bot.id, via: job.ask.via, shortened: true, full_chars: text.length, spoken_chars: spoken.length });
    return { ok, text, spoken, ...(failed ? { failed } : {}) };
  }
  private instructions(job: Job) { return this.turnWords(job).text; }
  /** The turn's own words, with the recent conversation in them line by line with the rows they came from, and the
   *  Context block as written in them (an engine that keeps the conversation gives a session only the lines it has not
   *  seen and the Context sections that changed: engines/turn-words.ts). */
  private turnWords(job: Job): { text: string; recent: NonNullable<TurnInput["recent"]>; context: string } {
    const a = job.ask;
    const how = a.background || a.via === "routine" ? "This is a routine with nobody listening."
      : a.from === "system" ? "This is a system update about this bot's work."
      : a.via === "voice" ? `The owner is asking by voice (transcribed; may contain errors). ${ALOUD}`
      : a.via === "siri" ? `The owner is asking from Siri. ${ALOUD_SHORT}`
      : a.via === "bot" ? `This message is from ${a.who ?? "another bot"}.` : "The owner typed this on the phone.";
    const messages = a.test ? [] : this.conversationMessages(job.bot);
    const recent = a.question !== undefined ? messages.slice(-17) : messages.filter(r => r.seq !== job.contextSeq).slice(-16);
    const rows = recent.map((r) => ({ seq: r.seq, line: r.body.kind === "message" ? `${r.body.who ?? r.body.from}: ${[r.body.text, photoWords(r.body.photos)].filter(Boolean).join(" ")}` : "" }));
    const block = `Recent conversation:\n${rows.map((r) => r.line).join("\n")}`;
    // (the lead sees the other bots' work too, each with its bot: brain/tasks.ts teamWorkLines)
    const team = job.bot.lead ? (id: string) => getBot(id)?.name : undefined;
    const context = `Context:\n${buildContext(askWords(a), a.onScreen, { background: a.background || a.via === "routine", bot: job.bot.id, given_items: a.given_items, team })}`;
    const text = [
      context,
      `You are ${job.bot.name}, one of the owner's team of bots. Your role: ${job.bot.role}.`,
      how,
      block,
      `Current work:\n${(this.live(job.bot.id).work ?? []).map((w) => `${w.title}: ${w.state}; ${w.doing ?? "waiting to start"}; ${w.steps} steps`).join("\n") || "Nothing running."}`,
      ...(a.via === "voice" || a.via === "siri" ? [SPOKEN_AFTER_HANDOVER] : []),
      ...(asWritten(a) ? [AS_WRITTEN] : []),
      ...(a.images?.length ? [`Sent with this message: ${a.images.length} ${a.images.length === 1 ? "picture" : "pictures"}. Look at them before answering about them.`] : []),
      ...(a.question !== undefined ? [a.question] : []),
    ].join("\n\n");
    // (his own message is this turn's input: with a question, the line that asks is in the recent words instead)
    return { text, context, recent: { block, rows, ...(a.question === undefined && job.contextSeq ? { own: job.contextSeq } : {}) } };
  }
  quietInstructions(bot: Bot, text: string) {
    return this.instructions({ id: "quiet", bot, hops: 0, rows: { test: true }, ask: {
      text, via: "routine", origin: null, background: true, question: "This is a quiet look. Return only the requested decision. Change nothing and send nothing.",
    } });
  }
  private conversationMessages(bot: Bot) {
    const waiting = new Set(this.lane(bot.id).queue.filter(job => job.bot.generation === bot.generation && job.ask.question === undefined).map(job => job.contextSeq));
    return rowsOf(bot.id, bot.generation).filter(r => !waiting.has(r.seq) && r.body.kind === "message" && !r.body.streaming);
  }
  private async run(active: Active): Promise<TurnResult> {
    const { job } = active;
    const { bot, ask } = job;
    const channel: Channel = ask.test ? "test" : ask.via === "routine" || ask.via === "bot" ? "system" : ask.via;
    const level = this.deps.level();
    if (level !== this.lastLevel) this.levelChanged(level);
    if (ask.question !== undefined && (level !== "open" || active.abort.signal.aborted || !this.deps.getBot(bot.id))) return this.result(job, false, "The question was stopped.", "stopped");
    const conversation = ask.test ? `lh-${bot.id}-test-${job.id}` : `lh-${bot.id}-g${bot.generation}`;
    const wallKey = ask.test ? conversation : `lh-${bot.id}-g${bot.generation}`;
    if (level === "walled" && this.wallNotices.get(wallKey) !== level) {
      this.add(job, { kind: "notice", tone: "stop", action: "open_switch", text: "The safety switch is on (walled off). I can talk, but I can't look at anything or do anything until you switch it back." });
      this.wallNotices.set(wallKey, level);
    }
    const keepLog = !ask.test || ask.question === undefined;
    if (keepLog) logConversation(ask.from === "system" || ask.via === "routine" ? "system" : "user", channel, askWords(ask), job.id);
    const finish = (result: TurnResult) => { if (keepLog) logConversation("assistant", channel, result.spoken, job.id); return result; };
    if (level === "paused" || level === "killed") {
      const text = level === "paused" ? "The safety switch is on (paused). Your message is kept, but I can't work on it until you switch it back." : "The safety switch is on (killed). Your message is kept, but I can't work on it until you switch it back.";
      this.add(job, { kind: "notice", tone: "stop", action: "open_switch", text });
      return finish(this.result(job, false, text, "stopped"));
    }
    let answer: Row | undefined;
    let text = "", written = ""; // (written: as the engine wrote it; text: as he sees it, media.ts)
    let lastFlush = -Infinity;
    let choice = bot.primary;
    let terminal: Extract<EngineEvent, { type: "done" | "failed" }> | undefined;
    const steps = new Map<string, { row: Row; at: number }>();
    const said = { text: "" };
    let began = false;
    let used = 0;
    /** Talking fast: the bot had nothing to add to what the call's voice already said (its words are the answer). */
    let quiet = false;
    const early = asWritten(ask) ? new AsWritten({ question: ask.text, names: [], say: ask.speak!.say, stepped: ask.speak!.stepped }) : null;
    const flush = (final = false) => {
      if (ask.question !== undefined) return;
      if (!text && !answer && !final) return;
      // (talking fast, a reply that may still be "nothing to add" is kept off his screen until it is clear; what the
      // voice already said comes first in the message, as it did on the call)
      if (!final && ask.voiceSaid && mayBeQuiet(text)) return;
      const shown = ask.voiceSaid && !quiet ? `${ask.voiceSaid}\n\n${text}`.trim() : text;
      const body: RowBody = { kind: "message", from: "bot", text: shown, streaming: !final, ...(final ? { engine: choice } : {}) };
      answer = answer ? this.rewrite(job, answer, body) : this.add(job, body);
      lastFlush = this.now().getTime();
    };
    const event = (e: EngineEvent) => {
      if (active.abort.signal.aborted || terminal) return;
      switch (e.type) {
        case "draft": early?.text(e.delta); break;
        case "text":
          written += e.delta; text = withoutMedia(written);
          this.update(bot.id, { state: this.waiting(bot.id) ? "waiting_for_owner" : "working" });
          if (this.now().getTime() - lastFlush >= 150) flush();
          break;
        case "tool": {
          // Hermes knows one of our tool servers by another name (see toolbox/config.ts); use ours from here on.
          e = { ...e, name: ourToolName(e.name) };
          if (e.phase === "start" && !e.name.startsWith("mcp__")) this.deps.noteBuiltinTool(bot.id, e.name);
          if (e.phase === "start") early?.step(); // (looking a tool up is a step too: what comes after is new words)
          if (e.name === "tool_search" || e.name === "tool_describe" || e.name === FINDER) break;
          if (e.phase === "start") {
            if (steps.has(e.id)) break;
            const plain = label(e.name);
            steps.set(e.id, { row: this.add(job, { kind: "step", id: e.id, tool: e.name, label: plain, state: "running" }), at: this.now().getTime() });
            said.text = "";
            this.update(bot.id, { state: this.waiting(bot.id) ? "waiting_for_owner" : "working", doing: plain, steps: this.lane(bot.id).live.steps + 1 });
          } else {
            const step = steps.get(e.id);
            if (step?.row.body.kind === "step" && step.row.body.state === "running") step.row = this.rewrite(job, step.row, { ...step.row.body, state: e.ok === false ? "failed" : "ok", ms: Math.max(0, this.now().getTime() - step.at) });
          }
          break;
        }
        case "thinking": { const line = inWords(said, e.delta); if (line) this.update(bot.id, { doing: line }); break; }
        case "status":
          if (e.text === "Waiting for your OK" || e.text === "The permission question has closed.") { said.text = ""; this.update(bot.id, { state: this.waiting(bot.id) ? "waiting_for_owner" : "working", doing: e.text, waitingSince: this.waiting(bot.id) ? this.now().toISOString() : null }); break; }
          // A switch of subscription arrives whole; a bot's own words arrive a few letters at a time.
          { const line = switched(e.text) ? e.text : inWords(said, e.text); if (line) this.update(bot.id, { doing: line }); }
          if (switched(e.text)) {
            if (!e.quiet) this.add(job, { kind: "notice", tone: "info", text: e.text });
            const target = e.text.split(/\b(?:with|to|using)\b/i).at(-1) ?? "";
            choice = [bot.primary, ...bot.fallbacks].find((c) => target.toLowerCase().includes(providerName(c.provider).toLowerCase())) ?? choice;
          }
          break;
        case "usage":
          choice = e.engine;
          used += e.input + e.output;
          ask.onUsage?.(used);
          if (!ask.test) addUsage(bot.id, e.engine.provider, e.input, e.output, this.now());
          break;
        case "done": choice = e.engine; text = withoutMedia(e.text); terminal = e; break;
        case "failed": terminal = e; break;
      }
    };
    try {
      const { text: instructions, recent, context } = this.turnWords(job);
      const engine = level === "walled" ? this.deps.chatOnlyEngine() : this.deps.engineFor(bot);
      noteRequester(job.id, (!ask.from || ask.from === "owner") && ["typed", "voice", "siri"].includes(ask.via), !!ask.byApp);
      // His own line in his conversation with the bot (typed, spoken or Siri; not a routine, a quiet look, a question
      // between bots or a system line), and whether it asks to think harder (effort.ts): set before the request goes.
      const own = (!ask.from || ask.from === "owner") && ["typed", "voice", "siri"].includes(ask.via) && !ask.background && !ask.unasked && ask.question === undefined;
      const deeper = own && !ask.byApp && asksToThinkHarder(ask.text);
      if (deeper) noteDeeper(job.id);
      began = true;
      // A colleague's message in the recent conversation that the bot has not answered since is another person's words
      // (src/company): this turn has read outside words, as one that read a web page or an email has.
      const colleague = ask.test ? null : colleagueWordsIn(bot.id, bot.generation, recent.rows.map((r) => r.seq));
      const ctx = this.deps.beginBotTurn(bot.id, { job_id: job.id, origin: ask.origin, test: !!ask.test, background: !!ask.background || ask.via === "routine", ...(ask.unasked ? { unasked: true } : {}), ...(ask.question !== undefined ? { question: true } : {}), ...(colleague ? { outside: [colleague] } : {}), ...(own && !ask.byApp ? { said: ask.text } : {}), given_items: ask.given_items, note: (line) => {
        if (!active.abort.signal.aborted && !terminal) this.update(bot.id, { doing: line });
      } });
      if (ctx && typeof ctx === "object") Object.assign(ctx, { given_items: ask.given_items });
      // His own photos travel with his own words to a Hermes bot (the only engine that passes pictures on), and with the
      // words a button wrote for him (byApp: a sketch sent, the pad's Show, a Health page's photo are those pictures).
      const ownWords = !ask.test && !ask.background && ask.question === undefined && (!ask.from || ask.from === "owner") && ["typed", "voice", "siri"].includes(ask.via);
      const sent = ownWords && level === "open" && bot.engine === "hermes" && !active.abort.signal.aborted
        ? await this.deps.sentPictures?.(bot.id, conversation, 4 - (ask.images?.length ?? 0)).catch(() => undefined) : undefined;
      const images = sent?.images.length ? [...(ask.images ?? []), ...sent.images] : ask.images;
      // His photos that travel with this message (his spoken words too) are shown with it in his conversation.
      if (sent?.photos?.length) this.showPhotos(job, sent.photos);
      if (!active.abort.signal.aborted) await engine.run(bot, { text: askWords(ask), images, instructions: sent?.images.length ? `${instructions}\n\n${sent.words}` : instructions, recent, context, conversation, choice: turnChoice(bot, { own, deeper }), ...(own ? { own: true } : {}), ...(deeper ? { deeper: true } : {}), ...(ask.via === "voice" && !ask.background && (!ask.from || ask.from === "owner") ? { call: true } : {}) }, event, active.abort.signal);
      if (sent?.ids.length && (terminal as { type?: string } | undefined)?.type === "done") this.deps.picturesGiven?.(conversation, sent.ids);
      if (active.abort.signal.aborted) terminal = { type: "failed", reason: "stopped", message: "" };
      terminal ??= { type: "failed", reason: "engine_down", message: "" };
    } catch (e) {
      terminal = { type: "failed", reason: active.abort.signal.aborted ? "stopped" : "error", message: e instanceof Error ? e.message : String(e) };
    } finally {
      forgetRequester(job.id); forgetDeeper(job.id);
      // Allow for this request ends with the turn it was given in: never his next message.
      endJobAllow(job.id);
      if (began) {
        try { this.deps.endBotTurn(bot.id); }
        catch { terminal = { type: "failed", reason: "error", message: "I couldn't finish closing that request" }; }
      }
    }
    for (const step of steps.values()) if (step.row.body.kind === "step" && step.row.body.state === "running") {
      step.row = this.rewrite(job, step.row, { ...step.row.body, state: terminal?.type === "done" ? "ok" : "failed", ms: Math.max(0, this.now().getTime() - step.at) });
    }
    early?.stop();
    if (terminal?.type === "done") {
      // Said as it was written: what he heard before a step stays in the answer, even if the final reply leaves it out.
      if (early) text = early.kept(text);
      // Talking fast: nothing to add to what the call's voice already said. Its words are the answer in the conversation.
      quiet = !!ask.voiceSaid && quietReply(text);
      if (quiet) text = ask.voiceSaid!;
      flush(true);
      // (otherwise the voice's own answer was said first, and is kept first)
      if (keepLog && ask.voiceSaid && !quiet) logConversation("assistant", channel, ask.voiceSaid, job.id);
      return finish(quiet ? { ...this.result(job, true, text), quiet: true } : this.result(job, true, text));
    }
    if (early?.said.length) {
      // (it failed after some of it was said aloud: what he heard stays in the conversation, as said; the words of a
      // checked engine come only at the end, so there may be no answer row yet)
      text = early.said.join(" ");
      flush(true);
      if (keepLog) logConversation("assistant", channel, text, job.id);
    } else if (answer) {
      const dropped = dropRow(answer.bot, answer.generation, answer.seq, job.rows);
      if (dropped) this.emit("row-dropped", dropped);
    }
    const failure = terminal?.type === "failed" ? terminal : { reason: "error" as const, message: "I couldn't finish that request" };
    const plan = providerName(choice.provider);
    let message: string;
    switch (failure.reason) {
      // (the same sentence for a piece of work, hq.ts, and so the same by voice, on the phone and on the PC)
      case "not_signed_in": message = signInSentence(bot.name, ("provider" in failure && failure.provider) || choice.provider); break;
      case "limit": {
        const lim = { resets: ("resetsAt" in failure ? failure.resetsAt : null) ?? limitIn(failure.message)?.resets ?? null };
        message = limitSentence(lim, this.now()).replace("Claude plan", `${plan} plan`);
        if (!ask.test && (ask.background || ask.via === "routine")) noteMissedForLimit(ask.text, lim, this.now());
        break;
      }
      case "stopped": message = active.safety ? "Stopped by the safety switch." : "Stopped."; break;
      case "engine_down": {
        // (it said a start had been asked for even when none could be: for three days after a Windows restart)
        const held = this.deps.notStartable?.(bot);
        if (held) { message = held; break; }
        message = `${bot.name}'s engine isn't running. I've asked it to start; try again in a minute.`;
        // Starting is a best effort. The caller can retry without waiting for a slow start here.
        try { void this.deps.engineFor(bot).ready(bot).catch(() => undefined); } catch {}
        break;
      }
      default: message = `Something went wrong on my side: ${failure.message.replace(/[\r\n]+/g, " ").trim().slice(0, 160).replace(/[.!]+$/, "") || "I couldn't finish that request"}.`;
    }
    this.add(job, { kind: "notice", tone: failure.reason === "stopped" ? "info" : "warn", text: message, ...(failure.reason === "not_signed_in" ? { action: "sign_in" as const } : {}) });
    return finish(this.result(job, false, message, failure.reason));
  }
  private waiting(botId: string) { return waitingForEngine(botId) || [...this.approvals.values()].some((a) => a.job.bot.id === botId && !a.settled && a.row !== null); }
  private item = (event: Parameters<typeof bus.emit<"item">>[1]) => {
    const id = event.turn?.job_id ?? event.item.job_id;
    const job = id ? this.jobs.get(id) : undefined;
    if (!job || this.lanes.get(job.bot.id)?.active?.job !== job || this.lanes.get(job.bot.id)?.active?.abort.signal.aborted) return;
    this.add(job, { kind: "card", card: "item", ref: event.item.id, title: event.item.title });
  };
  private broker(event: BrokerEvent, followUp = true) {
    if (event.type === "approval") {
      const id = event.approval.id;
      const jobId = (db.prepare("SELECT job_id FROM approvals WHERE id = ?").get(id) as { job_id: string | null } | undefined)?.job_id;
      const job = jobId ? this.jobs.get(jobId) : undefined;
      if (!job || this.lanes.get(job.bot.id)?.active?.job !== job || this.lanes.get(job.bot.id)?.active?.abort.signal.aborted || this.approvals.has(id)) return;
      if (event.approval.allowed) {
        // His yes for the whole task covers it: no card and nothing waits; the bot still hears the result.
        this.approvals.set(id, { job, row: null, settled: false, title: event.approval.subject || "A change" });
        return;
      }
      if (event.replaces) {
        const previous = this.approvals.get(event.replaces);
        if (previous?.row) {
          previous.settled = true;
          previous.row = this.rewrite(previous.job, previous.row, { kind: "card", card: "approval", ref: event.replaces, title: previous.row.body.kind === "card" ? previous.row.body.title : "Earlier request", state: "declined" });
          this.approvals.delete(event.replaces);
        }
      }
      const row = this.add(job, { kind: "card", card: "approval", ref: id, title: event.approval.subject || "Waiting for your tap", state: "waiting" });
      this.approvals.set(id, { job, row, settled: false, view: event.approval, at: this.now().getTime() });
      needsChanged();
      this.update(job.bot.id, { state: "waiting_for_owner", doing: "Waiting for your tap", waitingSince: this.lane(job.bot.id).live.waitingSince ?? this.now().toISOString() });
      return;
    }
    const id = event.type === "expired" ? event.approvalId : event.outcome.approvalId;
    const approval = this.approvals.get(id);
    if (!approval || approval.settled) return;
    const status = event.type === "expired" ? "expired" : event.outcome.status;
    if ((status === "refused" && (event.type !== "outcome" || !event.outcome.terminal)) || status === "pending" || status === "executing") return;
    const state = status === "expired" ? "expired" : status === "rejected" || status === "refused" ? "declined" : "approved";
    const message = event.type === "expired" ? "That one timed out. Ask me again and I'll redo it." : event.outcome.message;
    const title = approval.row?.body.kind === "card" ? approval.row.body.title : approval.title ?? "Request";
    db.exec("SAVEPOINT settle_turn_approval");
    try {
      if (approval.row) approval.row = this.rewrite(approval.job, approval.row, { kind: "card", card: "approval", ref: id, title, state });
      const job = approval.job;
      const said = status === "refused" ? "The action was refused" : !approval.row ? "Under his yes for this whole task, with no tap" : `The owner ${state}`;
      if (followUp && !this.closed && this.deps.getBot(job.bot.id)?.generation === job.bot.generation) this.enqueue(job.bot.id, {
        text: `${said}: ${title}. Result: ${message.replace(/[.!]+$/, "")}.`, from: "system", via: "bot", origin: job.ask.origin, test: job.ask.test, background: job.ask.background, unasked: job.ask.unasked,
      }, job.hops, job.chain);
      db.exec("RELEASE settle_turn_approval");
    } catch (error) { db.exec("ROLLBACK TO settle_turn_approval; RELEASE settle_turn_approval"); throw error; }
    approval.settled = true;
    this.approvals.delete(id);
    needsChanged();
    const job = approval.job;
    if (!this.waiting(job.bot.id)) this.update(job.bot.id, { waitingSince: null, ...(this.lane(job.bot.id).active || this.lane(job.bot.id).queue.length ? {} : { state: "idle", doing: null }) });
    if (this.lanes.get(job.bot.id)?.active?.job !== job && ![...this.approvals.values()].some((a) => a.job === job && !a.settled)) this.jobs.delete(job.id);
  }
  askBot(input: BotQuestion): Promise<TurnResult> {
    if (this.closed || this.deps.level() !== "open") throw new Error("The safety switch must be open to ask another bot.");
    const from = this.deps.getBot(input.from), to = this.deps.getBot(input.to);
    if (!from || !to) throw new Error("That bot is no longer on the team.");
    if (input.signal?.aborted) throw new Error("The job has stopped, so its question was not sent.");
    const source = this.lanes.get(from.id)?.active?.abort.signal;
    if (source?.aborted) throw new Error("The asking bot has stopped, so its question was not sent.");
    return new Promise<TurnResult>((resolve) => {
      let id = "", settled = false;
      const lane = this.lane(to.id);
      const line = (text: string) => {
        if (input.test) return;
        this.post(from.id, { kind: "message", from: "other-bot", who: to.id, via: "bot", text });
        this.post(to.id, { kind: "message", from: "other-bot", who: from.id, via: "bot", text });
      };
      const clean = () => {
        clearTimeout(timer); clearInterval(check);
        input.signal?.removeEventListener("abort", stopped);
        source?.removeEventListener("abort", sourceStopped);
        this.questions.delete(wait);
      };
      const cancel = (reason: string) => {
        if (settled) return;
        settled = true; clean();
        const queued = lane.queue.findIndex((j) => j.id === id);
        if (queued >= 0) lane.queue.splice(queued, 1);
        if (queued >= 0) db.prepare("UPDATE turn_requests SET state='cancelled' WHERE id=?").run(id);
        if (lane.active?.job.id === id) lane.active.abort.abort();
        this.update(to.id, lane.active ? {} : { state: lane.queue.length ? "queued" : "idle" });
        resolve({ ok: false, text: reason, spoken: reason, failed: "stopped" });
      };
      const wait = { from: from.id, to: to.id, cancel };
      const stopped = () => cancel("The job stopped while waiting for the answer. Say so in the hand-back or ask the owner.");
      const sourceStopped = () => cancel("The asking bot stopped waiting. Ask the owner before trying again.");
      const timer = setTimeout(() => cancel(`${to.name} did not answer in two minutes. Carry on and say so in the hand-back, or ask the owner.`), 120_000);
      const check = setInterval(() => {
        if (this.deps.level() !== "open") cancel("The safety switch stopped the question.");
        else if (!this.deps.getBot(from.id) || !this.deps.getBot(to.id)) cancel("One of the bots was removed while waiting for the answer.");
      }, 50);
      this.questions.add(wait);
      input.signal?.addEventListener("abort", stopped, { once: true });
      source?.addEventListener("abort", sourceStopped, { once: true });
      try {
        const queued = this.enqueue(to.id, {
          text: input.question, question: input.instructions, from: "other-bot", who: from.id, via: "bot", origin: null,
          test: input.test, background: input.background, unasked: input.unasked, onUsage: input.progress,
          onDone: (result) => {
            if (settled) return;
            if (input.signal?.aborted) { stopped(); return; }
            if (this.deps.level() !== "open") { cancel("The safety switch stopped the question."); return; }
            if (!this.deps.getBot(from.id) || !this.deps.getBot(to.id)) { cancel("One of the bots was removed while waiting for the answer."); return; }
            settled = true; clean();
            if (result.ok) line(`${to.name} answered ${from.name}: ${result.text}`);
            resolve(result);
          },
        }, 0);
        id = queued.job_id;
        input.started(id);
        line(`${from.name} asked ${to.name}: ${input.question}`);
      } catch { cancel("The question could not be sent."); }
    });
  }
  tell(fromBot: string, toBot: string, text: string, hops?: number): { job_id: string; position: number } {
    if (fromBot === toBot) throw new Error("A bot cannot send a message to itself.");
    if (!this.deps.getBot(fromBot)) throw new Error("That bot could not be found.");
    if (hops !== undefined && (!Number.isSafeInteger(hops) || hops < 0)) throw new Error("The number of messages in this chain must be a whole number from zero.");
    const current = this.lanes.get(fromBot)?.active?.job;
    const depth = Math.max(hops ?? 0, current?.hops ?? 0);
    if (depth >= 4) throw new Error("That's enough back and forth; ask the owner.");
    const chain = [...(current?.chain ?? [fromBot]), toBot];
    const queued = this.enqueue(toBot, {
      text, from: "other-bot", who: fromBot, via: "bot", origin: null, test: current?.ask.test, background: current?.ask.background, unasked: current?.ask.unasked,
      onDone: (result) => {
        if (this.closed || !this.deps.getBot(fromBot)) return;
        if (depth + 1 >= 4) {
          this.add(targetJob, { kind: "notice", tone: "info", text: "That's enough back and forth; ask the owner." });
          return;
        }
        this.enqueue(fromBot, { text: result.text, from: "other-bot", who: toBot, via: "bot", origin: null, test: current?.ask.test, background: current?.ask.background, unasked: current?.ask.unasked }, depth + 2, [...chain, fromBot]);
      },
    }, depth + 1, chain);
    const targetJob = this.lane(toBot).queue.find((job) => job.id === queued.job_id)!;
    return queued;
  }
  async askRoom(botIds: string[], message: string | Ask): Promise<Array<{ bot: string; result: TurnResult }>> {
    if (botIds.length > 4) throw new Error("A room can have at most four bots.");
    if (new Set(botIds).size !== botIds.length) throw new Error("Each bot can be in the room only once.");
    for (const id of botIds) if (!this.deps.getBot(id)) throw new Error("That bot could not be found.");
    const results: Array<{ bot: string; result: TurnResult }> = [];
    const original: Ask = typeof message === "string" ? { text: message, via: "typed", origin: null } : message;
    for (const bot of botIds) {
      const earlier = results.map((r) => `${this.deps.getBot(r.bot)?.name ?? r.bot}: ${r.result.text}`).join("\n\n");
      const result = await new Promise<TurnResult>((resolve) => this.ask(bot, { ...original, text: original.text + (earlier ? `\n\nEarlier answers in this room:\n${earlier}` : ""), onDone: resolve }));
      results.push({ bot, result });
    }
    return results;
  }
  // Call when the containing app closes, so no shared listeners are left behind.
  async close() {
    this.closed = true;
    this.stopAll();
    for (const lane of this.lanes.values()) for (const job of lane.queue.splice(0)) {
      try { job.ask.onDone?.(this.result(job, false, "The app closed before this request started. Your message is kept.", "stopped")); } catch {}
    }
    this.unsubscribe();
    this.offNeeds();
    bus.off("item", this.item);
    await Promise.all([...this.lanes.values()].map(async (lane) => {
      while (lane.draining) await new Promise((resolve) => setTimeout(resolve, 1));
    }));
    this.jobs.clear();
    this.approvals.clear();
  }
}
export type Turns = TurnQueues;
export const createTurns = (deps: TurnDeps): Turns => new TurnQueues(deps);

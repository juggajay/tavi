// One voice call as the gateway sees it through the sideband (Stage 10): what the owner says, what the voice says,
// hand-overs to the brain, and the answers sent back to be spoken. Kept out of server.ts so a scripted run of live events
// can be fed to it in a test.
//
// Everything is written to audit_log so a complaint ("it said okay twice") can be checked against what happened:
//   user  heard       the owner's words, once they're handled (handed: true when they went to the brain)
//   voice said        a finished line of the voice's own speech, with the hand-over it belongs to and whether it came
//                     before or after the answer was sent back
//   voice delegation  a hand-over, and whether new words came with it
//   voice commentary  something sent for the voice to say (its text, length and ms since the hand-over): the answer
//                     whole, or a sentence at a time while the brain writes it (Stage 10.5), or the one "Still on it."
//   voice appended    the voice service's receipt for it (where it landed on the call's timeline)
//   voice answered    the hand-over's answer is complete (how many pieces, how long it took)
//   voice interrupted the owner cut in while an answer was coming: the rest isn't sent
//   voice acted       the gateway started the turn itself, with no hand-over (Stage 18): why, and what the voice had said
//   voice hushed      at a round table the voice started talking by itself: told to stop (its sound is off on the device)
//   voice call.start / call.end
// Every row carries at_ms: where it sits on the call's own timeline (the voice service's clock), so the trace script
// (scripts/voice-trace.mjs) can put them in the order they were heard. A voice line said while the device had the call's
// voice muted (a round table, Stage 18.1) is marked unheard: it's in the record, but he never heard it.
//
// Stage 18: the voice is ears and a mouth; it doesn't decide whether work happens. Two things are done from the
// transcript by the gateway itself, hand-over or not, and the repeat guard (10.3) makes a late hand-over for the same
// words a quiet nothing, so one line of his is one turn:
//   - at a round table (and for the words that start one), each finished line of his goes to the round table about a
//     second after his last word, unless a hand-over has already taken it; the table's own voices coming back through
//     the speaker are dropped (deps.echo);
//   - anywhere else, when the voice answers him by itself with a promise of work, a refusal or a claim about what can be
//     done (promises.ts), or he named it, changed a setting or spoke to the guest by name, and no hand-over came for
//     those words within a short wait, they go to the brain, which is told what the voice already said.
import { audit, logConversation } from "../store/log.js";
import { createJob } from "../store/jobs.js";
import { leftToSay, remainderAfter } from "../brain/spoken.js";
import { listenForCallControls, type LiveEvent } from "./live.js";
import type { ClientCallControl } from "../shared/protocol.js";
import { continues, mustGo, noise, overreach, readoutPromise } from "./promises.js";
import { askedTapToTalk, updateSettings } from "../store/settings.js";
import { answers, saysAgain } from "./smalltalk.js";
import { ackOnly, askBack, CHAT_DONE, CHAT_NOTE, repeats } from "./fastTalk.js";

/** at: when the words reached the gateway (wall clock), for telling him from the round table's own voices. */
type Heard = { text: string; start: number; end: number; at: number; duringWork?: boolean };
export type SidebandLike = { send(e: Record<string, unknown>): string };

/** One hand-over to the brain and what came of it. */
export type Turn = {
  id: string; // delegation id
  utterance: string;
  jobId: string | null;
  handedAt: number; // wall-clock ms
  answered: boolean; // the answer (or its first piece) has been sent to the voice
  readOut: boolean; // the voice has started saying it
  done: boolean;
  finishedAt: number;
  sent: string[];
  abort: AbortController;
  /** Closed without an answer: nothing new came with it (Stage 10.3). */
  ignored?: boolean;
  /** Replaced by this later hand-over (a correction); its own answer is never said. */
  superseded?: string;
  /** The answer's pieces sent so far (Stage 10.5), and where on the call's timeline the first went. */
  pieces: string[];
  firstAt?: number | null;
  /** The owner cut in while the answer was coming: nothing more of it is sent. */
  interrupted?: boolean;
  fillerSent?: boolean;
  fillerTimer?: ReturnType<typeof setTimeout>;
  /** The brain's own latest line of what it's doing (its progress tool, Stage 21.3): said as the one filler, if any. */
  note?: string;
  /** Started by the gateway from the transcript, not by a hand-over (Stage 18): its id is the gateway's own, so what's
   * sent for it goes to the session as a whole (delegation_id null). */
  gateway?: boolean;
  by?: ActedBy;
  carried?: string[];
  /** He pressed Stop while this was being worked on: it is dropped, and never carried into a later turn. */
  stopped?: boolean;
  /** Talking fast (fastTalk.ts): the gateway started this turn to check what the voice had answered by itself. No filler;
   * the bot may find nothing to add, and then nothing more is said. */
  check?: boolean;
  /** Talking fast: what the voice said to his words by itself before this turn. */
  voiceSaid?: string;
  /** For the timing record (call timeline): where his last word ended, where the first words back began, and whether
   * the record is written. */
  wordsEnd?: number;
  firstWords?: number;
  timed?: boolean;
  /** The answer was said as it was written (voice.speak_as_written): its sentences came one by one from the bot's turn. */
  asWritten?: boolean;
  /** When his last word of this turn reached the gateway (wall clock): an answer is not begun over what he says after it. */
  ownAt?: number;
};

/** Why the gateway started a turn itself (Stage 18). */
/** "unhanded": the voice replied by itself to something that was not small talk, and no hand-over came for it. */
export type ActedBy = "table" | "table-start" | "promise" | "claim" | "naming" | "setting" | "by name" | "added" | "unhanded";

type Line = { text: string; start: number; end: number; turn: Turn | null; when: "before" | "after" | null; unheard?: boolean };

/** silent: close the hand-over with a note the voice reads but doesn't say (a round table says its own lines, Stage 17).
 * quiet: talking fast, the bot found nothing to add to what the voice had already answered. */
export type Answer = { spoken: string; fast?: boolean } | { silent: string; quiet?: boolean } | null;

export type HandOver = {
  delegationId: string;
  utterance: string;
  jobId: string;
  /** What they asked just before, still unanswered, that this corrects or adds to (Stage 10.3). */
  corrects?: string;
  /** All earlier unanswered lines, in the order they were said. */
  carried?: string[];
  /** Aborted when a correction replaces this hand-over. */
  signal?: AbortSignal;
  /** Send one whole sentence of the answer now, while the rest is still being written (Stage 10.5). */
  speak?: (piece: string) => void;
  /** The same for an answer said as it is written on the team (voice.speak_as_written, brain/spoken.ts AsWritten): say()
   * says whether the sentence went (false: he cut in, is talking, or the turn was replaced); stepped(): words were said
   * and then the bot began a step, so the turn is working again until more of its answer comes. */
  early?: { say: (sentence: string) => boolean; stepped: () => void };
  /** The brain says, in its own words, what it's doing now (Stage 21.3): kept for the one filler. */
  note?: (line: string) => void;
  /** The gateway started this turn itself (Stage 18), and why. */
  by?: ActedBy;
  /** What the voice had already said to him by itself, for the brain to correct rather than repeat (Stage 18.2). */
  voiceSaid?: string;
  /** When his words reached the gateway (wall clock), first and last: the round table drops its own voices' echo. */
  heard?: { first: number; last: number };
  /** Talking fast: the voice answered these words by itself and its answer was a real one: the bot checks it, and may
   * have nothing to add (fastTalk.ts). */
  check?: boolean;
  /** Talking fast: lines the bot was checking when these words came; they were answered on the call already. */
  checked?: { line: string; said: string }[];
  /** A card waiting for his tap closed unrun when these words were passed on (a no, or a request for something else):
   *  what the bot is told about it. */
  cardClosed?: string;
  /** The heard words of this turn with their place on the call's clock (telling voices apart, src/voices/voices.ts). */
  words?: { text: string; start: number; end: number }[];
};

export type VoiceDeps = {
  bot?: () => string | undefined;
  /**
   * A card waits for his tap that the call's bot's turn is waiting on (a command card of his conversation, or an ask to
   * open his PC: hq/needs.ts). While it does, the gateway never passes his words to the bot by itself (they stay with the
   * voice, which was told what the card is, where it is up, and to pass on only a no or a request for something else),
   * and a hand-over closes the card first. 18 December 2026: on a call the card went away when he spoke.
   */
  holding?: () => boolean;
  /** The voice passed on his words while holding: the call's bot's waiting cards close unrun. Returns the words for the
   *  turn that takes his words, or undefined when none closed. */
  spokeOver?: () => string | undefined;
  /** He spoke while holding and his words stayed with the voice: the "needs you" layer pulses so he can find the card. */
  pulse?: () => void;
  deliver?: (text: string, ref: string | null, signal: AbortSignal) => Promise<boolean>;
  /** Answer a hand-over: the fast path or the brain. null when it failed (the voice says sorry). */
  answer: (t: HandOver) => Promise<Answer>;
  /** Stop a job (a correction replaced it). */
  cancel?: (jobId: string) => void;
  /** The gateway's short rolling context. */
  remember?: (line: string) => void;
  now?: () => number;
  /** How long to let trailing transcript words land after a hand-over (ms). */
  settleMs?: number;
  /** With no words at all yet, how long to wait for a late transcript (ms from the hand-over). */
  lateMs?: number;
  /** The longest a hand-over waits for the owner to finish talking (ms). */
  maxWaitMs?: number;
  /** Silence after which a line of the voice's speech counts as finished (ms, wall clock). */
  lineIdleMs?: number;
  /** After this long with nothing said since the acknowledgement, one "Still on it." (ms; 0 for never). */
  fillerMs?: number;
  /** The sit-down is on: its answers are quick, so no filler. */
  sitdown?: () => boolean;
  /** A round table is on (Stage 18.1): every finished line of his goes to it, handed over or not. */
  table?: () => boolean;
  /** These words bring the guest in (Stage 18.1): acted on from the transcript, handed over or not. */
  startsTable?: (text: string) => boolean;
  /** The guest's name (for "anything said to another assistant by name"). */
  guest?: () => string;
  /** Words that came in while a round-table line was being said (or just after): its own voice coming back, not him. */
  echo?: (text: string, heard: { first: number; last: number }) => boolean;
  /** How long after his last word reaches the gateway it acts by itself at a round table (ms). */
  actMs?: number;
  /** After the voice promises work, refuses, or is asked something only the brain may answer, how long a hand-over has
   * to turn up before the gateway sends the words to the brain itself (ms). */
  promiseWaitMs?: number;
  /** One person on a call: true when the whole line is small talk. The voice answers it, once, and no bot is asked.
   * Everything else is the bot's: if the voice replies to it by itself and hands nothing over, the gateway does. */
  talk?: (text: string) => boolean;
  /** "How's it going?", "any luck?": about the work while a bot is working, so it gets the one "Still on it." */
  progress?: (text: string) => boolean;
  /** When he has spoken since asking, an answer waits this long after his last words before it is read out (ms). */
  speakAfterMs?: number;
  /** Each piece of his words and of the voice's speech as it comes (the linked iPhone app's rest clock, rest.ts). until:
   * when that piece of the voice's speech finishes playing, on the wall clock, as near as the call's timeline tells. */
  activity?: (a: Activity) => void;
  /** Talking fast (fastTalk.ts): true when the whole line is the voice's own to answer (a reaction, "say that again",
   * the time, a sum, a conversion, a word's meaning). Like small talk, no bot is asked. */
  chat?: (text: string) => boolean;
  /** Talking fast: a line of his the voice answered by itself, and what it said, for the bot's conversation: one memory. */
  own?: (o: { heard?: string; said?: string }) => void;
  /** Every finished line heard on the call, however it was dealt with, with its words' place on the call's clock
   * (telling voices apart learns from a hello: src/voices/voices.ts). */
  line?: (text: string, words: { text: string; start: number; end: number }[]) => void;
};
export type Activity = { kind: "heard"; text: string } | { kind: "said"; until: number };

/** Hands-free (the linked iPhone app) and resting: a hand-over is closed with this, and nothing is said. */
export const REST_NOTE = "(Tavi) The owner has paused the conversation. Say nothing at all until they speak to you again.";
/** Resting, and the voice started talking by itself: told to stop (the instruction that can interrupt its speech). */
export const REST_HUSH = "(Tavi) The owner has paused the conversation and can't answer now. Stop, and say nothing until they speak to you again.";

/** The one filler (Stage 10.5): said once, through the sideband, when an answer has taken FILLER_MS. */
export const FILLER = "Still on it.";
export const FILLER_MS = 6000;
/** A piece of work's result is said only once he hasn't spoken for this long (Stage 21.3): not over him, not mid-sentence. */
export const QUIET_MS = 2500;
/** At a round table, a line of his goes to it this long after his last word arrives, if no hand-over has taken it
 * (Stage 18.1). Words arrive a few tenths of a second after they're said, so that's about 1.3 s after his last word. */
export const ACT_MS = 1000;
/** Added words go to the bot two seconds after the last words arrive. */
export const ADDED_MS = 2000;
/** The voice answered by itself with a promise, a refusal or a claim: a hand-over has this long to show up (Stage 18.2).
 * In the record (13 and 14 November, 59 hand-overs) every hand-over came before the voice said anything: its "okay"
 * starts 1.2 to 1.4 s after the hand-over. So a promise with no hand-over yet almost never gets one; this is the margin. */
export const PROMISE_WAIT_MS = 1500;
/** At a round table, what the gateway tells the voice when it starts talking by itself (its sound is off on the device). */
export const HUSH = "(Tavi) A round table is on: say nothing at all. The user can't hear you; the round table answers for itself. Only listen, and generate <|SpawnThinking|> for whatever the user says.";

export const SORRY = "Sorry, I couldn't get that done just now. Try me again in a sec.";
/** Quiet notes that close a hand-over of small talk: the voice answers it itself, once. */
export const TALK_NOTE = "(Tavi) That was small talk, and it is yours to answer. Reply now, once, in a few warm words as yourself, then stop and listen. No offers of help. If you have already replied to it, say nothing more.";
export const TALK_DONE = "(Tavi) That was small talk and you have replied to it. Say nothing more about it.";
/** An answer waits this long after his last words before it is read out, when he has spoken since asking. */
export const SPEAK_AFTER_MS = 1200;

export function joinWords(words: Heard[]) {
  return words.map((w) => w.text).join("").replace(/\s+/g, " ").trim();
}

export class VoiceCall {
  private sb: SidebandLike | undefined;
  private userTurn: Heard[] = []; // what the owner has said since the voice last spoke
  /** Most recent finished owner line (the fallback when a hand-over finds no fresh words). */
  lastUserLine = "";
  private capturing = false; // a hand-over is collecting the owner's words
  private line: Line | null = null; // the voice's line in progress
  private lastVoiceEnd = 0;
  private lineTimer: ReturnType<typeof setTimeout> | null = null;
  private turn: Turn | null = null; // the latest hand-over; lines are counted against it until the next exchange
  /** Owner words the voice has started replying to, which a hand-over arriving now would claim. */
  private claimable: { words: Heard[]; said: string } | null = null;
  private waitingLines: { words: Heard[]; line: Line }[] = [];
  readonly turns = new Map<string, Turn>();
  private receipts = new Map<string, { turn: Turn | null; piece: number }>();
  private t0: number | null = null; // wall-clock ms at the call timeline's zero (estimated)
  private lastHeardAt = 0; // real time the owner's last words came in
  private collecting: Promise<void> = Promise.resolve();
  /** Hand-overs still gathering their words (Stage 18: the gateway leaves those words to them). */
  private gathering = 0;
  /** Waiting to act on his words by itself, about a second after his last word (Stage 18.1). */
  private actTimer: ReturnType<typeof setTimeout> | null = null;
  /** The voice answered him by itself with a promise, refusal or claim (or about something only the brain may answer):
   * waiting a moment for a hand-over before the gateway sends his words to the brain (Stage 18.2). */
  private promise: { words: Heard[]; said: string; why: ActedBy; line: Line | null; timer: ReturnType<typeof setTimeout>; waits?: number } | null = null;
  private seq = 0;
  /** The device has the call's voice muted (a round table: its lines are played by the app): what it says is unheard. */
  muted = false;
  private callAbort = new AbortController();
  private turnCalls = new WeakMap<Turn, AbortSignal>();
  private releaseControls?: () => void;
  private manualInput = false;
  private inputOpen = false;
  private firstInput = false;
  private finishInputTimer?: ReturnType<typeof setTimeout>;
  private pendingDelegation: { id: string; offset: number } | null = null;
  private speechCut = 0;
  private seen = new Map<string, number>();
  /** The last small talk dealt with (and when): a hand-over that turns up for it afterwards has nothing to answer. */
  private lastTalk: { text: string; at: number } | null = null;
  /** The bot's last answer asked him something, and nothing of his has gone to a bot since: a yes or a no is his answer. */
  private asked = false;
  /** A hands-free call from the linked iPhone app is resting (rest.ts, appVoice.ts): see rest(). */
  resting = false;
  /** How many answers a bot has given on this call (said or played): the rest clock tells a reply to his sign-off apart. */
  answers = 0;
  /** Talking fast (voice.fast_talk, fastTalk.ts): fixed for the call when it starts. */
  private fast = false;
  /** Talking fast: the voice's next line of its own is its reply to a line of his it was left to answer (small talk or
   * its own kind, closed by a quiet note): written to the bot's conversation with it. */
  private ownNext: { until: number; wordsEnd?: number } | null = null;
  /** The voice's last finished line (talking fast: a reply that finished before its hand-over was dealt with). */
  private lastSaid: { text: string; start: number; turn: Turn | null } | null = null;

  constructor(private deps: VoiceDeps) {}

  /**
   * The linked app's call rests (on) or wakes. While it rests the PC holds a second lock behind the phone's own: nothing
   * he says is kept or reaches a bot, a hand-over is closed with nothing said, the voice is told to stop if it starts
   * talking by itself, and no finished work is announced (its notice stays on his screen). An answer to something he
   * asked while awake is still said.
   */
  rest(on: boolean) {
    if (this.resting === on) return;
    this.resting = on;
    if (!on) return;
    // (words a hand-over is still gathering are its own: he asked before resting)
    if (!this.gathering) this.userTurn = [];
    this.claimable = null;
    if (this.actTimer) clearTimeout(this.actTimer);
    this.actTimer = null;
    this.dropPromise();
  }

  /** Something he asked for on this call is being gathered, worked on, or answered and about to be said. */
  get working() {
    if (!this.sb) return false;
    if (this.gathering > 0 || this.capturing || this.promise) return true;
    for (const t of this.turns.values()) {
      if (!this.currentCall(t) || t.ignored || t.superseded || t.stopped || t.abort.signal.aborted) continue;
      if (!t.done) return true;
      if (t.answered && !t.readOut && this.now() - t.finishedAt < 15_000) return true;
    }
    return false;
  }
  /** The bot's last answer asked him something. */
  get questionOpen() {
    return this.asked;
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }
  /** Where "now" sits on the call's timeline, as near as can be told. */
  private atMs() {
    return this.t0 === null ? null : Math.max(0, Math.round(this.now() - this.t0));
  }
  /** The same, for the round table's own rows in the call's record (null with no call). */
  get timeline() {
    return this.sb ? this.atMs() : null;
  }
  /** Things that have already happened (the owner's words, a hand-over) fix the timeline: they can't arrive early. */
  private clock(ms: number) {
    if (!Number.isFinite(ms) || ms <= 0) return;
    const t = this.now() - ms;
    if (this.t0 === null || t < this.t0) this.t0 = t;
  }

  get live() {
    return !!this.sb;
  }

  /** fast: talking fast on this call (voice.fast_talk). */
  attach(sb: SidebandLike, sessionId?: string, o: { fast?: boolean } = {}) {
    this.end();
    this.callAbort = new AbortController();
    this.sb = sb;
    this.fast = !!o.fast;
    this.ownNext = null;
    this.resting = false;
    this.answers = 0;
    this.manualInput = this.inputOpen = this.firstInput = false;
    this.pendingDelegation = null;
    if (sessionId) this.releaseControls = listenForCallControls(sessionId, message => this.control(message));
    audit("voice", "call.start", sessionId ?? null, { ...(this.deps.bot?.() ? { bot: this.deps.bot() } : {}), ...(this.fast ? { fast: true } : {}), at_ms: 0 });
  }

  /** The call ended (hung up, closed or replaced): finish the line in progress and forget the call's state. */
  end(usage?: unknown, reason?: string) {
    this.releaseControls?.();
    this.releaseControls = undefined;
    clearTimeout(this.finishInputTimer);
    if (!this.sb) return;
    this.flushLine();
    this.recordWaiting([], null, true);
    audit("voice", "call.end", null, { at_ms: this.atMs(), ...(reason ? { reason } : {}), ...(usage ? { usage } : {}), ...(this.seen.size ? { events: Object.fromEntries([...this.seen].slice(0, 40)) } : {}) });
    this.seen.clear();
    this.sb = undefined;
    this.callAbort.abort();
    for (const turn of this.turns.values()) clearTimeout(turn.fillerTimer);
    if (this.deps.deliver) for (const turn of this.turns.values()) turn.abort.abort();
    this.userTurn = [];
    this.capturing = false;
    this.gathering = 0;
    this.collecting = Promise.resolve();
    this.line = null;
    this.claimable = null;
    this.turn = null;
    this.lastReal = null;
    this.latestWork = null;
    this.lastTalk = null;
    this.asked = false;
    this.t0 = null;
    this.receipts.clear();
    if (this.lineTimer) clearTimeout(this.lineTimer);
    this.lineTimer = null;
    if (this.actTimer) clearTimeout(this.actTimer);
    this.actTimer = null;
    if (this.promise) clearTimeout(this.promise.timer);
    this.promise = null;
    this.muted = false;
    this.resting = false;
    this.answers = 0;
    this.fast = false;
    this.ownNext = null;
    this.lastSaid = null;
  }

  /** Talking fast on this call. */
  get fastTalk() {
    return !!this.sb && this.fast;
  }

  /**
   * Talking fast: bring the voice's briefing up to date (briefing.ts). Sent only when nobody is speaking and no answer
   * is about to be said, because an instruction can cut into speech. false when it isn't a good moment: try later.
   */
  brief(text: string): boolean {
    if (!this.sb || !this.fast || this.resting || this.deps.table?.()) return false;
    if (this.line || this.capturing || this.gathering || this.claimable || this.promise || Date.now() - this.lastHeardAt < 1500) return false;
    if (this.turn && this.turn.answered && !this.turn.readOut && this.now() - this.turn.finishedAt < 15_000) return false;
    this.sb.send({ type: "session.instructions.append", delegation_id: null, content: text });
    audit("voice", "briefed", null, { chars: text.length, at_ms: this.atMs() });
    return true;
  }

  send(e: Record<string, unknown>) {
    return this.sb?.send(e);
  }

  control(message: ClientCallControl) {
    if (!this.sb) return;
    if (message.action === "stop") {
      ++this.speechCut;
      for (const turn of this.turns.values()) { turn.interrupted = true; if (!turn.done) turn.stopped = true; clearTimeout(turn.fillerTimer); }
      audit("voice", "interrupted", this.turn?.id ?? null, { by: "button", at_ms: this.atMs() });
      return;
    }
    if (message.action === "mode") {
      this.manualInput = message.enabled === true;
      this.inputOpen = this.firstInput = this.manualInput && message.firstTurn === true;
      this.pendingDelegation = null;
      clearTimeout(this.finishInputTimer);
      return;
    }
    if (!this.manualInput) return;
    if (message.action === "open") {
      this.inputOpen = true;
      this.firstInput = false;
      this.pendingDelegation = null;
      clearTimeout(this.finishInputTimer);
      if (this.actTimer) clearTimeout(this.actTimer);
      this.actTimer = null;
    } else if (message.action === "finish" && this.inputOpen) {
      this.inputOpen = false;
      this.firstInput = false;
      const finish = () => {
        this.finishInputTimer = undefined;
        if (!this.sb || this.inputOpen || this.gathering) return;
        const pending = this.pendingDelegation;
        this.pendingDelegation = null;
        if (!joinWords(this.userTurn)) { this.userTurn = []; return; }
        void this.handOver(pending?.id ?? `tap_${++this.seq}`, pending?.offset ?? this.userTurn.at(-1)?.end ?? 0, true);
      };
      if (this.userTurn.length) finish();
      else { this.finishInputTimer = setTimeout(finish, this.deps.lateMs ?? 1200); this.finishInputTimer.unref(); }
    }
  }

  onEvent(e: LiveEvent) {
    if (typeof e.type === "string" && e.type.length < 80) this.seen.set(e.type, (this.seen.get(e.type) ?? 0) + 1);
    switch (e.type) {
      case "session.input_transcript.delta": {
        // resting (the linked app): nothing heard now is kept, logged or passed on
        if (this.resting) break;
        this.deps.activity?.({ kind: "heard", text: String(e.delta ?? "") });
        const first = this.promise?.words[0] ?? this.claimable?.words[0] ?? this.userTurn[0];
        // (talking fast, a check of what the voice answered is not work he is waiting on: his next line is a line of its own)
        const working = !this.deps.table?.() && !this.deps.sitdown?.() && this.latestWork && !this.latestWork.check && (!this.latestWork.done || this.spokenBefore(Number(e.start_ms ?? 0), this.latestWork.finishedAt));
        const h: Heard = { text: String(e.delta ?? ""), start: Number(e.start_ms ?? 0), end: Number(e.end_ms ?? 0), at: Date.now(), duringWork: first?.duringWork ?? !!working };
        this.clock(h.end);
        this.lastHeardAt = h.at;
        // Cutting in while a streamed answer is coming: the voice stops by itself; the rest of it is never sent.
        const t = this.turn;
        if (t && t.pieces.length && !t.done && !t.interrupted && t.firstAt != null && h.start > t.firstAt) {
          t.interrupted = true;
          audit("voice", "interrupted", t.id, { sent: t.pieces.length, at_ms: h.start });
        }
        // The owner started talking: whatever the voice was saying has stopped (unless it may be a hand-over's "one
        // sec" still waiting for its event).
        if (this.line && !this.userTurn.length && !this.claimable) this.flushLine();
        this.userTurn.push(h);
        this.armAct();
        break;
      }
      case "session.output_transcript.delta": {
        const start = Number(e.start_ms ?? 0);
        if (this.line && start - this.lastVoiceEnd > 1500) this.flushLine();
        // The first thing it says after an answer was sent is that answer being read out, whatever the owner said meanwhile.
        const reading = !this.line && !!this.turn?.answered && !this.turn.readOut;
        if (reading) {
          this.turn!.readOut = true;
          this.line = { text: "", start, end: start, turn: this.turn, when: "after" };
          this.timed(this.turn!, start);
        }
        // Otherwise the voice is speaking after the owner said something. Either it's answering them itself, or it's the
        // "one sec" of a hand-over whose event hasn't arrived yet: the words are held until one or the other is clear
        // (a hand-over claims them; otherwise they're the voice's to answer once this line is finished).
        if (!reading && this.userTurn.length && !this.capturing && !this.claimable) {
          const words = this.userTurn;
          this.userTurn = [];
          const said = joinWords(words);
          if (said) {
            this.flushLine();
            this.claimable = { words, said };
            this.lastUserLine = said;
            if (this.turn?.answered) this.turn = null; // a new exchange
          }
        }
        const fresh = !this.line;
        if (!this.line)
          this.line = this.claimable
            ? { text: "", start, end: start, turn: null, when: null }
            : { text: "", start, end: start, turn: this.turn, when: this.turn ? (this.turn.answered ? "after" : "before") : null };
        if (fresh && this.line.turn && this.line.when === "before") this.line.turn.firstWords ??= start;
        if (this.muted) this.line.unheard = true;
        this.line.text += String(e.delta ?? "");
        this.line.end = Number(e.end_ms ?? start);
        this.lastVoiceEnd = this.line.end;
        this.armLineTimer();
        // (where this piece ends on the call's clock is when it finishes playing: speech is played as it is made)
        this.deps.activity?.({ kind: "said", until: this.t0 === null ? this.now() : Math.max(this.now(), this.t0 + this.line.end) });
        // resting (the linked app): the voice started talking by itself, not reading out an answer he asked for
        if (this.resting && fresh && !reading && this.sb) {
          this.sb.send({ type: "session.instructions.append", delegation_id: null, content: REST_HUSH });
          audit("voice", "hushed", null, { resting: true, at_ms: start });
        }
        if (this.deps.table?.()) {
          // At a round table the voice only listens: something of its own is told to stop (he can't hear it anyway)
          if (fresh && !reading && this.sb) {
            this.sb.send({ type: "session.instructions.append", delegation_id: null, content: HUSH });
            audit("voice", "hushed", null, { at_ms: start });
          }
        } else this.checkOverreach();
        break;
      }
      case "session.delegation.created": {
        const d = e.delegation as { id?: string } | undefined;
        const offset = Number(e.offset_ms ?? 0);
        this.clock(offset);
        if (d?.id) {
          // resting (the linked app): no turn for anyone; closed with nothing to say
          if (this.resting) {
            this.sb?.send({ type: "session.thinking.append", delegation_id: d.id, content: REST_NOTE });
            audit("voice", "ignored_resting", d.id, { at_ms: this.atMs() });
            return;
          }
          if (this.manualInput && !this.inputOpen && !this.gathering && !joinWords(this.userTurn)) {
            this.sb?.send({ type: "session.thinking.append", delegation_id: d.id, content: "" });
            return;
          }
          if (this.manualInput && this.inputOpen && !this.firstInput) {
            this.pendingDelegation = { id: d.id, offset };
            this.sb?.send({ type: "session.thinking.append", delegation_id: d.id, content: "" });
            return;
          }
          if (this.manualInput && this.firstInput) { this.firstInput = this.inputOpen = false; }
          // at a round table the acknowledgement isn't wanted: the call's voice is muted there (Stage 18.1)
          if (this.deps.table?.()) this.sb?.send({ type: "session.thinking.append", delegation_id: d.id, content: "" });
          void this.handOver(d.id, offset);
        }
        break;
      }
      case "session.commentary.appended": {
        const r = this.receipts.get(String(e.client_event_id ?? ""));
        if (r) {
          this.receipts.delete(String(e.client_event_id));
          audit("voice", "appended", r.turn?.id ?? null, { piece: r.piece, start_ms: Number(e.start_ms ?? 0), end_ms: Number(e.end_ms ?? 0), at_ms: Number(e.start_ms ?? 0) });
        }
        break;
      }
    }
  }

  private heard(text: string, words: Heard[], handed: boolean, by?: ActedBy) {
    audit("user", "heard", null, { text, start_ms: words[0]?.start ?? null, end_ms: words.at(-1)?.end ?? null, at_ms: words[0]?.start ?? this.atMs(), handed, ...(by ? { acted: by } : {}) });
    this.deps.line?.(text, spans(words));
  }

  private armLineTimer() {
    if (this.lineTimer) clearTimeout(this.lineTimer);
    this.lineTimer = setTimeout(() => this.flushLine(), this.deps.lineIdleMs ?? 2000);
    this.lineTimer.unref?.();
  }

  /** A line of the voice's speech is finished: keep it in the rolling context and the audit log. Owner words it was
   * a reply to, unclaimed by a hand-over, were answered by the voice itself. */
  private flushLine() {
    if (this.lineTimer) clearTimeout(this.lineTimer);
    this.lineTimer = null;
    const l = this.line;
    this.line = null;
    const c = this.claimable;
    /** Talking fast: his line, answered by the voice itself and left to it (one memory, and the timing record). */
    let own: { said: string; words: Heard[] } | null = null;
    if (c) {
      this.claimable = null;
      if (this.deps.table?.() || this.deps.startsTable?.(c.said) || c.words[0]?.duringWork) {
        // at a round table (or bringing the guest in) they're never the voice's to answer: the gateway takes them (18.1)
        this.userTurn = [...c.words, ...this.userTurn];
        if (!this.actTimer) this.armAct();
      } else if (!this.promise && !l?.turn && this.unhandedNow(c, l)) {
        // The voice replied by itself, and now that all his words are in they were a request (the first of them, alone,
        // looked like small talk): the bot gets all of them, told what the voice said.
        const words = [...c.words, ...this.userTurn];
        this.userTurn = [];
        if (l) this.line = l; // (so the turn takes the voice's line as said before its answer)
        const said = l?.text.replace(/\s+/g, " ").trim() ?? "";
        if (this.fast) this.gatewayTurn(words, joinWords(words), "unhanded", said || undefined, this.checkable(said), l?.start);
        else this.gatewayTurn(words, joinWords(words), "unhanded", said || undefined);
        this.line = null;
      } else {
        // (words the gateway may still send to the brain itself, Stage 18.2, are written down when that's decided)
        // (the last of his words may have arrived after the voice began its reply: small talk takes them with it, so
        // they do not sit waiting and join onto his next line)
        const whole = joinWords([...c.words, ...this.userTurn]);
        const all = this.userTurn.length && this.promise?.words !== c.words && this.isTalk(whole) ? { said: whole, words: [...c.words, ...this.userTurn] } : c;
        if (all !== c) this.userTurn = [];
        if (this.promise?.words !== c.words) this.heard(all.said, all.words, false);
        this.deps.remember?.(`User: ${all.said}`);
        if (this.isTalk(all.said)) this.lastTalk = { text: all.said, at: this.now() };
        if (this.fast && this.promise?.words !== c.words && !l?.turn && !noise(all.said)) {
          own = all;
          // (dealt with: a hand-over that turns up for it late has nothing to answer)
          this.lastTalk = { text: all.said, at: this.now() };
        }
      }
    }
    const text = l?.text.replace(/\s+/g, " ").trim();
    if (own) {
      this.deps.own?.({ heard: own.said, ...(text ? { said: text } : {}) });
      if (l && text) this.ownTimed((own.words.filter((w) => w.start <= l.start).at(-1) ?? own.words.at(-1))?.end, l.start);
    }
    if (!l || !text) return;
    this.deps.remember?.(`Assistant: ${text}`);
    if (c?.words[0]?.duringWork && !l.turn) {
      this.waitingLines.push({ words: c.words, line: { ...l, text } });
      return;
    }
    // talking fast: its reply to a line of his it was left to answer
    if (this.fast && !c && !l.turn && this.ownNext) {
      const next = this.ownNext;
      this.ownNext = null;
      if (Date.now() <= next.until) {
        this.deps.own?.({ said: text });
        this.ownTimed(next.wordsEnd, l.start);
      }
    }
    if (this.fast) this.lastSaid = { text, start: l.start, turn: l.turn };
    audit("voice", "said", l.turn?.id ?? null, { text, when: l.when, start_ms: l.start, end_ms: l.end, at_ms: l.start, ...(l.unheard ? { unheard: true } : {}) });
  }

  /** A finished reply to waiting words belongs before the answer of the turn that takes them. Returns what was said. */
  private recordWaiting(words: Heard[], turn: Turn | null, all = false) {
    const said: string[] = [];
    this.waitingLines = this.waitingLines.filter(({ words: waiting, line: l }) => {
      if (!all && !waiting.some(w => words.includes(w))) return true;
      audit("voice", "said", turn?.id ?? null, { text: l.text, when: turn ? "before" : null, start_ms: l.start, end_ms: l.end, at_ms: l.start, ...(l.unheard ? { unheard: true } : {}) });
      said.push(l.text);
      return false;
    });
    return said.join(" ");
  }

  /** With the voice's own line finished and no hand-over: were his words, all of them, something for the bot? Talking
   * fast, any line that is not the voice's own (small talk or its kinds) is, however short, unless the voice only asked
   * him to say it again or asked him one question back. */
  private unhandedNow(c: { words: Heard[]; said: string }, l: Line | null) {
    if (!this.deps.talk || !this.sb) return false;
    const all = joinWords([...c.words, ...this.userTurn]);
    if (this.fast) return !noise(all) && !CHECK_IN.test(all) && !this.isOwn(all) && !saysAgain(l?.text ?? "") && !askBack(l?.text ?? "");
    return !noise(all) && !CHECK_IN.test(all) && all.trim().split(/\s+/).length >= 3 && !this.isTalk(all) && !saysAgain(l?.text ?? "");
  }

  /** A turn belongs to the call that created it, even when this instance is attached again. */
  private currentCall(turn: Turn) {
    return !!this.sb && this.turnCalls.get(turn) === this.callAbort.signal && !this.callAbort.signal.aborted;
  }

  /** Send something for the voice to say, for a hand-over (and record it). */
  private say(turn: Turn, content: string, kind: "answer" | "fast" | "sorry" | "filler" | "alert", piece = 1, last = true) {
    if (!this.currentCall(turn) || turn.abort.signal.aborted) return;
    // What the voice said before this is a finished line; what it says from here is the answer (or the filler).
    this.flushLine();
    // (a filler, or a card waiting on his phone, is said while the answer is still coming: it is not the answer)
    if (kind !== "filler" && kind !== "alert") { turn.answered = true; this.answers++; }
    if (kind === "answer") this.asked = /\?["')\]]*\s*$/.test(content.trim());
    turn.sent.push(content);
    // (a turn the gateway started itself has no hand-over to answer: it goes to the session as a whole)
    const id = this.sb?.send({ type: "session.commentary.append", delegation_id: turn.gateway ? null : turn.id, content });
    if (id) this.receipts.set(id, { turn, piece });
    audit("voice", "commentary", turn.id, { kind, piece, ...(this.deps.bot?.() ? { bot: this.deps.bot() } : {}), ...(kind === "answer" ? { last } : {}), text: content, chars: content.length, ms: this.now() - turn.handedAt, at_ms: this.atMs() });
  }

  /** One whole sentence of the answer, while the rest is still being written (Stage 10.5). Never after the owner has
   * cut in, never for a hand-over that's been replaced or finished. */
  private piece(turn: Turn, text: string, written = false) {
    if (!text || turn.done || turn.superseded || turn.interrupted || !this.currentCall(turn)) return false;
    if (written) {
      // Said as it is written: never begun over him. If he has spoken since his line and not yet stopped for a moment,
      // nothing more is said early: the answer waits and is said at the end, as a whole answer is.
      const gap = this.deps.speakAfterMs ?? SPEAK_AFTER_MS;
      if (turn.firstAt == null && this.lastHeardAt > (turn.ownAt ?? 0) && Date.now() - this.lastHeardAt < gap) return false;
      if (this.deps.table?.() || this.deps.sitdown?.()) return false;
      turn.asWritten = true;
    }
    if (turn.firstAt == null) turn.firstAt = this.atMs();
    turn.pieces.push(text);
    this.say(turn, text, "answer", turn.pieces.length, false);
    return true;
  }

  /** Said as it is written: some of it was said, and then the bot began a step. Until more of its answer comes the turn is
   * working again: what he says meanwhile is words during work, not cutting in, and the voice's next words are read as
   * the answer's. */
  private stepped(turn: Turn) {
    if (turn.done || !turn.pieces.length || turn.interrupted) return;
    turn.firstAt = null;
    turn.answered = false;
    turn.readOut = false;
    audit("voice", "stepped", turn.id, { said: turn.pieces.length, at_ms: this.atMs() });
  }

  /** The one filler for a hand-over: through the sideband, so it's in the gateway's control. Since Stage 21.3 it's the
   * brain's own latest line of what it's doing ("Checking the official rules for cancelling the booking."), when it has said
   * one; otherwise "Still on it." Still once. */
  private filler(turn: Turn) {
    // (talking fast, a check of what the voice already answered has nothing to wait for out loud)
    if (turn.interrupted || turn.check) return;
    // (never at a round table: the call's voice is muted there, and the table has its own cue)
    if (turn.fillerSent || turn.answered || turn.done || turn.superseded || this.deps.sitdown?.() || this.deps.table?.()) return;
    turn.fillerSent = true;
    const own = turn.note?.trim().replace(/[.!…]*$/, "");
    this.say(turn, own ? `${own}.` : FILLER, "filler");
  }

  private armFiller(turn: Turn) {
    const ms = this.deps.fillerMs ?? FILLER_MS;
    if (!ms) return;
    turn.fillerTimer = setTimeout(() => this.filler(turn), ms);
    turn.fillerTimer.unref?.();
  }

  /**
   * The owner's words for a hand-over: the words the voice was replying to, then what's come in since, up to 1.5 s
   * after the hand-over and on for as long as they keep talking without a pause. A hand-over often comes at the first
   * pause ("I help at a club. | We meet every week..."), so it waits while words are still arriving (up to maxWaitMs),
   * and, when none have come at all, a little longer for a late transcript (lateMs).
   */
  private async collect(claimed: Heard[], offsetMs: number, signal: AbortSignal): Promise<Heard[]> {
    const t0 = Date.now();
    const pick = () => {
      const pool = [...new Set([...claimed, ...this.userTurn])].sort((a, b) => a.start - b.start);
      const take: Heard[] = [];
      for (const h of pool) {
        const prev = take.at(-1);
        if (h.start <= offsetMs + 1500 || (prev && h.start - prev.end <= 700)) take.push(h);
        else break;
      }
      return take;
    };
    await sleep(this.deps.settleMs ?? 350);
    const late = this.deps.lateMs ?? 1200;
    const max = this.deps.maxWaitMs ?? 2500;
    for (;;) {
      if (signal.aborted) return [];
      const waited = Date.now() - t0;
      const took = pick();
      // they carried on past the point where it handed over: wait for them to stop (600 ms with no new words)
      const carriedOn = took.some((h) => h.start > offsetMs);
      if (waited >= max) break;
      if (!took.length ? waited >= late : !carriedOn || Date.now() - this.lastHeardAt >= 600) break;
      await sleep(100);
    }
    const take = pick();
    this.userTurn = this.userTurn.filter((h) => !take.includes(h));
    return take;
  }

  /** The last hand-over that went to the brain (or the fast path), for spotting repeats and corrections. */
  private lastReal: Turn | null = null;
  private latestWork: Turn | null = null;

  /** Close a hand-over without answering it: a silent note for it, never something to say (Stage 10.3). */
  private ignore(turn: Turn, prev: Turn | null, why: "repeat" | "check-in" | "table") {
    turn.done = true;
    turn.ignored = true;
    if (prev) this.turn = prev; // what's said next still belongs to the hand-over being answered
    const holding = !!prev && !prev.done && this.deps.holding?.();
    const content = !prev
      ? "(Tavi) Nothing new: the round table already has what the user said. Say nothing about it."
      : holding
        ? "(Tavi) Nothing new for the bot: it is waiting for his tap on the card. Nothing he says can answer the card. If he said yes, tell him in a few words to tap it; otherwise say nothing more."
      : prev.done || prev.check
        ? `(Tavi) Nothing new: that was "${prev.utterance}", already answered. Don't answer it again; say nothing more about it.`
        : `(Tavi) Nothing new: that's "${prev.utterance}", still being worked on. Its answer will come; don't answer for it and don't fill the wait.`;
    this.sb?.send({ type: "session.thinking.append", delegation_id: turn.id, content });
    if (why === "check-in" && prev && !prev.done && !holding) this.filler(prev); // "you still there?": the one "Still on it.", now
    if (holding) this.deps.pulse?.();
    audit("voice", "ignored_repeat", turn.id, { why, utterance: prev?.utterance ?? null, previous: prev?.id ?? null, ms_since: prev?.done ? this.now() - prev.finishedAt : null, at_ms: this.atMs() });
    console.log(`[live] delegation ${turn.id}: ignored (${why}${prev ? ` of ${prev.id}` : ""})`);
  }

  /** Small talk, for the voice to answer itself. Never while the bot's own question is waiting and the line has a yes or a
   * no in it ("Shall I book it?" "Yeah, thanks."): that is his answer, and it is the bot's. */
  private isTalk(text: string): boolean {
    return !!this.deps.talk && this.deps.talk(text) && !(this.asked && answers(text));
  }
  /** Talking fast: one of the voice's own kinds of line (fastTalk.ts chatLine), with the same exception as small talk. */
  private isChat(text: string): boolean {
    return this.fast && !!this.deps.chat?.(text) && !(this.asked && answers(text));
  }
  /** The voice's own to answer: small talk, and talking fast its own kinds too. */
  private isOwn(text: string): boolean {
    return this.isTalk(text) || this.isChat(text);
  }
  /** Talking fast: what the voice said by itself was a real answer (not only an acknowledgement, a promise of work or a
   * claim about what can be done), so the bot checks it and may have nothing to add. Otherwise the bot answers. */
  private checkable(said: string): boolean {
    return this.fast && !!said && !ackOnly(said) && !overreach(said, this.deps.guest?.() ?? "Tim");
  }

  /**
   * Talking fast: one record per line of his that a bot's turn took ("voice replied"): how soon he heard something back
   * after his last word (ms; the acknowledgement counts), when the bot's answer began (answer_ms), and who answered: the
   * voice (it answered and the bot checked it: checked, and quiet when the bot had nothing to add) or the brain.
   */
  private timed(turn: Turn, answerStart: number | null, quiet = false) {
    if (turn.timed || turn.wordsEnd === undefined) return;
    turn.timed = true;
    const end = turn.wordsEnd;
    const first = turn.firstWords !== undefined && turn.firstWords >= end - 250 ? turn.firstWords : answerStart;
    audit("voice", "replied", turn.id, {
      by: turn.check ? "voice" : "brain", ...(first !== null ? { ms: Math.max(0, Math.round(first - end)) } : {}),
      ...(answerStart !== null ? { answer_ms: Math.max(0, Math.round(answerStart - end)) } : {}),
      ...(turn.check ? { checked: true } : {}), ...(quiet ? { quiet: true } : {}), ...(turn.asWritten ? { as_written: true } : {}), words_end_ms: end, at_ms: first ?? answerStart ?? this.atMs(),
    });
  }
  /** Talking fast: the same record for a line the voice answered itself and no bot was asked. */
  private ownTimed(end: number | undefined, start: number) {
    if (!this.fast || end === undefined || !(end > 0)) return;
    audit("voice", "replied", null, { by: "voice", ms: Math.max(0, Math.round(start - end)), words_end_ms: end, at_ms: start });
  }

  /** Was something said at this point on the call's timeline before that moment of real time? (False when the call's
   * timeline is not known yet.) */
  private spokenBefore(callMs: number, wall: number) {
    return this.t0 !== null && callMs > 0 && callMs < wall - this.t0;
  }

  /** A line that is only small talk: the voice answers it itself, once. The hand-over is closed with a quiet note, no
   * bot is asked, and whatever the voice says to it is its answer. */
  private smallTalk(turn: Turn, prev: Turn | null, words: Heard[], fresh: string, known = false) {
    turn.done = true;
    turn.ignored = true;
    turn.utterance = fresh;
    turn.finishedAt = this.now();
    // what is said next still belongs to work being answered, if there is any
    this.turn = prev && !prev.done ? prev : null;
    const replied = known || (!!this.line && words.length > 0 && this.line.start >= words[0].start);
    if (this.line?.turn === turn) Object.assign(this.line, { turn: null, when: null });
    // (talking fast, a line of the voice's own kind that isn't small talk is closed in the same way, in its own words)
    const chat = this.fast && !this.isTalk(fresh);
    if (!turn.gateway) this.sb?.send({ type: "session.thinking.append", delegation_id: turn.id, content: replied ? (chat ? CHAT_DONE : TALK_DONE) : (chat ? CHAT_NOTE : TALK_NOTE) });
    if (!known) { this.heard(fresh, words, false); this.deps.remember?.(`User: ${fresh}`); }
    // talking fast: his line and the voice's reply to it go into the bot's conversation (the reply when it is finished)
    if (this.fast && !known) {
      this.deps.own?.({ heard: fresh });
      // (its reply may have finished already, taken for this hand-over's acknowledgement)
      const done = !this.line && this.lastSaid?.turn === turn ? this.lastSaid : null;
      if (done) {
        this.deps.own?.({ said: done.text });
        this.ownTimed(words.at(-1)?.end, done.start);
      } else this.ownNext = { until: Date.now() + 10_000, wordsEnd: words.at(-1)?.end };
    }
    this.lastUserLine = fresh;
    this.lastTalk = { text: fresh, at: this.now() };
    audit("voice", "talk", turn.id, { utterance: fresh, replied, ...(known ? { late: true } : {}), ...(chat ? { kind: "own" } : {}), at_ms: this.atMs() });
    console.log(`[live] small talk, left to the voice: "${fresh}"`);
  }

  private async handOver(delegationId: string, offsetMs: number, finishedInput = false) {
    if (!this.sb) return;
    const callSignal = this.callAbort.signal;
    const cut = this.speechCut;
    const handedAt = this.now();
    // The acknowledgement is the voice service's automatic one, 800 ms in (live.ts). Nothing is sent to cancel it.
    const turn: Turn = { id: delegationId, ...(finishedInput && delegationId.startsWith("tap_") ? { gateway: true } : {}), utterance: "", jobId: null, handedAt, answered: false, readOut: false, done: false, finishedAt: 0, sent: [], abort: new AbortController(), pieces: [] };
    this.turnCalls.set(turn, callSignal);
    this.gathering++;
    // A hand-over came after all: the voice's promise (Stage 18.2) is being kept, so the gateway leaves it alone. Words it
    // was waiting on that are no longer the voice's to answer are this hand-over's.
    const pending = this.dropPromise();
    // Words the voice was already replying to are this hand-over's, and that reply was its acknowledgement. So is a
    // line it started after the owner began speaking.
    const claimed = [...(pending && pending.words !== this.claimable?.words ? pending.words : []), ...(this.claimable?.words ?? [])];
    this.claimable = null;
    const ownerFrom = claimed[0]?.start ?? this.userTurn[0]?.start;
    if (this.line && ownerFrom !== undefined && this.line.start >= ownerFrom && (!this.line.turn || this.line.turn.answered)) {
      Object.assign(this.line, { turn, when: "before" as const });
      turn.firstWords = this.line.start;
    }
    // (taken as the latest at once, so a second hand-over arriving while this one collects its words sees it)
    const prev = this.lastReal;
    this.lastReal = turn;
    // Still being answered, or answered under 30 seconds ago: a hand-over with nothing new for it is a repeat.
    const recent = !!prev && (prev.by === "added" || !prev.done || this.now() - prev.finishedAt < 30_000);
    // Nothing new heard yet and it may be a repeat: hold the automatic acknowledgement off (a repeat must say nothing).
    if (recent && !claimed.length && !this.userTurn.length) this.sb?.send({ type: "session.thinking.append", delegation_id: delegationId, content: "" });
    this.turn = turn;
    this.turns.set(delegationId, turn);
    // The delegation event carries no task text: rebuild it from what the owner said since the voice last spoke.
    // One hand-over collects at a time: two close together (the voice handing over at two pauses in one sentence)
    // mustn't split the words between them; the second finds them taken, so it's a repeat.
    const before = this.collecting;
    let release = () => {};
    this.collecting = new Promise<void>((r) => (release = r));
    let words: Heard[];
    try {
      await before;
      if (!this.currentCall(turn) || turn.abort.signal.aborted) return;
      this.capturing = true;
      words = finishedInput ? [...claimed, ...this.userTurn] : await this.collect(claimed, offsetMs, callSignal);
      if (!this.currentCall(turn) || turn.abort.signal.aborted) return;
      if (finishedInput) this.userTurn = [];
    } finally {
      release();
      if (!callSignal.aborted && this.callAbort.signal === callSignal) {
        this.capturing = false;
        this.gathering--;
      }
    }
    // what he said after these words is his next line (the gateway may act on it, Stage 18.1)
    if (this.userTurn.length) this.armAct();
    const fresh = joinWords(words);
    if (cut !== this.speechCut) turn.interrupted = true;
    const busy = !!this.latestWork && !this.latestWork.done;
    if (!fresh && this.lastTalk && this.now() - this.lastTalk.at < 15_000 && !this.deps.table?.() && !this.deps.sitdown?.()) {
      if (this.lastReal === turn) this.lastReal = prev;
      return this.smallTalk(turn, prev, [], this.lastTalk.text, true);
    }
    if (prev && recent && (!fresh || (!prev.done && (CHECK_IN.test(fresh) || !!this.deps.progress?.(fresh))))) {
      if (this.lastReal === turn) this.lastReal = prev;
      return this.ignore(turn, prev, fresh ? "check-in" : "repeat");
    }
    // Small talk is the voice's own to answer, once: no bot is asked (not at a round table or in the sit-down, which take every line).
    if (fresh && !this.deps.table?.() && !this.deps.sitdown?.() && this.isOwn(fresh) && !(busy && this.deps.progress?.(fresh))) {
      if (this.lastReal === turn) this.lastReal = prev;
      return this.smallTalk(turn, prev, words, fresh);
    }
    // At a round table the gateway takes every line of his itself (Stage 18.1), so a hand-over with nothing new is for
    // words already dealt with (or dropped as the table's own echo): never the "last thing said" again.
    if (!fresh && this.deps.table?.()) {
      if (this.lastReal === turn) this.lastReal = prev;
      return this.ignore(turn, null, "table");
    }
    return this.run(turn, words, fresh, prev, { offsetMs });
  }

  /** A turn with its words: to the brain (or the fast path, or the round table) and its answer back to the voice. */
  private async run(turn: Turn, words: Heard[], fresh: string, prev: Turn | null, o: { offsetMs: number; by?: ActedBy; voiceSaid?: string; check?: boolean }) {
    if (!this.currentCall(turn) || turn.abort.signal.aborted) return;
    const { handedAt, id: delegationId } = turn;
    // The old fallback, for what it was for: a hand-over whose words never arrived, about something not yet handed over.
    const utterance = fresh || this.lastUserLine;
    turn.utterance = utterance;
    this.recordWaiting(words, turn);
    prev = this.latestWork ?? prev;
    this.latestWork = turn;
    // New words while the last one is still being worked on: one answer, for both (the voice is told a correction
    // changes the work already asked for). The first job is stopped and never said.
    const corrects = prev && !prev.done && (!prev.interrupted || o.by === "added") && fresh ? prev : null;
    // (talking fast, a check still running was answered on the call already: it is stopped, and the bot is told what was
    // said, rather than given it as a line still waiting for its answer)
    const checking = corrects?.check ? corrects : null;
    // (what he stopped with the Stop button is dropped, not answered along with the new words)
    turn.carried = corrects && !corrects.stopped && !checking ? [...(corrects.carried ?? []), corrects.utterance] : [];
    // A card waits for his tap and the voice passed his words on: a no, or a request for something else (it keeps questions
    // about the card and chatter to itself). The card closes unrun before the turn waiting on it is replaced, and the
    // turn that takes his words is told. Nothing he says allows anything.
    const cardClosed = fresh && !o.by && this.deps.holding?.() ? this.deps.spokeOver?.() : undefined;
    if (cardClosed) audit("voice", "card_spoken_over", delegationId, { at_ms: this.atMs() });
    if (corrects) {
      corrects.superseded = delegationId;
      corrects.abort.abort();
      if (corrects.jobId) this.deps.cancel?.(corrects.jobId);
      audit("voice", "superseded", corrects.id, { by: delegationId, at_ms: this.atMs() });
    }
    if (utterance) this.lastUserLine = utterance;
    if (fresh) this.heard(fresh, words, true, o.by);
    if (utterance) this.deps.remember?.(`User: ${utterance}`);
    this.asked = false;
    const jobId = createJob("ask", "voice", utterance);
    turn.jobId = jobId;
    logConversation("user", "voice", utterance, jobId);
    // how long after his last word his words went on to be answered (the brain, the fast path or the round table)
    const at = this.atMs();
    const lastWord = words.at(-1)?.end;
    const after = at !== null && lastWord !== undefined ? { words_end_ms: lastWord, sent_on_ms: at - lastWord } : {};
    turn.wordsEnd = lastWord;
    if (o.by) {
      audit("voice", "acted", delegationId, { by: o.by, utterance, carried: turn.carried.length, ...(o.voiceSaid ? { voice_said: o.voiceSaid } : {}), at_ms: at ?? lastWord ?? null, ...after, ...(corrects ? { corrects: corrects.id } : {}) });
      console.log(`[live] the gateway acted (${o.by}): "${utterance}"`);
    } else {
      audit("voice", "delegation", delegationId, { utterance, new_words: !!fresh, offset_ms: o.offsetMs, at_ms: o.offsetMs, ...after, ...(corrects ? { corrects: corrects.id } : {}) });
      console.log(`[live] delegation ${delegationId}: "${utterance}"`);
    }

    if (!turn.check) this.armFiller(turn);
    turn.ownAt = words.at(-1)?.at ?? 0;
    const speak = (piece: string) => void this.piece(turn, piece);
    const early = { say: (sentence: string) => this.piece(turn, sentence, true), stepped: () => this.stepped(turn) };
    const note = (line: string) => void (turn.note = line);
    const heard = words.length ? { first: words[0].at, last: words.at(-1)!.at } : undefined;
    const tapChange = askedTapToTalk(utterance);
    let res: Answer;
    if (tapChange !== null) {
      updateSettings({ "ui.tap_to_talk": tapChange }, "brain");
      res = { spoken: `Tap to talk is ${tapChange ? "on" : "off"}.`, fast: true };
    } else res = await this.deps.answer({ delegationId, utterance, jobId, corrects: corrects && !corrects.stopped && !checking ? corrects.utterance : undefined, carried: turn.carried, signal: turn.abort.signal, speak, early, note, by: o.by, voiceSaid: o.voiceSaid, heard, ...(cardClosed ? { cardClosed } : {}),
      ...(fresh && words.length ? { words: spans(words) } : {}),
      ...(turn.check ? { check: true } : {}), ...(checking ? { checked: [{ line: checking.utterance, said: checking.voiceSaid ?? "" }] } : {}) }).catch(() => null);
    clearTimeout(turn.fillerTimer);
    if (!this.currentCall(turn) || turn.abort.signal.aborted) return;
    turn.done = true;
    turn.finishedAt = this.now();
    if (turn.superseded) return; // replaced by a correction: its answer is never said
    // Talking fast: the bot's answer to a check only says again what the voice already said. Nothing more is said.
    if (turn.check && res && "spoken" in res && !res.fast && turn.voiceSaid && repeats(res.spoken, turn.voiceSaid)) {
      turn.answered = true;
      turn.readOut = true;
      audit("voice", "answered", turn.id, { ...(this.deps.bot?.() ? { bot: this.deps.bot() } : {}), pieces: 0, chars: 0, ms: this.now() - handedAt, at_ms: this.atMs(), silent: true, quiet: true, repeat: true });
      this.timed(turn, null, true);
      return;
    }
    if (res && "spoken" in res && this.deps.deliver && !turn.asWritten && !turn.interrupted && !turn.abort.signal.aborted) {
      const delivered = await this.deps.deliver(res.spoken, turn.id, turn.abort.signal);
      if (!this.currentCall(turn) || turn.abort.signal.aborted) return;
      if (delivered) {
        turn.answered = true; turn.readOut = true; this.answers++;
        this.deps.remember?.(`Assistant (backend result): ${res.spoken}`);
        if (!turn.gateway) this.sb?.send({ type: "session.thinking.append", delegation_id: turn.id, content: "The bot's answer was played on the phone. Say nothing yourself." });
        audit("voice", "answered", turn.id, { bot: this.deps.bot?.(), pieces: 1, chars: res.spoken.length, ms: this.now() - handedAt, at_ms: this.atMs(), silent: true });
        return;
      }
    }
    if (res && "silent" in res) {
      // A round table's hand-over (Stage 17): its lines are said on the device; the voice gets a quiet note and says
      // nothing. (A turn the gateway started has no hand-over to close.)
      turn.answered = true;
      turn.readOut = true; // (there's nothing for the voice to read out: what it says next is its own)
      if (!turn.gateway) this.sb?.send({ type: "session.thinking.append", delegation_id: turn.id, content: res.silent });
      audit("voice", "answered", turn.id, { pieces: 0, chars: 0, ms: this.now() - handedAt, at_ms: this.atMs(), silent: true, ...(res.quiet ? { quiet: true } : {}) });
      this.timed(turn, null, !!res.quiet);
      return;
    }
    if (res) this.deps.remember?.(res.fast ? `Assistant: ${res.spoken}` : `Assistant (backend result): ${res.spoken}`);
    const done = (extra: Record<string, unknown>) =>
      audit("voice", "answered", turn.id, { ...(this.deps.bot?.() ? { bot: this.deps.bot() } : {}), pieces: turn.pieces.length, chars: res?.spoken.length ?? 0, ms: this.now() - handedAt, at_ms: this.atMs(), ...extra });
    // Said as it was written: what is left of the answer once the sentences he has heard come off its front (all of it
    // when it changed), or a sorry when it failed. After a step, not begun over him, as a whole answer is not.
    if (turn.asWritten && turn.pieces.length) {
      const own = turn.ownAt ?? 0;
      if (!turn.interrupted && turn.firstAt == null && this.lastHeardAt > own) {
        const until = Date.now() + 4000;
        const gap = this.deps.speakAfterMs ?? SPEAK_AFTER_MS;
        while (this.currentCall(turn) && Date.now() - this.lastHeardAt < gap && Date.now() < until) await sleep(100);
      }
      if (!this.currentCall(turn) || turn.abort.signal.aborted) return;
      const rest = res ? leftToSay(res.spoken, turn.pieces) : SORRY;
      if (rest && !turn.interrupted) this.say(turn, rest, res ? "answer" : "sorry", turn.pieces.length + 1, true);
      return done({ streamed: true, as_written: true, ...(turn.interrupted ? { interrupted: true } : {}) });
    }
    if (!turn.pieces.length) {
      // the whole answer at once (not streamed, or nothing whole came before the end)
      const own = words.at(-1)?.at ?? 0;
      if (!turn.interrupted && res && !res.fast && this.lastHeardAt > own) {
        const until = Date.now() + 4000;
        const gap = this.deps.speakAfterMs ?? SPEAK_AFTER_MS;
        while (this.currentCall(turn) && Date.now() - this.lastHeardAt < gap && Date.now() < until) await sleep(100);
      }
      if (!this.currentCall(turn) || turn.abort.signal.aborted) return;
      if (!turn.interrupted) this.say(turn, res ? res.spoken : SORRY, !res ? "sorry" : res.fast ? "fast" : "answer");
      return done({ streamed: false });
    }
    // Streamed: send what's left after the pieces already said, unless the owner cut in or the answer changed.
    const rest = res ? remainderAfter(res.spoken, turn.pieces) : null;
    if (rest === null) console.warn(`[live] ${turn.id}: the final answer didn't start with what was already said; nothing more sent`);
    else if (rest && !turn.interrupted) this.say(turn, rest, "answer", turn.pieces.length + 1, true);
    done({ streamed: true, ...(rest === null ? { changed: true } : {}), ...(turn.interrupted ? { interrupted: true } : {}) });
  }

  /* ---------- Stage 21.3: a piece of work is done ---------- */

  /** Nothing going on: he isn't talking (nor was in the last 2.5 s), the voice isn't saying anything, no hand-over is
   * gathering words or waiting for its answer, no promise is pending, and no round table is on. */
  private quiet() {
    // (an answer sent but not yet started by the voice is about to be said: that's busy too)
    const busy = (this.turn && (!this.turn.done || (this.turn.answered && !this.turn.readOut && this.now() - this.turn.finishedAt < 15_000))) || this.gathering > 0 || this.capturing || !!this.promise;
    // (words of his nobody handed over, 2.5 s ago or more, aren't a sentence in progress: he's talking to someone else)
    return !busy && !this.claimable && !this.line && Date.now() - this.lastHeardAt > QUIET_MS && !this.deps.table?.();
  }

  /**
   * Say something to him that nobody asked for just now (a piece of work he handed over has finished): when he isn't
   * mid-sentence and nothing else is being said or answered, it waits for such a moment (up to waitMs), then the voice
   * says it, as words for the call as a whole (the brain's words, said once). Resolves true when it was sent, false when
   * the call ended or no quiet moment came (the notice is on his screen either way).
   * waitMs and pollMs are for the tests.
   */
  announce(text: string, ref: string | null = null, waitMs = 120_000, pollMs = 400): Promise<boolean> {
    const until = Date.now() + waitMs;
    const session = this.sb;
    return new Promise((resolve) => {
      const tick = async () => {
        if (!this.sb || this.sb !== session) return resolve(false);
        // a resting hands-free call (the linked app) hears nothing it didn't ask for; the notice stays on his screen
        if (this.resting) {
          audit("voice", "result_not_said", ref, { why: "resting", at_ms: this.atMs() });
          return resolve(false);
        }
        if (this.quiet()) {
          if (this.deps.deliver && await this.deps.deliver(text, ref, this.callAbort.signal).catch(() => false)) {
            this.deps.remember?.(`Assistant (backend result): ${text}`);
            audit("voice", "commentary", ref, { bot: this.deps.bot?.(), kind: "result", piece: 1, text, chars: text.length, at_ms: this.atMs() });
            return resolve(true);
          }
          const id = this.sb.send({ type: "session.commentary.append", delegation_id: null, content: text });
          if (id) this.receipts.set(id, { turn: null, piece: 1 });
          this.deps.remember?.(`Assistant: ${text}`);
          audit("voice", "commentary", ref, { kind: "result", piece: 1, text, chars: text.length, at_ms: this.atMs() });
          return resolve(true);
        }
        if (Date.now() > until) {
          audit("voice", "result_not_said", ref, { why: "no quiet moment", at_ms: this.atMs() });
          return resolve(false);
        }
        setTimeout(tick, pollMs).unref?.();
      };
      tick();
    });
  }

  /**
   * Something that needs him now, said even while a bot is working on what he asked (a command permission card is waiting
   * on his phone, 11 December 2026). announce() waits for nothing to be in hand, and the turn holding the card is in hand
   * until he answers it, so a card in his own conversation was never said. This waits only until he is not mid-sentence
   * and the voice is not mid-line (up to waitMs), then says it once: as that hand-over's one line while it waits (its
   * filler is spent, so nothing else is said for the wait), or for the call as a whole when nothing is in hand. Resolves
   * true when it was sent; false on a resting call, at a round table, when the call ended or no moment came (the notice
   * and the card are on his screen either way). waitMs and pollMs are for the tests.
   */
  alert(text: string, ref: string | null = null, waitMs = 60_000, pollMs = 200): Promise<boolean> {
    const until = Date.now() + waitMs;
    const session = this.sb;
    // the hand-over in hand now: its one filler is this, not "Still on it." on top
    const held = this.turn && !this.turn.done && this.currentCall(this.turn) ? this.turn : null;
    if (held) { held.fillerSent = true; clearTimeout(held.fillerTimer); }
    return new Promise((resolve) => {
      const tick = () => {
        if (!this.sb || this.sb !== session) return resolve(false);
        if (this.resting || this.deps.table?.()) {
          audit("voice", "result_not_said", ref, { why: this.resting ? "resting" : "round table", at_ms: this.atMs() });
          return resolve(false);
        }
        if (!this.line && !this.capturing && !this.gathering && Date.now() - this.lastHeardAt > QUIET_MS) {
          const turn = held && !held.done && !held.superseded && !held.abort.signal.aborted && this.currentCall(held) ? held : null;
          if (turn) this.say(turn, text, "alert");
          else {
            const id = this.sb.send({ type: "session.commentary.append", delegation_id: null, content: text });
            if (id) this.receipts.set(id, { turn: null, piece: 1 });
            audit("voice", "commentary", ref, { kind: "alert", piece: 1, text, chars: text.length, at_ms: this.atMs() });
          }
          this.deps.remember?.(`Assistant: ${text}`);
          return resolve(true);
        }
        if (Date.now() > until) {
          audit("voice", "result_not_said", ref, { why: "no quiet moment", at_ms: this.atMs() });
          return resolve(false);
        }
        setTimeout(tick, pollMs).unref?.();
      };
      tick();
    });
  }

  /* ---------- Stage 18: the gateway acts on his words itself ---------- */

  /** His words keep coming: about a second after the last of them, see whether the gateway acts on them itself. */
  private armAct() {
    if (this.manualInput && this.inputOpen) return;
    if (this.actTimer) clearTimeout(this.actTimer);
    const table = this.deps.table?.() || this.deps.startsTable?.(joinWords(this.userTurn));
    const delay = table ? this.deps.actMs ?? ACT_MS : ADDED_MS;
    this.actTimer = setTimeout(() => this.act(), Math.max(0, delay - (Date.now() - this.lastHeardAt)));
    this.actTimer.unref?.();
  }

  /**
   * His line is finished. At a round table it goes to the round table now, and so do words that bring the guest in,
   * whether or not the voice handed them over (Stage 18.1). A hand-over still gathering words has them (it goes to the
   * same place); one that turns up later finds nothing new and is closed quietly (the repeat guard).
   */
  private act() {
    this.actTimer = null;
    if (!this.sb || this.gathering > 0 || (this.manualInput && this.inputOpen)) return;
    const pend = this.promise && this.promise.words !== this.claimable?.words ? this.promise.words : [];
    const pool = [...new Set([...pend, ...(this.claimable?.words ?? []), ...this.userTurn])].sort((a, b) => a.start - b.start);
    const text = joinWords(pool);
    if (!text) return;
    const by: ActedBy | null = this.deps.table?.() ? "table" : this.deps.startsTable?.(text) ? "table-start"
      : !this.deps.sitdown?.() && pool[0]?.duringWork ? "added" : null;
    if (!by) {
      // Small talk (or a noise) that nobody is answering is finished with: it must not join onto his next line.
      if (this.deps.talk && !this.claimable && !this.promise && !this.line && (noise(text) || this.isTalk(text) || this.isChat(text))) {
        this.userTurn = [];
        if (!noise(text)) { this.heard(text, pool, false); this.deps.remember?.(`User: ${text}`); this.lastUserLine = text; this.lastTalk = { text, at: this.now() }; }
        // talking fast: his line goes into the bot's conversation, and the voice's reply to it when it comes
        if (this.fast && !noise(text)) { this.deps.own?.({ heard: text }); this.ownNext = { until: Date.now() + 10_000, wordsEnd: pool.at(-1)?.end }; }
      }
      return;
    }
    // they're the gateway's now: no hand-over will take them, and nothing the voice said to them is his answer
    this.claimable = null;
    this.userTurn = [];
    this.dropPromise();
    const heardAt = { first: pool[0].at, last: pool.at(-1)!.at };
    if (by === "table" || by === "added") {
      // a filler or a noise, or the round table's own voice coming back through the speaker: not a turn
      const echo = !noise(text) && !!this.deps.echo?.(text, heardAt);
      const checkIn = by === "added" && (CHECK_IN.test(text) || (!!this.latestWork && !this.latestWork.done && !!this.deps.progress?.(text)));
      // talking fast: small talk or a line of the voice's own kind while work goes on is the voice's to answer; the work
      // carries on, not stopped and started again with it
      const ownLine = this.fast && by === "added" && !echo && !checkIn && !noise(text) && this.isOwn(text);
      if (noise(text) || echo || checkIn || ownLine) {
        const said = this.recordWaiting(pool, null);
        audit("user", "heard", null, { text, start_ms: pool[0].start, end_ms: pool.at(-1)!.end, at_ms: pool[0].start, handed: false, ...(echo ? { echo: true } : {}) });
        if (checkIn && !echo && !noise(text) && this.lastReal && !this.lastReal.done) this.filler(this.lastReal);
        if (ownLine) {
          this.deps.remember?.(`User: ${text}`);
          this.lastUserLine = text;
          this.lastTalk = { text, at: this.now() };
          this.deps.own?.({ heard: text, ...(said ? { said } : {}) });
          if (!said) this.ownNext = { until: Date.now() + 10_000, wordsEnd: pool.at(-1)?.end };
        }
        return;
      }
    }
    this.gatewayTurn(pool, text, by);
  }

  /** A turn the gateway starts itself (Stage 18): like a hand-over that has its words, with an id of the gateway's own. */
  /** check: talking fast, the turn checks what the voice answered by itself (fastTalk.ts). firstWords: where the voice
   * began saying it (call timeline). */
  private gatewayTurn(words: Heard[], text: string, by: ActedBy, voiceSaid?: string, check = false, firstWords?: number) {
    // A card waits for his tap and the bot's turn waits on it: his words stay with the voice (it answers questions about
    // the card and chatter itself), the card stays, and the layer pulses. Only the voice's own hand-over passes words on.
    if (by !== "table" && by !== "table-start" && this.deps.holding?.()) return this.held(words, text, by);
    const id = `gw_${Date.now().toString(36)}${(++this.seq).toString(36)}`;
    const turn: Turn = { id, gateway: true, by, utterance: "", jobId: null, handedAt: this.now(), answered: false, readOut: false, done: false, finishedAt: 0, sent: [], abort: new AbortController(), pieces: [] };
    if (this.fast) {
      if (check) turn.check = true;
      if (voiceSaid) turn.voiceSaid = voiceSaid;
      if (firstWords !== undefined) turn.firstWords = firstWords;
    }
    this.turnCalls.set(turn, this.callAbort.signal);
    // what the voice is saying to these words by itself belongs to this turn, said before its answer
    if (this.line && !this.line.turn && words.length && this.line.start >= words[0].start) {
      Object.assign(this.line, { turn, when: "before" as const });
      turn.firstWords ??= this.line.start;
    }
    const prev = this.lastReal;
    this.lastReal = turn;
    this.turn = turn;
    this.turns.set(id, turn);
    void this.run(turn, words, text, prev, { offsetMs: words.at(-1)?.end ?? 0, by, voiceSaid, ...(turn.check ? { check: true } : {}) });
  }

  /** His words while a card waits, not passed on by the voice: kept as heard, and the layer pulses. Nothing is asked. */
  private held(words: Heard[], text: string, by: ActedBy) {
    this.recordWaiting(words, null);
    if (text && !noise(text)) {
      this.heard(text, words, false);
      this.deps.remember?.(`User: ${text}`);
      this.lastUserLine = text;
      this.deps.pulse?.();
    }
    audit("voice", "held", null, { by, text, at_ms: this.atMs() });
  }

  /**
   * A note for the voice (an instruction it never reads out), sent at the next quiet moment: an instruction can cut into
   * its speech. A newer note replaces one still waiting. Resolves true when sent, false when replaced or the call ended.
   * waitMs and pollMs are for the tests.
   */
  instruct(text: string, waitMs = 30_000, pollMs = 200): Promise<boolean> {
    const session = this.sb, mine = ++this.noteSeq, until = Date.now() + waitMs;
    return new Promise((resolve) => {
      const tick = () => {
        if (!this.sb || this.sb !== session || mine !== this.noteSeq) return resolve(false);
        const quiet = !this.line && !this.capturing && !this.gathering && !this.claimable && !this.promise && Date.now() - this.lastHeardAt > 1500;
        if (quiet || Date.now() > until) {
          this.sb.send({ type: "session.instructions.append", delegation_id: null, content: text });
          audit("voice", "noted", null, { chars: text.length, at_ms: this.atMs() });
          return resolve(true);
        }
        setTimeout(tick, pollMs).unref?.();
      };
      tick();
    });
  }
  private noteSeq = 0;

  /**
   * The voice is answering him by itself (no hand-over has its words). If that's a promise of work, a refusal or a claim
   * about what can be done, or his words were naming it, changing a setting or said to the guest by name, a hand-over
   * gets a moment to turn up; then the gateway sends his words to the brain itself (Stage 18.2). Not for a filler or a
   * noise of his, nor for the rest of an answer it carries on reading after one.
   */
  private checkOverreach() {
    const l = this.line;
    const c = this.claimable ?? (l?.turn?.answered && this.userTurn.length ? { words: this.userTurn, said: joinWords(this.userTurn) } : null);
    if (!c || !l || this.promise || noise(c.said) || CHECK_IN.test(c.said)) return;
    if (l.turn && !l.turn.answered) return;
    const last = this.turn ?? this.lastReal;
    if (last?.answered && continues(l.text, last.sent.join(" "))) return;
    const g = this.deps.guest?.() ?? "Tim";
    const why: ActedBy | null = l.turn ? (readoutPromise(l.text, l.turn.sent.join(" ")) ? "promise" : null)
      : mustGo(c.said, g) ?? overreach(l.text, g) ?? (this.deps.talk && !this.isOwn(c.said) && (this.fast || c.said.trim().split(/\s+/).length >= 3) ? "unhanded" : null);
    if (!why) return;
    const timer = setTimeout(() => this.firePromise(), this.deps.promiseWaitMs ?? PROMISE_WAIT_MS);
    timer.unref?.();
    this.promise = { words: c.words, said: c.said, why, line: l, timer };
  }

  /** No hand-over came: his words go to the brain, with what the voice said to them. */
  private firePromise() {
    const p = this.promise;
    if (!p || !this.sb) return;
    // Talking fast: the voice's own answer is checked once it has finished saying it (up to 15 s), so the bot gets all of it.
    if (this.fast && p.why === "unhanded" && p.line && this.line === p.line && (p.waits ?? 0) < 60) {
      p.waits = (p.waits ?? 0) + 1;
      p.timer = setTimeout(() => this.firePromise(), 250);
      p.timer.unref?.();
      return;
    }
    this.promise = null;
    const waiting = () => [...new Set([...p.words, ...(this.claimable?.words ?? []), ...this.userTurn])].sort((a, b) => a.start - b.start);
    if (p.why === "unhanded") {
      // Judged now that all his words are in (the first of them may have arrived alone). Nothing to pass on when the
      // voice only asked him to say it again, or when the whole of it was small talk after all.
      const held = waiting(), all = joinWords(held);
      const said = (p.line?.text ?? "").replace(/\s+/g, " ").trim();
      if (saysAgain(p.line?.text ?? "") || noise(all) || this.isOwn(all) || (this.fast && (CHECK_IN.test(all) || askBack(said)))) {
        // dealt with here: written down once, and not left to join onto his next line
        if (this.claimable?.words.some(w => held.includes(w))) this.claimable = null;
        this.userTurn = this.userTurn.filter(w => !held.includes(w));
        if (all && !noise(all)) { this.heard(all, held, false); this.deps.remember?.(`User: ${all}`); this.lastUserLine = all; }
        if (this.isOwn(all) || (this.fast && all && !noise(all))) this.lastTalk = { text: all, at: this.now() };
        // talking fast: the exchange goes into the bot's conversation (one memory)
        if (this.fast && all && !noise(all)) {
          this.deps.own?.({ heard: all, ...(said ? { said } : {}) });
          if (p.line && said) this.ownTimed((held.filter((w) => w.start <= p.line!.start).at(-1) ?? held.at(-1))?.end, p.line.start);
        }
        return;
      }
    }
    const words = p.words[0]?.duringWork || p.why === "unhanded"
      ? waiting()
      : p.words;
    if (this.claimable?.words.some(w => words.includes(w))) this.claimable = null;
    this.userTurn = this.userTurn.filter(w => !words.includes(w));
    if (this.actTimer) clearTimeout(this.actTimer);
    this.actTimer = null;
    const voiceSaid = (p.line?.text ?? "").replace(/\s+/g, " ").trim();
    this.gatewayTurn(words, joinWords(words) || p.said, p.why, voiceSaid || undefined, p.why === "unhanded" && this.checkable(voiceSaid), p.line?.start);
    if (this.userTurn.length) this.armAct();
  }

  private dropPromise() {
    const p = this.promise;
    if (!p) return null;
    clearTimeout(p.timer);
    this.promise = null;
    return p;
  }
}

/** Only a filler or "are you there?": while an answer is still coming, that's not a new question. */
const CHECK_IN = /^(?:(?:are )?you (?:still )?there|still there|hello|mm+|hmm+|uh[- ]?huh|yeah|yep|yes|okay|ok|right|cool|sure)[?.!,\s]*$/i;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Heard words with only their text and their place on the call's clock. */
const spans = (words: Heard[]) => words.map((w) => ({ text: w.text, start: w.start, end: w.end }));

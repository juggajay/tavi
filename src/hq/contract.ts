// The shared shapes of v3 (see docs/v3/PLAN.md). Every part of src/hq imports its types from here, so the
// engine manager, the turn layer, the toolbox and the apps agree on one description of a bot, a turn and a row.
// Types and constants only: nothing in this file does anything.

/** The safety switch. Held by the guard (src/guard); everything else only reads it. */
export type SafetyLevel = "open" | "paused" | "walled" | "killed";

/** Which subscription or key a bot thinks on. Hermes provider ids. */
export type Provider = "openai-codex" | "anthropic" | "openrouter" | "openai-api";
export type Effort = "minimal" | "low" | "medium" | "high" | "xhigh";
export type EngineChoice = { provider: Provider; model: string; effort?: Effort };

/**
 * A bot: one member of the team. `id` is a short slug ("pebble", "tim") used in addresses, file names and the
 * Linux user name (`bot-<id>`), so it never changes once made.
 */
export type Bot = {
  id: string;
  name: string;
  /** One line under the name: what this bot is for. */
  role: string;
  /** Standing instructions, in the owner's words plus the outcome-first core. Becomes the bot's SOUL.md. */
  soul: string;
  /** How it looks in the apps: a shape and colour from our own set (ui), never a picture from elsewhere. */
  look: { shape: string; colour: string };
  /** `hermes`: a gateway in the Linux space. `builtin`: the Claude Agent SDK brain on the Windows side. */
  engine: "hermes" | "builtin";
  /** What it thinks on first, then what it falls back to, in order. */
  primary: EngineChoice;
  fallbacks: EngineChoice[];
  /** Toolbox servers it may use ("all" or a list of names from ALL_SERVERS). */
  servers: string[] | "all";
  /** Whether it has its own screen, browser and command line inside the Linux space (Stage 6). */
  computer: boolean;
  /** The voice it speaks with on a call. */
  voice: string;
  /** Linux user, gateway port and the like. Set when the bot is made; never shown to the owner. */
  box: { user: string | null; display: number | null; vncPort: number | null; cdpPort: number | null };
  /** Counts up each time the owner starts a fresh conversation with this bot. */
  generation: number;
  /** The first bot is the lead: voice calls and Siri go to it unless the owner picks another. */
  lead: boolean;
  createdAt: string;
};

/** What comes out of an engine while it works on one message. The turn layer turns these into rows. */
export type EngineEvent =
  | { type: "text"; delta: string }
  /** The answer's words as the engine writes them, before the whole answer has passed the strength check (hq.ts
   *  checkedEngine holds "text" back until then). Never shown; only a call's answer said as it is written reads them,
   *  sentence by sentence, and stops at the first that could be a claim (brain/spoken.ts AsWritten). */
  | { type: "draft"; delta: string }
  /** A short line of its reasoning, when the engine shares one. Never shown as the answer. */
  | { type: "thinking"; delta: string }
  /** It started or finished using a tool. `name` is the full name the model used (e.g. mcp__drawings__read_sheet, or a
   * Hermes built-in such as web_search). `id` pairs the start with the end. */
  | { type: "tool"; phase: "start" | "end"; id: string; name: string; input?: unknown; ok?: boolean; summary?: string }
  /** A plain status line from the engine itself (connecting, retrying, switched model). `quiet`: the working line only,
   *  never a notice in the conversation (a hand-over away from a sign-in already found expired, told once elsewhere). */
  | { type: "status"; text: string; quiet?: boolean }
  /** `cached`: how many of the input tokens the service read from its cache, only when the engine says. */
  | { type: "usage"; input: number; output: number; cached?: number; engine: EngineChoice }
  /** The whole answer, once, at the end. */
  | { type: "done"; text: string; engine: EngineChoice }
  /** `refused`: the model or its service declined the request itself (not a limit, not a fault). `refusedModel`: the
   *  service does not offer this model on the plan any more (OpenAI renames them; src/guest/openaiModels.ts).
   *  `provider`: for not_signed_in, the service the sign-in was missing on, when the engine knows it. */
  | { type: "failed"; reason: FailReason; message: string; resetsAt?: string | null; refused?: boolean; refusedModel?: string; provider?: Provider };

export type FailReason =
  /** Nobody is signed in to this provider for this bot. */
  | "not_signed_in"
  /** The plan's limit is reached (resetsAt says when, if the engine told us). */
  | "limit"
  /** The owner stopped it, or the safety switch did. */
  | "stopped"
  /** The gateway or the Linux space is not running or not answering. */
  | "engine_down"
  | "error";

export type TurnInput = {
  lane?: "chat" | "work";
  text: string;
  /** Pictures the owner sent with the message (data URLs or https URLs). */
  images?: string[];
  /** Fresh context for this one turn: the time, who is asking and how, what is on their screen. */
  instructions: string;
  /** The recent conversation in `instructions` (turns/index.ts): its block exactly as written there, each line with the
   *  row it came from, and the row of this turn's own message. An engine that keeps the conversation gives a session only
   *  the lines it has not seen (engines/turn-words.ts). */
  recent?: { block: string; rows: { seq: number; line: string }[]; own?: number };
  /** The Context in `instructions` (turns/index.ts), its block exactly as written there ("Context:\n" and its lines). An
   *  engine that keeps the conversation gives a session only the sections that changed since it was last given them in
   *  full (engines/turn-words.ts). */
  context?: string;
  /** Conversation key. Same key = the engine remembers the earlier turns. */
  conversation: string;
  choice: EngineChoice;
  /** His own words on a voice call (the conversation, not work taken away). */
  call?: boolean;
  /** His own line in his conversation with the bot, typed or spoken (turns/effort.ts): conversation.quick_thinking may
   *  lower the effort. deeper: the line asks to think harder, so this one request thinks at the most the bot can. */
  own?: boolean;
  deeper?: boolean;
  /** A piece of work's own time limit (work.max_minutes): its engine turn is cut a little after it rather than at the
   *  30 minutes his conversation's turns have (engines/hermes.ts turnCut). Only a job's turn says it. */
  jobMs?: number;
};

export interface Engine {
  readonly kind: "hermes" | "builtin";
  /** Is this bot able to take a message right now? `why` is plain words for the owner when it is not. */
  ready(bot: Bot): Promise<{ ok: boolean; why?: string; reason?: FailReason }>;
  /**
   * Run one message. Calls `on` for each event in order and resolves after the `done` or `failed` event.
   * Aborting `signal` stops the engine's work and ends with `failed: stopped`. Never rejects: every failure is an event.
   */
  run(bot: Bot, input: TurnInput, on: (e: EngineEvent) => void, signal: AbortSignal): Promise<void>;
}

/** One line of a bot's conversation as the apps show it. Append-mostly: a streaming answer is the same row rewritten. */
export type Row = {
  bot: string;
  generation: number;
  /** Position in the conversation. */
  seq: number;
  /** Goes up every time any row of this bot changes, so an app can ask "what changed since N". */
  rev: number;
  ts: string;
  kind: RowKind;
  body: RowBody;
};
export type RowKind = "message" | "step" | "card" | "notice";
export type RowBody =
  /** `textRev`: set only by rows.ts, the revision at which the words were last written, when a later rewrite left them as they were.
   *  `photos`: the file ids of his own photos that went with his message (references only: the apps show them small,
   *  from /api/hq/photos). A message of photos alone has empty `text`. */
  | { kind: "message"; from: "owner" | "bot" | "other-bot" | "system"; who?: string; text: string; via?: "typed" | "voice" | "siri" | "routine" | "bot"; streaming?: boolean; images?: string[]; photos?: string[]; engine?: EngineChoice; textRev?: number }
  /** Something it did while working: shown as "Reading sheet A-201" and folded into "Worked for 2m, 7 steps". */
  | { kind: "step"; id: string; tool: string; label: string; state: "running" | "ok" | "failed"; ms?: number; job?: string; jobTitle?: string; jobSince?: string; jobEndedAt?: string }
  /** Something put on the owner's screen during the turn: an item (drawing, model, sheet…) or a request for his tap. */
  | { kind: "card"; card: "item" | "approval"; ref: string; title: string; state?: "waiting" | "approved" | "declined" | "expired" }
  /** A plain line from the system: limit reached, switched engine, safety switch, sign-in needed. */
  | { kind: "notice"; tone: "info" | "warn" | "stop"; text: string; action?: "sign_in" | "open_switch" };

/** What a bot is doing right now, for the "working" chip and the sidebar. */
export type Live = {
  reason?: string;
  work?: { id: string; title: string; state?: "queued" | "working"; doing: string | null; since: string; steps: number }[];
  bot: string;
  state: "idle" | "queued" | "thinking" | "working" | "waiting_for_owner";
  /** Plain words: "Reading sheet A-201". */
  doing: string | null;
  since: string | null;
  waitingSince?: string | null;
  steps: number;
  queued: number;
};

/** How long the engine's stream may stay silent before a turn is treated as frozen: the ten-minute tool wait and its
 *  connection time. A handed-over job's stall rule uses the same window. */
export const ENGINE_SILENCE_MS = 630_000;

/** Ports and names fixed by the plan. */
export const PORTS = { guard: 3091, toolbox: 3090, hq: 3100, gatewayBase: 8650, vncBase: 5910, cdpBase: 9210 } as const;
export const DISTRO = "lh-bots";
export const botUser = (id: string) => `bot-${id}`;
export const BOT_ID = /^[a-z0-9][a-z0-9-]{0,24}$/;

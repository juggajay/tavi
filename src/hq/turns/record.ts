// One record per engine turn (the harness audit of 9 December 2026, part A), so a later change can be compared with an
// earlier period: which bot, which lane, which model, tokens in and out (and cached, when the engine says), steps, the
// names of the tools called with a count each, how long, and how the turn ended. Counts and names only: never a word of
// the conversation, a tool's input or a file name. Kept in the audit log as "turn.usage"; scripts/turn-usage.mjs sums
// them up. Writing a record never breaks a turn.
import type { EngineChoice, EngineEvent } from "../contract.js";
import { audit } from "../../store/log.js";
import { ourToolName } from "../toolbox/config.js";

/** chat: a conversation turn; work: one round of longer work; finds: a quiet look; hand-over: a job another bot handed
 *  over; routine: scheduled work; question: an answer to another bot's ask_bot. */
export type RecordLane = "chat" | "work" | "finds" | "hand-over" | "routine" | "question";
/** finished; limit (and which one); refused by the model or its service; stopped by the owner or the safety switch;
 *  failed (engine down, not signed in, an error). */
export type TurnEnd = "finished" | "limit" | "refused" | "stopped" | "failed";
/** time: the job's minutes; usage: a token backstop; steps: the step backstop; rounds: longer work's round backstop;
 *  stall: a handed-over job with nothing happening; plan: the subscription's own limit. */
export type LimitName = "time" | "usage" | "steps" | "rounds" | "stall" | "plan";
export type TurnRecord = {
  bot: string; lane: RecordLane; provider: string; model: string; effort: string | null;
  input: number; output: number; cached: number | null;
  /** Model steps, estimated: each batch of tool calls (calls that start together, or one straight after another with
   *  nothing between) is one step, and the answer one more. The engine does not report its own count. */
  steps: number;
  tools: Record<string, number>; tool_calls: number; ms: number;
  ended: TurnEnd; limit?: LimitName; why?: string; round?: number; test: boolean;
};

/** What a limit aborts its turn with, so the record (and anything that reads the reason) knows which limit it was. */
export class LimitStop extends Error {
  override name = "AbortError";
  constructor(readonly limit: LimitName) { super(`Stopped at a limit (${limit}).`); }
}
export const limitOf = (signal?: AbortSignal | null): LimitName | undefined =>
  signal?.aborted && signal.reason instanceof LimitStop ? signal.reason.limit : undefined;

const GAP_MS = 500;
export function turnRecorder(o: { bot: string; lane: RecordLane; choice: EngineChoice; test: boolean; ref?: string | null; round?: number; now?: () => number }) {
  const now = o.now ?? Date.now;
  const started = now();
  let choice = o.choice, input = 0, output = 0, cached: number | null = null;
  let batches = 0, lastEnd = -Infinity, between = true, written: TurnRecord | undefined;
  const tools: Record<string, number> = {};
  // A start the engine repeats for the same call is one call.
  const seen = new Set<string>(), open = new Set<string>();
  let terminal: Extract<EngineEvent, { type: "done" | "failed" }> | undefined;
  return {
    event(e: EngineEvent) {
      try {
        if (e.type === "tool" && e.phase === "start") {
          if (seen.has(e.id)) return;
          seen.add(e.id);
          const name = ourToolName(e.name).slice(0, 120);
          tools[name] = (tools[name] ?? 0) + 1;
          if (open.size === 0 && (between || now() - lastEnd > GAP_MS)) batches++;
          open.add(e.id); between = false;
        } else if (e.type === "tool") { if (open.delete(e.id)) lastEnd = now(); }
        else if (e.type === "text" || e.type === "thinking" || e.type === "status") between = true;
        else if (e.type === "usage") {
          input += Number.isFinite(e.input) ? Math.max(0, e.input) : 0;
          output += Number.isFinite(e.output) ? Math.max(0, e.output) : 0;
          if (typeof e.cached === "number" && Number.isFinite(e.cached)) cached = (cached ?? 0) + Math.max(0, e.cached);
          choice = e.engine;
        } else if (e.type === "done") { terminal = e; choice = e.engine; }
        else if (e.type === "failed") terminal = e;
      } catch { /* a record never breaks a turn */ }
    },
    /** Write the record once. `signal`: the turn's own, to read a limit it was stopped by; `told`: how it ended when the
     *  caller knows better (longer work's own limits). */
    end(signal?: AbortSignal | null, told?: { ended: TurnEnd; limit?: LimitName }): TurnRecord {
      if (written) return written;
      const limit = told?.limit ?? limitOf(signal);
      let ended: TurnEnd, why: string | undefined;
      if (told) ended = told.ended;
      else if (limit) ended = "limit";
      else if (terminal?.type === "done") ended = "finished";
      else if (terminal?.type === "failed" && terminal.reason === "limit") ended = "limit";
      else if (terminal?.type === "failed" && terminal.refused) ended = "refused";
      else if (terminal?.type === "failed" && terminal.reason === "stopped" || signal?.aborted) ended = "stopped";
      // model_refused: OpenAI no longer offers the model on his plan (src/guest/openaiModels.ts)
      else { ended = "failed"; why = terminal?.type === "failed" ? (terminal.refusedModel ? "model_refused" : terminal.reason) : "no answer"; }
      const named = limit ?? (ended === "limit" && terminal?.type === "failed" && terminal.reason === "limit" ? "plan" : undefined);
      written = {
        bot: o.bot, lane: o.lane, provider: choice.provider, model: choice.model, effort: choice.effort ?? null,
        input, output, cached, steps: batches + 1, tools: { ...tools }, tool_calls: Object.values(tools).reduce((a, b) => a + b, 0),
        ms: Math.max(0, now() - started), ended, ...(named ? { limit: named } : {}), ...(why ? { why } : {}),
        ...(o.round !== undefined ? { round: o.round } : {}), test: o.test,
      };
      try { audit("system", "turn.usage", o.ref ?? null, written); } catch { /* the log must never break a turn */ }
      return written;
    },
  };
}

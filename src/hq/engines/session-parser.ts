import type { EngineChoice, EngineEvent } from "../contract.js";
import { SseDecoder } from "./sse.js";
import { failure, stopped } from "./failures.js";
import { unwrapUse } from "../toolbox/unwrap.js";

/** seconds: how long the engine says it waits for this answer (its timeout_s, the approvals.timeout Tavi writes; Hermes
 *  0.23.5 tools/approval_gateway_wait.py puts it on every question), when it gives a sensible one. */
export type Question = { id: string; command: string; description: string; pattern_key: string; seconds?: number };
type Part = Record<string, any>;
type Out = EngineEvent | { type: "question"; question: Question };

/**
 * Reads the engine's session stream. It takes what it understands and lets the rest go by: the list of events came
 * from reading the engine's source, and a real engine may send one that is not on it, start two steps of the same
 * name at once, or tidy its final reply. None of that may fail a turn. What was not expected is kept by name in
 * `odd` for the log. Unknown words never become actions.
 */
export class SessionParser {
  private sse = new SseDecoder();
  private text = "";
  private reply?: string;
  /** The engine said its reply was complete (assistant.completed, completed: true). */
  private finished = false;
  private ending?: EngineEvent[];
  private calls = new Map<string, string[]>();
  /** A step run through use_tool, by its id: the tool itself (toolbox/core.ts), for its start and its end. */
  private real = new Map<string, string>();
  private count = 0;
  private choice: EngineChoice;
  /** The engine's own id for this turn, once it has said it: needed to answer a question or to stop. */
  run?: string;
  /** The session the engine says the turn ended in. It can move on from the one the turn was sent to. */
  session: string;
  terminal = false;
  /** The engine put these words in a queue behind a turn that had not finished: no answer will come on this reply. */
  queued = false;
  /** The engine refused the turn unrun: an earlier turn in this session was lost when the engine stopped mid-turn, and
   *  the session takes nothing more until a person discards that one in Hermes' own app (0.23.5 and 1.0.3: an "error"
   *  frame with message unknown_execution, gateway/platforms/api_server.py 3135-3139 at 1.0.3). */
  lost = false;
  odd: string[] = [];
  constructor(session: string, choice: EngineChoice, private now: number) { this.session = session; this.choice = choice; }
  private note(what: string) { if (this.odd.length < 20 && !this.odd.includes(what)) this.odd.push(what.slice(0, 80)); }
  push(chunk: Uint8Array | string): Out[] {
    const out: Out[] = [];
    for (const frame of this.sse.push(chunk)) {
      if (this.terminal) { this.note("words after the end"); continue; }
      let p: Part;
      try { p = JSON.parse(frame.data); } catch { this.note("unreadable frame"); continue; }
      if (!p || typeof p !== "object" || Array.isArray(p)) { this.note("unreadable frame"); continue; }
      if (!this.run && typeof p.run_id === "string" && p.run_id) this.run = p.run_id;
      const name = typeof p.tool_name === "string" && p.tool_name ? p.tool_name : "tool";
      const words = (v: unknown) => (typeof v === "string" ? v : "");
      switch (frame.event) {
        case "run.started": case "message.started": break;
        case "run.queued": this.queued = true; break;
        case "assistant.delta": { const delta = words(p.delta); if (delta) { this.text += delta; out.push({ type: "text", delta }); } break; }
        case "assistant.commentary": if (p.already_streamed !== true && words(p.text).trim()) out.push({ type: "status", text: words(p.text) }); break;
        case "tool.progress": if (p.tool_name === "_thinking" && words(p.delta)) out.push({ type: "thinking", delta: words(p.delta) }); break;
        case "tool.started": {
          const id = `session-step-${++this.count}`, open = this.calls.get(name) ?? [];
          open.push(id); this.calls.set(name, open);
          let input = p.args;
          if (typeof input === "string") { try { input = JSON.parse(input); } catch { /* A tool can supply words instead of a filled form. */ } }
          const tool = unwrapUse(name, input);
          if (tool.name !== name) { this.real.set(id, tool.name); input = tool.input; }
          out.push({ type: "tool", phase: "start", id, name: tool.name, ...(input !== undefined && input !== null ? { input } : {}) }); break;
        }
        case "tool.completed": case "tool.failed": {
          // Steps of the same name are closed in the order they opened.
          const id = this.calls.get(name)?.shift();
          if (!id) { this.note("a step ended that never started"); break; }
          out.push({ type: "tool", phase: "end", id, name: this.real.get(id) ?? name, ok: frame.event === "tool.completed" }); break;
        }
        case "approval.request": {
          const seconds = typeof p.timeout_s === "number" && Number.isFinite(p.timeout_s) && p.timeout_s >= 1 && p.timeout_s <= 86400 ? Math.floor(p.timeout_s) : undefined;
          out.push({ type: "question", question: { id: words(p.request_id).slice(0, 256), command: words(p.command).slice(0, 30000), description: words(p.description).slice(0, 10000), pattern_key: words(p.pattern_key).slice(0, 200), ...(seconds ? { seconds } : {}) } }); break;
        }
        case "assistant.completed":
          if (typeof p.content === "string") { this.reply = p.content; this.finished = p.completed === true; }
          this.runtime(p.runtime); this.moved(p.session_id); break;
        case "run.completed": {
          this.runtime(p.runtime); this.moved(p.session_id);
          const reply = this.reply || this.text;
          if (!this.text && reply) out.push({ type: "text", delta: reply });
          // A cached count only when the engine gives one, under whichever name its service uses.
          const cached = [p.usage?.input_tokens_details?.cached_tokens, p.usage?.cache_read_input_tokens, p.usage?.cached_tokens].find((v) => typeof v === "number" && Number.isFinite(v) && v >= 0);
          this.ending = [{ type: "usage", input: this.tokens(p.usage?.input_tokens), output: this.tokens(p.usage?.output_tokens), ...(cached !== undefined ? { cached } : {}), engine: this.choice }, { type: "done", text: reply, engine: this.choice }]; break;
        }
        case "run.failed":
          this.moved(p.session_id);
          this.ending = [failure(words(p.message) || words(p.error?.message) || words(p.error) || this.engineSaid(), undefined, this.now)]; break;
        case "run.cancelled": case "run.interrupted": this.ending = [stopped()]; break;
        case "error":
          if (!this.ending && words(p.message) === "unknown_execution") this.lost = true;
          this.ending ??= [failure(words(p.message), undefined, this.now)]; break;
        case "done":
          for (const [step, open] of this.calls) for (const id of open) out.push({ type: "tool", phase: "end", id, name: this.real.get(id) ?? step, ok: !!this.ending?.some(e => e.type === "done") });
          this.calls.clear();
          out.push(...(this.ending ?? [failure(this.engineSaid(), undefined, this.now)])); this.terminal = true; break;
        default: this.note(`event ${frame.event}`);
      }
    }
    return out;
  }
  /**
   * The engine's own sentence for the person, when a turn fails before it starts: the reply of an assistant.completed
   * that came with no words streamed (on 18 December, an expired sign-in: "⚠️ I couldn't connect to the AI model
   * service, … Use /login to sign in again …", then run.failed with no message and no error). Read only to tell what
   * kind of failure it is (failures.ts); never passed on as the bot's answer, shown or said.
   */
  private engineSaid(): string { return !this.text && this.reply && !this.finished ? this.reply : ""; }
  private moved(value: unknown) { if (typeof value === "string" && value && value.length <= 200) this.session = value; }
  private tokens(value: unknown) { return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0; }
  private runtime(value: unknown) {
    if (!value || typeof value !== "object") return;
    const p = value as Part;
    const provider = ["anthropic", "openai-codex", "openai-api", "openrouter"].includes(p.provider) ? p.provider : undefined;
    if (typeof p.provider === "string" && p.provider && !provider) this.note("service " + p.provider);
    // The model is only taken with a service this app knows, so a name from elsewhere cannot be shown as one of ours.
    if (provider) this.choice = { ...this.choice, provider, ...(typeof p.model === "string" && p.model ? { model: p.model } : {}) };
  }
}

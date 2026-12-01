import type { IncomingMessage, ServerResponse } from "node:http";
import type { Bot, EngineEvent } from "../contract.js";
import type { Question } from "./session-parser.js";
import { botTurn } from "../toolbox/turns.js";
import { ownerRequested } from "../turns/requester.js";
import { createItem, getItem, publishItem, updateItem } from "../../store/items.js";
import { audit } from "../../store/log.js";

type Pending = { bot: string; close(message: string): void; answer(choice: "once" | "deny"): Promise<void>; safety(): Promise<void> };
type QuestionHandle = Pick<Pending, "close" | "safety">;
const pending = new Map<string, Pending>();
export const waitingForEngine = (bot: string) => [...pending.values()].some(q => q.bot === bot);

/** Only this module's owner HTTP handler can take the allow branch. */
export async function engineQuestion(bot: Bot, lane: "chat" | "work", run: string, question: Question,
  open: () => boolean, send: (choice: "once" | "deny") => Promise<number>, on: (event: EngineEvent) => void): Promise<QuestionHandle> {
  const ctx = botTurn(bot.id, lane);
  const detail = { bot: bot.id, run, command: question.command, description: question.description, pattern: question.pattern_key };
  audit("system", "engine.question", run, detail);
  if (!open() || !ctx || ctx.test || !ctx.turn.persist || ctx.background || ctx.turn.background || ownerRequested(ctx.turn.job_id) !== true) {
    let status = 0;
    try { status = await send("deny"); }
    finally { audit("system", "engine.answer", run, { ...detail, choice: "deny", who: "automatic", status }); }
    return { close() {}, async safety() {} };
  }
  if (waitingForEngine(bot.id)) {
    // One card at a time. A second question is refused by its own name; with no name it is left to run out, because a
    // bare "deny" would land on the question the owner is looking at.
    let status = 0;
    try { if (question.id) status = await send("deny"); }
    finally { audit("system", "engine.answer", run, { ...detail, choice: "deny", who: "automatic", status, why: "another question was already open" }); }
    return { close() {}, async safety() {} };
  }
  const item = createItem(ctx.turn, { kind: "engine_approval", title: "Command permission", source: "Quoted words from the engine",
    payload: { bot: bot.id, botName: bot.name, command: question.command, description: question.description, state: "open", message: "Waiting for your OK" } });
  let closed = false;
  const expires = Date.now() + 180000;
  const timer = setTimeout(() => close("The engine's time to answer has ended."), 180000); timer.unref();
  const close = (message: string) => {
    if (closed) return;
    closed = true; clearTimeout(timer); pending.delete(item.id);
    updateItem(item.id, { payload: { state: "done", message } });
    on({ type: "tool", phase: "end", id: item.id, name: "engine_approval", ok: true });
    on({ type: "status", text: "The permission question has closed." });
  };
  const answer = async (choice: "once" | "deny", who: "owner" | "automatic") => {
    if (closed) return;
    if (Date.now() >= expires) { close("The engine's time to answer has ended."); return; }
    if (botTurn(bot.id, lane) !== ctx || ctx.test || !ctx.turn.persist || ctx.background || ctx.turn.background || ownerRequested(ctx.turn.job_id) !== true) { close("The turn has ended."); return; }
    const actual = open() ? choice : "deny";
    close(actual === "once" ? "Allowed once." : who === "automatic" || actual !== choice ? "Refused by the safety switch." : "You said no.");
    let status = 0;
    try {
      status = await send(actual);
      if (status === 409) updateItem(item.id, { payload: { message: "The engine is no longer waiting." } });
      else if (status < 200 || status >= 300) updateItem(item.id, { payload: { message: "The answer could not be delivered. Check the turn before trying again." } });
    } catch { updateItem(item.id, { payload: { message: "The reply did not arrive. Check the turn before trying again." } }); }
    finally { audit(who === "owner" && actual === choice ? "user" : "system", "engine.answer", run, { ...detail, choice: actual, who: actual !== choice ? "automatic" : who, status }); }
  };
  const value: Pending = { bot: bot.id, close, answer: choice => answer(choice, "owner"), safety: () => answer("deny", "automatic") };
  pending.set(item.id, value);
  publishItem(item, ctx.turn, true, false);
  on({ type: "tool", phase: "start", id: item.id, name: "engine_approval" });
  on({ type: "status", text: "Waiting for your OK" });
  return { close, safety: value.safety };
}

export async function engineApprovalRoute(req: IncomingMessage, res: ServerResponse, route: string): Promise<boolean> {
  const match = /^\/engine-approvals\/(itm_[a-f0-9]+)$/.exec(route);
  if (!match) return false;
  const send = (status: number, value: unknown) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(value)); };
  try {
    const item = getItem(match[1]);
    if (item?.kind !== "engine_approval") { send(404, { error: "That permission card is missing." }); return true; }
    if (req.method === "POST") {
      if (!req.headers.origin) { send(403, { error: "Answer from your own app." }); return true; }
      let text = "";
      for await (const chunk of req) { text += chunk; if (Buffer.byteLength(text) > 256) throw new Error(); }
      const data = JSON.parse(text);
      if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length !== 1 || (data.choice !== "once" && data.choice !== "deny")) throw new Error();
      await pending.get(item.id)?.answer(data.choice);
    } else if (req.method !== "GET") { send(405, { error: "Read the card or answer it." }); return true; }
    const latest = getItem(item.id);
    if (!pending.has(item.id) && latest?.kind === "engine_approval" && latest.payload.state === "open") updateItem(item.id, { payload: { state: "done", message: "The turn has ended." } });
    send(200, getItem(item.id)!.payload);
  } catch { send(400, { error: "Choose Allow once or No." }); }
  return true;
}

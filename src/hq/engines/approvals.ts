import type { IncomingMessage, ServerResponse } from "node:http";
import type { Bot, EngineEvent } from "../contract.js";
import type { Question } from "./session-parser.js";
import type { TurnCtx } from "../../brain/turn.js";
import { botTurn, ownersOwnRequest } from "../toolbox/turns.js";
import { ownerRequested } from "../turns/requester.js";
import { createItem, getItem, publishItem, updateItem } from "../../store/items.js";
import { audit } from "../../store/log.js";
import { db } from "../../store/db.js";
import { deliverDue, queueNotification } from "../../proactive/notify.js";

type Answer = "once" | "deny";
/** What his tap can say. "job" is Allow for this job: "once" to the engine now, and to later questions of the same job. */
type Choice = Answer | "job";
type Pending = { bot: string; close(message: string): void; answer(choice: Choice): Promise<void>; safety(): Promise<void> };
type QuestionHandle = Pick<Pending, "close" | "safety">;
const pending = new Map<string, Pending>();
export const waitingForEngine = (bot: string) => [...pending.values()].some(q => q.bot === bot);

/**
 * How long the engine waits for an answer: the approvals.timeout Tavi writes on the session route (hermes.ts configYaml).
 * The engine itself allows far longer (its own default is 300 seconds, clamped only at about a year: Hermes 0.23.5
 * tools/approval_context.py), but it is one setting for the whole bot, and a job runs on the same engine profile as his
 * conversation. Ten minutes, for a job's card: he may be on site with his hands full.
 */
export const ENGINE_WAIT_SECONDS = 600;
/** A card in his own conversation closes sooner, as it always has: Tavi then answers for him, saying no answer came. */
export const CHAT_CARD_SECONDS = 180;
const NO_ANSWER = "No answer came in time, so the command did not run.";

/**
 * Allow for this job (11 December 2026). His one tap on a job's card answers its later questions too: same job, same bot,
 * same lane, only while every check below still holds at each question, and gone when the job ends or the safety switch
 * leaves open. Only the owner HTTP handler below can make one.
 */
type Grant = { bot: string; lane: "chat" | "work"; job: string; card: string; count: number };
const grants = new Map<string, Grant>();
const grantKey = (bot: string, job: string) => `${bot}\n${job}`;
/** The job ended (hq.ts work): nothing it was allowed carries on. */
export function endJobAllow(job: string) { for (const [key, grant] of grants) if (grant.job === job) grants.delete(key); }
/** The safety switch left open: every job's allowance ends. */
export function dropJobAllows() { grants.clear(); }
export const allowedForJob = (bot: string, job: string) => grants.has(grantKey(bot, job));

/** The title of a running job of his, for the card and the notice. */
const jobTitle = (job: string) => (db.prepare("SELECT source FROM jobs WHERE id = ?").get(job) as { source: string } | undefined)?.source.trim().slice(0, 120) || "this job";

/**
 * Why no card can be shown for this question, or null when he can be asked. why is for the record; tell is what the bot is
 * told after the automatic answer (the engine itself words every refusal as "denied by user"), with what works instead.
 */
function refusal(ctx: TurnCtx | null, open: () => boolean): { why: string; tell?: string } | null {
  if (!open()) return { why: "the safety switch is not open" };
  if (!ctx) return { why: "no live turn of this bot" };
  const auto = (reason: string, works: string) => `(Tavi) That command was refused automatically: ${reason}, so no card was shown. The owner was not asked and did not say no, so never say he declined. ${works}`;
  if (ctx.test || !ctx.turn.persist) return { why: "a practice turn", tell: auto("this is a practice turn", "Say it would need his OK in a real request.") };
  if (ctx.unasked) return { why: "a quiet look nobody asked for", tell: auto("this is a quiet look nobody asked for", "If it matters, mention what you would run when you next speak to him.") };
  const job = ctx.turn.job_id;
  if (!ctx.background && !ctx.turn.background) {
    // His own conversation: the rule as it was, a turn he asked for (turns/requester.ts ownerRequested).
    return ownerRequested(job) === true ? null
      : { why: "not his own request (another bot, the system or a routine)", tell: auto("this turn is not his own request", "If it is needed, ask him in conversation; in his own request, or work he asks for, a card goes to him.") };
  }
  // Work in the background: only a job he started himself from his own words (start_work keeps that, toolbox/turns.ts
  // ownersOwnRequest), still running, of this bot. Never a routine, a quiet look, another bot's or the system's turn.
  if (ownersOwnRequest(ctx)) return null;
  const row = job ? db.prepare("SELECT kind, status FROM jobs WHERE id = ?").get(job) as { kind: string; status: string } | undefined : undefined;
  const why = row?.kind === "task" && row.status !== "running" ? "the job has ended"
    : ownerRequested(job) !== undefined ? "a routine or other background turn" : "work he did not start himself (a routine, another bot or the system)";
  return { why, tell: auto(why === "the job has ended" ? "this job has ended" : "he did not start this work himself", "Do what you can without it, and say in your answer what you wanted to run so he can ask for it himself.") };
}

/** The engine is answered for him: always no, always with the reason in the record, and the bot told the truth of it. */
async function refuse(run: string, detail: Record<string, unknown>, why: string, send: (choice: Answer) => Promise<number>,
  tell: ((text: string) => Promise<number>) | undefined, words: string | undefined, named = true) {
  let status = 0, told: number | undefined;
  try {
    if (named) status = await send("deny");
    // (The engine's own words say "denied by user". Its run takes a short note from the app as well: best effort.)
    if (words && tell && status >= 200 && status < 300) told = await tell(words).catch(() => 0);
  } finally { audit("system", "engine.answer", run, { ...detail, choice: "deny", who: "automatic", why, status, ...(told !== undefined ? { told } : {}) }); }
}

/** Only this module's owner HTTP handler can take the allow branch. A later question in the same job is allowed only
 *  on the strength of the allowance that handler made (Allow for this job), and only while every check still holds. */
export async function engineQuestion(bot: Bot, lane: "chat" | "work", run: string, question: Question,
  open: () => boolean, send: (choice: Answer) => Promise<number>, on: (event: EngineEvent) => void,
  tell?: (text: string) => Promise<number>): Promise<QuestionHandle> {
  const ctx = botTurn(bot.id, lane);
  const detail = { bot: bot.id, run, command: question.command, description: question.description, pattern: question.pattern_key };
  const none = { close() {}, async safety() {} };
  audit("system", "engine.question", run, detail);
  const refused = refusal(ctx, open);
  if (refused || !ctx) {
    if (!open()) dropJobAllows();
    await refuse(run, detail, refused?.why ?? "no live turn of this bot", send, tell, open() ? refused?.tell : undefined);
    return none;
  }
  const job = ctx.turn.job_id!;
  // Passed the checks above in the background: a job he started himself.
  const forJob = ctx.background || ctx.turn.background;
  const grant = forJob ? grants.get(grantKey(bot.id, job)) : undefined;
  if (grant && grant.lane === lane && question.id) {
    // His Allow for this job: the engine hears "once" for this exact question, by its own name.
    let status = 0;
    try { status = await send("once"); }
    finally {
      grant.count++;
      audit("system", "engine.answer", run, { ...detail, choice: "once", who: "automatic", why: "allowed for this job", card: grant.card, status });
    }
    try { updateItem(grant.card, { payload: { message: `Allowed for this job. ${grant.count} more ${grant.count === 1 ? "command" : "commands"} allowed since.` } }); } catch { /* the card may have gone */ }
    return none;
  }
  if (waitingForEngine(bot.id)) {
    // One card at a time. A second question is refused by its own name; with no name it is left to run out, because a
    // bare "deny" would land on the question the owner is looking at.
    await refuse(run, detail, "another question was already open", send, tell,
      "(Tavi) That command was refused automatically because another permission card is already waiting for the owner. He did not say no. Wait for his answer to that card, then try this one again.", !!question.id);
    return none;
  }
  const title = forJob ? jobTitle(job) : undefined;
  const item = createItem(ctx.turn, { kind: "engine_approval", title: "Command permission", source: "Quoted words from the engine",
    payload: { bot: bot.id, botName: bot.name, command: question.command, description: question.description, state: "open", message: "Waiting for your OK", ...(title ? { job: title } : {}) } });
  let closed = false;
  // The engine says how long it waits (else the setting Tavi wrote). A job's card stays that long; his conversation's
  // closes at three minutes, and then the engine is answered for him (no, because no answer came) so it does not wait on.
  const engineWaits = question.seconds ?? ENGINE_WAIT_SECONDS;
  const seconds = forJob ? engineWaits : Math.min(CHAT_CARD_SECONDS, engineWaits);
  const expires = Date.now() + seconds * 1000;
  const timer = setTimeout(() => expire(), seconds * 1000); timer.unref();
  const close = (message: string) => {
    if (closed) return;
    closed = true; clearTimeout(timer); pending.delete(item.id);
    updateItem(item.id, { payload: { state: "done", message } });
    on({ type: "tool", phase: "end", id: item.id, name: "engine_approval", ok: true });
    on({ type: "status", text: "The permission question has closed." });
  };
  const expire = () => {
    if (closed) return;
    close(NO_ANSWER);
    // When the engine waits longer than the card, it is told now; otherwise its own wait has ended and it says so itself
    // ("timed out without user response").
    if (seconds < engineWaits && open()) void refuse(run, detail, "no answer in time", send, tell,
      "(Tavi) No answer came in time on the permission card, so the command did not run. The owner did not say no: tell him no answer came, and that he can ask again.").catch(() => undefined);
    else audit("system", "engine.answer", run, { ...detail, choice: null, who: "nobody", why: "no answer in time", status: null });
  };
  const answer = async (choice: Choice, who: "owner" | "automatic") => {
    if (closed) return;
    if (choice === "job" && !forJob) return;
    if (Date.now() >= expires) { expire(); return; }
    if (botTurn(bot.id, lane) !== ctx || refusal(ctx, () => true)) { close("The turn has ended."); return; }
    const allowed = open();
    const actual: Answer = allowed && choice !== "deny" ? "once" : "deny";
    if (!allowed) dropJobAllows();
    const byOwner = who === "owner" && allowed;
    close(actual === "once" ? choice === "job" ? "Allowed for this job." : "Allowed once." : byOwner ? "You said no." : "Refused by the safety switch.");
    if (byOwner && choice === "job") grants.set(grantKey(bot.id, job), { bot: bot.id, lane, job, card: item.id, count: 0 });
    let status = 0;
    try {
      status = await send(actual);
      if (status === 409) updateItem(item.id, { payload: { message: "The engine is no longer waiting." } });
      else if (status < 200 || status >= 300) updateItem(item.id, { payload: { message: "The answer could not be delivered. Check the turn before trying again." } });
    } catch { updateItem(item.id, { payload: { message: "The reply did not arrive. Check the turn before trying again." } }); }
    finally {
      audit(byOwner ? "user" : "system", "engine.answer", run, { ...detail, choice: actual, who: byOwner ? "owner" : "automatic", status,
        ...(byOwner && choice === "job" ? { scope: "this job", job } : {}), ...(byOwner ? {} : { why: who === "automatic" ? "the safety switch closed" : "the safety switch is not open" }) });
    }
  };
  const value: Pending = { bot: bot.id, close, answer: choice => answer(choice, "owner"), safety: () => answer("deny", "automatic") };
  pending.set(item.id, value);
  publishItem(item, ctx.turn, true, false);
  on({ type: "tool", phase: "start", id: item.id, name: "engine_approval" });
  on({ type: "status", text: "Waiting for your OK" });
  if (forJob) {
    // Work goes on while he is elsewhere: the card reaches his phone as a notice (a push, and said aloud on a call), the
    // way anything urgent that needs him does. The card itself is in the bot's conversation and on his screen.
    try {
      queueNotification({ title: `${bot.name} needs your OK`, spoken: `${bot.name} wants to run a command on its own computer for "${title}". Open the permission card to answer.`, priority: "urgent", source: `command:${item.id}` });
      void deliverDue(new Date()).catch(() => undefined);
    } catch { /* the card still shows on both screens */ }
  }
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
      // Exactly one field, one of the card's own answers. "job" only on a job's card.
      if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length !== 1
        || (data.choice !== "once" && data.choice !== "deny" && data.choice !== "job") || (data.choice === "job" && item.payload.job === undefined)) throw new Error();
      await pending.get(item.id)?.answer(data.choice);
    } else if (req.method !== "GET") { send(405, { error: "Read the card or answer it." }); return true; }
    const latest = getItem(item.id);
    if (!pending.has(item.id) && latest?.kind === "engine_approval" && latest.payload.state === "open") updateItem(item.id, { payload: { state: "done", message: "The turn has ended." } });
    send(200, getItem(item.id)!.payload);
  } catch { send(400, { error: "Choose one of the card's answers." }); }
  return true;
}

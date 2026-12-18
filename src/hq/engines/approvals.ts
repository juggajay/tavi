import type { IncomingMessage, ServerResponse } from "node:http";
import type { Bot, EngineEvent } from "../contract.js";
import type { Question } from "./session-parser.js";
import type { TurnCtx } from "../../brain/turn.js";
import { botTurn, ownersOwnRequest } from "../toolbox/turns.js";
import { ownerRequested } from "../turns/requester.js";
import { createItem, getItem, publishItem, updateItem } from "../../store/items.js";
import { audit } from "../../store/log.js";
import { db } from "../../store/db.js";
import { needHandlers, needSource, needsChanged, whereShown } from "../needs.js";
import { JOB_CHOICES, REQUEST_CHOICES, whereWords, type Need } from "../../shared/needs.js";
import { getSettings } from "../../store/settings.js";
import { alwaysAsks, plainCommand } from "./plain-command.js";
import { dropTaskAllows, endTaskAllow } from "../../broker/broker.js";

type Answer = "once" | "deny";
/** What his tap can say. "job" is Allow for this job and "request" Allow for this request: "once" to the engine now, and
 *  to later questions of the same job, or of the same conversation turn. */
type Choice = Answer | "job" | "request";
type Scope = "job" | "request";
type Pending = { bot: string; forJob: boolean; need: Need; close(message: string): void; answer(choice: Choice): Promise<void>; safety(): Promise<void>;
  movedOn(): Promise<void>; spokeOver(): Promise<void> };
type QuestionHandle = Pick<Pending, "close" | "safety">;
const pending = new Map<string, Pending>();
export const waitingForEngine = (bot: string) => [...pending.values()].some(q => q.bot === bot);
// Every open card is in the "needs you" layer on both apps (hq/needs.ts), with the same answers as its page.
needSource("command", () => [...pending.values()].map((q) => ({ ...q.need })));

/**
 * How long the engine waits for an answer: the approvals.timeout Tavi writes on the session route (hermes.ts configYaml).
 * The engine itself allows far longer (its own default is 300 seconds, clamped only at about a year: Hermes 0.23.5
 * tools/approval_context.py), but it is one setting for the whole bot, and a job runs on the same engine profile as his
 * conversation. Ten minutes: he may be on site with his hands full. Every card, a job's and his conversation's, stays
 * open as long as the engine waits (11 December 2026, second change: his conversation's card used to close at three
 * minutes, and closed unseen while he was still on a call).
 */
export const ENGINE_WAIT_SECONDS = 600;
const NO_ANSWER = "No answer came in time, so the command did not run.";
const MOVED_ON = "You moved on, so the command did not run.";
/** On a call he said no, or asked for something else, while the card waited (gateway/voiceCall.ts): nothing spoken allows. */
export const SPOKEN = "You answered on the call, so it did not run.";

/**
 * Allow for this job, and Allow for this request (11 December 2026). His one tap on a card answers later questions too:
 * same bot, same lane, and the same job (start_work) or the same conversation turn (its own turn id, so never his next
 * message), only while every check below still holds at each question. A job's ends when the job ends; a request's when
 * that turn ends (turns/index.ts run); both when the safety switch leaves open. Only the owner HTTP handler below can make
 * one.
 */
type Grant = { bot: string; lane: "chat" | "work"; job: string; scope: Scope; card: string; count: number };
const grants = new Map<string, Grant>();
const grantKey = (bot: string, job: string) => `${bot}\n${job}`;
/** The job, or his conversation turn, ended (hq.ts work, turns/index.ts run): nothing it was allowed carries on. */
/** (and his yes for the whole task on Tavi's own cards: broker.ts TaskWide) */
export function endJobAllow(job: string) { for (const [key, grant] of grants) if (grant.job === job) grants.delete(key); endTaskAllow(job); }
/** The safety switch left open: every allowance ends. */
export function dropJobAllows() { grants.clear(); dropTaskAllows(); }

/** "Ask me each time" (commands.ask_each_time): his own requests bring cards again, as before 11 December 2026. */
const askEachTime = () => getSettings()["commands.ask_each_time"] === true;
export const allowedForJob = (bot: string, job: string) => grants.has(grantKey(bot, job));

/**
 * He sent this bot a new message of his own while a card in his conversation was waiting (turns/index.ts enqueue): the
 * new message would otherwise wait behind the card for up to ten minutes. The card closes, the command does not run, and
 * the bot is told he moved on and did not say no. A job's card is left as it is: it is not in the way of his message.
 */
export function ownerMovedOn(bot: string) { for (const q of [...pending.values()]) if (q.bot === bot && !q.forJob) void q.movedOn().catch(() => undefined); }
/**
 * On a call, while a card of his conversation waited, the voice passed on his words: a no, or a request for something else
 * (it answers questions about the card and chatter itself, and never hands over a yes: gateway/voiceCall.ts). The card
 * closes with the command not run, as for a no, and the bot is told. Returns the plain line of each card closed, for the
 * turn that takes his words.
 */
export function ownerSpokeOver(bot: string): string[] {
  const closed: string[] = [];
  for (const q of [...pending.values()]) if (q.bot === bot && !q.forJob) { closed.push(q.need.line); void q.spokeOver().catch(() => undefined); }
  return closed;
}
needHandlers("command", { spokeOver: ownerSpokeOver });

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

/** Only this module's owner HTTP handler can take the allow branch. A later question in the same job, or the same
 *  conversation turn, is allowed only on the strength of the allowance that handler made (Allow for this job, Allow for
 *  this request), and only while every check still holds. */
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
  // Passed the checks above in the background: a job he started himself. Otherwise his own conversation turn.
  const forJob = ctx.background || ctx.turn.background;
  const scope: Scope = forJob ? "job" : "request";
  const plain = plainCommand(bot.name, question.description, question.pattern_key);
  // His own request needs no card (11 December 2026): "I'm just going to click yes anyway ... I want to give permission for
  // the whole task." His own typed, voice or Siri words, or work he started from them that is still running
  // (ownersOwnRequest: never words the app wrote for him, a routine, a quiet look, another bot or the system). The engine
  // hears "once" for this exact question, by its own name; no card, no notice, nothing said on a call. The trade-off he
  // accepted: a bot that read something bad on a page could run a bad command on its own computer unseen; that computer
  // is where it stops. With "ask me each time" on, a question with no name, or one of the three kinds that always ask
  // (the engine's security scan found something made to deceive; a forced push to an outside site; a command too complex
  // for the engine's check to read to the end), a card as before.
  if (question.id && !askEachTime() && !alwaysAsks(question.description, question.pattern_key) && ownersOwnRequest(ctx)) {
    let status = 0;
    try { status = await send("once"); }
    finally { audit("system", "engine.answer", run, { ...detail, choice: "once", who: "automatic", why: "his own request", scope: forJob ? "a job he asked for" : "his conversation", plain, status }); }
    return none;
  }
  const grant = grants.get(grantKey(bot.id, job));
  if (grant && grant.scope === scope && grant.lane === lane && question.id) {
    // His Allow for this job (or request): the engine hears "once" for this exact question, by its own name.
    let status = 0;
    try { status = await send("once"); }
    finally {
      grant.count++;
      audit("system", "engine.answer", run, { ...detail, choice: "once", who: "automatic", why: `allowed for this ${scope}`, card: grant.card, status });
    }
    try { updateItem(grant.card, { payload: { message: `Allowed for this ${scope}. ${grant.count} more ${grant.count === 1 ? "command" : "commands"} allowed since.` } }); } catch { /* the card may have gone */ }
    return none;
  }
  if (waitingForEngine(bot.id)) {
    // One card at a time. A second question is refused by its own name; with no name it is left to run out, because a
    // bare "deny" would land on the question the owner is looking at.
    const other = [...pending.values()].find((q) => q.bot === bot.id), at = other ? whereWords(whereShown(other.need.id)) : "";
    await refuse(run, detail, "another question was already open", send, tell,
      `(Tavi) That command was refused automatically because another permission card is already waiting for the owner. He did not say no. ${at ? `That card is up ${at} now.` : "No app of his has that card up yet: it appears when he opens Tavi. Never say it is in front of him."} Wait for his answer to that card, then try this one again.`, !!question.id);
    return none;
  }
  const title = forJob ? jobTitle(job) : undefined;
  const item = createItem(ctx.turn, { kind: "engine_approval", title: "Command permission", source: "Quoted words from the engine",
    payload: { bot: bot.id, botName: bot.name, plain, command: question.command, description: question.description, state: "open", message: "Waiting for your OK", ...(title ? { job: title } : { request: true as const }) } });
  let closed = false;
  // The engine says how long it waits (else the setting Tavi wrote): every card stays that long. At the end the engine's
  // own wait has ended too, and it tells the bot itself ("timed out without user response"), so Tavi sends nothing.
  const seconds = question.seconds ?? ENGINE_WAIT_SECONDS;
  const expires = Date.now() + seconds * 1000;
  const timer = setTimeout(() => expire(), seconds * 1000); timer.unref();
  const close = (message: string) => {
    if (closed) return;
    closed = true; clearTimeout(timer); pending.delete(item.id); needsChanged();
    updateItem(item.id, { payload: { state: "done", message } });
    on({ type: "tool", phase: "end", id: item.id, name: "engine_approval", ok: true });
    on({ type: "status", text: "The permission question has closed." });
  };
  const expire = () => {
    if (closed) return;
    close(NO_ANSWER);
    audit("system", "engine.answer", run, { ...detail, choice: null, who: "nobody", why: "no answer in time", status: null });
  };
  const answer = async (choice: Choice, who: "owner" | "automatic") => {
    if (closed) return;
    if ((choice === "job" && !forJob) || (choice === "request" && forJob)) return;
    if (Date.now() >= expires) { expire(); return; }
    if (botTurn(bot.id, lane) !== ctx || refusal(ctx, () => true)) { close("The turn has ended."); return; }
    const allowed = open();
    const actual: Answer = allowed && choice !== "deny" ? "once" : "deny";
    if (!allowed) dropJobAllows();
    const byOwner = who === "owner" && allowed;
    const wide = choice === "job" || choice === "request";
    close(actual === "once" ? wide ? `Allowed for this ${scope}.` : "Allowed once." : byOwner ? "You said no." : "Refused by the safety switch.");
    if (byOwner && wide) grants.set(grantKey(bot.id, job), { bot: bot.id, lane, job, scope, card: item.id, count: 0 });
    let status = 0;
    try {
      status = await send(actual);
      if (status === 409) updateItem(item.id, { payload: { message: "The engine is no longer waiting." } });
      else if (status < 200 || status >= 300) updateItem(item.id, { payload: { message: "The answer could not be delivered. Check the turn before trying again." } });
    } catch { updateItem(item.id, { payload: { message: "The reply did not arrive. Check the turn before trying again." } }); }
    finally {
      audit(byOwner ? "user" : "system", "engine.answer", run, { ...detail, choice: actual, who: byOwner ? "owner" : "automatic", status,
        ...(byOwner && wide ? { scope: `this ${scope}`, job } : {}), ...(byOwner ? {} : { why: who === "automatic" ? "the safety switch closed" : "the safety switch is not open" }) });
    }
  };
  // His new message to this bot while the card waits (ownerMovedOn): closed as moved on, the engine told no, the bot told
  // he did not say no and that his new message comes next.
  const movedOn = async () => {
    if (closed) return;
    close(MOVED_ON);
    await refuse(run, detail, "he sent a new message", send, tell, open()
      ? "(Tavi) The owner sent a new message while the permission card was waiting, so the card closed and the command did not run. He did not say no. Finish this request without that command and say in a sentence what you did not run; his new message comes next, and he can ask for it again."
      : undefined);
  };
  // On a call he said no, or asked for something else (ownerSpokeOver): closed as answered on the call, the engine told no.
  const spokeOver = async () => {
    if (closed) return;
    close(SPOKEN);
    await refuse(run, detail, "he answered on the call", send, tell, open()
      ? "(Tavi) On the call the owner said no, or asked for something else, while the permission card was waiting, so the card closed and the command did not run. Nothing he says can allow a command: only his tap. His words come next."
      : undefined);
  };
  const need: Need = { id: item.id, kind: "command", bot: bot.id, botName: bot.name, line: plain, at: Date.now(), item: item.id,
    choices: forJob ? JOB_CHOICES : REQUEST_CHOICES, blocking: !forJob };
  const value: Pending = { bot: bot.id, forJob, need, close, answer: choice => answer(choice, "owner"), safety: () => answer("deny", "automatic"), movedOn, spokeOver };
  pending.set(item.id, value);
  needsChanged();
  publishItem(item, ctx.turn, true, false);
  on({ type: "tool", phase: "start", id: item.id, name: "engine_approval" });
  on({ type: "status", text: "Waiting for your OK" });
  // Work goes on while he is elsewhere, and in his own conversation he may be on a call or have looked away. The card is
  // in the "needs you" layer over everything on both apps (hq/needs.ts); when no app of his has it up within a few
  // seconds, it reaches his phone as one push, with the bot's name only. On a call the voice says where it is, and his
  // talking does not close it (18 December 2026: before, the push said it was on his phone when it was not).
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
      // Exactly one field, one of the card's own answers. "job" only on a job's card, "request" only on a card in his
      // own conversation.
      if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length !== 1
        || (data.choice !== "once" && data.choice !== "deny" && data.choice !== "job" && data.choice !== "request")
        || (data.choice === "job" && item.payload.job === undefined) || (data.choice === "request" && item.payload.request !== true)) throw new Error();
      await pending.get(item.id)?.answer(data.choice);
    } else if (req.method !== "GET") { send(405, { error: "Read the card or answer it." }); return true; }
    const latest = getItem(item.id);
    if (!pending.has(item.id) && latest?.kind === "engine_approval" && latest.payload.state === "open") updateItem(item.id, { payload: { state: "done", message: "The turn has ended." } });
    send(200, getItem(item.id)!.payload);
  } catch { send(400, { error: "Choose one of the card's answers." }); }
  return true;
}

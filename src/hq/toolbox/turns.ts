import { newTurn, newTurnCtx, type TurnCtx } from "../../brain/turn.js";
import type { Origin } from "../../shared/protocol.js";
import { db } from "../../store/db.js";
import { jobBot } from "../../brain/tasks.js";
import { madeByApp, ownerRequested } from "../turns/requester.js";
import { laneKey, type TurnLane } from "./lanes.js";

const turns = new Map<string, TurnCtx>();

/** t.outside: outside words the turn is given with its recent conversation (a colleague's message, src/company): marked
 *  from the start, as if a tool had read them. */
export function beginBotTurn(botId: string, t: { job_id: string | null; origin: Origin | null; test: boolean; background: boolean; unasked?: boolean; outside?: string[]; said?: string; note?: (line: string) => void }, lane: TurnLane = "chat"): TurnCtx {
  const key = laneKey(botId, lane);
  if (turns.has(key)) throw new Error("This bot already has a request in progress.");
  const ctx = newTurnCtx(t.background);
  ctx.bot = botId;
  ctx.test = t.test;
  ctx.unasked = t.unasked;
  ctx.note = t.note;
  for (const kind of t.outside ?? []) ctx.external.add(kind);
  ctx.turn = newTurn({ job_id: t.job_id, origin: t.origin, background: t.background, persist: !t.test });
  ctx.turn.bot = botId;
  if (t.said !== undefined) ctx.turn.said = t.said;
  turns.set(key, ctx);
  return ctx;
}

export function endBotTurn(botId: string, lane: TurnLane = "chat"): void {
  turns.delete(laneKey(botId, lane));
}

export function botTurn(botId: string, lane: TurnLane = "chat"): TurnCtx | null {
  return turns.get(laneKey(botId, lane)) ?? null;
}

/**
 * The owner asked for this turn himself: his conversation with a bot, or work he handed over (a routine he set up
 * counts: it is his request, repeated). Not the bots' own quiet looks for finds, which nobody asked for (hq.ts marks those turns unasked). The web and X
 * look-ups hold nothing back on a turn he asked for (src/web/privacy.ts OWNER_ASKED).
 */
export function ownerAsked(ctx: TurnCtx): boolean {
  return ctx.bot ? !ctx.unasked : !ctx.background;
}

/**
 * A web or X look-up he asked for himself (18 December 2026), which nothing holds back: his own typed, voice or Siri turn
 * (a tap he made in the app counts), or work he started himself that is still running. A routine, a quiet look, work
 * another bot gave, the app's own lines and trial runs are not his own request: their look-ups go through the filter
 * that keeps his private details out (src/web/privacy.ts). Turns with no bot keep ownerAsked's rule.
 */
export function searchHeAsked(ctx: TurnCtx): boolean {
  if (!ctx.bot) return ownerAsked(ctx);
  if (ctx.unasked) return false;
  // (work runs in the background, so his own work is asked about first)
  if (ownersOwnRequest(ctx)) return true;
  if (ctx.background || ctx.turn.background) return false;
  return ownerRequested(ctx.turn.job_id) === true;
}
/** Why a look-up that is not his own request was refused, before the filter's own words on what to leave out. */
export const NOT_HIS_OWN = "Not sent: this look-up is not one he asked for himself (it is part of a routine, a quiet look, or work another bot passed on), so his private details stay out of it.";
/** The filter's own refusals (src/web/privacy.ts privacyReason), told apart from other failures. */
const PRIVACY = /private name|Leave out (email addresses|phone numbers|street addresses)|private notes or file text|hidden or encoded text/;
/** A refusal on a look-up that is not his own: why, what the filter said, and what works. Other failures as they are. */
export function notHisOwnWords(message: string, asked: boolean): string {
  if (asked || !PRIVACY.test(message) || message.startsWith(NOT_HIS_OWN)) return message;
  return `${NOT_HIS_OWN} ${message} If he wants it looked up as it is, he can ask for it himself.`;
}

/**
 * Narrower than ownerAsked: only a request the owner made himself. His own typed, voice or Siri turn, or work he started
 * from his conversation that is still running. Never a routine, a quiet look, a test, the system or another bot's
 * message, nor words the app wrote for him (a tap on Approve, an onboarding button: turns/requester.ts madeByApp). Work
 * counts only when the turn that started it was his own request (start_work saves owner_asked); a turn from another bot
 * or a routine can start work, and that work is not his. Bringing a drawing in (bringIn.ts) and every action on his PC
 * (src/hq/pc) need this.
 */
export function ownersOwnRequest(ctx: TurnCtx): boolean {
  const job = ctx.turn.job_id;
  if (!job || ctx.test || !ctx.turn.persist || ctx.unasked) return false;
  const asked = ownerRequested(job);
  if (asked !== undefined) return asked && !madeByApp(job) && !ctx.background && !ctx.turn.background;
  const row = db.prepare("SELECT kind, status, summary FROM jobs WHERE id = ?").get(job) as { kind: string; status: string; summary: string | null } | undefined;
  if (row?.kind !== "task" || row.status !== "running" || !ctx.bot || jobBot(job) !== ctx.bot) return false;
  try { return (JSON.parse(row.summary ?? "{}") as { owner_asked?: unknown }).owner_asked === true; } catch { return false; }
}

/**
 * This bot's running work, started from a conversation before start_work kept whether the starting turn was his own
 * request (its summary has from_turn and no owner_asked at all): it is refused like any work that is not his, with the
 * one thing that works (src/hq/pc/words.ts OLD_WORK).
 */
export function startedBeforeOwnerAsked(ctx: TurnCtx): boolean {
  const job = ctx.turn.job_id;
  if (!job || !ctx.bot || ctx.test) return false;
  const row = db.prepare("SELECT kind, status, summary FROM jobs WHERE id = ?").get(job) as { kind: string; status: string; summary: string | null } | undefined;
  if (row?.kind !== "task" || row.status !== "running" || jobBot(job) !== ctx.bot) return false;
  try { const s = JSON.parse(row.summary ?? "{}") as Record<string, unknown>; return !!s.from_turn && !("owner_asked" in s); } catch { return false; }
}

/** Hermes' own tools can read outside words too. Unfamiliar tools get the same caution. */
export function noteBuiltinTool(botId: string, hermesToolName: string, lane: TurnLane = "chat"): void {
  const ctx = botTurn(botId, lane);
  if (!ctx) return;
  ctx.external.add(hermesToolName === "web_search" || hermesToolName === "web_extract" || hermesToolName.startsWith("browser_") ? "the web" : "its own computer");
}

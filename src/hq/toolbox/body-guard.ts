// What every tool in the Health group (body) shares: the job card check, the asked-turn rule for anything that opens a
// screen or saves on his behalf, which screen asked, and the plain answer. body.ts, training.ts (and later eating.ts)
// all use these, so the rules stay the same across the group.
import { z } from "zod";
import type { TurnCtx } from "../../brain/turn.js";
import { ownerRequested } from "../turns/requester.js";
import { botGroups, getBot } from "../bots.js";

export const reply = (value: unknown, isError = false) => ({ isError, content: [{ type: "text" as const, text: JSON.stringify(value) }] });
/** The same words for the same limit in every Health tool's description (checks, gym, food, the Watch, the day). */
export const NEVER_SAY = "Never diagnose, never say he is fine, well, healthy, safe or fit to drive, and never give a number the record does not hold";
/** Where the app has fixed words about seeing someone, every Health tool says the same. */
export const FIXED_LINES = "When the app's words say to see a doctor, optometrist or skin clinic, pass them on word for word.";
/** Said in every Health tool that reads or saves the daily record or the gym. */
export const DAY_LIMITS = `The figures and words are the app's own, worked out in code from what he logged. ${NEVER_SAY}: never invent, round or estimate a figure yourself, unless a tool asks for your estimate and marks it as yours. Never judge his health or his weight, never set or suggest a calorie or weight target, and give general information only, never medical or injury advice.`;

export function bodyGuard(ctx: TurnCtx, zodWords = "Check the fields and try again.") {
  const me = () => ctx.turn.bot ?? ctx.bot ?? "";
  const safe = (fn: () => unknown) => {
    try {
      const bot = getBot(me()), groups = bot && botGroups(bot);
      if (!bot || (groups !== "all" && !groups?.includes("body"))) throw new Error("This job card does not grant the body checks.");
      return reply(fn());
    } catch (error) { return reply({ error: error instanceof z.ZodError ? zodWords : (error as Error).message }, true); }
  };
  /** Opening a screen or saving on his behalf: only on a turn he asked for, never a background one. */
  const asked = (what: string) => { if (ctx.background || ctx.turn.background || ownerRequested(ctx.turn.job_id) !== true) throw new Error(`${what} only when the owner asks for it on this turn.`); };
  const client = () => { const origin = ctx.turn.origin; return origin && "client" in origin ? origin.client : null; };
  return { me, safe, asked, client };
}

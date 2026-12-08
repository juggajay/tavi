// The gate: may this turn act on his PC at this level right now? Asked before every action, never cached.
// Open only for the bot he opened it for, until its time, at its level or below, with the safety switch open, on a
// request he made himself (his typed, voice or Siri words, or work he started from them). Each refusal says why and
// what will work.
import type { TurnCtx } from "../../brain/turn.js";
import type { SafetyLevel } from "../contract.js";
import { ownersOwnRequest, startedBeforeOwnerAsked } from "../toolbox/turns.js";
import type { Gate, Grant, Level } from "./contract.js";
import { CLOSED, NOT_HIS, OLD_WORK, safetyOn, tooLow } from "./words.js";

export type GateFacts = { now: number; safety: SafetyLevel; own?: (ctx: TurnCtx) => boolean };
export type Refusal = "safety" | "not-his" | "closed" | "too-low";

export function gateFor(grant: Grant | null, ctx: TurnCtx, need: Level, facts: GateFacts): Gate & { refusal?: Refusal } {
  if (facts.safety !== "open") return { ok: false, why: safetyOn(facts.safety), refusal: "safety" };
  // His own request comes before whether access is open: a routine or a quiet look is never told to ask for it.
  if (ctx.test || !ctx.bot || !(facts.own ?? ownersOwnRequest)(ctx)) return { ok: false, why: startedBeforeOwnerAsked(ctx) ? OLD_WORK : NOT_HIS, refusal: "not-his" };
  if (!grant || grant.bot !== ctx.bot || (grant.until !== null && facts.now >= grant.until)) return { ok: false, why: CLOSED, refusal: "closed" };
  if (grant.level < need) return { ok: false, why: tooLow(grant.level, need), refusal: "too-low" };
  return { ok: true, grant };
}

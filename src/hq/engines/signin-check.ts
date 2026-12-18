// The quiet sign-in check (18 December 2026).
//
// For four and a half hours that morning the engine's Claude sign-in had expired and nobody knew: on a session that
// already had a model, the engine answered with its own fallback, the turns "finished on Claude", and its frames said
// nothing of it. Only a fresh session showed it: there a request that names a service makes that service required, so an
// expired sign-in fails the turn at once (about 300 ms, no tokens, the engine's "couldn't connect" sentence).
//
// So, now and then, each subscription a bot uses gets one tiny turn on a fresh session (HermesEngine.checkSignIn):
// - expired: marked as a turn would mark it (signins.ts), so he is told once, as built;
// - ok: nothing, except that a mark a finished turn forgot is proven forgotten;
// - unknown (the engine down, a limit, a refused model, an error, the time limit): nothing at all.
// When: a few minutes after the team's engine is ready after a start, then every six hours, and about two minutes after a
// mark is forgotten by a finished turn or a sign-in's end (a finished turn is not proof). Only when everything is quiet:
// the safety switch open, no call, no bot working or waiting, the engine settled. Otherwise it waits 15 minutes and looks
// again. One check at a time, each with a hard limit of 15 seconds, no retries. Skipped: a subscription no bot uses, one
// the engine says is not signed in, and one already marked (a real turn's half-hourly try looks after those).
// It leaves nothing he can see: no conversation row, no working line, no usage. The record has signin.checked.
import { audit } from "../../store/log.js";
import { isExpired, markExpired, signInConfirmed, type SignInProvider } from "./signins.js";
import type { Bot, EngineChoice } from "../contract.js";

export type CheckResult = "ok" | "expired" | "unknown";
export type CheckOutcome = { provider: SignInProvider; bot: string; result: CheckResult; ms: number };
/** The timings (tests shorten the limit and the settle). settleMs: how long a started run goes with no failure before its
 *  sign-in counts as working. */
export const SIGNIN_CHECK = { firstMs: 3 * 60_000, everyMs: 6 * 3600_000, busyMs: 15 * 60_000, soonMs: 2 * 60_000, limitMs: 15_000, settleMs: 5_000 };

export type SignInCheckDeps = {
  /** The team's bots on the engine. */
  bots(): Bot[];
  signedIn(): Promise<Record<string, boolean>>;
  check(bot: Bot, choice: EngineChoice, limitMs: number): Promise<CheckResult>;
  /** Everything quiet: the switch open, no call, no bot working or waiting, the engine settled. */
  quiet(): boolean;
  now?: () => number;
};

export function signInCheck(deps: SignInCheckDeps) {
  const now = deps.now ?? Date.now;
  let timer: ReturnType<typeof setTimeout> | undefined, due = Infinity, running = false, began = false, closed = false, cutShort = false;
  /** The next look, at the earliest of those asked for. */
  const later = (ms: number) => {
    if (closed) return;
    const at = now() + ms;
    if (timer && due <= at) return;
    clearTimeout(timer);
    due = at;
    timer = setTimeout(() => { timer = undefined; due = Infinity; void look(); }, ms);
    timer.unref?.();
  };
  async function look() {
    const outcomes = await run();
    later(outcomes === "busy" || cutShort ? SIGNIN_CHECK.busyMs : SIGNIN_CHECK.everyMs);
  }
  /** Every subscription due a check, one after another, now: "busy" when it is not quiet (nothing was checked). */
  async function run(): Promise<CheckOutcome[] | "busy"> {
    if (closed || running || !deps.quiet()) return "busy";
    running = true; cutShort = false;
    const outcomes: CheckOutcome[] = [];
    try {
      // (the engine could not even be asked: like a busy moment, it looks again in 15 minutes; nothing is checked)
      const signed = await deps.signedIn().catch(() => null);
      if (!signed) return "busy";
      for (const provider of ["anthropic", "openai-codex"] as const) {
        if (closed) break;
        // (something began meanwhile: the rest wait for the next quiet moment)
        if (!deps.quiet()) { cutShort = true; if (!outcomes.length) return "busy"; break; }
        const users = deps.bots().filter((b) => [b.primary, ...b.fallbacks].some((c) => c.provider === provider));
        if (!users.length || signed[provider] !== true || isExpired(provider)) continue;
        // (the bot named is the first that thinks on it first, else the first that uses it at all; its own model on it)
        const bot = users.find((b) => b.primary.provider === provider) ?? users[0];
        const choice = [bot.primary, ...bot.fallbacks].find((c) => c.provider === provider)!;
        const started = Date.now();
        const result = await deps.check(bot, choice, SIGNIN_CHECK.limitMs).catch((): CheckResult => "unknown");
        const ms = Date.now() - started;
        try { audit("system", "signin.checked", null, { provider, result, ms, bot: bot.id, model: choice.model }); } catch { /* the record never stops a check */ }
        outcomes.push({ provider, bot: bot.id, result, ms });
        if (result === "expired") {
          const answering = [bot.primary, ...bot.fallbacks].find((c) => c.provider !== provider && signed[c.provider] === true && !isExpired(c.provider))?.provider ?? null;
          markExpired({ bot: bot.id, botName: bot.name, provider, answering, by: "check" }, now());
        } else if (result === "ok") signInConfirmed(provider);
      }
      return outcomes;
    } finally { running = false; }
  }
  return {
    /** The team's engine is ready after a start: the first look a few minutes on (once for each start). */
    ready() { if (!began) { began = true; later(SIGNIN_CHECK.firstMs); } },
    /** A mark was forgotten by a finished turn or a sign-in's end: look again soon. */
    soon() { later(SIGNIN_CHECK.soonMs); },
    /** Check now, if quiet (tests drive it this way; the timer above does the same). */
    run,
    /** When the next look is due (ms since 1970), or Infinity. */
    next() { return due; },
    close() { closed = true; clearTimeout(timer); timer = undefined; due = Infinity; },
  };
}

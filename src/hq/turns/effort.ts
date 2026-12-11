// How hard a bot thinks on one request (11 December 2026). His words: "I think Opus is fine on medium, it's perfectly
// fine for what I use it for. I should be able to say think harder if I need it, then it goes to x high."
//
// Quicker thinking (conversation.quick_thinking, off by default): his own lines to a bot, typed or spoken, think at
// medium at most. Work he hands over (start_work), hand-overs between bots, routines and quiet looks keep the bot's own.
// Think harder: when his own line asks for more thought, that one request thinks at xhigh (or the most the bot's model
// takes), whatever the setting, and so does work started from it. The next line is back to normal.
//
// The asking is read in code from his own words, before the request goes: the effort is part of the request, so it
// cannot be left to the model to decide after it has started. Only his own words count: quoted text ("...", `...`, a
// line starting >), long pasted paragraphs, words the app wrote for him and outside content are never read for it.
import type { Bot, EngineChoice, Effort } from "../contract.js";
import { getSettings } from "../../store/settings.js";

export const QUICK = "conversation.quick_thinking";

/** His own line, quicker thinking on: medium at most (a bot already set lower stays lower). */
export function quickChoice(choice: EngineChoice): EngineChoice {
  return choice.effort === "high" || choice.effort === "xhigh" || (choice.effort as string) === "max" ? { ...choice, effort: "medium" } : choice;
}

/**
 * Whether a model takes "xhigh". Known to: Claude Opus from 4.7 (Tavi's own mind has run Opus at xhigh since v2) and
 * OpenAI's plan models from GPT-5.2 and GPT-6 (the guest's careful review runs GPT-6 at xhigh; guest.deep_effort), and
 * the Codex max models. Anything else (older or smaller models, OpenRouter, an OpenAI key) is not assumed to: it gets
 * "high", which every engine and model here takes.
 */
export function takesXhigh(choice: EngineChoice): boolean {
  const model = choice.model.toLowerCase();
  if (choice.provider === "anthropic") return /^claude-opus-(?:4-(?:[7-9]|\d{2,})|[5-9]|\d{2,})(?:[-.]|$)/.test(model);
  if (choice.provider === "openai-codex") return /^gpt-(?:5\.(?:[2-9]|\d{2,})|[6-9]|\d{2,})(?:[-.]|$)/.test(model) || /codex-max/.test(model);
  return false;
}

/**
 * Think harder: the most the bot can be asked for. xhigh only when its own model and every fallback the engine may hand
 * the same request to take it (the effort travels with the request, whichever model answers); otherwise high. Never
 * lower than the bot's own.
 */
export function deepChoice(bot: Pick<Bot, "primary" | "fallbacks">): EngineChoice {
  const top: Effort = [bot.primary, ...bot.fallbacks].every(takesXhigh) ? "xhigh" : "high";
  return bot.primary.effort === "xhigh" ? bot.primary : { ...bot.primary, effort: top };
}

/** The choice for one turn. own: his own line in his conversation with the bot; deeper: it asks to think harder. */
export function turnChoice(bot: Pick<Bot, "primary" | "fallbacks">, o: { own?: boolean; deeper?: boolean }): EngineChoice {
  if (o.own && o.deeper) return deepChoice(bot);
  if (o.own && getSettings()[QUICK]) return quickChoice(bot.primary);
  return bot.primary;
}

/** His requests that asked to think harder, while they run: work started from one thinks harder too (start_work). */
const deeperTurns = new Set<string>();
export const noteDeeper = (job: string) => { deeperTurns.add(job); };
export const forgetDeeper = (job: string) => { deeperTurns.delete(job); };
export const deeperTurn = (job: string | null | undefined) => !!job && deeperTurns.has(job);

// ---- the words ----

/** The asking itself: think harder, think hard about this, think deeply or deeper, take your time and think, really
 *  think about this, think long and hard, give it more thought, and close ones. */
const ASKS = new RegExp([
  String.raw`\bthink(?:ing)?\s+(?:a\s+(?:bit|little|lot)\s+|much\s+|even\s+|really\s+)?(?:harder|deeper|more\s+deeply|more\s+carefully|really\s+hard|long\s+and\s+hard)\b`,
  String.raw`\bthink(?:ing)?\s+(?:really\s+)?(?:hard|deeply|carefully)\s+(?:about|on|over|through)\b`,
  String.raw`\bthink(?:ing)?\s+(?:really\s+)?deeply\b`,
  String.raw`\btake\s+(?:your|ur|the)\s+time\s+(?:and|to)\s+(?:really\s+)?think\b`,
  String.raw`\btake\s+(?:your|ur|the)\s+time\s+(?:thinking|over|with)\b`,
  String.raw`\b(?:really|properly|actually)\s+think\s+(?:about|through|it|this|that|hard)\b`,
  String.raw`\bthink\s+(?:it|this|that)\s+through\s+(?:properly|carefully|really\s+well)\b`,
  String.raw`\bgive\s+(?:it|this|that)\s+(?:some\s+)?(?:more|proper|real|serious|careful)\s+thought\b`,
  String.raw`\b(?:use|put)\s+(?:more|extra|your\s+best)\s+(?:thought|thinking|brain\s*power)\b`,
].join("|"), "gi");
/** Before the asking, in the same clause: words that make it about someone else, or not asking. */
const NOT_ASKING = /\b(?:i|i'm|im|i'll|i've|i'd|we|we're|we'll|let me|let's|lets|me|my|he|she|they|them|it's|don't|dont|do not|didn't|did not|doesn't|no need|never|not|stop|without|shouldn't|wouldn't|can't|cannot|why|told|tells|said|says|asked|asks|wrote|writes|was|were)\b/;
/** "I want you to", "I need you to", "I'd like you to": still him asking the bot. */
const ASKING_YOU = /\b(?:want|need|would like|'d like|like)\s+you\s+to\s*$/;

/** His own words only: quoted text, code, quoted lines and long pasted paragraphs taken out. */
export function ownWords(text: string): string {
  const unquoted = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/"[^"\n]*"/g, " ")
    .replace(/[“«„][^”»“\n]*[”»“]/g, " ")
    .replace(/(?:^|\n)\s*>[^\n]*/g, "\n");
  // A long paragraph is pasted text, or reads like it: the asking is a short line of his own.
  return unquoted.split(/\n\s*\n/).filter((p) => p.trim().length <= 200).join("\n\n");
}

/** Whether his own line asks the bot to think harder on this request. */
export function asksToThinkHarder(text: string): boolean {
  if (!text || text.length > 6000) return false;
  const words = ownWords(text);
  for (const match of words.matchAll(ASKS)) {
    // The clause it is in, up to the asking: no one else's thinking, no "don't".
    const start = Math.max(words.lastIndexOf("\n", match.index), ...[".", "!", "?", ";", ":"].map((p) => words.lastIndexOf(p, match.index - 1)));
    const before = words.slice(start + 1, match.index).toLowerCase().replace(/[’]/g, "'").trim();
    if (before.split(/\s+/).filter(Boolean).length > 8) continue;
    if (ASKING_YOU.test(before) && !/\b(?:don't|dont|do not|didn't|never|not)\b/.test(before)) return true;
    if (NOT_ASKING.test(before)) continue;
    return true;
  }
  return false;
}

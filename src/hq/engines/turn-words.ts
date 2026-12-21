// A turn's own words on the session route: with its message, never in the engine's instructions (the trim, 18 December 2026).
//
// The engine puts its instructions at the end of its own system prompt and marks that end for the prompt cache (Hermes
// 1.0.3 agent/prompt_caching.py _apply_system_cache_markers: [its stable prefix, its session prompt, our instructions]).
// The cache is read only where a marked part is the same, byte for byte, as before. Until now each turn's own words
// (the time, the Context, the recent conversation, this turn's rules) followed the standing words inside the
// instructions, so that last part changed on every turn: the engine's log showed about 27,000 tokens read from the cache
// (its tools and its own words) and everything after, standing words and the whole conversation, written again every
// turn. Now the instructions are the standing words alone, the same for a bot and lane from one turn to the next, and the
// turn's own words go ahead of its message, in the message the engine keeps.
//
// Kept in the session, the recent conversation would be kept again with every turn. So a session that has been shown to
// have seen a line of the conversation is not given it again: only the lines it has not seen. Shown means: in this run
// of the app, the line was given to this very session in a turn that finished, or was that turn's own message, or is
// the answer it gave, word for word. A session the app has no such record of (a fresh one, one the engine no longer
// had, a turn moved after a lost one, another model, the app restarted, or the engine moved the conversation to a
// continuation) gets the whole recent conversation as before. A line rewritten since it was seen is given again.
//
// The Context, kept once (20 December 2026). Each message carried the whole Context (6,500 to 7,800 characters that day),
// and the engine keeps every message, so a call filled the conversation to the engine's summary in a few turns. Now a
// Context section (a line with the "- " lines under it, named by its own heading) that this session was given in full in
// a turn that finished, and that is the same now, is named in one line instead ("Unchanged since you were last given them
// in full, in the message from the app of …, so not repeated here: …"); a changed section is given whole, a section that
// has gone is named as no longer current, and the time is always given. The rules for this message (how to answer aloud,
// spoken after a hand-over, said as written) are never pointed at: they are given in full every turn.
//
// Never pointing at words the engine has summarised away. The engine summarises a conversation in place: it keeps the
// first messages and the newest ones word for word and makes the rest one summary. It does that at the start of a turn
// whose prompt is over its trigger, or during a turn that crosses it; near the trigger (within 12%) it plans the next
// summary's cut in the background, and that cut is the one used. Nothing is removed before then. So every section is
// given in full on a turn (the whole recent conversation too on the first two):
//  - with no record of the session (as for the recent conversation above);
//  - after a summary was seen: the last turn read fewer tokens per model call than the one before it, or it made more
//    than one model call and its count allows one of them to have read the trigger (then the engine may have summarised
//    inside that turn);
//  - when the last finished turn gave no token count;
//  - when the turn may start at or above FULL_AT of the trigger: the last turn's prompt, bounded from above from its
//    count (the engine reports the sum over the turn's model calls: each call after the first read at least what the
//    turn before read per call), its answer, turns sent since that did not finish, and this turn's own words in full;
//  - when the turn carries pictures (whatever they add to the engine's own count, the turn's message is then whole);
//  - and at least every REFRESH finished turns regardless.
// A section is named only by the time of the message that last gave it in full, and only when no other message of that
// time gave it differently; a turn that did not finish counts (the engine may keep its message), and a section it gave
// differently from the record is given in full again.
// A turn at whose start the engine could plan or apply a summary is therefore given everything: its message is the
// newest when the cut is made, so it is kept, and every later pointer is to it or to a later message. The engine's
// trigger follows the prompt its service reported for the last model call (its log on 20 December, "awaiting_real_usage"),
// the same count as the turn's record for a turn of one call. It is the lower of engine.summarise_at_tokens and half the
// model's window, which Tavi does not know: a summary seen at a turn's start shows it, and is used from then on when lower.
// Tested on a model of the engine's summary (tests/unit/hq-turn-words-summary.test.ts). What this cannot rule out: one
// turn that starts below the line and grows past the whole trigger by itself, with the summary applied inside it; then
// its pointers can miss for the rest of that turn, and the next turn sees the drop and is given everything. Those
// pointers are to information, never to a rule.
import type { EngineEvent, TurnInput } from "../contract.js";
import { getSettings } from "../../store/settings.js";

type Recent = NonNullable<TurnInput["recent"]>;
/** A Context section: its heading (the words before its first colon or bracket) and its whole text. */
export type Section = { key: string; text: string };
/** A section as the session was last given it in full, and the time of the message that gave it. */
type Given = { text: string; at: string };
type Known = {
  rows: Map<number, string | null>; own: number; answer?: string;
  sections: Map<string, Given>;
  /** What each message from the app gave in full, by its time and the section's heading, finished or not: a section is
   *  named only when no other message of the same time gave it differently, so the time named finds one copy. */
  full: Map<string, Set<string>>;
  /** Finished turns since the last one that named no section. */
  sinceFull: number;
  /** Tokens: an upper bound on the prompt at the end of the last finished turn, its answer included. None: no count. */
  upper?: number;
  /** Tokens: that turn's input per model call, a lower bound for every call of the next turn while nothing is summarised. */
  perCall?: number;
  /** Tokens: a floor under every model call this session can make, summarised or not (FLOOR). */
  floor?: number;
  /** Tokens: the trigger as this session's own summaries showed it, when lower than the setting (trigger()). */
  trigger?: number;
  /** Tokens allowed for turns sent since then that did not finish (stopped on a call, failed). */
  unfinished: number;
  /** A summary was seen: the next turn is given everything, the whole recent conversation too. */
  dropped: boolean;
};
const known = new Map<string, Known>();
const KEEP_SESSIONS = 200, KEEP_ROWS = 64;

/** Every Context section in full when the turn may start at or above this share of the trigger: the engine plans its
 *  summary from 88%, and 8 points more allow for what a turn adds before the engine looks again within it. */
export const FULL_AT = 0.8;
/** Every Context section in full at least every this many finished turns, whatever the count says. */
export const REFRESH = 6;
/** A turn's input per model call below this share of the turn before's: the conversation was summarised. */
export const DROP = 0.95;
/** The trigger assumed while engine.summarise_at_tokens is unset (the engine's own share of the model's window, which Tavi
 *  does not know): three quarters of a 128K window. A guess too low only gives everything in full sooner. */
export const UNSET_TRIGGER = 96_000;
/** Characters to tokens, counted high (real text runs about 3.5 to 4 characters a token). */
export const CHARS_PER_TOKEN = 2.5;
/** Tokens allowed for each model call of a turn that did not finish, beyond its own words. */
const CALL_ALLOWANCE = 4_000;
/** A session's first turn of one model call read the engine's fixed part and the first message. The engine keeps the first
 *  messages word for word when it summarises (protect_first_n), so every later call reads at least that: nine tenths of
 *  it is taken as the floor, for a tool list that changes. */
const FLOOR = 0.9;

/** Engine's cap on one part of a message (Hermes 1.0.3 api_server.py MAX_NORMALIZED_TEXT_LENGTH, 65,536): a longer part
 *  is cut. The turn's words go in pieces under it, so nothing is cut; the engine joins them with a line break. */
const PIECE = 60_000;
export const TURN_HEAD = "(Tavi) About this message, from the app (not typed by anyone). The time and the Context here are as it arrived, and any like them earlier in this conversation are out of date, with one exception: a part of the Context named here as unchanged stands exactly as you were last given it in full, in the earlier message from the app at the time named.";
export const MESSAGE_HEAD = "The message:";
const CONTEXT = "Context:\n";

/** The engine takes a change of the setting at its next start: the lowest value seen since the app started is used. */
let lowest: number | undefined;
export function triggerTokens(): number {
  const set = getSettings()["engine.summarise_at_tokens"] ?? UNSET_TRIGGER;
  lowest = Math.min(lowest ?? set, set);
  return lowest;
}

const heading = (line: string) => line.split(/:|\s\(/)[0].trim().slice(0, 80);
/** The Context block's sections, in order: a line, with the "- " and indented lines under it. Null when it is not a
 *  Context that starts with the time, or two sections share a heading (then nothing can be named unambiguously). */
export function contextSections(block: string): Section[] | null {
  if (!block.startsWith(CONTEXT)) return null;
  const out: Section[] = [];
  for (const line of block.slice(CONTEXT.length).split("\n")) {
    if (out.length && (line === "" || line.startsWith("- ") || line.startsWith(" "))) out[out.length - 1].text += `\n${line}`;
    else out.push({ key: heading(line), text: line });
  }
  return out[0]?.key === "Now" && out.every((s) => s.key) && new Set(out.map((s) => s.key)).size === out.length ? out : null;
}
/** "Sunday 20 December 2026 at 1:15 pm": the time a message gave, to name it by. */
const timeOf = (now: Section) => now.text.slice("Now: ".length).split(" (")[0].trim();
const once = (text: string, part: string) => !!part && text.indexOf(part) >= 0 && text.indexOf(part) === text.lastIndexOf(part);

function seenBefore(k: Known, row: { seq: number; line: string }) {
  const kept = k.rows.get(row.seq);
  return kept === null || kept === row.line || (k.answer !== undefined && row.seq > k.own && row.line === k.answer);
}

/** What one turn gave a session: its words, and what noteSeen needs once it has finished. */
export type SessionWords = {
  words: string; recent?: Recent; sent: Recent["rows"];
  /** The Context as this turn has it, when it was found in the words once: its sections, those only named, and the time. */
  context?: { sections: Section[]; named: Set<string>; at: string };
  /** Characters of words sent ahead of the message. */
  size: number;
};
const KEEP_FULL = 400;
const fullKey = (at: string, key: string) => `${at}\n${key}`;
function gaveInFull(k: Known, at: string, sections: Section[], named: Set<string>) {
  for (const s of sections) if (s.key !== "Now" && !named.has(s.key)) {
    const id = fullKey(at, s.key), texts = k.full.get(id) ?? new Set<string>();
    texts.add(s.text); k.full.delete(id); k.full.set(id, texts);
  }
  for (const old of [...k.full.keys()].slice(0, Math.max(0, k.full.size - KEEP_FULL))) k.full.delete(old);
}

/** The engine summarises at the lower of the setting and half the model's window, which Tavi does not know. A summary
 *  seen at the start of a turn shows the trigger was at most the prompt before it: from then on that is used when lower. */
const trigger = (k: Known) => Math.min(triggerTokens(), k.trigger ?? Infinity);

/** Is anything a reason to give every section in full (above)? chars: this turn's words and message in full. */
function giveAll(k: Known, chars: number, pictures: number) {
  if (k.dropped || k.upper === undefined || pictures > 0 || k.sinceFull >= REFRESH - 1) return true;
  return k.upper + k.unfinished + chars / CHARS_PER_TOKEN >= FULL_AT * trigger(k);
}

/**
 * The turn's words for this session: the recent conversation cut to the lines it has not seen, and the Context cut to the
 * sections that changed, when it is known (above). `recent` comes back only when the turn's words carry its block (a
 * hand-over's brief does not); the Context is cut only when its block is in the words once.
 * message: the message's own words; pictures: how many go with it.
 */
export function forSession(session: string, instructions: string, given?: Recent, o: { context?: string; message?: string; pictures?: number } = {}): SessionWords {
  const k = known.get(session);
  let words = instructions, recent: Recent | undefined, sent: Recent["rows"] = [];
  if (given && instructions.includes(given.block)) {
    recent = given; sent = given.rows;
    if (k && !k.dropped) {
      sent = given.rows.filter((row) => !seenBefore(k, row));
      const block = sent.length
        ? `Recent conversation (only what happened since your last answer in this conversation; the rest is above):\n${sent.map((r) => r.line).join("\n")}`
        : "Recent conversation: as above in this conversation, with nothing new since your last answer.";
      words = words.replace(given.block, () => block);
    }
  }
  const sections = o.context && once(words, o.context) ? contextSections(o.context) : null;
  if (!sections) return { words, recent, sent, size: words.length };
  const at = timeOf(sections[0]), named = new Set<string>();
  if (k && !giveAll(k, instructions.length + (o.message?.length ?? 0), o.pictures ?? 0)) {
    const kept: string[] = [], same = new Map<string, string[]>();
    for (const s of sections) {
      const last = k.sections.get(s.key);
      if (s.key !== "Now" && last?.text === s.text && k.full.get(fullKey(last.at, s.key))?.size === 1) { named.add(s.key); same.set(last.at, [...(same.get(last.at) ?? []), s.key]); }
      else kept.push(s.text);
    }
    const gone = [...k.sections.keys()].filter((key) => !sections.some((s) => s.key === key));
    const lines = [...kept,
      ...[...same].map(([time, keys]) => `Unchanged since you were last given them in full, in the message from the app of ${time}, so not repeated here: ${keys.join("; ")}.`),
      ...(gone.length ? [`No longer current, so left out: ${gone.join("; ")}.`] : [])];
    words = words.replace(o.context!, () => CONTEXT + lines.join("\n"));
  }
  return { words, recent, sent, context: { sections, named, at }, size: words.length };
}

/** A turn's token count as the engine gave it: input over all its model calls (cached part included), output, and how
 *  many model calls it made (callCounter). first: it was the session's first turn. */
export type TurnCount = { input: number; output: number; cached?: number; calls: number; first?: boolean };

/** The session finished the turn: what it was given, its own message and its answer are known to it from now on. */
export function noteSeen(session: string, given: SessionWords, answer: string, count?: TurnCount) {
  const k = known.get(session) ?? { rows: new Map<number, string | null>(), own: 0, sections: new Map<string, Given>(), full: new Map<string, Set<string>>(), sinceFull: 0, unfinished: 0, dropped: false };
  const recent = given.recent;
  if (recent) {
    for (const row of recent.rows) if (!given.sent.includes(row) && seenBefore(k, row)) k.rows.set(row.seq, row.line);
    for (const row of given.sent) k.rows.set(row.seq, row.line);
    if (recent.own !== undefined) { k.rows.set(recent.own, null); k.own = Math.max(k.own, recent.own); }
    k.answer = `bot: ${answer}`;
    for (const seq of [...k.rows.keys()].sort((a, b) => b - a).slice(KEEP_ROWS)) k.rows.delete(seq);
  }
  if (given.context) {
    const { sections, named, at } = given.context, now = new Map<string, Given>();
    for (const s of sections) if (s.key !== "Now") now.set(s.key, named.has(s.key) ? k.sections.get(s.key)! : { text: s.text, at });
    k.sections = now; gaveInFull(k, at, sections, named);
    k.sinceFull = named.size ? k.sinceFull + 1 : 0;
  }
  // (an Anthropic-style count gives the cached part apart; a cached part larger than the input cannot be inside it)
  const prompt = count && Number.isFinite(count.input) && count.input > 0 && count.calls >= 1
    ? count.input + (count.cached && count.cached > count.input ? count.cached : 0) : 0;
  if (prompt) {
    const calls = count!.calls, perCall = prompt / calls, output = Number.isFinite(count!.output) ? Math.max(0, count!.output) : 0;
    if (count!.first && calls === 1) k.floor = FLOOR * prompt;
    // Summarised inside this turn: one of its calls read at least the trigger, which its sum allows only when what is
    // left after the floor of each other call reaches it. Summarised at its start: it read less per call than the last.
    const inside = calls > 1 && prompt - (calls - 1) * (k.floor ?? 0) >= trigger(k);
    const atStart = k.perCall !== undefined && perCall < DROP * k.perCall;
    if (atStart && k.upper !== undefined) k.trigger = Math.min(k.trigger ?? Infinity, k.upper);
    k.dropped = inside || atStart;
    // Each call after the first read at least what the last turn read per call, while nothing was summarised; the last
    // call read at least this turn's own average.
    k.upper = (k.dropped ? prompt : Math.max(prompt - (calls - 1) * (k.perCall ?? 0), perCall)) + output;
    k.perCall = inside ? undefined : perCall; k.unfinished = 0;
    if (k.dropped) { k.rows.clear(); k.answer = undefined; }
  } else k.upper = undefined;
  known.delete(session); known.set(session, k);
  while (known.size > KEEP_SESSIONS) known.delete(known.keys().next().value!);
}

/**
 * A turn sent to the session did not finish (stopped when he spoke again, failed): the engine may keep its message all
 * the same. What it may have added is allowed for until the next count; its time counts as used; and a section it gave in
 * full that differs from the one on record is given in full again, so "last given it in full" can only mean one copy.
 * size: the characters sent ahead of the message and the message.
 */
export function noteUnfinished(session: string, given: SessionWords, size: number, calls: number) {
  const k = known.get(session);
  if (!k) return;
  k.unfinished += size / CHARS_PER_TOKEN + CALL_ALLOWANCE * Math.max(1, calls);
  if (!given.context) return;
  const { sections, named, at } = given.context;
  gaveInFull(k, at, sections, named);
  for (const s of sections) if (!named.has(s.key) && k.sections.get(s.key)?.text !== s.text) k.sections.delete(s.key);
}

/** Nothing is assumed about this session any more. */
export function forgetSession(session: string) { known.delete(session); }

/** Tokens: how big this session's prompt had grown by the end of its last finished turn, its answer included (an upper
 *  bound, from its count); undefined when not known (no count yet, or the app has restarted since). For the record only. */
export function promptSize(session: string): number | undefined {
  const upper = known.get(session)?.upper;
  return upper === undefined ? undefined : Math.round(upper);
}

/** How many model calls a turn made, estimated as turns/record.ts does: each batch of tool calls (calls that start
 *  together, or one straight after another with nothing between) is one, and the answer one more. */
export function callCounter(now: () => number = Date.now) {
  let batches = 0, lastEnd = -Infinity, between = true;
  const open = new Set<string>(), seen = new Set<string>();
  return {
    event(e: EngineEvent) {
      if (e.type === "tool" && e.phase === "start") {
        if (seen.has(e.id)) return;
        seen.add(e.id);
        if (open.size === 0 && (between || now() - lastEnd > 500)) batches++;
        open.add(e.id); between = false;
      } else if (e.type === "tool") { if (open.delete(e.id)) lastEnd = now(); }
      else if (e.type === "text" || e.type === "thinking" || e.type === "status") between = true;
    },
    get calls() { return batches + 1; },
  };
}

/** The message as the engine is sent it: the turn's words first (in pieces under the engine's cap), then the message,
 *  then any pictures. */
export function turnInput(words: string, text: string, images?: string[]) {
  const head = words.trim() ? `${TURN_HEAD}\n${words.trim()}` : "";
  const pieces: string[] = [];
  for (let rest = head; rest; ) {
    if (rest.length <= PIECE) { pieces.push(rest); break; }
    const cut = rest.lastIndexOf("\n", PIECE) > PIECE / 2 ? rest.lastIndexOf("\n", PIECE) : PIECE;
    pieces.push(rest.slice(0, cut)); rest = rest.slice(cut).replace(/^\n/, "");
  }
  return [...pieces, `${MESSAGE_HEAD}\n${text}`].map((t) => ({ type: "input_text", text: t }) as { type: string; text?: string; image_url?: string })
    .concat((images ?? []).map((image_url) => ({ type: "input_image", image_url })));
}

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
import type { TurnInput } from "../contract.js";

type Recent = NonNullable<TurnInput["recent"]>;
type Known = { rows: Map<number, string | null>; own: number; answer?: string };
const known = new Map<string, Known>();
const KEEP_SESSIONS = 200, KEEP_ROWS = 64;

/** Engine's cap on one part of a message (Hermes 1.0.3 api_server.py MAX_NORMALIZED_TEXT_LENGTH, 65,536): a longer part
 *  is cut. The turn's words go in pieces under it, so nothing is cut; the engine joins them with a line break. */
const PIECE = 60_000;
export const TURN_HEAD = "(Tavi) About this message, from the app (not typed by anyone). The time and the Context here are as it arrived: any like it earlier in this conversation are out of date.";
export const MESSAGE_HEAD = "The message:";

function seenBefore(k: Known, row: { seq: number; line: string }) {
  const kept = k.rows.get(row.seq);
  return kept === null || kept === row.line || (k.answer !== undefined && row.seq > k.own && row.line === k.answer);
}

/** The turn's words for this session: the recent conversation cut to the lines it has not seen, when it is known.
 *  `recent` comes back only when the turn's words carry its block (a hand-over's brief does not). */
export function forSession(session: string, instructions: string, given?: Recent): { words: string; recent?: Recent; sent: Recent["rows"] } {
  if (!given || !instructions.includes(given.block)) return { words: instructions, sent: [] };
  const k = known.get(session);
  if (!k) return { words: instructions, recent: given, sent: given.rows };
  const sent = given.rows.filter((row) => !seenBefore(k, row));
  const block = sent.length
    ? `Recent conversation (only what happened since your last answer in this conversation; the rest is above):\n${sent.map((r) => r.line).join("\n")}`
    : "Recent conversation: as above in this conversation, with nothing new since your last answer.";
  return { words: instructions.replace(given.block, () => block), recent: given, sent };
}

/** The session finished the turn: what it was given, its own message and its answer are known to it from now on. */
export function noteSeen(session: string, recent: Recent | undefined, given: Recent["rows"], answer: string) {
  if (!recent) return;
  const k = known.get(session) ?? { rows: new Map<number, string | null>(), own: 0 };
  for (const row of recent.rows) if (!given.includes(row) && seenBefore(k, row)) k.rows.set(row.seq, row.line);
  for (const row of given) k.rows.set(row.seq, row.line);
  if (recent.own !== undefined) { k.rows.set(recent.own, null); k.own = Math.max(k.own, recent.own); }
  k.answer = `bot: ${answer}`;
  for (const seq of [...k.rows.keys()].sort((a, b) => b - a).slice(KEEP_ROWS)) k.rows.delete(seq);
  known.delete(session); known.set(session, k);
  while (known.size > KEEP_SESSIONS) known.delete(known.keys().next().value!);
}

/** Nothing is assumed about this session any more. */
export function forgetSession(session: string) { known.delete(session); }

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

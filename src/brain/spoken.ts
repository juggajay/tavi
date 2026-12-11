// What the voice is given to say: cleaned of stray markup, without a second "okay" in front (Stage 10.2), and, while
// the brain is still writing, a whole sentence at a time (Stage 10.5).
import { adequacyClaim } from "./claims.js";

/**
 * What the voice will say, without markup the model sometimes leaks into its answer ("...map links.</spoken></invoke>").
 * The voice reads it aloud, so stray tags must never reach it.
 */
export function cleanSpoken(text: string) {
  return text
    .replace(/<\/?(?:spoken|card|invoke|parameter|function_calls|antml:[\w-]+)\b[^>]*>/gi, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * Stock acknowledgements the brain sometimes opens a spoken answer with. On a voice turn the voice has already said its
 * "okay", so one of these in front of the answer is a second one (Stage 10.2). Short and exact on purpose.
 */
const STOCK_ACKS = ["okay", "ok", "got it", "righto", "right-o", "sure thing", "sure", "no worries", "good stuff", "yep", "yeah", "alright", "all right", "gotcha", "will do", "too easy", "nice one"];
/** These answer a yes-or-no question, so they stay when that's what was asked. */
const AFFIRMATIVE = new Set(["yep", "yeah", "sure", "sure thing"]);
const YES_NO =
  /^\s*(?:(?:and|so|but|ok(?:ay)?|hey),?\s+)?(is|are|am|was|were|do|does|did|can|could|will|would|should|shall|has|have|had|may|might|must|isn['’]t|aren['’]t|wasn['’]t|weren['’]t|don['’]t|doesn['’]t|didn['’]t|can['’]t|couldn['’]t|won['’]t|wouldn['’]t|shouldn['’]t|hasn['’]t|haven['’]t)\b/i;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordCount = (s: string) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/**
 * Voice turns only: take one stock acknowledgement (with an optional name and comma, and a following "so") off the front
 * of the answer: "Okay Nemi, …", "Got it. …", "Righto, so …". Kept when the question was a yes-or-no one and it's a yes,
 * and whenever what's left would be under three words ("Okay." stays). names: what the user is called (from USER.md).
 */
export function stripOpening(spoken: string, question: string, names: string[] = []) {
  const who = [...names.filter(Boolean).map(esc), "mate"].join("|");
  const acks = STOCK_ACKS.map((a) => esc(a).replace(/ /g, "\\s+")).join("|");
  const m = new RegExp(`^\\s*(${acks})(?:[\\s,]+(?:${who}))?\\s*[,.!:;—–-]+\\s*(?:so,?\\s+)?(.*)$`, "is").exec(spoken);
  if (!m) return spoken;
  if (AFFIRMATIVE.has(m[1].toLowerCase().replace(/\s+/g, " ")) && YES_NO.test(question)) return spoken;
  const rest = m[2].trim();
  if (wordCount(rest) < 3) return spoken;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** A line the talking brain gives when it passes a question up (it's not the answer; on a voice turn it's never said). */
export const PASS_UP_LINE = /^\s*(let me|i'?ll|i will|i'?m going to) (have|take) a (proper|closer|careful|good) look\b/i;

/**
 * The spoken answer, a whole sentence at a time, while the brain is still writing it (Stage 10.5). update() is given
 * the answer so far (raw, as the model writes it); each sentence that's complete goes to emit once, cleaned, and the
 * first through stripOpening (held until there are at least three words after it, so "Got it." alone is never sent).
 * A sentence ends at . ! or ? followed by a space (so "D2.14" and "3.25" don't end one).
 */
export class SpokenPieces {
  private done = 0; // characters of the raw text already sent
  private seen = ""; // the raw text so far
  private closed = false;
  private sent: string[] = [];
  /** strip: take a leading "okay" off the first sentence (the default); false for words after a step, which the whole
   *  answer's own "okay" rule never reaches. */
  constructor(private o: { question: string; names: string[]; emit: (piece: string) => void; voice?: boolean; strip?: boolean }) {}

  get pieces() {
    return [...this.sent];
  }

  /** Stop: nothing more is sent (the owner cut in, or the answer was replaced). */
  close() {
    this.closed = true;
  }

  update(raw: string) {
    if (this.closed) return;
    // A different text from the start (a second brain took over): fine if nothing was sent yet, otherwise it isn't said.
    if (!raw.startsWith(this.seen.slice(0, this.done))) {
      if (this.sent.length) return void (this.closed = true);
      this.done = 0;
    }
    this.seen = raw;
    for (;;) {
      const rest = raw.slice(this.done);
      const m = /^[\s\S]*?[.!?]["'’”)\]]*\s+(?=\S)/.exec(rest);
      if (!m) return;
      let piece = cleanSpoken(m[0]);
      if (!this.sent.length && this.o.strip !== false) {
        // the first piece: one leading "okay" comes off, and it waits until there's something left to say
        const head = stripOpening(piece, this.o.question, this.o.names);
        if (head === piece && wordCount(piece) < 3 && /^\s*\p{L}+(?:\s+\p{L}+)?[.!?]\s*$/u.test(piece)) {
          // e.g. "Got it." on its own: take the next sentence with it
          const two = /^[\s\S]*?[.!?]["'’”)\]]*\s+[\s\S]*?[.!?]["'’”)\]]*\s+(?=\S)/.exec(rest);
          if (!two) return;
          piece = stripOpening(cleanSpoken(two[0]), this.o.question, this.o.names);
          this.done += two[0].length;
        } else {
          piece = head;
          this.done += m[0].length;
        }
        if (this.o.voice && PASS_UP_LINE.test(piece)) return void (this.done = 0); // a pass-up line is never said
      } else this.done += m[0].length;
      if (!piece || this.closed) continue;
      this.sent.push(piece);
      this.o.emit(piece);
    }
  }
}

/**
 * The "spoken" answer so far, from the structured answer's JSON while the model is still writing it, or null when the
 * JSON doesn't start with "spoken" (a pass-up starts with "escalate"; anything else isn't streamed).
 */
export function partialSpoken(json: string): string | null {
  const m = /^\s*\{\s*"spoken"\s*:\s*"/.exec(json);
  if (!m) return null;
  let out = "";
  for (let i = m[0].length; i < json.length; i++) {
    const c = json[i];
    if (c === '"') return out;
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = json[i + 1];
    if (n === undefined) return out;
    if (n === "u") {
      const hex = json.slice(i + 2, i + 6);
      if (!/^[0-9a-f]{4}$/i.test(hex)) return out;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 5;
      continue;
    }
    out += ({ n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" } as Record<string, string>)[n] ?? n;
    i++;
  }
  return out;
}

/** For comparing what was said with what was written: letters and digits only, lower case, single spaces. */
const bare = (s: string) => s.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * A call's answer said as it is written (voice.speak_as_written, off by default): his own words on a call only, never a
 * check of what the call's voice said (that may still turn out to be "nothing to add" or a correction), and only with
 * the bot the call's voice speaks for. Given the engine's words and its steps as they come:
 *
 * - whole sentences only, cleaned, the first without a leading "okay" (SpokenPieces). A sentence is whole only once
 *   the next one has begun, so the last words written before a step (most often "Let me check your calendar.") are
 *   followed by the step, not by more words, and are never said early;
 * - a step starts afresh after it. What was already said before the step stands, and is kept at the front of the answer
 *   when the engine's final reply leaves it out (kept()), so the conversation holds exactly what he heard;
 * - the strength wall (claims.ts) holds: as soon as anything written so far could be a claim that something is strong
 *   enough, nothing more is said early; the checked answer is said at the end, as it always is;
 * - say() returning false (he cut in, the answer was replaced, he is talking) stops it for the rest of the turn.
 */
export class AsWritten {
  private stretch = "";
  private written = "";
  private pieces: SpokenPieces;
  private stopped = false;
  /** Every sentence said early, in order, and those of them a step came after. */
  readonly said: string[] = [];
  private beforeStep: string[] = [];
  private inStretch = 0;
  constructor(private o: { question: string; names: string[]; say: (sentence: string) => boolean; stepped?: () => void }) {
    this.pieces = this.fresh(true);
  }
  private fresh(strip: boolean) {
    return new SpokenPieces({ question: this.o.question, names: this.o.names, voice: true, strip, emit: (sentence) => this.whole(sentence) });
  }
  private whole(sentence: string) {
    if (this.stopped) return;
    if (adequacyClaim(sentence) || adequacyClaim(this.written)) { this.stop(); return; }
    if (!this.o.say(sentence)) { this.stop(); return; }
    this.said.push(sentence);
    this.inStretch++;
  }
  /** The engine wrote more words. */
  text(delta: string) {
    if (this.stopped || !delta) return;
    this.stretch += delta;
    this.written += delta;
    this.pieces.update(this.stretch);
  }
  /** The engine began a step: the words after it are a new stretch. */
  step() {
    if (this.stopped) return;
    this.pieces.close();
    if (this.inStretch) { this.beforeStep.push(...this.said.slice(-this.inStretch)); this.o.stepped?.(); }
    this.inStretch = 0;
    this.stretch = "";
    this.pieces = this.fresh(!this.said.length);
  }
  stop() {
    this.stopped = true;
    this.pieces.close();
  }
  /** The answer to keep: the engine's final reply, with what was said before a step in front when the reply leaves it out. */
  kept(final: string) {
    const all = bare(final);
    const missing = this.beforeStep.filter((s) => !all.includes(bare(s)));
    return missing.length ? `${missing.join(" ")}\n\n${final}`.trim() : final;
  }
}

/**
 * What is left to say of the final answer once the sentences already said as it was written are taken off: everything
 * after the last of its sentences he has heard (compared in order on letters and digits, so spacing, case and a dropped
 * "okay" don't matter). A sentence of the reply before that point that was not said is the bot's line before a step
 * ("Let me check your calendar."), which is never said after the answer has begun. When none of it was said (it
 * changed), it is said whole.
 */
export function leftToSay(final: string, said: string[]): string {
  const heard = bare(said.join(" "));
  let rest = heard;
  const all = sentences(final.trim());
  let last = -1;
  for (let i = 0; i < all.length && rest; i++) {
    const forms = [bare(all[i]), bare(withoutAck(all[i]))].filter(Boolean);
    const at = forms.find((f) => rest === f || rest.startsWith(`${f} `));
    if (at) { rest = rest.slice(at.length).trim(); last = i; continue; }
    // (said in another form: a sentence merged with the one before it, or tidied by the engine)
    if (forms.some((f) => ` ${heard} `.includes(` ${f} `))) last = i;
  }
  return all.slice(last + 1).join(" ");
}
const ACK_FRONT = new RegExp(`^\\s*(?:${STOCK_ACKS.map((a) => esc(a).replace(/ /g, "\\s+")).join("|")})\\b[\\s,.!:;—–-]*`, "i");
/** A sentence without a stock "okay" at its front ("Okay, you have nothing." -> "you have nothing."). */
const withoutAck = (s: string) => s.replace(ACK_FRONT, "");

/** What's left of the final answer once the pieces already sent are taken off its front; null when it doesn't start
 * with them (it changed: nothing more is sent, so nothing is said twice). */
export function remainderAfter(final: string, pieces: string[]): string | null {
  let rest = final.trim();
  for (const p of pieces) {
    if (!rest.startsWith(p)) return null;
    rest = rest.slice(p.length).trimStart();
  }
  return rest;
}

const SPOKEN_LIMIT = 340;
const REST_IN_CHAT = "The rest is in the conversation.";
const SCREEN = /\bon (?:your )?screen\b|\bi['’]ve put\b/i;

/** Whole sentences, with decimals, short forms and quoted names left together. */
function sentences(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "“" || c === "”" || c === "'" || c === "‘" || c === "’") {
      if ((c === "'" || c === "’") && /\p{L}/u.test(text[i - 1] ?? "") && /\p{L}/u.test(text[i + 1] ?? "")) continue;
      const kind = c === '"' || c === "“" || c === "”" ? '"' : "'";
      quote = quote === kind ? "" : quote || kind;
      continue;
    }
    if (!/[.!?]/.test(c)) continue;
    let end = i + 1;
    while (/[.!?"'’”)\]]/.test(text[end] ?? "") && end < text.length) end++;
    if (end < text.length && !/\s/.test(text[end])) continue;
    if (quote && !text.slice(i + 1, end).includes(quote) && !/[’”]/.test(text.slice(i + 1, end))) continue;
    const word = text.slice(from, i).match(/([\p{L}.]+)$/u)?.[1] ?? "";
    if (c === "." && (/^(?:approx|vs|e\.g|i\.e)$/i.test(word) || (/^no$/i.test(word) && /^\s*\d/.test(text.slice(end))))) continue;
    out.push(text.slice(from, end).trim());
    from = end;
    i = end - 1;
    quote = "";
  }
  if (text.slice(from).trim()) out.push(text.slice(from).trim());
  return out;
}

/** Only the spoken copy is shortened. Keep the first sentence whole, even when it alone exceeds the limit. */
export function shortenSpoken(text: string): string {
  if (text.length <= SPOKEN_LIMIT) return text;
  const all = sentences(text);
  const kept: string[] = [];
  for (const sentence of all) {
    if (kept.length && [...kept, sentence].join(" ").length > SPOKEN_LIMIT) break;
    kept.push(sentence);
  }
  if (kept.some(sentence => SCREEN.test(sentence))) return kept.join(" ");
  const screen = all.slice(kept.length).find(sentence => SCREEN.test(sentence));
  if (screen && [...kept, screen].join(" ").length <= SPOKEN_LIMIT) return [...kept, screen].join(" ");
  return [...kept, REST_IN_CHAT].join(" ");
}

// When a hands-free call from the linked iPhone app rests (the voice contract: Awake, Resting, Away). The PC decides,
// from what it already hears on the voice's side link, and tells the app (appVoice.ts sends "rest"). Pure: the time is
// passed in, and what the call is doing comes from a view of it, so every rule can be tried with a made-up clock.
//
//  - Asked: he says he is done ("thanks Pebble", "that's all", "talk later": smalltalk.ts signsOff). The voice signs off
//    in a few words (live.ts appVoiceLine); the rest is sent once that sign-off has finished playing (the side link says
//    where each piece of the voice's speech ends on the call's clock). If the voice says nothing, the rest is sent a few
//    seconds after his words. If a bot answers after his sign-off and that answer asks him something, he gets to answer:
//    the sign-off is dropped.
//  - Quiet: quiet_s after the last of his speech ending, the voice's speech ending (as played) and a piece of work for him
//    finishing.
//  - Never while the voice is speaking, nor while something he asked for on this call is being worked on or is about to
//    be said: a hand-over to a bot can take a minute, and the quiet clock starts again once its answer has been said.
//  - The app's own state: awake starts the quiet clock again; resting stops everything until he wakes it.
import { signsOff } from "./smalltalk.js";

export type RestWhy = "asked" | "quiet";
/** What the call is doing (voiceCall.ts): busy with something he asked for; how many answers a bot has given so far;
 * whether the last of them asked him something. */
export type CallView = { busy: boolean; answers: number; question: boolean };
export type RestOptions = {
  quietMs: number;
  /** The bot's name (and any other it answers to), allowed around his sign-off. */
  names: () => string[];
  /** After the voice's speech has finished playing, this long before anything is decided (a margin for the line's lag). */
  settleMs?: number;
  /** His words with no more for this long, and no reply yet, are a finished line. */
  lineMs?: number;
  /** He signed off and the voice said nothing: rest this long after his words. */
  noReplyMs?: number;
};
export const REST = { settleMs: 800, lineMs: 1500, noReplyMs: 3000 };

export class RestClock {
  state: "awake" | "resting" = "awake";
  /** The last thing that starts the quiet clock again: his words, a busy moment, work finishing, waking. */
  private last: number;
  /** When the voice's speech so far finishes playing (wall clock). */
  private saidUntil = 0;
  /** His words since the voice last spoke, and how many answers there had been when they began (a bot's answer that
   * comes while he is still talking, and whose reading is what finishes his line, is still one after his words). */
  private line: { text: string; at: number; answers: number } | null = null;
  /** He signed off: what he said, when, whether the voice has replied, and how many answers there had been. */
  private signOff: { text: string; at: number; replied: boolean; answers: number } | null = null;

  constructor(private o: RestOptions, private view: () => CallView, now: number) {
    this.last = now;
  }
  private get settle() { return this.o.settleMs ?? REST.settleMs; }

  /** A piece of his words (as the transcript gives them: pieces of words, with their own spaces). */
  heard(text: string, now: number) {
    if (this.state !== "awake") return;
    this.last = Math.max(this.last, now);
    if (this.signOff) {
      // more of the same sign-off ("thanks Pebble" ... "that's all"), or he carried on talking: then it's off
      const more = this.signOff.text + text;
      if (signsOff(more, this.o.names(), [], this.view().question)) { this.signOff.text = more; this.signOff.at = now; return; }
      const answers = this.signOff.answers;
      this.signOff = null;
      this.line = { text: more, at: now, answers };
      return;
    }
    this.line = { text: (this.line?.text ?? "") + text, at: now, answers: this.line?.answers ?? this.view().answers };
  }

  /** A piece of the voice's speech, playing until `until` (wall clock). Its reply finishes his line. */
  said(until: number, now: number) {
    if (this.state !== "awake") return;
    if (this.line) this.finishLine();
    if (this.signOff) this.signOff.replied = true;
    this.saidUntil = Math.max(this.saidUntil, until);
    this.last = Math.max(this.last, now);
  }

  /** A piece of work he handed over has finished (its notice came). */
  workDone(now: number) {
    this.last = Math.max(this.last, now);
  }

  /** The app is awake (he woke it, or the call began): the quiet clock starts again, nothing earlier counts. */
  wake(now: number) {
    this.state = "awake";
    this.last = now;
    this.line = null;
    this.signOff = null;
  }
  /** The app is resting. */
  rested() {
    this.state = "resting";
    this.line = null;
    this.signOff = null;
  }

  private finishLine() {
    const l = this.line!;
    this.line = null;
    const v = this.view();
    if (signsOff(l.text, this.o.names(), [], v.question)) this.signOff = { text: l.text, at: l.at, replied: false, answers: l.answers };
  }

  /** Whether to rest now, and why (then the caller rests the call and tells the clock). */
  check(now: number): RestWhy | null {
    if (this.state !== "awake") return null;
    if (this.line && now - this.line.at >= (this.o.lineMs ?? REST.lineMs)) this.finishLine();
    const v = this.view();
    // working on something he asked for, or about to say it: never; the quiet clock waits for it
    if (v.busy) { this.last = Math.max(this.last, now); return null; }
    // the voice is speaking, or has only just stopped
    if (now < this.saidUntil + this.settle) return null;
    // he is mid-sentence
    if (this.line) return null;
    const s = this.signOff;
    if (s) {
      if (v.answers > s.answers && v.question) this.signOff = null; // a bot answered since, and asked him something
      else if (s.replied || v.answers > s.answers || now - s.at >= (this.o.noReplyMs ?? REST.noReplyMs)) return "asked";
    }
    if (now - Math.max(this.last, this.saidUntil) >= this.o.quietMs) return "quiet";
    return null;
  }
}

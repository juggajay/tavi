// Telling voices apart on a call (a trial, 18 December 2026): the parts that are only arithmetic and words, kept apart
// from the gateway so a test can check them alone (voices.ts uses them). A print is what the speaker model makes of a
// stretch of speech, a list of numbers that points the same way for the same voice, so two prints are compared by their
// cosine (1 the same, 0 unrelated). Nothing here keeps sound.

export const RATE = 16000;
/** Sound is judged in frames of 20 ms: speech or quiet. */
export const FRAME_MS = 20;
export const FRAME = (RATE * FRAME_MS) / 1000;

/** Naming a line: the best match must reach NAME_AT, be MARGIN ahead of the next best voice, and come from at least
 * NAME_SECONDS of speech. Otherwise the bot is told it is not sure. (A first guess from synthetic voices on clean sound:
 * own voice 0.84 to 0.92, the nearest other 0.38 to 0.61. Real voices across a room will score lower.) */
export const NAME_AT = 0.5;
export const MARGIN = 0.12;
export const NAME_SECONDS = 0.7;
/** Learning a voice from a hello: at least this much speech, or the person is asked to say a bit more. */
export const LEARN_SECONDS = 1.0;
/** Strengthening a print from a later line: a clearly stricter bar than naming, a longer line, at most ADD_MAX lines, and
 * the hello's own print stays the anchor: the line must match the anchor itself, and the blend must stay within
 * ANCHOR_HOLD of it, so one confident wrong match cannot carry a voice away for the rest of the game. */
export const ADD_AT = 0.7;
export const ADD_MARGIN = 0.25;
export const ADD_SECONDS = 1.5;
export const ADD_MAX = 8;
export const ANCHOR_HOLD = 0.8;

export type Print = Float32Array;
/** A known voice: its name, the hello's print (never changed after), and the later lines added to it. */
export type Known = { name: string; anchor: Print; sum: Print; lines: number };
/** named: a name was given; otherwise why not: too little speech, nobody close enough, two voices too close to call,
 * no voices known, or no sound for that moment. */
export type Why = "named" | "short" | "unclear" | "close" | "nobody" | "silent";
export type Verdict = { name: string | null; why: Why; best: number; second: number; seconds: number; who?: Known };

export function unit(v: ArrayLike<number>): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  const out = new Float32Array(v.length), s = n > 0 ? 1 / Math.sqrt(n) : 0;
  for (let i = 0; i < v.length; i++) out[i] = v[i] * s;
  return out;
}
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || !a.length) return 0;
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return x > 0 && y > 0 ? d / Math.sqrt(x * y) : 0;
}
/** The print a voice is matched by: the hello's, blended with the later lines added to it (each counts as much as it). */
export function printOf(k: Known): Print {
  if (!k.lines) return unit(k.anchor);
  const a = unit(k.anchor), out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] + k.sum[i];
  return unit(out);
}
export function newKnown(name: string, print: Print): Known {
  return { name, anchor: unit(print), sum: new Float32Array(print.length), lines: 0 };
}

/** Whose voice this print is, or why it cannot say. seconds: how much speech the print was made from. */
export function judge(print: Print | null, seconds: number, known: Known[]): Verdict {
  if (seconds <= 0) return { name: null, why: "silent", best: 0, second: 0, seconds };
  if (!known.length) return { name: null, why: "nobody", best: 0, second: 0, seconds };
  if (seconds < NAME_SECONDS) return { name: null, why: "short", best: 0, second: 0, seconds };
  if (!print) return { name: null, why: "silent", best: 0, second: 0, seconds };
  const scored = known.map((k) => ({ k, score: cosine(print, printOf(k)) })).sort((a, b) => b.score - a.score);
  const best = scored[0].score, second = scored[1]?.score ?? 0, round = (x: number) => Math.round(x * 1000) / 1000;
  const out = { best: round(best), second: round(second), seconds: Math.round(seconds * 100) / 100 };
  if (best < NAME_AT) return { name: null, why: "unclear", ...out };
  if (best - second < MARGIN) return { name: null, why: "close", ...out };
  return { name: scored[0].k.name, why: "named", who: scored[0].k, ...out };
}

/** After a line was named: add it to that voice's print if it clears the stricter bar and keeps to the anchor. Returns
 * whether it was added (the voice is changed in place). */
export function strengthen(k: Known, print: Print, v: Verdict): boolean {
  if (v.who !== k || v.why !== "named" || k.lines >= ADD_MAX) return false;
  if (v.best < ADD_AT || v.best - v.second < ADD_MARGIN || v.seconds < ADD_SECONDS) return false;
  if (cosine(print, k.anchor) < NAME_AT) return false;
  const p = unit(print), sum = new Float32Array(k.sum.length);
  for (let i = 0; i < sum.length; i++) sum[i] = k.sum[i] + p[i];
  if (cosine(printOf({ ...k, sum, lines: k.lines + 1 }), k.anchor) < ANCHOR_HOLD) return false;
  k.sum = sum;
  k.lines++;
  return true;
}

/* ---------- the name in a hello ---------- */

/** Words that follow "I'm" or come before "here" without being a name. */
const NOT_NAMES = new Set(("here there good fine okay ok well back ready done going gonna not so just the a an sorry sure right yes yeah yep no nah " +
  "also too really very all and with from at on in out up off over next first last starving hungry tired busy home late early playing " +
  "winning losing it that this what who me you him her them us we they mine yours his hers ours theirs one two three four five six seven " +
  "eight nine ten your my our hello hi hey g'day gday morning afternoon evening night come look sit stay get go put move turn talking " +
  "listening thinking trying still now then again only even almost nearly getting having making doing saying telling").split(" "));
const INTRO = /\b(i'?m|i am|it'?s|this is|my name(?:'s| is)|call me)\s+([a-z][a-z'-]{1,19})\b/gi;
const HERE = /\b([a-z][a-z'-]{1,19})\s+(?:here|speaking)\b/gi;

/**
 * The name someone gives in a hello ("Hi, I'm Sam", "It's Nan", "Sam here", "My name is Mia"), or null. Kept to a few
 * plain patterns: the name must be capitalised as the transcript wrote it (so "I'm starving" is not a name) unless it
 * follows "my name is" or "call me"; the line must be short; a word that is no name, or a name to avoid (a bot's), is
 * never taken; two different names in one line are left alone (whose hello was it?).
 */
export function helloName(text: string, avoid: string[] = []): string | null {
  const line = text.replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
  if (!line || line.split(" ").length > 12) return null;
  const skip = new Set(avoid.map((a) => a.trim().toLowerCase()).filter(Boolean));
  const found = new Set<string>();
  const take = (word: string, plain: boolean) => {
    const w = word.replace(/['-]+$/, "");
    if (w.length < 2 || NOT_NAMES.has(w.toLowerCase()) || skip.has(w.toLowerCase())) return;
    if (!plain && !/^[A-Z]/.test(w)) return;
    found.add(w[0].toUpperCase() + w.slice(1));
  };
  for (const m of line.matchAll(INTRO)) take(m[2], /^(?:my name|call me)/i.test(m[1]));
  for (const m of line.matchAll(HERE)) take(m[1], false);
  return found.size === 1 ? [...found][0] : null;
}

/* ---------- sound: speech or quiet, and where the heard words sit in it ---------- */

/** Loudness of each 20 ms frame, in dB below full scale. */
export function frameLevels(samples: Int16Array): Float32Array {
  const n = Math.floor(samples.length / FRAME), out = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let sum = 0;
    for (let i = f * FRAME; i < (f + 1) * FRAME; i++) { const x = samples[i] / 32768; sum += x * x; }
    out[f] = 10 * Math.log10(sum / FRAME + 1e-10);
  }
  return out;
}
/** Where speech starts: 8 dB above the quietest fifth of the frames heard, and never below -60 dB. */
export function speechLevel(levels: ArrayLike<number>): number {
  if (!levels.length) return -60;
  const sorted = Array.from(levels).sort((a, b) => a - b), floor = sorted[Math.floor(sorted.length * 0.2)];
  return Math.max(floor + 8, -60);
}

export type Span = { start: number; end: number };
/**
 * How far the heard words' times are from where their speech is in the sound sent to the PC (ms), or null when there is
 * not enough to tell. There is no shared clock: the words' times are the voice service's, the sound is the phone's, and
 * each reaches the PC late by its own amount. So the speech in the sound (frames: at, PC clock, and speech or not) is
 * lined up against the words (spans, PC clock as first worked out): the shift between lo and hi (ms) where speech and
 * words overlap most is the answer, if the match is clear enough.
 */
export function lineUp(frames: { at: number; speech: boolean }[], spans: Span[], lo = -2000, hi = 1000): { shift: number; strength: number } | null {
  if (frames.length < 50 || !spans.length) return null;
  const covered = spans.reduce((t, s) => t + Math.max(0, s.end - s.start), 0);
  if (covered < 1000) return null;
  const speech = frames.map((f) => (f.speech ? 1 : 0)), mean = speech.reduce((a: number, b) => a + b, 0) / speech.length;
  if (mean < 0.03 || mean > 0.97) return null;
  // the words as a grid of 20 ms steps on the PC clock, wide enough for every shift tried
  const first = frames[0].at - hi - FRAME_MS, last = frames.at(-1)!.at - lo + FRAME_MS;
  const steps = Math.ceil((last - first) / FRAME_MS) + 1, grid = new Uint8Array(steps);
  for (const s of spans) {
    for (let g = Math.max(0, Math.floor((s.start - first) / FRAME_MS)); g <= Math.min(steps - 1, Math.floor((s.end - first) / FRAME_MS)); g++) grid[g] = 1;
  }
  let best = -Infinity, bestShift = 0;
  const sd = Math.sqrt(mean * (1 - mean));
  for (let shift = lo; shift <= hi; shift += FRAME_MS) {
    let on = 0, both = 0;
    for (let f = 0; f < frames.length; f++) {
      const g = Math.round((frames[f].at - shift - first) / FRAME_MS);
      if (g < 0 || g >= steps || !grid[g]) continue;
      on++;
      both += speech[f];
    }
    if (!on || on === frames.length) continue;
    const c = on / frames.length, corr = (both / frames.length - mean * c) / (sd * Math.sqrt(c * (1 - c)));
    if (corr > best) { best = corr; bestShift = shift; }
  }
  return best >= 0.3 ? { shift: bestShift, strength: Math.round(best * 100) / 100 } : null;
}

/** The heard words of a line as runs, split where nobody spoke for gapMs: each run is judged on its own. */
export function runsOf<W extends { text: string; start: number; end: number }>(words: W[], gapMs = 500): { text: string; start: number; end: number }[] {
  const sorted = [...words].filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end >= w.start).sort((a, b) => a.start - b.start);
  const runs: { text: string; start: number; end: number }[] = [];
  for (const w of sorted) {
    const last = runs.at(-1);
    if (last && w.start - last.end <= gapMs) { last.text += w.text; last.end = Math.max(last.end, w.end); }
    else runs.push({ text: w.text, start: w.start, end: w.end });
  }
  return runs.map((r) => ({ ...r, text: r.text.replace(/\s+/g, " ").trim() })).filter((r) => r.text);
}

/** The line as the bot gets it: each run after who said it, in brackets ("[Sam] Two points to me."), or [not sure who]. */
export function labelled(runs: { text: string; name: string | null }[]): string {
  const parts: string[] = [];
  let last: string | null | undefined;
  for (const r of runs) {
    const tag = r.name ?? null;
    if (parts.length && tag === last) parts[parts.length - 1] += ` ${r.text}`;
    else parts.push(`[${tag ?? "not sure who"}] ${r.text}`);
    last = tag;
  }
  return parts.join(" ");
}

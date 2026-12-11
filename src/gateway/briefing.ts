// What the call's own voice is told about now when talking fast (voice.fast_talk, fastTalk.ts): who it is, the time, the
// last few exchanges with the bot it speaks for, what is on his screen and what work is going on. Short (BRIEFING_CAP),
// given when the call starts and brought up to date as things change. Health figures and other private details never
// go in: a line about them is left out and the voice knows only that there was one.
//
// No imports beyond types, so a test can check it as it is.

export type BriefingFacts = {
  /** The bot the call is with: its name, its one-line role and the owner's own words for how it should be. */
  name: string;
  role: string;
  persona?: string;
  /** Today's date and the time where he is, in words ("Friday, 11 December 2026 at 3:42 pm (Australia/Sydney, ...)"). */
  now: string;
  /** The bot's conversation, oldest first: what he said and what it answered, by voice or typed. */
  exchanges: { from: string; text: string }[];
  /** What is on his screen ("On screen now: ..."), or nothing. */
  screen?: string | null;
  /** Work in progress: its title and its latest progress line. */
  work: { title: string; doing: string | null }[];
};

/** The briefing at the start of a call is at most this many characters (about two thousand tokens). */
export const BRIEFING_CAP = 8000;
/** An update to it is sent as one note of at most this many characters (the voice service takes about 500 tokens). */
export const UPDATE_CAP = 1800;
const EXCHANGES = 8;
const LINE = 300;

/** Health figures and other private details: a line with any of these in it stays out of the briefing. */
const PRIVATE = /\b(?:weigh(?:t|s|ed|ing)?|kgs?|kilos?|bmi|body ?fat|blood|pressure|heart ?rate|resting heart|bpm|pulse|sleep|slept|calories?|kcal|protein|carbs|macros?|meds?|medicines?|medication|tablets?|dose|doctor|gp|physio|symptoms?|diagnos\w*|injur\w*|pain|sick|illness|bench press|squat|deadlift|workouts?|training|steps today|password|passcode|pin number|bank|account number|card number|tax file|licence number|passport)\b/i;

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1).replace(/\s+\S*$/, "")}…`;
};
/** A line about his health or other private details is left out: the voice knows only that there was one. */
export const privateLine = (text: string) => PRIVATE.test(text);
const kept = (text: string, n = LINE) => (privateLine(text) ? "(a private matter, left out)" : clip(text, n));

const exchangeLines = (rows: BriefingFacts["exchanges"], name: string) =>
  rows.slice(-EXCHANGES).map((r) => `- ${r.from === "owner" ? "Owner" : r.from === "bot" ? name : r.from}: ${kept(r.text)}`);
const screenLine = (screen?: string | null) => {
  if (!screen) return "On his screen: nothing open.";
  // tool hints are for the bot ("Use read_pad ..."): the voice has no tools
  const words = screen.replace(/^On screen now:\s*/i, "").replace(/\s*\[[^\]]*\bitm_[^\]]*\]/g, "").split(/(?<=[.!?])\s+/).filter((s) => !/\b(?:use|call)\s+[a-z]+_[a-z_]+\b/i.test(s)).join(" ");
  return `On his screen: ${kept(words, 600) || "nothing open."}`;
};
const workLines = (work: BriefingFacts["work"]) =>
  work.length ? work.slice(0, 6).map((w) => `- ${kept(w.title, 120)}${w.doing ? `: ${kept(w.doing, 160)}` : ": waiting to start"}`) : ["Nothing running."];

/**
 * The briefing given when a call starts. Everything in it is for the voice to use when he asks; it says nothing of it
 * unasked. At most BRIEFING_CAP characters: the oldest exchanges go first, then the persona is shortened.
 */
export function briefing(f: BriefingFacts, cap = BRIEFING_CAP): string {
  const persona = (f.persona ?? "").split(/\n+/).filter((l) => l.trim() && !privateLine(l)).join(" ");
  const build = (personaChars: number, exchanges: number) => [
    "Briefing (true as of the start of this call; (Tavi) notes bring it up to date). Use it to answer; never read it out or mention it.",
    `Who you are: ${f.name}. ${clip(f.role, 200)}${persona && personaChars > 0 ? `\nHow the owner wants you to be: ${clip(persona, personaChars)}` : ""}`,
    `Now: ${f.now}. Give the time to the nearest minute or so from the latest time you were told.`,
    `Your last exchanges with the owner, before this call (oldest first):\n${exchangeLines(f.exchanges.slice(-exchanges), f.name).join("\n") || "- none yet"}`,
    screenLine(f.screen),
    `Work in progress, with its latest step (you can say what this says, nothing more):\n${workLines(f.work).join("\n")}`,
  ].join("\n\n");
  for (const [p, e] of [[1200, EXCHANGES], [1200, 5], [600, 5], [600, 3], [0, 3], [0, 1]] as const) {
    const text = build(p, e);
    if (text.length <= cap) return text;
  }
  return build(0, 0).slice(0, cap);
}

/** What the voice was last told, to see what changed. */
export type Told = { now: string; screen: string; work: string; outside: string[] };
export const toldOf = (f: Pick<BriefingFacts, "now" | "screen" | "work">, outside: string[] = []): Told => ({ now: f.now, screen: screenLine(f.screen), work: workLines(f.work).join("\n"), outside });

/**
 * A short update for the voice when something it was told has changed: the work and its progress, what is on his
 * screen, and anything said to the bot outside this call (typed). The time rides along with every update, and goes on
 * its own when only the time has moved on. null when nothing changed. At most UPDATE_CAP characters.
 */
export function briefingUpdate(before: Told, now: Told, timeOnly = false): string | null {
  const parts: string[] = [];
  if (now.work !== before.work) parts.push(`Work in progress now:\n${now.work}`);
  if (now.screen !== before.screen) parts.push(now.screen);
  if (now.outside.length) parts.push(`Said to you outside this call since it started (typed):\n${now.outside.map((l) => `- ${kept(l, 240)}`).join("\n")}`);
  if (!parts.length && !(timeOnly && now.now !== before.now)) return null;
  const text = [`(Tavi) Briefing update. Now: ${now.now}.`, ...parts].join("\n");
  return text.length <= UPDATE_CAP ? text : `${text.slice(0, UPDATE_CAP - 1)}…`;
}

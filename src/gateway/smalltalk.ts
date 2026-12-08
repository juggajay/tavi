// Which lines on a call are small talk. One person answers each thing the owner says, once: small talk is answered by
// the voice itself, at once, and never reaches a bot; everything else is answered by the bot, and the voice only says a
// neutral word while it waits. Before this, "Hey, how are you" got a reply from the voice and, seven seconds later, a
// second and different reply from the bot.
//
// A line counts only when the whole of it is small talk. Anything with a question or a request in it ("hey, how are
// you, can you count the fire doors") is not: the bot answers it. A bare "yes", "no" or "okay" is not small talk either:
// it may be the answer to something the bot asked.
//
// No imports, so a script or a test can load this file as it is.

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\[[^\][]{0,16}\]?/g, " ") // transcribed noises: "[sniff]", "[chuckle]"
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** He is done for now: thanks, a goodbye, "that's all" (and, for signsOff only, DONE_MORE). */
const THANKS = ["thanks(?: a lot| heaps| very much| so much| for that)?", "thank you(?: very much| so much| for that)?", "cheers", "ta", "much appreciated", "appreciate (?:it|that)",
  "(?:you'?re a )?legend", "nice one", "good on you"];
const DAYS = "monday|tuesday|wednesday|thursday|friday|saturday|sunday";
const GOODBYE = ["bye(?: bye)?", "goodbye", `see (?:you|ya)(?: later| soon| then| tomorrow| tonight| next week| in the morning| (?:on )?(?:${DAYS}))?`, "catch (?:you|ya)(?: later)?", "talk (?:to you )?(?:later|soon|tomorrow)", "have a good (?:one|day|night|evening|weekend)",
  "that'?s (?:all|it|everything)(?: for (?:now|today|tonight|the day))?(?: thanks)?", "that'?ll do(?: for now)?", "i'?m done(?: for now)?"];
/** More ways of saying he is done, for the hands-free call's rest only (rest.ts): kept out of small talk, so the web
 * calls answer exactly as before. "I'm good" and "I'm right" count only as a no ("Nah, I'm good"), or "I'm right" by
 * itself; "I need" only after "that's all", so "I need the timber, thanks" is still a request. */
const DONE_MORE = ["i'?ll let you go", "(?:let'?s )?leave it there", "nothing else(?: for now)?", "that'?ll be (?:all|it)", "all done", "we'?re done(?: for now)?", "speak (?:to you )?(?:later|soon|tomorrow)", "chat (?:later|soon|tomorrow)", "night night",
  "that'?s all i need(?: for (?:now|today))?", "(?:nah|no)(?: thanks)? i'?m (?:good|right|fine|sweet|all good|set)(?: for now)?(?: thanks| thank you)?", "i'?m right(?: for now)?(?: thanks| thank you)?"];

/** Pieces that are small talk in themselves. A line needs at least one of these. (Not a bare "night": "Tomorrow night."
 * is an answer, not a goodnight.) */
const CORE = [
  // hello
  "hello(?: there)?", "hi(?: there)?", "hey(?: there)?", "hiya", "yo", "g'?day", "good day", "howdy",
  "(?:good )?(?:morning|afternoon|evening)", "good night",
  // how are you
  "how are (?:you|ya|we)(?: going| doing| today| mate)?", "how(?:'re| are)? ?you (?:going|doing)", "how you going", "how ya going",
  "how(?:'s| is) it going", "how(?:'s| is) things", "how(?:'s| are) things(?: going)?", "how(?:'ve| have) you been", "how(?:'s| is) your (?:day|morning|afternoon|evening|night|week|weekend)(?: been| going)?",
  "you (?:good|alright|all right|okay|ok|well)", "(?:are )?you (?:doing )?(?:good|alright|all right|okay|ok|well)", "what'?s up", "what'?s happening", "what'?s going on",
  // his own "good thanks" to a pleasantry
  // (a bare "good", "okay" or "all good" is not here: it may be his answer to something the bot asked)
  "(?:i'?m |i am |we'?re )(?:pretty |really |very |doing |going )?(?:good|well|great|fine|alright|all right|okay|ok|not bad|not too bad|all good)(?: thanks| thank you)?",
  "(?:pretty |really |very |doing |going )(?:good|well|great|fine)(?: thanks| thank you)?",
  "(?:good|well|great|fine|all good) (?:thanks|thank you)", "not (?:too )?bad(?: thanks| thank you)?",
  "can'?t complain", "same as always", "(?:a bit |pretty |very )?(?:tired|busy|flat out)(?: today)?",
  "(?:and )?(?:you|yourself|how about you|what about you)",
  // thanks, goodbye
  ...THANKS,
  ...GOODBYE,
  // are you there
  "(?:are )?you (?:still )?(?:there|here)", "(?:is )?any(?:one|body) there", "can you hear me(?: now| okay| ok)?", "do you hear me", "test(?:ing)?(?: test(?:ing)?)*(?: one two(?: three)?)?",
];
/** Pieces that may sit around the core: fillers and what he calls the assistant or anyone. */
const AROUND = ["yeah", "yep", "yes", "nah", "oh", "ah", "um", "uh", "er", "so", "well", "and", "but", "okay", "ok", "alright", "all right", "right", "no worries", "mate", "buddy", "there", "then", "now", "too", "again",
  // praise on its own may be a yes to something the bot offered, so it only counts beside a thanks or a goodbye
  "perfect", "beautiful", "awesome", "brilliant", "lovely", "great", "good stuff"];
/** "How's it going" and the like: small talk at rest, a question about the work while a bot is working. */
const PROGRESS = /^(?:(?:hey|so|and|okay|ok|well) )*(?:how(?:'s| is) it going|how(?:'re| are)? ?(?:you|ya|we) going(?: with (?:that|it))?|how you going|how ya going|how(?:'s| is) that going|what'?s happening|what'?s going on|any luck|how(?: much)? longer|nearly (?:done|there))$/;

/** A word that asks for something, or carries a fact: a line with one of these in it is never only small talk. */
const ASKS = new Set(("can could would will should shall please what what's whats when where who whose why which how how's hows is are was were do does did " +
  "have has had send find check count show tell get pull open make add book call ring need want remind look give put set read write draft email text message " +
  "search list start stop cancel change move delete save pin print play turn switch let let's lets i'd i'll if because about").split(" "));
/** A day is a fact too: "Tomorrow morning." or "Friday, thanks" answers "When?", so it is the bot's, never small talk. */
const WHEN = new Set(`today tomorrow tonight yesterday ${DAYS.split("|").join(" ")}`.split(" "));
/** A yes or a no. At rest it is filler; when the bot has just asked something it is the answer. */
const YES_NO = /\b(yes|yeah|yep|yup|sure|ok|okay|no|nah|nope|please|not now|go ahead|go for it|do it|don't|do not)\b/;

const esc = (s: string) => s.replace(/[^a-z0-9' ]/g, "");
const asPiece = (piece: string) => new RegExp(`^(?:${piece})(?= |$)`);
const pieces = CORE.map(asPiece);
const donePieces = [...THANKS, ...GOODBYE, "good night", ...DONE_MORE].map((p) => new RegExp(`^(?:${p})$`));
const withDone = [...pieces, ...DONE_MORE.map(asPiece)];
const around = new RegExp(`^(?:${AROUND.join("|")})(?= |$)`);

/** A piece of a line: small talk (hit), or a word that could not be placed (stray). Fillers and names are left out. */
type Part = { hit: string } | { stray: string };

/**
 * The pieces of a line, in order, or null when the whole line is not small talk. names: what the assistant on the call
 * is called; they may appear anywhere in the line. others: names that make a line somebody else's (another bot): never
 * small talk. A line with small talk in it may also carry up to two words that cannot be placed (a transcript often has
 * one: "how are you all" for "how are ya"), as long as none of them asks for anything or names a day.
 */
function talkParts(text: string, names: string[], others: string[], from: RegExp[]): Part[] | null {
  let rest = ` ${plain(text)} `;
  if (others.map((n) => esc(plain(n))).filter(Boolean).some((n) => rest.includes(` ${n} `))) return null;
  for (const name of names.map((n) => esc(plain(n))).filter(Boolean)) rest = rest.split(` ${name} `).join(" ");
  rest = rest.replace(/\s+/g, " ").trim();
  if (!rest || rest.split(" ").length > 14) return null;
  const parts: Part[] = [];
  let stray = 0;
  while (rest) {
    const hit = longest(rest, from);
    if (hit) { parts.push({ hit }); rest = rest.slice(hit.length).trim(); continue; }
    const a = around.exec(rest);
    if (a) { rest = rest.slice(a[0].length).trim(); continue; }
    const word = rest.split(" ")[0];
    if (ASKS.has(word) || WHEN.has(word) || /\d/.test(word) || ++stray > 2) return null;
    parts.push({ stray: word });
    rest = rest.slice(word.length).trim();
  }
  return parts.some((p) => "hit" in p) ? parts : null;
}
const hitsOf = (parts: Part[]) => parts.flatMap((p) => ("hit" in p ? [p.hit] : []));

/** True when the whole line is small talk (see talkParts). */
export function smallTalk(text: string, names: string[] = [], others: string[] = []): boolean {
  return talkParts(text, names, others, pieces) !== null;
}

/** "Yes" in some form: when the bot has just asked him something, a line with one of these is his answer. */
const YES = /\b(yes|yeah|yep|yup|sure|ok|okay|please|go ahead|go for it|do it)\b/;

/** "That's all", "that'll do", "I'm right": what comes after them is only thanks, his name or a filler, or they are about
 * something ("That's all the timber", "I'm right here"). */
const THAT_ALL = /^(?:that'?s (?:all|it|everything)|that'?ll (?:do|be)|(?:(?:nah|no)(?: thanks)? )?i'?m (?:good|right|fine|sweet|all good|set))\b/;

/**
 * He is done for now (the hands-free call's "asked" rest, rest.ts): the whole line is thanks, a goodbye or "that's
 * all", with the bot's name and fillers around it, and nothing else: no hello, no "how are you", no question or
 * request. Never a question ("That's it?", "All done?"), never with not, never or yet in it ("Not all done yet"), and
 * nothing that can't be placed after "that's all" or "that'll do" ("That's all the timber", "that'll do the job").
 * asked: the bot's last answer asked him something, so a line with a yes in it ("yeah, thanks") is his answer to that,
 * not a sign-off; a no ("nah, that's all") is both.
 */
export function signsOff(text: string, names: string[] = [], others: string[] = [], asked = false): boolean {
  if (/\?["'”’)\]\s]*$/.test(text) || /\b(?:not|never|yet)\b/.test(plain(text))) return false;
  const parts = talkParts(text, names, others, withDone);
  if (!parts || !hitsOf(parts).every((h) => donePieces.some((p) => p.test(h)))) return false;
  const from = parts.findIndex((p) => "hit" in p && THAT_ALL.test(p.hit));
  if (from >= 0 && parts.slice(from).some((p) => "stray" in p)) return false;
  return !(asked && YES.test(plain(text)));
}

/** The longest core piece that starts here and ends on a word boundary ("good morning", not just "good"). */
function longest(rest: string, from: RegExp[]): string | null {
  let best: string | null = null;
  for (const piece of from) {
    const m = piece.exec(rest);
    if (m && (!best || m[0].length > best.length)) best = m[0];
  }
  return best;
}

/** A yes or a no is in the line: the answer to something, if something was asked. */
export function answers(text: string): boolean {
  return YES_NO.test(plain(text));
}

/** While a bot is working: "how's it going?", "any luck?" is about the work, so it gets the one "Still on it." */
export function asksProgress(text: string): boolean {
  return PROGRESS.test(plain(text));
}

/** The voice asking him to say it again: his words were not caught, so there is nothing to pass on. */
export function saysAgain(voiceText: string): boolean {
  return /\b(say (?:that|it) again|didn'?t (?:quite )?(?:catch|hear|get) (?:that|you)|come again|repeat that|one more time|pardon|sorry\s*$|what was that)\b/.test(plain(voiceText));
}

// Talking fast on a call (the voice.fast_talk setting, 11 December 2026). The call's own voice holds the conversation
// and answers ordinary talk itself at once; the bot (the brain) still does everything that needs his data, a tool,
// judgement or real work, and its answer is said in the same voice. To him it is one assistant.
//
// The voice decides first (it either answers or hands over), and the gateway checks every line of his in code
// (voiceCall.ts), so the voice is never the only thing deciding that work happens:
//   - a line the voice hands over goes to the bot, as before, unless the whole line is one of the voice's own kinds
//     below or small talk: then it is the voice's to answer, once, and no bot turn runs;
//   - a line the voice answers itself is left to it only when the whole line is one of those kinds; anything else it
//     answered goes to the bot as well, with what the voice said, and the bot either finds nothing to add (QUIET: nothing
//     more is said), or puts it right in a sentence, or does what was promised and says the result.
// The kinds are kept narrow on purpose: if unsure, the bot.
//
// No imports, so a script or a test can load this file as it is.

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\[[^\][]{0,16}\]?/g, " ") // transcribed noises: "[sniff]"
    .replace(/(\d),(?=\d{3}\b)/g, "$1") // 1,200 is twelve hundred
    .replace(/[^a-z0-9'.%+\-/ ]+/g, " ")
    .replace(/(?<!\d)\.|\.(?!\d)/g, " ") // a full stop, but not a decimal point
    .replace(/\s+/g, " ")
    .trim();

/** Words that may sit around any line: fillers, and politeness. */
const AROUND = /^(?:(?:oh|ah|um|uh|er|so|and|but|well|hey|okay|ok|alright|right|yeah|mate|then|now|sorry|please|just|quickly|quick question|real quick)\b ?)+|(?: ?\b(?:please|thanks|thank you|then|mate|now|sorry|for me)\b)+$/g;

/** A reaction with nothing asked and nothing new in it: a word or two back, or nothing. */
const REACTION = new RegExp(`^(?:(?:${[
  "cool", "nice", "nice one", "good one", "well done", "great", "good", "perfect", "awesome", "brilliant", "lovely", "sweet", "beautiful", "excellent",
  "fantastic", "fair enough", "fair", "true", "makes sense", "that makes sense", "got it", "gotcha", "i see", "i get it", "understood", "noted",
  "no worries", "no problem", "all good", "sounds good", "that's good", "that's great", "that's fine", "that's interesting", "that works",
  "interesting", "wow", "really", "ha", "haha", "good to know", "of course", "oh right", "fine",
].join("|")}) ?)+$`);

/** Asking to hear it again, or what it meant: the voice says it again, more simply. */
const AGAIN = new RegExp(`^(?:${[
  "sorry", "pardon", "what", "huh", "come again", "one more time", "what was that", "what was that again", "what did you say", "what did you just say",
  "say (?:that|it) again", "say (?:that|it) (?:slower|louder|more slowly)", "(?:can|could|would) you (?:say|repeat) (?:that|it)(?: again| slower| louder| more slowly)?",
  "repeat (?:that|it)", "slower", "louder", "i didn't (?:catch|hear|get) (?:that|you|it|what you said)",
  "what do you mean(?: by that)?", "what does (?:that|it) mean", "meaning what", "how do you mean", "in what way",
  "(?:can|could) you explain (?:that|it)(?: again| more simply)?", "say (?:that|it) (?:a different way|another way|more simply)",
].join("|")})$`);

/** The date, the day or the time: in its briefing. */
const WHEN = /^(?:what(?:'s| is) the (?:time|date|day)(?: today| now| it is| is it)?|what time is it(?: now| there)?|what day is it(?: today)?|what(?:'s| is) (?:today's|todays) date|what(?:'s| is) the date today|what date is it(?: today)?)$/;

const NUM_WORD = "zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|half|quarter|a";
const NUM = `(?:-?\\d+(?:\\.\\d+)?%?|(?:(?:${NUM_WORD})(?: and | |-)?){1,6})`;
/** A sum with nothing but numbers in it. */
const SUM = new RegExp(`^(?:(?:what(?:'s| is)|how much is|work out|whats) )?${NUM} ?(?:times|x|multiplied by|plus|\\+|add|minus|-|take away|less|divided by|over|/|into|to the power of) ?${NUM}$|^(?:what(?:'s| is) )?(?:the )?(?:square root of ${NUM}|${NUM} squared|${NUM} cubed|${NUM} ?(?:percent|%) of ${NUM})$`);

const UNIT = "(?:mm|millimet(?:re|er)s?|cm|centimet(?:re|er)s?|met(?:re|er)s?|m|km|kilomet(?:re|er)s?|inch(?:es)?|feet|foot|ft|yards?|miles?|grams?|g|kilos?|kilograms?|kg|tonnes?|tons?|pounds?|lbs?|ounces?|oz|lit(?:re|er)s?|millilit(?:re|er)s?|ml|gallons?|pints?|cups?|teaspoons?|tablespoons?|degrees(?: celsius| fahrenheit| c| f)?|celsius|fahrenheit|seconds?|minutes?|hours?|days?|weeks?|fortnights?|months?|years?|acres?|hectares?|square met(?:re|er)s?|square feet|square kilomet(?:re|er)s?|knots?|kilomet(?:re|er)s an hour|miles an hour|kph|mph)";
/** A conversion between units. */
const CONVERT = new RegExp(`^(?:how many ${UNIT} (?:are )?(?:there )?(?:in|to|make) (?:a|an|one|${NUM}) ${UNIT}|(?:what(?:'s| is)|convert|how (?:much|many|far|long|heavy) is) ${NUM} ?${UNIT} (?:in|to|into|as) ${UNIT}|how many ${UNIT} is ${NUM} ?${UNIT})$`);

/** A word or two of plain language (no numbers or codes: "D2.14" is his drawings', not general knowledge). */
const TERM = "[a-z][a-z'-]*(?: [a-z][a-z'-]*){0,2}";
/** What a word means or how it is spelt: never a name (a capital letter in what he said makes it his own, the bot's). */
const WORD = new RegExp(`^(?:${[
  `what does (?:the word )?(?:a |an |the )?(${TERM}) mean`, `what does (${TERM}) stand for`, `how do you spell (${TERM})`, `how is (${TERM}) spelt`, `define (${TERM})`,
  `what(?:'s| is) (?:the meaning of|another word for|a synonym for|the opposite of|the plural of) (${TERM})`, `what(?:'s| is) (?:a|an) (${TERM})`,
].join("|")})$`);
/** General knowledge anyone has, about places, books and inventions. */
const FACT = new RegExp(`^(?:${[
  `what(?:'s| is) the capital (?:city )?of (${TERM})`, `who (?:wrote|painted|invented|discovered|composed) (${TERM})`, `when (?:was|were) (${TERM}) (?:invented|discovered|written)`,
].join("|")})$`);
/** Words that make a line his own business, or something current, however it is put: never general knowledge. */
const MINE = /\b(?:i|i'm|i've|i'd|i'll|me|my|mine|we|we're|our|ours|us|you|your|yours|he|she|they|him|her|his|their|them|it|its|this|that|these|those|here|there|today|tomorrow|tonight|yesterday|now|latest|current|currently|recent|lately|next|last|week|weekend|job|jobs|site|drawing|drawings|plan|plans|sheet|sheets|file|files|document|email|emails|mail|message|messages|text|calendar|meeting|appointment|booking|schedule|invoice|quote|order|delivery|client|customer|project|task|reminder|note|list|photo|picture|sketch|model|price|prices|cost|weather|forecast|news|traffic|score|open|opening|closed|shop|store|team|bot|account|password|weight|health|sleep|heart|blood)\b/;

/**
 * The whole line is the voice's own to answer when talking fast (besides small talk, which smalltalk.ts decides): a
 * reaction, asking to hear it again or what it meant, the date or the time, a sum, a conversion, or a word's meaning
 * and the like. names: what the assistant on the call is called. Anything else, and anything with his own things or
 * something current in it, is the bot's.
 */
export function chatLine(text: string, names: string[] = []): boolean {
  let t = ` ${plain(text)} `;
  for (const name of names.map((n) => plain(n)).filter(Boolean)) t = t.split(` ${name} `).join(" ");
  t = t.replace(/\s+/g, " ").trim();
  if (!t || t.split(" ").length > 14) return false;
  const bare = t.replace(AROUND, "").trim();
  if (!bare) return false;
  if (REACTION.test(bare) || AGAIN.test(bare) || WHEN.test(bare)) return true;
  if (SUM.test(bare) || CONVERT.test(bare)) return true;
  const fact = FACT.exec(bare);
  const word = fact ? null : WORD.exec(bare);
  const found = fact ?? word;
  if (!found) return false;
  const term = found.slice(1).find((g) => g !== undefined) ?? "";
  if (MINE.test(term)) return false;
  // "What does Jordan mean?", "What's a Hilux?": a name or a code is something of his, not a word to look up
  if (word) {
    const own = new Set(names.map((n) => n.toLowerCase()));
    const capital = text.split(/\s+/).slice(1).some((w) => /^[A-Z]/.test(w) && !/^I(?:'|’|$)/.test(w) && !own.has(w.replace(/[^\p{L}'-]/gu, "").toLowerCase()));
    if (capital) return false;
  }
  return true;
}

/** What the bot answers when the voice's own reply was right and complete and nothing needs doing. */
export const QUIET = "NOTHING_TO_ADD";

/** The bot's reply is QUIET (it starts with the word, with stray punctuation, quotes or brackets round it). */
export function quietReply(text: string): boolean {
  return text.trim().replace(/^[\s"'`*_[(]+/, "").toUpperCase().startsWith(QUIET);
}
/** The reply so far may still turn out to be QUIET: kept off his screen until it is clear. */
export function mayBeQuiet(soFar: string): boolean {
  const t = soFar.trim().replace(/^[\s"'`*_[(]+/, "").toUpperCase();
  return !t || QUIET.startsWith(t) || t.startsWith(QUIET);
}

/** The voice said only an acknowledgement ("Okay.", "Sure, one sec."): not an answer, so the bot must answer. */
export function ackOnly(voiceText: string): boolean {
  const t = plain(voiceText);
  return !t || /^(?:(?:ok|okay|sure|yep|yes|yeah|right|alright|all right|got it|no worries|no problem|mm+|hmm+|one sec|one second|just a sec|just a second|a moment|one moment|on it|will do|sounds good|good|cool|let me see|let's see)\b ?)+$/.test(t);
}

/** The voice's whole reply is one short question back to him ("Which one, the kitchen or the laundry?"): he answers
 * it next, and that line is judged on its own. */
export function askBack(voiceText: string): boolean {
  const t = voiceText.trim();
  const sentences = t.match(/[^.!?]+[.!?]*/g) ?? [];
  return sentences.length === 1 && /\?["')\]]*$/.test(t) && t.split(/\s+/).length <= 20;
}

/** The bot's answer only says again what the voice had already said (most of its words, and no new number). */
export function repeats(answer: string, voiceSaid: string): boolean {
  const words = (s: string) => plain(s).split(" ").filter((w) => w.length > 2 || /\d/.test(w));
  const a = words(answer), v = new Set(words(voiceSaid));
  if (!a.length || !v.size) return false;
  const fresh = a.filter((w) => !v.has(w));
  return !fresh.some((w) => /\d/.test(w)) && fresh.length <= Math.max(1, Math.floor(a.length * 0.2));
}

/** For the bot, when the voice answered his words by itself and they were not one of the voice's own kinds. */
export const fastCheckNote = (said: string) =>
  `(Tavi, not the user) Your voice on this call already answered these words, at once and from what it knew: "${said.replace(/\s+/g, " ").slice(0, 400)}". To the owner that was you. ` +
  `If that answer was right and complete and nothing needs doing, reply with exactly ${QUIET} and nothing else: then nothing more is said. ` +
  "If anything in it was wrong, put it right first, plainly and briefly, in your own first person (\"Sorry, I had that wrong: ...\"), and say only what changes. " +
  "If it said or implied something was done or would be done, do it now and give the result. If it only partly answered, add only what is missing. " +
  "Never repeat what it already said, and never mention a voice, a hand-over, checking or anyone else answering.";

/** For the bot, about lines it was still checking when he went on to something new: they were answered on the call. */
export const checkedNote = (lines: { line: string; said: string }[]) =>
  `(Tavi, not the user) Just before this, your voice on the call answered ${lines.map((l) => `"${l.line.replace(/\s+/g, " ").slice(0, 200)}" with "${l.said.replace(/\s+/g, " ").slice(0, 300)}"`).join("; and ")}. ` +
  "To the owner that was you. If any of it was wrong or left something undone, put it right first in a sentence; otherwise do not mention it.";

/** Closes a hand-over of a line that is the voice's own to answer when talking fast. */
export const CHAT_NOTE = "(Tavi) That one is yours to answer. Reply now, once, briefly, from what was said on this call and your briefing; add no new facts. If you have already replied to it, say nothing more.";
export const CHAT_DONE = "(Tavi) That one is yours and you have replied to it. Say nothing more about it.";

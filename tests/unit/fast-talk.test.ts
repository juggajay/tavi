// Talking fast (voice.fast_talk): which lines the call's own voice may answer by itself, how the bot says it has
// nothing to add, and the voice's briefing: what is in it, its size, and that health figures stay out. No call, no model.
import "../isolate.js";
import assert from "node:assert/strict";
import { ackOnly, askBack, chatLine, fastCheckNote, mayBeQuiet, QUIET, quietReply, repeats } from "../../src/gateway/fastTalk.js";
import { BRIEFING_CAP, briefing, briefingUpdate, privateLine, toldOf, UPDATE_CAP } from "../../src/gateway/briefing.js";
import { fastVoiceInstructions, teamVoiceInstructions } from "../../src/gateway/live.js";

// The voice's own kinds of line: reactions, saying it again, the time, sums, conversions, a word's meaning.
for (const line of ["Nice one.", "Fair enough", "Okay, got it.", "Sorry, say that again?", "What?", "What do you mean by that?", "What's the time?",
  "What day is it today?", "Mira, what time is it?", "What's 15 times 12?", "what is 20 percent of 340", "How many feet in a metre?",
  "What's 5 kg in pounds?", "How do you spell necessary?", "What does ubiquitous mean?", "What's the capital of France?"])
  assert.equal(chatLine(line, ["Mira"]), true, line);
// His own things, anything current or done, a name, and anything else are the bot's. If unsure, the bot.
for (const line of ["What's on my calendar tomorrow?", "Any emails?", "What's the weather like?", "Did you send it?", "What does Jordan mean?",
  "What's a Hilux?", "How much is a new car?", "What time does the pool open?", "What's 15 times the number of rooms?", "Can you call Rowan?",
  "Yes", "Book it", "What does the client mean?", "What's the price of copper today?", "How many days until the 20th?",
  "What's happening on the Ash Street job?", "What does this mean?", "Turn on tap to talk", "Call yourself Juno", "Who wrote my notes?"])
  assert.equal(chatLine(line, ["Mira"]), false, line);

// "Nothing to add": exactly the word, said by the bot, with stray quotes or a full stop; never ordinary words.
assert.equal(QUIET, "NOTHING_TO_ADD");
for (const t of ["NOTHING_TO_ADD", " \"NOTHING_TO_ADD.\" ", "nothing_to_add", "NOTHING_TO_ADD (the answer was right)"]) assert.equal(quietReply(t), true, t);
for (const t of ["Nothing to add.", "Sorry, I had that wrong.", "", "It's fine, NOTHING_TO_ADD"]) assert.equal(quietReply(t), false, t);
assert.equal(mayBeQuiet("NOTH"), true); assert.equal(mayBeQuiet(""), true); assert.equal(mayBeQuiet("Sorry"), false);
assert.ok(fastCheckNote("It's ten past three.").includes(QUIET));
assert.ok(!/model|backend/i.test(fastCheckNote("x")), "the bot is not told about models or a backend");
// What the voice said: an acknowledgement, one question back, or the same answer again.
assert.equal(ackOnly("Sure, one sec."), true); assert.equal(ackOnly("Okay."), true); assert.equal(ackOnly("It's about three."), false);
assert.equal(askBack("Which one, the kitchen or the laundry?"), true);
assert.equal(askBack("It's three. Anything else?"), false);
assert.equal(repeats("It's twenty past three.", "It's twenty past three."), true);
assert.equal(repeats("Yes, it's twenty past three.", "It's twenty past three."), true);
assert.equal(repeats("Sorry, it's actually 4 pm.", "It's 3 pm."), false, "a new figure is news");
assert.equal(repeats("Two came in this morning, both from Rowan.", "No new emails."), false);

// The briefing: who it is, the time, the last exchanges, the screen (without the bot's tool hints or item ids) and the
// work with its latest step. A line about his health is left out, wherever it is.
const facts = {
  name: "Mira", role: "Keeps the owner's week in order.",
  persona: "Plain and brief, a little dry.\nMy resting heart rate is 52 and I weigh 84 kg.",
  now: "Friday, 11 December 2026 at 3:42 pm (Australia/Sydney, UTC+11:00)",
  exchanges: [
    { from: "owner", text: "Remind me about the Ash Street quote on Monday." }, { from: "bot", text: "Done: Monday at 8 am." },
    { from: "owner", text: "Log my weight, 84.2 kg." }, { from: "bot", text: "Logged 84.2 kg for today." },
  ],
  screen: "On screen now: the drawing set Ash Street [item itm_abc123]. Use read_pad to look at the sketch pad.",
  work: [{ title: "Compare three heaters", doing: "Reading the second maker's sheet" }],
};
const text = briefing(facts);
for (const part of ["Mira", "Keeps the owner's week in order.", "Plain and brief, a little dry.", "3:42 pm", "Remind me about the Ash Street quote on Monday.",
  "Mira: Done: Monday at 8 am.", "drawing set Ash Street", "Compare three heaters: Reading the second maker's sheet"]) assert.ok(text.includes(part), part);
assert.ok(!/itm_|read_pad/.test(text), "no tool hints or item ids");
assert.ok(!/84|heart|weigh/i.test(text), "no health figures");
assert.ok(text.includes("(a private matter, left out)"));
assert.ok(privateLine("My blood pressure was 130 over 85") && privateLine("I slept six hours") && !privateLine("The meeting moved to Friday"));
// its size: at most the cap, and the oldest exchanges go first when it must be shorter
const long = { ...facts, persona: "Plain. ".repeat(600), exchanges: Array.from({ length: 40 }, (_, i) => ({ from: i % 2 ? "bot" : "owner", text: `Line ${i} ${"words ".repeat(60)}` })) };
assert.ok(briefing(long).length <= BRIEFING_CAP);
const small = briefing(long, 2500);
assert.ok(small.length <= 2500 && small.includes("Line 39") && !small.includes("Line 30 "), "the newest exchanges are kept");
assert.ok(BRIEFING_CAP <= 8000, "a few thousand tokens at most");
// an update: only what changed, the time with it, and words typed to the bot meanwhile (never a private one)
const told = toldOf(facts);
assert.equal(briefingUpdate(told, toldOf(facts)), null, "nothing changed");
assert.equal(briefingUpdate(told, toldOf({ ...facts, now: "Friday, 11 December 2026 at 3:44 pm" })), null, "only the time: not yet");
assert.ok(briefingUpdate(told, toldOf({ ...facts, now: "Friday, 11 December 2026 at 3:44 pm" }), true)?.includes("3:44 pm"), "the time on its own, every so often");
const update = briefingUpdate(told, toldOf({ ...facts, work: [{ title: "Compare three heaters", doing: "Writing up the comparison" }] }, ["Owner: Add the price of each", "Owner: My weight is 83 kg"]))!;
assert.ok(update.startsWith("(Tavi) Briefing update.") && update.includes("Writing up the comparison") && update.includes("Add the price of each"));
assert.ok(!/83|weight/i.test(update)); assert.ok(update.length <= UPDATE_CAP);
const flood = briefingUpdate(told, toldOf(facts, Array.from({ length: 30 }, (_, i) => `Owner: typed line ${i} ${"more ".repeat(40)}`)))!;
assert.ok(flood.length <= UPDATE_CAP);

// The voice's words when talking fast: its own kinds and the rest, one person, the briefing last. Off is unchanged.
const fast = fastVoiceInstructions("Mira", text);
assert.ok(fast.startsWith("You are Mira,") && fast.endsWith(text));
for (const part of ["<|SpawnThinking|>", "If unsure, it is kind 2.", "Never make up", "Never say something was done", "Never mention a backend"]) assert.ok(fast.includes(part), part);
assert.ok(fast.length + 0 < 12_000, "the session's words stay compact");
assert.ok(!teamVoiceInstructions("Mira").includes("Briefing"), "the usual call is told nothing new");

console.log("fast-talk: the voice's own kinds are narrow, nothing to add is exact, and the briefing is short and leaves health out");

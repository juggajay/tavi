// How hard a bot thinks, read from the engine's own request (the real Hermes engine against the made-up one), after
// everything that could set it back. (On 19 November call turns were meant to think at medium; the hq engine wrapper set
// every turn back to the bot's own effort, so it never reached the request. This checks the request itself.)
// 11 December 2026: "I think Opus is fine on medium ... I should be able to say think harder if I need it, then it goes
// to x high." Quicker thinking (conversation.quick_thinking, off by default) now covers his typed lines as well as his
// calls; "think harder" in his own line runs that one request, and work started from it, at xhigh (or the most the
// bot's model takes); the next line is back to normal; quoted or pasted words, routines and quiet looks never change it.
import "../isolate.js";
import { messageOf, sentWords } from "../fake-hermes.js";
import assert from "node:assert/strict";
import { rig, until } from "./hq-api-fixture.test.js";
import { db } from "../../src/store/db.js";
import { getBot, listBots, updateBot } from "../../src/hq/bots.js";
import { getSettings, updateSettings } from "../../src/store/settings.js";
import { quickChoice } from "../../src/hq/turns/index.js";
import { asksToThinkHarder, deepChoice, takesXhigh, noteDeeper, forgetDeeper } from "../../src/hq/turns/effort.js";
import { actionTools } from "../../src/brain/actionTools.js";
import { newTurnCtx } from "../../src/brain/turn.js";
import { noteRequester } from "../../src/hq/turns/requester.js";

// The words, on their own: his asking, and what is not his asking.
for (const yes of ["Think harder about this.", "think harder", "Pebble, can you think hard about this one?", "Please think deeply before you answer.",
  "Take your time and think about which option suits.", "Really think about this: which of the two quotes is better?", "I want you to think harder on the roof question.",
  "ok think deeper", "Think long and hard about it", "Give it some more thought.", "Compare the two quotes. Think harder this time.", "Can you take your time to think it over?"])
  assert.equal(asksToThinkHarder(yes), true, yes);
for (const no of ["He said \"think harder\" to me yesterday.", "What does “think deeply” mean in this article?", "Read this: `think harder`",
  "> think harder about the budget\nWhat did he mean by that?", "I need to think harder about my budget.", "Don't think too hard about it.",
  "No need to think harder, a quick answer is fine.", "We should think deeply about the trip.", "Let me think harder about it first.",
  "Here is the article:\n\n" + "The team was told to think harder about the plan and to come back with something better before the end of the week, and they spent the whole weekend going over every option twice, then a third time when the first ideas turned out to cost far more than anyone expected.\n\nWhat's the main point?",
  "What's the weather tomorrow?", "Thinking of you"])
  assert.equal(asksToThinkHarder(no), false, no);

// xhigh where the model takes it; otherwise the most it does take (high). The effort goes with the request to whichever
// model answers it, so a fallback that does not take xhigh keeps it at high.
const opus = { provider: "anthropic", model: "claude-opus-5-5", effort: "medium" } as const;
const gpt = { provider: "openai-codex", model: "gpt-6-luna", effort: "medium" } as const;
for (const [choice, takes] of [[opus, true], [{ ...opus, model: "claude-opus-4-7" }, true], [{ ...opus, model: "claude-opus-4-6" }, false], [{ ...opus, model: "claude-sonnet-4-5" }, false],
  [gpt, true], [{ ...gpt, model: "gpt-5.2-codex" }, true], [{ ...gpt, model: "gpt-5.1-codex-max" }, true], [{ ...gpt, model: "gpt-5" }, false],
  [{ provider: "openrouter", model: "anthropic/claude-opus-5-5", effort: "high" }, false], [{ provider: "openai-api", model: "gpt-6-luna", effort: "high" }, false]] as const)
  assert.equal(takesXhigh(choice), takes, `${choice.provider} ${choice.model}`);
assert.equal(deepChoice({ primary: opus, fallbacks: [] }).effort, "xhigh");
assert.equal(deepChoice({ primary: opus, fallbacks: [gpt] }).effort, "xhigh");
assert.equal(deepChoice({ primary: opus, fallbacks: [{ provider: "openrouter", model: "some/model" }] }).effort, "high", "a fallback that does not take xhigh");
assert.equal(deepChoice({ primary: { ...opus, model: "claude-sonnet-4-5" }, fallbacks: [] }).effort, "high", "a model that does not take xhigh");
assert.deepEqual(deepChoice({ primary: opus, fallbacks: [] }), { ...opus, effort: "xhigh" }, "only the effort changes");

updateSettings({ "engine.route": "sessions" }, "local");
const r = await rig();
try {
  // every bot's engine set up and the restart that follows over, as the engine session test waits (otherwise a later
  // bot's set-up can restart the engine under a turn)
  for (const member of listBots()) await r.hq.ensure(member);
  await until(() => db.prepare("SELECT value FROM settings WHERE key='team:restart-needed'").get()?.value === "no");
  assert.equal(getBot("pebble")!.primary.effort, "high", "the bots think at high by default");
  assert.equal(getSettings()["conversation.quick_thinking"], false, "off by default");
  const sent = (words: string) => r.gateway.requests.findLast((q) => q.path.endsWith("/chat/stream") && messageOf(q.body).startsWith(words));
  // (the made-up engine writes a request down once it has read all of it, which can be just after the answer)
  const effort = async (words: string) => { await until(() => !!sent(words)); return (sent(words)!.body.model_options as { reasoning_effort: string }).reasoning_effort; };
  // and the turn record keeps the effort used
  const recorded = () => (db.prepare("SELECT detail FROM audit_log WHERE event = 'turn.usage' ORDER BY id DESC LIMIT 1").get() as { detail: string }).detail;
  const say = async (text: string, via: "typed" | "voice" = "typed") => { const a = await r.hq.answer(text, { bot: "pebble", via, origin: { kind: "voice" } }); assert.ok(a.ok, JSON.stringify(a)); };

  // Off (the default): a call turn and a typed line ask for the bot's own effort, as before.
  await say("What's on tomorrow", "voice");
  assert.equal(await effort("What's on tomorrow"), "high");
  await say("And the day after");
  assert.equal(await effort("And the day after"), "high");
  // Think harder, with it off: that one request at xhigh; the next line is back to the bot's own.
  await say("Think harder about which of the two is better.");
  assert.equal(await effort("Think harder about which of the two is better."), "xhigh");
  assert.equal(JSON.parse(recorded()).effort, "xhigh", "the record keeps the effort used");
  await say("Thanks. What time is it?");
  assert.equal(await effort("Thanks. What time is it?"), "high", "the next line is back to normal");

  // On: his own lines think at medium, typed as well as spoken.
  updateSettings({ "conversation.quick_thinking": true }, "brain");
  await say("And on Friday", "voice");
  assert.equal(await effort("And on Friday"), "medium", "the setting reaches the engine's request");
  await say("And on Saturday");
  assert.equal(await effort("And on Saturday"), "medium", "typed words too");
  assert.equal(JSON.parse(recorded()).effort, "medium");
  // Think harder goes above it for that one request, spoken too; then back to medium.
  await say("Take your time and think about the Sunday plan", "voice");
  assert.equal(await effort("Take your time and think about the Sunday plan"), "xhigh");
  await say("And Monday?");
  assert.equal(await effort("And Monday?"), "medium");
  // The words inside quoted or pasted text do not count.
  await say("She wrote \"think harder about the budget\". What did she mean?");
  assert.equal(await effort("She wrote"), "medium");
  // A routine, a quiet look and another bot's message keep the bot's own effort, whatever their words say.
  for (const [words, extra] of [["Think harder about the weekly check", { via: "routine" as const }], ["Think harder about anything useful", { via: "routine" as const, unasked: true }],
    ["Think harder about the brief", { via: "bot" as const, from: "other-bot" as const }]] as const) {
    r.hq.ask("pebble", { text: words, origin: null, ...extra });
    assert.equal(await effort(words), "high", words);
    await until(() => r.hq.turns.live("pebble").state === "idle");
  }
  // a bot already set lower is never raised by quicker thinking
  for (const effort of ["minimal", "low", "medium"] as const) assert.equal(quickChoice({ ...getBot("pebble")!.primary, effort }).effort, effort);

  // A bot whose model does not take xhigh: think harder asks for the most it takes (high).
  const own = getBot("pebble")!.primary;
  updateBot("pebble", { primary: { ...own, model: "claude-sonnet-4-5" } });
  await say("Think harder about the Tuesday plan.");
  assert.equal(await effort("Think harder about the Tuesday plan."), "high");
  updateBot("pebble", { primary: own });

  // Work started from a request that asked to think harder thinks at xhigh too; other work keeps the bot's own.
  updateSettings({ "conversation.quick_thinking": false }, "brain");
  const lead = listBots().find((b) => b.lead)!;
  for (const [deeper, title, expected] of [[true, "Compare the two quotes properly", "xhigh"], [false, "Tidy the shared notes", lead.primary.effort]] as const) {
    const ctx = newTurnCtx(); ctx.bot = lead.id; ctx.turn.job_id = `lh-${lead.id}-${title.length}-${deeper}`; noteRequester(ctx.turn.job_id, true);
    if (deeper) noteDeeper(ctx.turn.job_id);
    const start = actionTools(ctx).find((t) => t.name === "start_work")!;
    const started = JSON.parse(((await start.handler({ title, understood: "Two quotes side by side", how_long: "a few minutes" } as never, {})) as { content: { text: string }[] }).content[0].text).started as string;
    forgetDeeper(ctx.turn.job_id);
    const summary = JSON.parse((db.prepare("SELECT summary FROM jobs WHERE id = ?").get(started) as { summary: string }).summary);
    assert.equal(summary.think_harder, deeper ? true : undefined);
    assert.equal(await effort(title), expected, title);
    await until(() => (db.prepare("SELECT status FROM jobs WHERE id = ?").get(started) as { status: string }).status !== "running");
  }
  console.log("hq-voice-effort: quicker thinking for his own lines, typed and spoken; think harder for that one request and its work; never from quoted words or routines");
} finally { updateSettings({ "conversation.quick_thinking": false }, "brain"); await r.close(); }

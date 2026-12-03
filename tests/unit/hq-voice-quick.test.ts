import "../isolate.js"; // first
import assert from "node:assert/strict";
import { ALOUD, quickChoice } from "../../src/hq/turns/index.js";

// A spoken turn thinks at medium at most; lower settings and other parts of the choice are left alone.
const high = { provider: "anthropic", model: "claude-opus-5-5", effort: "high" } as const;
assert.deepEqual(quickChoice(high), { provider: "anthropic", model: "claude-opus-5-5", effort: "medium" });
assert.equal(quickChoice({ ...high, effort: "xhigh" }).effort, "medium");
assert.equal(quickChoice({ ...high, effort: "medium" }).effort, "medium");
assert.equal(quickChoice({ ...high, effort: "low" }).effort, "low");
assert.equal(quickChoice({ provider: "openai-codex", model: "gpt-6.1-sol" }).effort, undefined);
assert.equal(high.effort, "high", "the bot's own setting is not changed");
// What it is told when read aloud: the answer first and short, the rest on screen.
for (const part of ["read out, all of it", "on screen", "Do not recap", "do not greet"]) assert.ok(ALOUD.includes(part), part);
assert.equal(/cut off|one or two short sentences/.test(ALOUD), false, "a call's answer is no longer told it will be cut");
console.log("hq-voice-quick: a spoken turn thinks at medium at most and is told to keep it short");

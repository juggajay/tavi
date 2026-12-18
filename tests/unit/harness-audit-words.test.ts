import "../isolate.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { newTurnCtx } from "../../src/brain/turn.js";
import { siteTools, TOOL_LABELS } from "../../src/brain/demoTools.js";
import { showTools } from "../../src/brain/showTools.js";
import { buildSystemPrompt } from "../../src/brain/rules.js";
import { createBot } from "../../src/hq/bots.js";
import { standingFor } from "../../src/hq/engines/standing.js";
import { fakeAccountProtection } from "../fake-hermes.js";

// The harness audit of 9 December 2026: what the bots are told, tool by tool and rule by rule.
fakeAccountProtection();
const ctx = newTurnCtx(); ctx.test = true;
const names = (tools: { name: string }[]) => tools.map((t) => t.name);
const lead = createBot({ id: "lead", name: "Lead", servers: "all", lead: true });
const brain = buildSystemPrompt("Test soul.", "Test user.", "Pebble");
const standing = standingFor(lead);

// B1: the two demo tools and the old alias are gone, and nothing points at them.
const removed = ["project_status", "check_calendars", "show_card_again"];
assert.deepEqual(names(siteTools(ctx)), ["draft_email"]);
assert.ok(names(showTools(ctx)).includes("show_again"));
// The tool list sits at public/docs here and at docs in the public copy.
const toolList = existsSync("public/docs/TOOLS.md") ? "public/docs/TOOLS.md" : "docs/TOOLS.md";
for (const name of removed) {
  assert.ok(!names(showTools(ctx)).includes(name), name);
  assert.ok(!(name in TOOL_LABELS), name);
  assert.ok(!brain.includes(name), name);
  assert.ok(!standing.includes(name), name);
  assert.ok(!readFileSync(toolList, "utf8").includes(`\`${name}\``), name);
}
assert.ok(!brain.includes("demo tools for a made-up job"));

// B2: one home for each rule.
const { listedTools, describeTool, ALL_SERVERS } = await import("../../src/hq/toolbox/tools.js");
const { saveCard } = await import("../../src/hq/cards/index.js");
const descriptions = (servers: readonly string[], bot?: string) => servers.flatMap((s) => listedTools(s, bot).map((t: Parameters<typeof describeTool>[0]) => describeTool(t).description ?? "")).join("\n");
const leadTools = descriptions(ALL_SERVERS, lead.id);
const everything = standing + "\n" + leadTools;
const times = (text: string, phrase: string) => text.split(phrase).length - 1;
// The sketch pad's rules live in its tools' descriptions only.
for (const phrase of ["drawing it wrong", "never ask him for a screenshot", "Photos and plan sheets never give a scale", "silently turn 3.6", "taps Show on the pad"]) {
  assert.equal(times(everything, phrase), 1, phrase);
  assert.equal(times(standing, phrase), 0, phrase);
}
assert.ok(!brain.includes("While the sketch pad is open you can see it"));
assert.ok(!leadTools.includes("LOOK AT THE PICTURE"));
// The 3D model rules are said once: the wall frames, a pick on a model, a joint pick. A bot that fetches its model tools
// with find_tools reads them in the model guide that comes with them (engines/guides.ts), and not in its standing words.
const { GROUP_GUIDES } = await import("../../src/hq/engines/guides.js");
for (const phrase of ["every wall up with check_walls and wait for his yes", "Put a window here", "parts he boxed or Shift-clicked together", "show_part with a piece's name lights it"]) {
  assert.equal(times(standing, phrase), 0, phrase);
  assert.equal(times(GROUP_GUIDES.model, phrase), 1, phrase);
}
// Pages: the standing words say when to make one; the parts are in show_page's own description.
assert.ok(standing.includes("make it a page with show_page"));
for (const phrase of ["picture_style", "Made pictures take about a minute", "a steps block (each step"]) assert.ok(!standing.includes(phrase), phrase);
// "Look before you call it done" is said once, in the core.
assert.equal(times(standing, "with your own eyes"), 1);
for (const phrase of ["before you call it done", "Look at the sheets before you say", "Look at it before you say it's ready", "look at it before you tell him it is done", "before you say a drawing is right"]) {
  assert.ok(!everything.includes(phrase), phrase);
  assert.ok(!brain.includes(phrase), phrase);
}
const shopSource = readFileSync("src/brain/shopTools.ts", "utf8");
assert.ok(!/before you (call it|say it's) done/.test(shopSource), "the shop drawing tools' replies no longer repeat the look line");
// One rule for places and products: a list, or a table or cards on a page when comparing.
assert.ok(!brain.includes("ALWAYS show_list") && !standing.includes("ALWAYS show_list"));
assert.match(standing, /Places, businesses, products and web results[^\n]*its own entry with its own link/);
assert.match(standing, /comparing them or making a shortlist on a page, a table or cards on that page/);
// A tool group's words go only to a bot that has that group.
const card = (servers: string[]) => ({ version: 1, purpose: "A narrow job", notFor: "Anything else", handsBack: "An answer", example: null, given: "A brief", servers, stopAndAsk: "When unsure", choice: lead.primary, fallbacks: [], computer: false, trials: [], privateInfo: "none" as const });
createBot({ id: "narrow", name: "Narrow" }); saveCard("narrow", card(["team"]), "owner", "A narrow bot.");
createBot({ id: "wide", name: "Wide" }); saveCard("wide", card(["team", "show", "files", "web", "model", "connections"]), "owner", "A wider bot.");
const { getBot } = await import("../../src/hq/bots.js");
const narrow = standingFor(getBot("narrow")!), wide = standingFor(getBot("wide")!);
const groupWords: [string, string][] = [["show_page", "show"], ["use show_answer", "show"], ["travel_time", "web"], ["type_recording", "files"], ["make_spreadsheet", "files"], ["given with find_tools for the group: model", "model"], ["connection_look", "connections"]];
assert.ok(GROUP_GUIDES.model.includes("assembly_view"), "(the model rules come with its tools: engines/guides.ts)");
for (const [phrase] of groupWords) { assert.ok(!narrow.includes(phrase), phrase); assert.ok(wide.includes(phrase), phrase); }
for (const phrase of ["watch_page", "search_history", "Tap to talk is an optional phone setting", "propose_lesson"]) assert.ok(narrow.includes(phrase), phrase);
console.log(`standing words: lead ${standing.length}, narrow ${narrow.length}, wider ${wide.length} characters`);

// B3: where a bot is told to take the time it needs, it is told the real limit too, and no prose steers its effort.
const { WORK_GO } = await import("../../src/brain/rules.js");
const go = WORK_GO("A hall table", "A table for the hall", 30);
assert.match(go, /up to about 30 minutes/);
assert.ok(!go.includes("take the time it needs:"));
const { lookBrief, findChoice } = await import("../../src/hq/finds/service.js");
const brief = lookBrief(new Date("2026-12-09T01:00:00Z"), 8);
assert.match(brief, /about 8 minutes for this look/);
assert.ok(!/strongest thinking/i.test(brief));
const low = createBot({ id: "looker", name: "Looker", primary: { provider: "anthropic", model: "made-up", effort: "low" }, fallbacks: [] });
assert.equal(findChoice(low).effort, "high", "a look thinks at high at least, set in code rather than asked for in words");
const xhigh = createBot({ id: "looker-two", name: "Looker Two", primary: { provider: "openai-codex", model: "made-up", effort: "xhigh" }, fallbacks: [] });
assert.equal(findChoice(xhigh).effort, "xhigh");
const askBot = listedTools("team", lead.id).find((t: { name: string }) => t.name === "ask_bot")!;
assert.match(askBot.description, /two minutes/);
assert.match(askBot.description, /three questions in one turn/);
assert.match(askBot.description, /five in one handed-over job/);

// B4: a hand-over's brief has its minutes and no guessed token count.
assert.ok(!standing.includes("time and usage limits"));
assert.match(standing, /answer form, and how long it may take/);
const handOver = listedTools("team", lead.id).find((t: { name: string }) => t.name === "hand_over")!;
assert.ok(!/usage/i.test(handOver.description), handOver.description);
assert.match(handOver.description, /minutes/);
assert.ok(!("usage" in (describeTool(handOver).inputSchema.properties ?? {})));

// B5: while access to his PC is open, the standing words stay byte-identical as the clock moves; the minutes left are
// said with each turn instead. Every rule stays as it was.
{
  const { mock } = await import("node:test");
  const { setPcAccess } = await import("../../src/hq/pc/contract.js");
  const { turnLines } = await import("../../src/hq/engines/standing.js");
  const { openRules } = await import("../../src/hq/pc/words.js");
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-09T01:00:00Z") });
  try {
    const noPc = createBot({ id: "no-pc", name: "No PC", servers: ["team"] });
    const grant = { id: "acc_test", bot: lead.id, level: 3 as const, openedAt: Date.now(), until: Date.now() + 15 * 60_000, from: "pc" as const };
    setPcAccess({ current: () => grant, gate: () => ({ ok: false, why: "test" }), note: () => ({ done() {} }), onClose: () => () => {} });
    const at0 = standingFor(lead), line0 = turnLines(lead);
    mock.timers.tick(6 * 60_000 + 1000);
    const at6 = standingFor(lead), line6 = turnLines(lead);
    assert.equal(at6, at0, "the standing words do not change as the minutes pass");
    assert.match(line0, /Access to his PC: open for you, 15 min left\./);
    assert.match(line6, /Access to his PC: open for you, 9 min left\./);
    assert.ok(!/min left/.test(at0));
    assert.ok(at0.includes(openRules(3)), "the open rules, every line, are in the standing words");
    for (const rule of ["He opened it with his PIN, for what he asks in his own messages.", "- Do only what he asked in this request, the smallest way.", "- Never type a password, PIN, card number or code, or read one out; stop and tell him.", "- If he takes the mouse or keyboard, stop and wait."]) assert.ok(at0.includes(rule), rule);
    assert.equal(turnLines(noPc), "", "a bot without the PC tools gets no line");
    grant.until = null as unknown as number;
    assert.match(turnLines(lead), /open for you, until he closes it\./);
    assert.equal(standingFor(lead), at0, "a timed grant and one until he closes it read the same in the standing words");
  } finally { setPcAccess(null); mock.timers.reset(); }
}

console.log("harness audit words: B1 the demo tools and the alias are gone; B2 one home for each rule; B3 real limits; B4 hand-over limits; B5 the PC countdown is said with each turn");

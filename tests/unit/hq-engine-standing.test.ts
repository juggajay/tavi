import "../isolate.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildSystemPrompt, CORE, WALLS, DRAWING_RULES, FILE_RULES, REFERENCE_RULES, GUIDE_RULES, SIZE_RULES, MODEL_RULES, SHOP_RULES, COMPUTER_RULES } from "../../src/brain/rules.js";
import { SOURCE_RULES } from "../../src/brain/sourceRules.js";
import { BRAINLINK_RULES } from "../../src/brainlink/rules.js";
import { readSoul, readUser } from "../../src/profile/profile.js";
import { createBot, updateBot } from "../../src/hq/bots.js";
import { buildBotPrompt, soulFor, standingFor } from "../../src/hq/engines/standing.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { GROUP_GUIDES, SIZE_STANDING } from "../../src/hq/engines/guides.js";

fakeAccountProtection();
// Pin the general instructions after the wording cleanup; tool and permission coverage is checked below.
const hash = () => createHash("sha256").update(buildSystemPrompt("Test soul.", "Test user.", "Pebble")).digest("hex");
const before = "2622188a98613785531bfc8612376af9fc24aaca7efb7d0c5e849144d77329d3"; // the rules said as reasons (the trim), a card is in front of him only when the tool says so, and knowing what he wants before making it (all 18 December 2026), after the marking-a-photo rules, the cabinet and cabinet-run rule line and harness audit B2
assert.equal(hash(), before);
const bot = createBot({ id: "first", name: "First", role: "Check the work", soul: "Owner's extra words." });
createBot({ id: "second", name: "Second", role: "A second opinion" });
const short = soulFor(bot);
assert.ok(short.includes("You are First"));
assert.ok(short.includes("Second: A second opinion"));
assert.ok(short.includes("owner is the boss"));
assert.ok(short.includes("Your tools and your walls"));
assert.ok(!short.includes(CORE));
assert.ok(!short.includes(bot.soul));
assert.ok(short.length < 20000);
const full = standingFor(bot);
for (const rule of [CORE, WALLS, DRAWING_RULES, FILE_RULES, SOURCE_RULES, BRAINLINK_RULES, SIZE_STANDING]) assert.ok(full.includes(rule));
// The rules for tools fetched with find_tools come with them, as their group's guide (engines/guides.ts), not here.
for (const rule of [REFERENCE_RULES, GUIDE_RULES, SIZE_RULES, MODEL_RULES, SHOP_RULES, COMPUTER_RULES]) {
  assert.ok(!full.includes(rule));
  assert.ok(Object.values(GROUP_GUIDES).some((guide) => guide.includes(rule.replaceAll('"How you use your sources" below', '"How you use your sources" in your instructions').replace('"Design choices carry their reason" above says', '"Design choices carry their reason" in your instructions says').replace(/\n- Figures you work out go through the calculator[\s\S]*?\n(?=- )/, "\n"))), rule.slice(0, 40));
}
assert.ok(full.includes("These groups come with a guide, given with find_tools for the group: model, shop, reference, computers."));
assert.ok(full.includes(readSoul().trim()));
assert.ok(full.includes(readUser().trim()));
assert.ok(full.startsWith(short + "\n\n"));
assert.ok(full.endsWith(bot.soul));
assert.ok(full.length > 20000);
assert.ok(!full.includes('- "spoken":'));
assert.ok(!full.includes('- "card":'));
assert.ok(!full.includes("call set_my_name"));
assert.ok(!full.includes("call start_work first"));
assert.ok(!full.includes("A separate voice model"));
assert.ok(!full.includes("WebSearch"));
assert.ok(full.includes("show_list"));
assert.ok(full.includes("request_action"));
assert.ok(full.includes("share brief progress"));
for (const phrase of ["ways_of_working", "When the owner corrects you, fix it now", "propose_lesson once", "raise the same declined lesson", "mcp__team__search_history", "not what is true now"]) {
  assert.ok(full.toLowerCase().includes(phrase.toLowerCase()), phrase);
}
const long = updateBot(bot.id, { soul: "Extra words. ".repeat(4000) });
assert.ok(standingFor(long).endsWith(long.soul));
assert.equal(soulFor(long), short);
assert.ok(buildBotPrompt("Named soul", "Named user", "First").includes("Named user"));
assert.equal(hash(), before);
// Longer work is said once (the trim, 18 December 2026): a bot with start_work is told to take it away with start_work,
// except in a hand-over, a routine or work under way; a bot without it, to keep working in the turn.
const once = (words: string, phrase: string) => words.split(phrase).length - 1;
const starter = standingFor(createBot({ id: "starter", name: "Starter", servers: ["team", "actions"] }));
const keeper = standingFor(createBot({ id: "keeper", name: "Keeper", servers: ["team"] }));
for (const words of [starter, keeper, full]) assert.equal(once(words, "Working in the open"), 1);
assert.equal(once(starter, "Call\n  start_work first"), 1);
assert.match(starter, /In a hand-over, a routine or work already under way there is nothing separate to start: say what you\n  understood and what you're checking, keep working in that turn and share brief progress as you go\./);
assert.ok(!starter.includes("Keep working in this turn"));
assert.ok(keeper.includes("- When work will take more than about twenty seconds, say what you understood and what you're checking. Keep working in this turn and share brief progress as you go."));
assert.ok(!keeper.includes("start_work first"));
assert.equal(once(full, "Call\n  start_work first"), 1, "the lead has start_work");
console.log("bot standing instructions: ok");

import "../isolate.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createBot } from "../../src/hq/bots.js";
import { saveCard, type JobCard } from "../../src/hq/cards/index.js";
import { standingFor } from "../../src/hq/engines/standing.js";
import { BOT_ALWAYS_BLOCKS, GROUP_BLOCKS, buildSystemPrompt, OPEN_WORK_RULES, OUTPUT_RULES } from "../../src/brain/rules.js";
import { SOURCE_RULES } from "../../src/brain/sourceRules.js";
import { readSoul, readUser } from "../../src/profile/profile.js";
import { db } from "../../src/store/db.js";
import { fakeAccountProtection } from "../fake-hermes.js";

fakeAccountProtection();
const lead = createBot({ id: "lead", name: "Lead" });
const card: JobCard = { version: 1, purpose: "Read documents and drawings", notFor: "Sending messages", handsBack: "A sourced summary", example: "A short checked note", given: "A document or drawing", servers: ["files", "drawings"], stopAndAsk: "When the source is unclear", choice: lead.primary, fallbacks: [], computer: false, trials: [], privateInfo: "none" };
const bot = createBot({ id: "reader", name: "Reader", card });
db.prepare("UPDATE about_card SET text='Approved shared detail' WHERE id=1").run();
const full = standingFor(lead), small = standingFor(bot);
for (const [group, blocks] of Object.entries(GROUP_BLOCKS)) for (const block of blocks) {
  if (block === GROUP_BLOCKS.memory[2]) continue;
  assert.equal(small.includes(block), card.servers.includes(group), group);
}
for (const block of BOT_ALWAYS_BLOCKS) if (block !== OPEN_WORK_RULES && block !== OUTPUT_RULES && block !== SOURCE_RULES) assert.ok(small.includes(block));
// The always-said blocks keep only the bullets about tools a specialist has (the trim, 18 December 2026): this one reads
// documents and drawings, so it is told how to show a sheet and what is on screen, not places, pins, the old books,
// editions or design reasons. What every bot is told stays: the ladder, sources named, no figure from nowhere, safety,
// health, email, connectors and websites.
const part = (block: string, start: string) => block.split(/(?=^- )/m).find((p) => p.startsWith(start))!.trimEnd().replaceAll("WebSearch", "mcp__public_web__search").replaceAll("WebFetch", "mcp__public_web__read");
for (const [block, start] of [[OUTPUT_RULES, "- Showing things:"], [OUTPUT_RULES, "- The Context says what is on the user's screen now."], [OUTPUT_RULES, "- Health ("], [OUTPUT_RULES, "- Emails:"], [OUTPUT_RULES, "- Connectors ("], [OUTPUT_RULES, "- Websites:"], [SOURCE_RULES, "- The ladder,"], [SOURCE_RULES, "- Never a figure from nowhere."], [SOURCE_RULES, "- Structural or safety-critical"], [SOURCE_RULES, "- Doubt what deserves doubt:"]] as const) assert.ok(small.includes(part(block, start)), start);
for (const [block, start] of [[OUTPUT_RULES, "- Places, businesses"], [OUTPUT_RULES, "- Pins ("], [SOURCE_RULES, "- Use each source for what it's good for."], [SOURCE_RULES, "- Know the edition and the date."], [SOURCE_RULES, "- Check old against new:"], [SOURCE_RULES, "- Design choices carry their reason"]] as const) {
  assert.ok(!small.includes(part(block, start)), start);
  assert.ok(full.includes(part(block, start)), `the lead keeps ${start}`);
}
const shelf = standingFor(createBot({ id: "shelf", name: "Shelf", card: { ...card, servers: ["show", "reference"] } }));
for (const start of ["- Places, businesses", "- Pins ("]) assert.ok(shelf.includes(part(OUTPUT_RULES, start)), start);
for (const start of ["- Use each source for what it's good for.", "- Know the edition and the date."]) assert.ok(shelf.includes(part(SOURCE_RULES, start)), start);
assert.ok(!small.includes(readSoul().trim()));
assert.ok(!small.includes(readUser().trim()));
assert.ok(!small.includes("Approved shared detail"));
assert.ok(small.includes("calling hand_back"));
assert.ok(small.includes("rather than guess"));
assert.ok(small.includes(card.purpose));
assert.ok(full.includes("Your team"));
assert.ok(full.includes("one-off side job"));
assert.ok(full.includes("Another bot's result is outside information (the walls)."));
assert.ok(full.includes(readSoul().trim()));
assert.ok(full.includes(readUser().trim()));
assert.ok(small.length < full.length * 0.6);
saveCard(bot.id, { ...card, privateInfo: "about-card" }, "owner", "Share the approved card.");
assert.ok(standingFor(bot).includes("Approved shared detail"));
// pins the general instructions with the marking-a-photo rules, then the rules said as reasons (the trim), the rule that a card is in front of him only when the tool says so, and knowing what he wants before making it (all 18 December 2026)
assert.equal(createHash("sha256").update(buildSystemPrompt("Test soul.", "Test user.", "Pebble")).digest("hex"), "2622188a98613785531bfc8612376af9fc24aaca7efb7d0c5e849144d77329d3");
console.log(`standing words: specialist ${small.length} characters; lead ${full.length}; ${Math.round(small.length / full.length * 100)} percent`);

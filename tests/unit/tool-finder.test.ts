// What a bot is shown of its tools up front, and find_tools / use_tool for the rest (src/hq/toolbox/core.ts): the
// listing, every tool still in reach in one step, nothing past the groups this bot may use on this lane, the same
// checks as a direct call, and the engine's reports of use_tool turned back into the tool itself. Also the way back:
// tools.listing "all" (PC only) lists every tool exactly as before, with the standing words and tools mark as before.
import "../isolate.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ALL_SERVERS, describeTool, listedTools } from "../../src/hq/toolbox/tools.js";
import { startToolbox } from "../../src/hq/toolbox/server.js";
import { beginBotTurn, endBotTurn } from "../../src/hq/toolbox/turns.js";
import { CORE_TOOLS, GROUP_SUMMARY, UP_FRONT_CHARS, defersTools, forgetToolsListing, listedFor, serverSet, toolsListing } from "../../src/hq/toolbox/core.js";
import { sessionMarks } from "../../src/hq/engines/sessions.js";
import { unwrapUse } from "../../src/hq/toolbox/unwrap.js";
import { EngineParser } from "../../src/hq/engines/parser.js";
import { HermesEngine, configYaml } from "../../src/hq/engines/hermes.js";
import { standingFor } from "../../src/hq/engines/standing.js";
import { createBot, getBot } from "../../src/hq/bots.js";
import { getSettings, updateSettings } from "../../src/store/settings.js";
import type { EngineEvent, SafetyLevel } from "../../src/hq/contract.js";
import { fakeAccountProtection, fakeHermes, frame, completed } from "../fake-hermes.js";
import { stopCadEngine } from "../../src/cad/service.js";
import { GROUP_GUIDES, GUIDED_BLOCKS, SIZE_STANDING } from "../../src/hq/engines/guides.js";
import { MODEL_RULES, SIZE_RULES } from "../../src/brain/rules.js";

fakeAccountProtection();
// Every core name is a real tool, and every group has its one line.
for (const [server, names] of Object.entries(CORE_TOOLS)) for (const name of names) assert.ok(listedTools(server).some((t) => t.name === name), `${server}.${name}`);
for (const server of ALL_SERVERS) assert.ok(GROUP_SUMMARY[server], server);
assert.deepEqual(serverSet(["model"]), ["model", "team"]);

/* ---------------- the toolbox, as HQ starts it ---------------- */
let level: SafetyLevel = "open";
const NO_PC = ALL_SERVERS.filter((s) => s !== "pc");
const groups: Record<string, string[] | "all"> = { lead: "all", nopc: NO_PC, small: ["team"], "lead-work": ALL_SERVERS.filter((s) => s !== "computers") };
const toolbox = await startToolbox({
  host: "127.0.0.1", port: 0, tokenFor: (id) => `key-${id}`, level: () => level, listing: "core",
  resolveAddress: (id) => id === "lead-work" ? { bot: "lead", lane: "work" } : { bot: id, lane: "chat" },
  serversFor: (id) => groups[id] ?? [],
});
let id = 1;
const rpc = async (address: string, server: string, method: string, params: unknown = {}) => {
  const response = await fetch(`${toolbox.baseUrl}/mcp/${address}/${server}`, { method: "POST", headers: { Authorization: `Bearer key-${address}`, "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params }) });
  assert.equal(response.status, 200, `${address} ${server} ${method}`);
  return (await response.json()).result;
};
const names = async (address: string, server: string) => (await rpc(address, server, "tools/list")).tools.map((t: { name: string }) => t.name);
const call = async (address: string, name: string, args: unknown) => rpc(address, "team", "tools/call", { name, arguments: args });
const text = (result: { content: { text?: string }[] }) => result.content.map((c) => c.text ?? "").join("");
const rpc0 = async (base: string, bot: string) => {
  const response = await fetch(`${base}/mcp/${bot}/model`, { method: "POST", headers: { Authorization: `Bearer key-${bot}`, "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "tools/list" }) });
  return JSON.stringify((await response.json()).result.tools);
};
try {
  // Listed up front: the core of each group, the PC switch's two, and on the team group find_tools and use_tool.
  assert.equal(defersTools("lead", "all"), true);
  assert.deepEqual(await names("lead", "model"), []);
  assert.deepEqual(await names("lead", "pc"), ["pc_access", "pc_ask_for_access"]);
  assert.deepEqual(await names("lead", "web"), ["search", "read"]);
  const team = await names("lead", "team");
  assert.deepEqual(team.slice(-2), ["find_tools", "use_tool"]);
  assert.ok(team.includes("hand_over") && !team.includes("propose_bot"));
  const listing = (await rpc("lead", "team", "tools/list")).tools.find((t: { name: string }) => t.name === "find_tools");
  // every tool not listed up front is named, by group, in find_tools' own description
  for (const server of ALL_SERVERS) for (const t of listedTools(server, "lead")) {
    if ((CORE_TOOLS[server] ?? []).includes(t.name)) continue;
    assert.ok(listing.description.includes(t.name), `${server}.${t.name} is named`);
  }
  assert.ok(listing.description.includes("\nmodel: ") && !listing.description.includes(GROUP_SUMMARY.model), "each group by name; what it is for comes with find_tools' answer");
  // A small specialist is listed every tool it has, and no finder.
  assert.equal(defersTools("small", ["team"]), false);
  assert.deepEqual(await names("small", "team"), listedTools("team", "small").map((t) => t.name));
  assert.ok(listedTools("team", "small").reduce((n, t) => n + JSON.stringify(t.description).length, 0) < UP_FRONT_CHARS);

  // No open request: nothing, as for any tool.
  assert.equal(text(await call("lead", "find_tools", { tools: ["model.check_floor"] })), "No request is in progress, so nothing was done.");
  beginBotTurn("lead", { job_id: null, origin: null, test: true, background: false });
  beginBotTurn("lead", { job_id: null, origin: null, test: true, background: true }, "work");
  beginBotTurn("nopc", { job_id: null, origin: null, test: true, background: false });

  // find_tools: the full description and options of the tools named, a group's tools, or the closest few to some words.
  const found = JSON.parse(text(await call("lead", "find_tools", { tools: ["model.check_floor", "list_routines", "nothing_like_it"] })));
  assert.equal(found.tools[0].tool, "model.check_floor");
  assert.equal(found.tools[0].description, listedTools("model").find((t) => t.name === "check_floor")!.description);
  assert.equal(found.tools[0].options.type, "object");
  assert.equal(found.tools[1].tool, "memory.list_routines");
  assert.match(found.tools[2].not_found, /You have no tool called nothing_like_it here/);
  assert.match(found.run, /use_tool/);
  const group = JSON.parse(text(await call("lead", "find_tools", { group: "shop" }))).group;
  assert.deepEqual(group.tools.map((t: { tool: string }) => t.tool), listedTools("shop").map((t) => `shop.${t.name}`));
  const words = JSON.parse(text(await call("lead", "find_tools", { words: "pantry" }))).found;
  assert.ok(words.some((t: { tool: string }) => t.tool === "home.look_in_pantry"));
  // a name two groups have must say which
  assert.match(JSON.parse(text(await call("lead", "find_tools", { tools: ["search_history"] }))).tools[0].not_found, /memory\.search_history or team\.search_history/);

  // Never past the groups this bot may use here: no PC tools for a bot without them, no other computers on the work lane.
  assert.match(JSON.parse(text(await call("nopc", "find_tools", { tools: ["pc.pc_read"] }))).tools[0].not_found, /no tool called pc\.pc_read/);
  assert.match(text(await call("nopc", "use_tool", { tool: "pc.pc_read", arguments: { path: "C:\\notes.txt" } })), /no tool called pc\.pc_read/);
  assert.match(JSON.parse(text(await call("nopc", "find_tools", { group: "pc" }))).group.not_found, /no group called pc/);
  assert.match(text(await call("lead-work", "use_tool", { tool: "computers.list_computers" })), /no tool called computers\.list_computers/);
  assert.equal(JSON.parse(text(await call("lead", "find_tools", { tools: ["computers.list_computers"] }))).tools[0].tool, "computers.list_computers");

  // use_tool runs the tool itself: its reply, and a wrong argument answered with its own options.
  const ran = await call("lead", "use_tool", { tool: "memory.list_routines" });
  assert.ok(!ran.isError);
  const wrong = await call("lead", "use_tool", { tool: "calc.roof_geometry", arguments: { pitch_deg: "steep" } });
  assert.equal(wrong.isError, true);
  assert.match(text(wrong), /^Please fix this and try again\. .* Its options: \{"type":"object"/);
  assert.equal((await call("lead", "use_tool", {})).isError, true);
  // The safety switch holds both, as any tool.
  level = "walled";
  assert.equal(text(await call("lead", "use_tool", { tool: "memory.list_routines" })), "The safety switch is on (walled), so nothing was done.");
  assert.equal(text(await call("lead", "find_tools", { group: "model" })), "The safety switch is on (walled), so nothing was done.");
  level = "open";
  assert.deepEqual(listedFor("model", "lead", "all"), []);
  assert.deepEqual(listedFor("model", "small", ["team"]), [], "a group the bot does not have lists nothing");
} finally {
  endBotTurn("lead"); endBotTurn("lead", "work"); endBotTurn("nopc");
  await toolbox.close();
}

/* ---------------- the engine's reports: use_tool is reported as the tool itself ---------------- */
assert.deepEqual(unwrapUse("mcp__team__use_tool", { tool: "model.check_floor", arguments: { tag: "F1" } }), { name: "mcp__model__check_floor", input: { tag: "F1" } });
assert.deepEqual(unwrapUse("mcp__team__use_tool", { tool: "list_routines" }), { name: "mcp__memory__list_routines", input: {} });
assert.deepEqual(unwrapUse("mcp__team__use_tool", { tool: "public_web.travel_time", arguments: {} }).name, "mcp__web__travel_time");
assert.deepEqual(unwrapUse("mcp__team__use_tool", { tool: "search_history" }).name, "mcp__team__use_tool", "a name two groups have stays as it was");
assert.deepEqual(unwrapUse("mcp__model__check_floor", { tool: "x" }).name, "mcp__model__check_floor");
const choice = { provider: "anthropic" as const, model: "made-up" };
const call1 = frame("response.output_item.added", { item: { type: "function_call", id: "item-u", call_id: "u", name: "mcp__team__use_tool", arguments: JSON.stringify({ tool: "shop.make_shop_drawing", arguments: { model: "Hall table" } }) } })
  + frame("response.output_item.done", { item: { type: "function_call_output", call_id: "u", output: '{"ok":true}' } });
const responses = new EngineParser(choice).push(call1).filter((e) => e.type === "tool");
assert.deepEqual(responses.map((e) => [e.phase, e.name]), [["start", "mcp__shop__make_shop_drawing"], ["end", "mcp__shop__make_shop_drawing"]]);
assert.deepEqual((responses[0] as { input?: unknown }).input, { model: "Hall table" });

/* ---------------- end to end: a turn that needs a tool not listed up front, on both routes ---------------- */
const guard = { level: () => "open" as const } as never;
const script = frame("response.output_item.added", { item: { type: "function_call", call_id: "f", name: "mcp__team__find_tools", arguments: '{"tools":["model.check_stair"]}' } })
  + frame("response.output_item.done", { item: { type: "function_call_output", call_id: "f", output: '{"tools":[]}' } })
  + frame("response.output_item.added", { item: { type: "function_call", call_id: "u", name: "mcp__team__use_tool", arguments: '{"tool":"model.check_stair","arguments":{"rise":2700}}' } })
  + frame("response.output_item.done", { item: { type: "function_call_output", call_id: "u", output: '{"ok":true}' } })
  + frame("response.output_text.delta", { delta: "Checked." }) + completed("Checked.");
for (const route of ["sessions", "responses"] as const) {
  updateSettings({ "engine.route": route }, "local");
  const bot = createBot({ id: `finder-${route}`, name: "Finder", servers: "all" });
  assert.equal(defersTools(bot.id), true);
  assert.ok(standingFor(bot, true).includes("find_tools names every other tool you have"), "said once in the standing words");
  assert.equal(standingFor(bot, true).split("find_tools names every other tool").length, 2);
  const gateway = await fakeHermes({ script });
  try {
    const events: EngineEvent[] = [];
    await new HermesEngine({ guard, gatewayUrl: () => gateway.url }).run(bot, { text: "Is a 2700 rise all right?", instructions: "", conversation: bot.id, choice: bot.primary }, (e) => events.push(e), new AbortController().signal);
    const tools = events.filter((e): e is Extract<EngineEvent, { type: "tool" }> => e.type === "tool");
    assert.deepEqual(tools.map((e) => [e.phase, e.name]), [["start", "mcp__team__find_tools"], ["end", "mcp__team__find_tools"], ["start", "mcp__model__check_stair"], ["end", "mcp__model__check_stair"]], route);
    assert.deepEqual(tools[2].input, { rise: 2700 });
    assert.ok(events.some((e) => e.type === "done"));
  } finally { await gateway.close(); }
}
/* ---------------- a maker's check, his yes and the make, through use_tool: the tickets hold as before ---------------- */
createBot({ id: "maker-a", name: "Maker A", servers: "all" });
createBot({ id: "maker-b", name: "Maker B", servers: "all" });
const shop = await startToolbox({ host: "127.0.0.1", port: 0, tokenFor: (id) => `key-${id}`, level: () => "open", listing: "core", serversFor: () => "all" });
const use = async (bot: string, tool: string, args: Record<string, unknown>) => {
  const response = await fetch(`${shop.baseUrl}/mcp/${bot}/team`, { method: "POST", headers: { Authorization: `Bearer key-${bot}`, "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name: "use_tool", arguments: { tool, arguments: args } } }) });
  const result = (await response.json()).result;
  const words = text(result);
  return words.startsWith("{") ? JSON.parse(words) : { said: words };
};
try {
  assert.ok(!(await rpc0(shop.baseUrl, "maker-a")).includes("check_cabinet"), "the maker is not listed up front");
  beginBotTurn("maker-a", { job_id: null, origin: null, test: false, background: false });
  beginBotTurn("maker-b", { job_id: null, origin: null, test: false, background: false });
  const cabinet = { kind: "base", width_mm: 600, from: "A made-up sketch", title: "Made-up base" };
  // The model tools' rules are a guide, not standing words (engines/guides.ts): a first use_tool before the guide was
  // read gives the guide and does nothing; find_tools for the group gives it with the tools, once in a turn.
  const standing = standingFor(getBot("maker-a")!, true);
  assert.ok(!standing.includes(MODEL_RULES) && standing.includes("These groups come with a guide, given with find_tools for the group: model, shop, reference, computers."));
  const first = await use("maker-a", "model.check_cabinet", { cabinet });
  assert.ok(first.said.startsWith("Nothing was done yet: the model tools come with a guide that has not been read in this conversation. Read it, then call model.check_cabinet again.\n\n"), first.said?.slice(0, 200));
  assert.ok(first.said.endsWith(GROUP_GUIDES.model) && GROUP_GUIDES.model.startsWith(MODEL_RULES.split("\"Design choices")[0]));
  const guided = async (bot: string, args: unknown) => JSON.parse(text((await (await fetch(`${shop.baseUrl}/mcp/${bot}/team`, { method: "POST", headers: { Authorization: `Bearer key-${bot}`, "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name: "find_tools", arguments: args } }) })).json()).result));
  const fetched = await guided("maker-b", { group: "model" });
  assert.equal(fetched.guides.model, GROUP_GUIDES.model);
  assert.equal((await guided("maker-b", { tools: ["model.make_cabinet"] })).guides.model, "Given earlier in this turn.");
  assert.equal((await guided("maker-b", { tools: ["memory.list_routines"] })).guides, undefined, "no guide for a group without one");
  const checked = await use("maker-a", "model.check_cabinet", { cabinet });
  assert.equal(checked.next, "Wait for his yes, then call make_cabinet with this check and confirmed true.");
  assert.match((await use("maker-a", "model.make_cabinet", { check: checked.item, confirmed: false })).error, /no yes yet/);
  assert.match((await use("maker-b", "model.make_cabinet", { check: checked.item, confirmed: true })).error, /check is absent/, "another bot's ticket");
  const made = await use("maker-a", "model.make_cabinet", { check: checked.item, confirmed: true });
  assert.ok(made.item && !made.error, JSON.stringify(made).slice(0, 300));
  assert.match((await use("maker-a", "model.make_cabinet", { check: checked.item, confirmed: true })).error, /check is absent/, "a ticket is used once");
  // two changes checked; the second made; the first is now stale and refused
  const wider = await use("maker-a", "model.check_cabinet", { item: made.item, changes: [{ action: "set", cabinet: { width_mm: 900 } }] });
  const taller = await use("maker-a", "model.check_cabinet", { item: made.item, changes: [{ action: "set", cabinet: { width_mm: 750 } }] });
  assert.ok(!(await use("maker-a", "model.change_cabinet", { check: taller.item, confirmed: true })).error);
  assert.match((await use("maker-a", "model.change_cabinet", { check: wider.item, confirmed: true })).error, /changed after that table/, "a stale ticket");
} finally { endBotTurn("maker-a"); endBotTurn("maker-b"); await shop.close(); await stopCadEngine(); }

/* ---------------- the way back: tools.listing "all" lists every tool, exactly as before the core listing ---------------- */
assert.equal(getSettings()["tools.listing"], "core", "the core listing unless he changes it");
for (const by of ["phone", "remote", "brain"] as const) assert.throws(() => updateSettings({ "tools.listing": "all" }, by), /Which tools the bots are shown up front can only be changed on the PC\./, by);
assert.throws(() => updateSettings({ "tools.listing": "some" }, "local"), /Bad value/);
const back = createBot({ id: "way-back", name: "Way back", servers: "all" });
const before = { standing: standingFor(back, true), mark: sessionMarks.tools(back), yaml: configYaml(back, {}) };
// the lead's most used tools on real turns are up front: his drawings shown, searched, read and viewed with no find_tools step
assert.deepEqual(listedFor("drawings", back.id, "all").map((t) => t.name), ["search_drawings", "read_sheet", "view_drawing", "show_drawing"]);
assert.ok(before.standing.includes("find_tools names every other tool"));
updateSettings({ "tools.listing": "all" }, "desktop");
assert.equal(toolsListing(), "core", "read once: it takes effect from the next start");
forgetToolsListing(); // as at the next start
assert.equal(toolsListing(), "all");
assert.equal(defersTools(back.id), false);
// the standing words: the same, less the one line about finding tools
const all = standingFor(back, true);
// (and the guided groups' rules back in them, as before the guides: engines/guides.ts)
const plain = (words: string) => { let w = words.split("\n\n").filter((part) => !part.startsWith("Only your most used tools are listed up front.")).join("\n\n"); for (const block of Object.values(GUIDED_BLOCKS).flat()) w = w.replace(`\n\n${block}`, ""); return w.replace(SIZE_RULES, SIZE_STANDING); };
assert.equal(plain(all), plain(before.standing));
for (const block of Object.values(GUIDED_BLOCKS).flat()) { assert.ok(all.includes(block)); assert.ok(!before.standing.includes(block)); }
assert.ok(all.includes(SIZE_RULES) && !before.standing.includes(SIZE_RULES) && before.standing.includes(SIZE_STANDING));
assert.ok(!all.includes("find_tools") && !all.includes("use_tool"));
// the conversations' tools mark: the one it was before the core listing (so conversations begin afresh again)
const oldMark = createHash("sha256").update(JSON.stringify(ALL_SERVERS.slice().sort().map((server) => [server, listedTools(server).map(describeTool)]))).digest("hex").slice(0, 10);
assert.equal(sessionMarks.tools(back), oldMark);
assert.notEqual(before.mark, oldMark);
// the engine's settings change, so it starts again and asks for the tools afresh
assert.ok(configYaml(back, {}).includes("# Tavi's toolbox lists every tool up front (tools.listing: all)"));
assert.ok(!before.yaml.includes("tools.listing"));
// the toolbox, as HQ starts it with the setting: every tool, the same as before, and no finder
const everything = await startToolbox({ host: "127.0.0.1", port: 0, tokenFor: (id) => `key-${id}`, level: () => "open", listing: toolsListing(), serversFor: () => "all" });
try {
  const list = async (server: string) => {
    const response = await fetch(`${everything.baseUrl}/mcp/way-back/${server}`, { method: "POST", headers: { Authorization: "Bearer key-way-back", "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: id++, method: "tools/list" }) });
    return (await response.json()).result.tools;
  };
  for (const server of ALL_SERVERS) assert.equal(JSON.stringify(await list(server)), JSON.stringify(listedTools(server, "way-back").map(describeTool)), server);
  beginBotTurn("way-back", { job_id: null, origin: null, test: true, background: false });
  const response = await fetch(`${everything.baseUrl}/mcp/way-back/team`, { method: "POST", headers: { Authorization: "Bearer key-way-back", "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name: "find_tools", arguments: { group: "model" } } }) });
  assert.equal(text((await response.json()).result), "That tool is not available here, so nothing was done.");
} finally { endBotTurn("way-back"); await everything.close(); }
updateSettings({ "tools.listing": "core" }, "local"); forgetToolsListing();
assert.equal(sessionMarks.tools(back), before.mark);
assert.equal(standingFor(back, true), before.standing);

// No bot is listed a team tool its own checks would refuse (the trim, 18 December 2026): the job card tools only to the
// lead, hand_back never to the lead, a bot's own computer's tools only to a bot with one. Each one listed is still there.
{
  const names = (bot: string) => listedTools("team", bot).map((t) => t.name);
  const lead = createBot({ id: "list-lead", name: "List lead", servers: "all", lead: true });
  const plain = createBot({ id: "list-plain", name: "List plain", servers: ["team"] });
  const own = createBot({ id: "list-own", name: "List own", servers: ["team"], computer: true });
  for (const name of ["draft_job_card", "propose_bot", "change_job_card"]) {
    assert.ok(names(lead.id).includes(name), name); assert.ok(!names(plain.id).includes(name), name); assert.ok(!names(own.id).includes(name), name);
  }
  assert.ok(!names(lead.id).includes("hand_back") && names(plain.id).includes("hand_back"));
  for (const name of ["saved_logins", "ask_for_code", "ask_to_order", "command_settings"]) { assert.ok(names(own.id).includes(name), name); assert.ok(!names(plain.id).includes(name), name); }
  // the lead (here without a computer of its own) is listed every other team tool, and a computer adds only its own four
  for (const name of listedTools("team").map((t) => t.name).filter((n) => !["hand_back", "saved_logins", "ask_for_code", "ask_to_order", "command_settings"].includes(n))) assert.ok(names(lead.id).includes(name), name);
  assert.deepEqual(names(own.id).filter((n) => !["saved_logins", "ask_for_code", "ask_to_order", "command_settings"].includes(n)), names(plain.id));
  // what a bot is listed is part of its conversations' tools mark: a bot whose role changes starts afresh
  assert.notEqual(sessionMarks.tools(plain), sessionMarks.tools(own));
}

// A specialist with only the team's tools is told nothing about finding them.
const narrow = createBot({ id: "narrow-finder", name: "Narrow", servers: ["team"] });
assert.equal(defersTools(narrow.id), false);
assert.ok(!standingFor(narrow, true).includes("find_tools"));
console.log("tool finder: the core listed up front, every tool in one step, never past the bot's groups, use_tool reported as the tool");

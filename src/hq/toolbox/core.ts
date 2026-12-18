// What a bot is shown of its tools up front, and the way to the rest (the harness audit, third build, 11 December 2026).
//
// The lead's engine sent every one of its 284 tools, name, description and options, with every step: about 230,000
// of the roughly 300,000 tokens each step read before a word of the conversation. Now a bot with more than a small set
// is listed only its most used tools, plus find_tools (any of its tools' full description and options, by name, group
// or words, with every name listed by group in its own description) and use_tool (runs one, through runTool: the same
// safety switch, open request, options check, group and lane, approvals and tickets as calling it directly). Nothing
// a bot may use is taken away and nothing is added: find_tools and use_tool reach only the groups this bot may use on
// this lane (the same list the toolbox's addresses are checked against), so the PC tools stay behind their own switch.
// Nothing inside the engine changes; its own tool search (which would defer every tool, the core too) stays off.
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { audit } from "../../store/log.js";
import { getSettings } from "../../store/settings.js";
import { getBot, botGroups } from "../bots.js";
import { ALL_SERVERS, describeTool, listedTools, listingRole, type ToolboxTool } from "./tools.js";
import { NO_TURN, refused, runTool, switchedOff, type SafetyLevel, type ToolResult } from "./calls.js";
import { botTurn } from "./turns.js";
import type { TurnLane } from "./lanes.js";
import { FIND_TOOLS, USE_TOOL, setToolHomes, toolAddress } from "./unwrap.js";
import { GROUP_GUIDES, guidedGroup, guideGiven, guideInTurn, noteGuide } from "../engines/guides.js";

/** The tools listed up front in each group a bot has: the ones used on most turns, and the PC switch's own two. */
export const CORE_TOOLS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  memory: ["remember", "recall", "update_profile", "forget", "search_history"],
  team: ["list_team", "ask_bot", "hand_over", "job_status", "stop_job", "hand_back", "ask_owner", "report_problem"],
  actions: ["start_work", "update_work", "progress", "request_action", "cancel_task"],
  // mark_photo up front: a bot with a photo in front of it said it had no way to mark one (18 December 2026)
  show: ["show_answer", "show_list", "show_table", "show_note", "mark_photo"],
  web: ["search", "read"],
  calc: ["calculate"],
  files: ["list_files", "search_files", "read_file"],
  // the lead's most used tools on real turns (9 and 10 December): showing, searching and viewing his drawings
  drawings: ["search_drawings", "read_sheet", "view_drawing", "show_drawing"],
  home: ["look_in_pantry", "change_pantry"],
  pc: ["pc_access", "pc_ask_for_access"],
});

/** One line for each group, always in find_tools' description. */
export const GROUP_SUMMARY: Readonly<Record<string, string>> = Object.freeze({
  site: "drafting an email for him to send",
  mail: "his email accounts: list, search, read",
  memory: "your notebook: remembering, his profile, commitments, routines, notification rules, history",
  drawings: "drawing sets he has loaded: sheets, search, read, view, schedules, a plan he taps through for each item's details (saved as a PDF), bringing a drawing in, copying a drawing's original to your computer",
  actions: "doing things: actions needing his tap, website jobs in the browser, longer work and its progress",
  show: "showing things on his screen: answers, lists, tables, notes, pages, newsletters, the sketch pad, pins, a photo marked where something is; a file you made on your computer, a page or tool you built there put in Tavi to open, a screenshot of your computer",
  files: "his files: list, search, read, view; Word files, spreadsheets, typing up recordings",
  reference: "his reference books and makers' guides: find, read, show; design rules, editions",
  calc: "calculators: arithmetic, roof geometry, set-out, stairs, quantities, movement, shelves",
  model: "3D models: check, make and change walls, roofs, floors, ceilings, decks, stairs, pergolas, lattices, cabinets and runs; arrangements, cut lists, labels, cutting layouts, joints, showing, saving",
  shop: "shop drawings from a model: make, look at, show, dimensions, notes, status, export",
  computers: "his other computers, through their helper: folders, find, read, bring a file over",
  brainlink: "the Brain link: status, jobs, gates, results",
  team: "the team: bots, job cards, hand-overs, questions, engines, finds, looks, logins, saved ways, watches, problems, call settings",
  web: "the public web: search, read a page, travel time, X posts",
  home: "home: the pantry, the grocery trolley, reviews and orders",
  connections: "the services he connected and their tools",
  body: "health and training: checks, food, weight, measurements, workouts, routines, the watch, scans, exports",
  pc: "his PC, only while he has opened access: files, commands, his screen, mouse and keyboard, sending him a screenshot",
});

let listing: "core" | "all" | null = null;
/** The tools.listing setting, read once (when Tavi starts) and kept, so the toolbox, the standing words and the
 *  conversations' tools mark agree until the next start. "all" is every tool listed up front, exactly as before. */
export const toolsListing = (): "core" | "all" => listing ??= getSettings()["tools.listing"] === "all" ? "all" : "core";
/** Tests only: read the setting again. */
export function forgetToolsListing() { listing = null; }

/** A bot whose tools all come to no more than this many characters (a small specialist) is listed every one. */
export const UP_FRONT_CHARS = 40_000;

/** The groups a bot may use at one address: as the toolbox checks them, with the team group every bot has. */
export function serverSet(servers: readonly string[] | "all"): string[] {
  return servers === "all" ? [...ALL_SERVERS] : ALL_SERVERS.filter((s) => s === "team" || servers.includes(s));
}

const sizes = new Map<string, number>();
const sizeOf = (server: string, bot: string) => {
  const key = `${server}|${server === "team" ? `${bot}|${listingRole(bot)}` : ""}`;
  let size = sizes.get(key);
  if (size === undefined) sizes.set(key, (size = listedTools(server, bot).reduce((n, t) => n + JSON.stringify(describeTool(t)).length, 0)));
  return size;
};
/**
 * Whether this bot is listed only its core tools. Decided on the bot's own groups (its chat lane), so its chat and
 * work lanes and its standing words agree; a bot the app does not know (tests) is decided on the groups given.
 */
export function defersTools(bot: string, servers: readonly string[] | "all" = "all"): boolean {
  if (toolsListing() === "all") return false;
  const known = getBot(bot);
  const set = serverSet(known ? botGroups(known) : servers);
  return set.reduce((n, s) => n + sizeOf(s, bot), 0) > UP_FRONT_CHARS;
}

const finderShape = {
  tools: z.array(z.string().trim().min(1).max(80)).max(12).optional().describe('Tool names as listed below ("model.check_floor"), up to 12: each comes with its full description and options'),
  group: z.string().trim().max(40).optional().describe("A group's name: its tools, each with the first sentence of its description"),
  words: z.string().trim().max(200).optional().describe("Words to look for in tool names and descriptions: the closest few, in full"),
};
const useShape = {
  tool: z.string().trim().min(1).max(80).describe('The tool as find_tools names it ("model.check_floor")'),
  arguments: z.record(z.string(), z.unknown()).optional().describe("Its arguments, as its options say"),
};

/** find_tools and use_tool, with this bot's own tools not listed up front named by group in find_tools' description. */
function finderTools(bot: string, set: readonly string[]): ToolboxTool[] {
  const groups = set.map((server) => {
    const core = CORE_TOOLS[server] ?? [];
    const rest = listedTools(server, bot).map((t) => t.name).filter((n) => !core.includes(n));
    // (each group's line of what it is for comes with find_tools' answer, not in this description on every step)
    return rest.length ? `${server}: ${rest.join(", ")}` : "";
  }).filter(Boolean);
  const unused = async () => refused("That tool is not available here, so nothing was done.");
  return [
    tool(FIND_TOOLS, "Your tools not listed up front, by group. Call this with the names you need (as group.name) for each one's " +
      "full description and options, then run it with use_tool. Ask for a group, or give words, when you are not sure of the name.\n" +
      groups.join("\n"), finderShape, unused),
    tool(USE_TOOL, "Runs one of your tools that is not listed up front, by the name find_tools gives it, with its arguments. " +
      "It is the tool itself: the same checks, approvals and replies as calling it directly.", useShape, unused),
  ] as unknown as ToolboxTool[];
}

const listings = new Map<string, ToolboxTool[]>();
/** What the toolbox lists for one group at one address. */
export function listedFor(server: string, bot: string, servers: readonly string[] | "all"): ToolboxTool[] {
  const set = serverSet(servers);
  if (!set.includes(server)) return [];
  if (!defersTools(bot, servers)) return listedTools(server, bot);
  const key = `${server}|${bot}|${listingRole(bot)}|${set.join(",")}`;
  let listed = listings.get(key);
  if (!listed) {
    const core = CORE_TOOLS[server] ?? [];
    listed = listedTools(server, bot).filter((t) => core.includes(t.name));
    if (server === "team") listed = [...listed, ...finderTools(bot, set)];
    listings.set(key, listed);
  }
  return listed;
}

// Where each tool lives, for a bare name in use_tool and in the engine's reports (unwrap.ts).
setToolHomes(() => {
  const homes = new Map<string, string | null>();
  for (const server of ALL_SERVERS) for (const t of listedTools(server)) homes.set(t.name, homes.has(t.name) && homes.get(t.name) !== server ? null : server);
  return homes;
});

const reply = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] }) as ToolResult;
const firstSentence = (text: string) => (/^[\s\S]*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text).slice(0, 240);
const qualified = (server: string, name: string) => `${server}.${name}`;

/** One tool by name among the groups given: its group and tool, or why not. */
function resolve(bot: string, set: readonly string[], asked: string): { server: string; tool: ToolboxTool } | { why: string } {
  const text = asked.trim().replace(/^mcp__(\w+?)__/, "$1.");
  const dot = text.indexOf(".");
  const named = dot > 0 ? [toolAddress(text)].filter((a) => a !== null) : set.map((server) => ({ server, name: text }));
  const found = named.flatMap((a) => set.includes(a.server) ? listedTools(a.server, bot).filter((t) => t.name === a.name).map((t) => ({ server: a.server, tool: t })) : []);
  if (found.length === 1) return found[0];
  if (found.length > 1) return { why: `Two groups have a tool called ${text}: say ${found.map((f) => qualified(f.server, f.tool.name)).join(" or ")}. Nothing was done.` };
  return { why: `You have no tool called ${text} here, so nothing was done. find_tools names every tool you have.` };
}

/** find_tools and use_tool, answered by the toolbox for one bot at one address (server.ts). */
export async function runFinder(bot: string, lane: TurnLane, servers: readonly string[] | "all", name: string, args: unknown, level: () => SafetyLevel): Promise<ToolResult> {
  const before = level();
  if (before !== "open") return switchedOff(before);
  const ctx = botTurn(bot, lane);
  if (!ctx) return refused(NO_TURN);
  const set = serverSet(servers);
  const guides = getBot(bot)?.engine === "hermes";
  if (name === USE_TOOL) {
    const parsed = z.object(useShape).safeParse(args ?? {});
    if (!parsed.success) return refused("Please fix this and try again. Give tool, the name find_tools gives it, and its arguments.");
    const found = resolve(bot, set, parsed.data.tool);
    if ("why" in found) return refused(found.why);
    // A tool whose group has a guide (engines/guides.ts), before the guide has been read in this conversation: the guide,
    // and nothing done yet, so the rules for those tools are read before the first of them is used.
    if (guides && guidedGroup(found.server) && !guideGiven(bot, lane, ctx.turn, found.server)) {
      noteGuide(bot, lane, ctx.turn, found.server);
      return refused(`Nothing was done yet: the ${found.server} tools come with a guide that has not been read in this conversation. Read it, then call ${qualified(found.server, found.tool.name)} again.\n\n${GROUP_GUIDES[found.server]}`);
    }
    const result = await runTool(bot, found.server, found.tool.name, parsed.data.arguments ?? {}, level, lane);
    // A wrong argument is answered with the tool's own options, so the next try can be right.
    const text = result.isError ? (result as { content?: { text?: string }[] }).content?.[0]?.text ?? "" : "";
    if (text.startsWith("Please fix this and try again.")) return refused(`${text} Its options: ${JSON.stringify(describeTool(found.tool).inputSchema)}`.slice(0, 20_000));
    return result;
  }
  const started = Date.now();
  const parsed = z.object(finderShape).safeParse(args ?? {});
  let result: ToolResult;
  if (!parsed.success) result = refused("Please fix this and try again. Give tools (names), a group, or words.");
  else {
    const { tools = [], group, words } = parsed.data;
    const full = (server: string, t: ToolboxTool) => { const d = describeTool(t); return { tool: qualified(server, t.name), description: d.description, options: d.inputSchema }; };
    const out: Record<string, unknown> = {};
    if (tools.length) out.tools = tools.map((asked) => { const found = resolve(bot, set, asked); return "why" in found ? { tool: asked, not_found: found.why } : full(found.server, found.tool); });
    if (group) {
      const server = group.trim().toLowerCase().replace(/^notebook$/, "memory").replace(/^public_web$/, "web");
      out.group = set.includes(server) ? { group: server, about: GROUP_SUMMARY[server] ?? server, tools: listedTools(server, bot).map((t) => ({ tool: qualified(server, t.name), about: firstSentence(t.description) })) }
        : { group, not_found: `You have no group called ${group}. Yours: ${set.join(", ")}.` };
    }
    if (words) {
      const terms = words.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
      const scored = set.flatMap((server) => listedTools(server, bot).map((t) => {
        const name = t.name.toLowerCase(), about = t.description.toLowerCase();
        return { server, t, score: terms.reduce((n, w) => n + (name.includes(w) ? 3 : 0) + (about.includes(w) ? 1 : 0), 0) };
      })).filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, 4);
      out.found = scored.length ? scored.map((s) => full(s.server, s.t)) : `Nothing matched those words. Your groups: ${set.join(", ")}.`;
    }
    if (!tools.length && !group && !words) out.groups = set.map((server) => ({ group: server, about: GROUP_SUMMARY[server] ?? server }));
    // The guide of each guided group in the answer (engines/guides.ts), once in a turn.
    const named = [...(out.tools as { tool: string; not_found?: string }[] | undefined ?? []).filter((t) => !t.not_found).map((t) => t.tool.split(".")[0]), ...(set.includes(String((out.group as { group?: string } | undefined)?.group)) ? [String((out.group as { group: string }).group)] : []),
      ...(Array.isArray(out.found) ? (out.found as { tool: string }[]).map((t) => t.tool.split(".")[0]) : [])];
    const guided = guides ? [...new Set(named)].filter((server) => set.includes(server) && guidedGroup(server)) : [];
    if (guided.length) {
      out.guides = Object.fromEntries(guided.map((server) => [server, guideInTurn(ctx.turn, server) ? "Given earlier in this turn." : GROUP_GUIDES[server]]));
      for (const server of guided) noteGuide(bot, lane, ctx.turn, server);
    }
    out.run = 'Run one with use_tool: {"tool": "group.name", "arguments": {...}}.';
    result = reply(out);
  }
  if (!ctx.test) audit(`bot:${bot}` as Parameters<typeof audit>[0], "tool", `mcp__team__${FIND_TOOLS}`, { ok: !result.isError, ms: Date.now() - started });
  return result;
}

/** A word for what the toolbox lists, so a conversation begun on the other listing starts fresh (engines/sessions.ts).
 *  Empty with every tool listed, which leaves the mark as it was before the core listing. */
export const listingMark = () => toolsListing() === "core" ? JSON.stringify({ core: CORE_TOOLS, upFront: UP_FRONT_CHARS }) : "";

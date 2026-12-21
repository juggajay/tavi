import { createHash } from "node:crypto";
import { connectionTools } from "../../connections/tools.js";
import { waysTools } from "./ways.js";
import { routeTools } from "../engines/route-tool.js";
import { watchTools } from "./watches.js";
import { z } from "zod";
import "./registerWeb.js";
import { siteTools } from "../../brain/demoTools.js";
import { mailTools } from "../../brain/mailTools.js";
import { memoryTools } from "../../brain/memoryTools.js";
import { drawingTools } from "../../brain/drawingTools.js";
import { actionTools } from "../../brain/actionTools.js";
import { showTools } from "../../brain/showTools.js";
import { fileTools } from "../../brain/fileTools.js";
import { referenceTools } from "../../brain/referenceTools.js";
import { calcTools } from "../../brain/calcTools.js";
import { modelTools } from "../../brain/modelTools.js";
import { shopTools } from "../../brain/shopTools.js";
import { computerTools } from "../../brain/computerTools.js";
import { brainLinkTools } from "../../brainlink/tools.js";
import { newTurnCtx, type TurnCtx } from "../../brain/turn.js";
import { teamTools } from "../team/index.js";
import { getBot } from "../bots.js";
import { webTools } from "./web.js";
import { findsTools } from "../finds/tools.js";
import { lookTools } from "./looks.js";
import { homeTools } from "./home.js";
import { loginTools } from "./logins.js";
import { shopOrderTools } from "./shopOrders.js";
import { travelTools } from "../../brain/travelTools.js";
import { xTools } from "./x.js";
import { bringInTools } from "./bringIn.js";
import { sendDrawingTools } from "./sendDrawing.js";
import { ownComputerTools } from "./ownComputer.js";
import { bodyTools } from "./body.js";
import { trainingTools } from "./training.js";
import { progressTools } from "./progress.js";
import { bodyWatchTools } from "./body-watch.js";
import { eatingTools } from "./eating.js";
import { bodyMeasureTools } from "./body-measure.js";
import { pcTools } from "../pc/index.js";
import { problemTools } from "./problems.js";
import { callSettingsTools } from "./callSettings.js";
import { commandSettingsTools } from "./commandSettings.js";
import { voicesTools } from "./voices.js";

const factories = {
  site: siteTools,
  mail: mailTools,
  memory: memoryTools,
  drawings: (ctx: TurnCtx) => [...drawingTools(ctx), ...bringInTools(ctx), ...sendDrawingTools(ctx)],
  actions: actionTools,
  show: (ctx: TurnCtx) => [...showTools(ctx), ...ownComputerTools(ctx)],
  files: fileTools,
  reference: referenceTools,
  calc: calcTools,
  model: modelTools,
  shop: shopTools,
  computers: computerTools,
  brainlink: brainLinkTools,
  team: (ctx: TurnCtx) => [...teamTools(ctx), ...findsTools(ctx), ...lookTools(ctx), ...loginTools(ctx), ...shopOrderTools(ctx), ...waysTools(ctx), ...watchTools(ctx), ...routeTools(ctx), ...problemTools(ctx), ...callSettingsTools(ctx), ...commandSettingsTools(ctx), ...voicesTools(ctx)],
  web: (ctx: TurnCtx) => [...webTools(ctx), ...travelTools(ctx), ...xTools(ctx)],
  home: homeTools,
  connections: connectionTools,
  body: (ctx: TurnCtx) => [...bodyTools(ctx), ...trainingTools(ctx), ...progressTools(ctx), ...bodyWatchTools(ctx), ...eatingTools(ctx), ...bodyMeasureTools(ctx)],
  pc: pcTools,
};

export const ALL_SERVERS = Object.freeze(Object.keys(factories));
export type ServerName = keyof typeof factories;
export type ToolboxTool = ReturnType<typeof calcTools>[number];
const cache = new WeakMap<TurnCtx, Map<string, ToolboxTool[]>>();

export function toolsFor(ctx: TurnCtx, server: string): ToolboxTool[] {
  if (!Object.hasOwn(factories, server)) return [];
  let servers = cache.get(ctx);
  if (!servers) cache.set(ctx, (servers = new Map()));
  let tools = servers.get(server);
  if (!tools) servers.set(server, (tools = factories[server as ServerName](ctx)));
  return tools;
}

/** A tool that came into being during this turn: the turn's own list was made when the turn began, and some tools exist
 *  only once something is true (the lead's other shared workspace tools, once he is in a workspace). So "make a
 *  workspace and invite Ben" in one request found the invite tool listed and then refused as not there (first real use,
 *  21 December 2026). A fresh list is made and only the tool asked for is taken from it and kept; every tool the turn
 *  already had stays the very one it was, with whatever it has counted so far. */
export function lateTool(ctx: TurnCtx, server: string, name: string): ToolboxTool | undefined {
  if (!Object.hasOwn(factories, server)) return undefined;
  const mine = toolsFor(ctx, server);
  if (mine.some((t) => t.name === name)) return undefined;
  const found = factories[server as ServerName](ctx).find((t) => t.name === name);
  if (found) mine.push(found);
  return found;
}

// Listing tools does not need a live request. These handlers are never called.
const listingCtx = newTurnCtx();
listingCtx.test = true;
listingCtx.turn.persist = false;
export const listedTools = (server: string, bot?: string) => {
  if (server !== "team" || !bot) return toolsFor(listingCtx, server);
  const ctx = newTurnCtx(); ctx.bot = bot; ctx.test = true; ctx.turn.persist = false;
  const me = getBot(bot);
  return [...teamTools(ctx), ...findsTools(ctx), ...lookTools(ctx), ...loginTools(ctx), ...shopOrderTools(ctx), ...waysTools(ctx), ...watchTools(ctx), ...routeTools(ctx), ...problemTools(ctx), ...callSettingsTools(ctx), ...commandSettingsTools(ctx), ...voicesTools(ctx)]
    .filter((t) => !me || !(me.lead ? NOT_LEAD : LEAD_ONLY).includes(t.name) && (me.computer || !OWN_COMPUTER.includes(t.name)));
};
/** Team tools a bot could never use are not listed to it (the trim, 18 December 2026): the job card tools only the lead
 *  may use, hand_back that the lead never may, and the tools for a bot's own computer to a bot without one. Each still
 *  refuses by itself, with its reason, if it is ever called. */
const LEAD_ONLY = ["draft_job_card", "propose_bot", "change_job_card"], NOT_LEAD = ["hand_back"], OWN_COMPUTER = ["saved_logins", "ask_for_code", "ask_to_order", "command_settings"];
/** What decides which team tools a bot is listed, as one word (in the caches and the conversations' tools mark). */
export const listingRole = (bot?: string) => { const me = bot ? getBot(bot) : null; return me ? `${me.lead ? "lead" : "specialist"}${me.computer ? "+computer" : ""}` : ""; };
export const toolNames = (server: string): string[] => listedTools(server).map((t) => t.name);

/** Some tools give a list of fields; others already wrap their fields in an object. */
export function argumentSchema(shape: z.ZodRawShape | z.ZodObject): z.ZodObject {
  return shape instanceof z.ZodObject ? shape : z.object(shape);
}

export function describeTool(tool: ToolboxTool) {
  const { $schema: _schema, ...inputSchema } = z.toJSONSchema(argumentSchema(tool.inputSchema));
  return { name: tool.name, description: tool.description, inputSchema };
}

const marks = new Map<string, string>();
/**
 * One short word for everything a bot is told about its tools: their names, descriptions and options. The engine
 * fixes a conversation's tools when the conversation begins, so a bot went on being shown a tool's old options after
 * the tool had changed (it was told a search had no dates when it had). A conversation is kept to the word it began
 * with (see engines/sessions.ts), so changed tools start a fresh one that carries the recent words over.
 */
export function toolsMark(servers: readonly string[], bot?: string, listing = ""): string {
  const names = [...new Set(servers)].sort(), key = names.join(",") + "|" + (bot ?? "") + "|" + listing;
  let mark = marks.get(key);
  if (!mark) {
    const told = names.map((server) => [server, listedTools(server, bot).map(describeTool)]);
    marks.set(key, (mark = createHash("sha256").update(JSON.stringify(told) + listing).digest("hex").slice(0, 10)));
  }
  return mark;
}

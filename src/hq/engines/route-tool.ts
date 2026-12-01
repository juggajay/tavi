import { tool } from "@anthropic-ai/claude-agent-sdk";
import { getSettings } from "../../store/settings.js";
import { getBot } from "../bots.js";
import type { TurnCtx } from "../../brain/turn.js";

export function routeTools(ctx: TurnCtx) {
  if (!getBot(ctx.turn.bot ?? ctx.bot ?? "")?.lead) return [];
  return [tool("engine_route", "Read which turn route is in use. Only the owner can change it in settings on the PC.", {}, async () => ({ content: [{ type: "text" as const, text: JSON.stringify({ route: getSettings()["engine.route"] }) }] }))];
}

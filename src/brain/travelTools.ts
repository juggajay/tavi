import { createSdkMcpServer, tool, type SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import { TRAVEL, travelTime } from "../travel/service.js";
import type { TurnCtx } from "./turn.js";

export function travelTools(ctx: TurnCtx) {
  return [tool("travel_time", "Driving time and distance, with up to eight stops and optional best order, leave_at or arrive_at. Only on an owner's asked turn. Send only addresses in this request to the selected routing service; never send them to search. No service is set by default. Shows one answer card.", TRAVEL.shape, async a => {
    try { return { content: [{ type: "text" as const, text: JSON.stringify(await travelTime(ctx, a)) }] }; }
    catch (e) { return { isError: true, content: [{ type: "text" as const, text: e instanceof Error ? e.message : "The travel look-up could not finish." }] }; }
  })];
}
// The brain's own "web" server. It also carries the other web-group tools it is given (X search), as the toolbox does.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const makeTravelServer = (ctx: TurnCtx, more: SdkMcpToolDefinition<any>[] = []) => createSdkMcpServer({ name: "web", version: "0.1.0", tools: [...travelTools(ctx), ...more] });

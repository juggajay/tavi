// Whether commands on a bot's own computer wait for his OK in his own requests (11 December 2026): "When I ask Pebble to
// do something there's too many things in the way ... I'm just going to click yes anyway." Off by default: his own
// request runs them with no card (hq/engines/approvals.ts). On ("ask me each time") brings the cards back. A bot may turn
// the asking on whenever he asks; only his own request turns it off again, by the rule call_settings uses.
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TurnCtx } from "../../brain/turn.js";
import { getSettings, updateSettings } from "../../store/settings.js";
import { ownerRequested } from "../turns/requester.js";

const reply = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const current = () => ({ ask_each_time: getSettings()["commands.ask_each_time"] });

/** Only his own request may make the asking looser: not a routine, a quiet look, a message from another bot or the
 *  system, work none of those started, or a turn that has read words from outside (the call_settings rule). */
export const mayLoosen = (ctx: TurnCtx) => !ctx.test && !ctx.background && !ctx.unasked && !ctx.external.size && ownerRequested(ctx.turn.job_id) === true;

export function commandSettingsTools(ctx: TurnCtx) {
  return [
    tool("command_settings", "Read or change whether commands on your own computer wait for the owner's OK in his own requests, only when he asks. ask_each_time off (the default): in his own request, or work he asked for, a command on your own computer runs with no permission card. On: each such command waits for his tap on a card, as before (\"ask me each time\", \"check with me before you run things\"). Off again only when he asks himself (\"stop asking me\"). Work he did not ask for is refused either way. Give no value to read it.", {
      ask_each_time: z.boolean().optional(),
    }, async (args) => {
      if (args.ask_each_time === undefined) return reply(current());
      if (ctx.test) return reply({ ...current(), note: "Test run: no settings changed." });
      if (args.ask_each_time === false && getSettings()["commands.ask_each_time"] && !mayLoosen(ctx))
        return reply({ ...current(), error: "Only the owner's own request can stop the asking. It stays on; he can say \"stop asking me\" himself." });
      updateSettings({ "commands.ask_each_time": args.ask_each_time }, "brain");
      return reply({ ...current(), note: args.ask_each_time ? "Changed. Each command on your own computer in his requests now waits for his tap." : "Changed. In his own requests, commands on your own computer run with no card." });
    }),
  ];
}

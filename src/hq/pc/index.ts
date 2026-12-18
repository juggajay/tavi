// The pc tool group: the switch's own tools (here), then the look and change tools, commands and hands. Always listed for
// a bot with the group, and refusing while access is closed: tools that came and went would need the shared engine
// restarted and a fresh conversation each time, and a bot that cannot see them cannot tell him what to open.
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx } from "../../brain/turn.js";
import { ownersOwnRequest, startedBeforeOwnerAsked } from "../toolbox/turns.js";
import type { Level, PcTools } from "./contract.js";
import { pcSwitch, type AskEnd } from "./access.js";
import { CLOSED_RULES, NOT_HIS, OLD_WORK, openWhat, timeLeft } from "./words.js";
import { whereShown } from "../needs.js";
import { whereWords } from "../../shared/needs.js";
import { pcFileTools } from "./files/index.js";
import { pcRunTools } from "./run/index.js";
import { pcHands } from "./cua/index.js";

const reply = (status: string, isError = false) => ({ isError, content: [{ type: "text" as const, text: JSON.stringify({ status }) }] });
/** "42 min left: all of it (files, commands, ...)". He opens all of it; a lower level is only possible from code. */
const openFor = (level: Level, until: number | null, finishing = false) => `${finishing ? "only to finish the task you were doing when its time ran out" : timeLeft(until, pcSwitch()?.now() ?? Date.now(), "bot")}: ${openWhat(level)}`;
/** Every ask is for all of it: he opens access whole or not at all. */
const ALL: Level = 3;

function switchTools(ctx: TurnCtx) {
  return testSafe(ctx, [
    tool(
      "pc_access",
      "Whether the owner has opened access to his PC for you, and for how long. Access opens only with his PIN, for one " +
        "bot at a time. close: true closes it now: do that when the job he asked for is done, or when he says so.",
      { close: z.boolean().optional().describe("true closes access to his PC now") },
      async (a) => {
        const s = pcSwitch(), g = s?.current() ?? null;
        const mine = g && g.bot === ctx.bot ? g : null;
        if (a.close) {
          if (ctx.test) return reply("(test run: nothing was changed) This would have closed access to his PC.");
          if (!s || !mine) return reply("Access to his PC is already closed for you.");
          s.close("bot");
          return reply("Closed. Access to his PC is closed now. Tell him in a few words.");
        }
        if (!mine) return reply(`Access to his PC is closed for you. ${CLOSED_RULES}`);
        // (where Hand back is up for him, so a bot never says it is in front of him when no app has it up)
        const back = whereWords(whereShown(`hands-${mine.id}`));
        const took = s!.hands.ownerHasControl ? ` He has taken the mouse and keyboard: stop, say where you were, and wait. ${back ? `Hand back is up ${back} now.` : "No app of his has Hand back up yet; it appears when he opens Tavi."}` : "";
        return reply(`Access to his PC is open for you, ${openFor(mine.level, mine.until, mine.finishing)}. He opened it with his PIN, for what he asks in his own messages.${took}`);
      },
    ),
    tool(
      "pc_ask_for_access",
      "Ask the owner to open access to his PC for you, when he asked for something there and access is closed. Access is " +
        "all or nothing: he opens all of it (files, commands, his screen, mouse and keyboard) or none, so there is nothing " +
        "to choose; just say why in one plain sentence he will read. It shows on his screens with Open and No, and waits up " +
        "to five minutes for his answer. Only in a request he made himself; never on a routine or a quiet look.",
      {
        level: z.number().int().min(1).max(3).optional().describe("Not needed: he opens all of it whatever this says"),
        minutes: z.union([z.literal(15), z.literal(60)]).optional().describe("How long: 15 or 60 minutes (he can choose otherwise)"),
        why: z.string().min(1).max(300).describe("What you need it for, in his words where you can"),
      },
      async (a) => {
        const s = pcSwitch();
        if (!s) return reply("Access to his PC cannot be asked for just now. Nothing was done.", true);
        if (!ctx.bot || !ownersOwnRequest(ctx)) return reply(startedBeforeOwnerAsked(ctx) ? OLD_WORK : NOT_HIS, true);
        const g = s.current();
        if (g && g.bot === ctx.bot && g.level >= ALL) return reply(`Access is already open for you, ${openFor(g.level, g.until, g.finishing)}. Go ahead with what he asked.`);
        ctx.note?.("Waiting for him to open access to the PC");
        const end: AskEnd = await s.ask(ctx, { level: ALL, minutes: a.minutes ?? 15, why: a.why });
        if (end === "opened") {
          const now = s.current();
          if (now && now.bot === ctx.bot) return now.level >= ALL
            ? reply(`He opened access for you, ${openFor(now.level, now.until)}. Carry on with what he asked.`)
            : reply(`He opened access for you, ${openFor(now.level, now.until)}. Do only what that allows, and tell him what needs more.`);
          return reply("Access opened and closed again before you could use it. Nothing was done. Tell him.", true);
        }
        // Whether the ask was ever up on an app of his: a bot never says he saw it when no app had it up.
        const seen = s.askWasShown() ? "" : " No app of his had the ask up, so it was never in front of him.";
        const why: Record<Exclude<AskEnd, "opened">, string> = {
          declined: "He said no, so his PC stays closed. Nothing was done. Tell him plainly what you could not do.",
          timeout: `He did not answer within five minutes, so his PC stays closed. Nothing was done.${seen} Tell him what you need; he can open access from the shield on either app.`,
          "moved-on": "He sent you a new message while the ask was waiting, so it closed. He did not say no, and his PC stays closed. Nothing was done. His new message comes next; he can ask for it again.",
          spoken: "On the call he said no, or asked for something else, while the ask was waiting, so it closed and his PC stays closed. Nothing was done. His words come next.",
          replaced: "Another ask took its place before he answered. Nothing was done.",
          ended: "This request ended before he answered. Nothing was done.",
          safety: "The safety switch was used while he was being asked, so his PC stays closed. Only he can switch it back on. Nothing was done.",
        };
        return reply(why[end], true);
      },
    ),
  ], ["pc_access"]);
}

export const pcTools: PcTools = (ctx) => [...switchTools(ctx), ...pcFileTools(ctx), ...pcRunTools(ctx), ...pcHands(ctx)];

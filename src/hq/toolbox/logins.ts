import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx } from "../../brain/turn.js";
import { ownerRequested } from "../turns/requester.js";
import { showLogins } from "../../logins/cards.js";
import { botLogins } from "../../logins/service.js";
import { siteOrigin } from "../../logins/shape.js";

export function loginTools(ctx: TurnCtx) {
  return testSafe(ctx, [tool("saved_logins", "Open Saved logins on the owner's screen. Optional site and label open Add for your bot. Returns only your saved labels and sites. Never pass a password or identifier. Wait for the owner to save the login. Only on a turn the owner asked for.", {
    site: z.string().max(2000).optional(), label: z.string().min(1).max(80).regex(/^[^\r\n\0]+$/).optional(),
  }, async args => {
    const reply = (value: unknown, isError = false) => ({ isError, content: [{ type: "text" as const, text: JSON.stringify(value) }] });
    if (ctx.background || ctx.turn.background || ownerRequested(ctx.turn.job_id) !== true) return reply({ error: "Wait for the owner to ask before opening Saved logins." }, true);
    try {
      const bot = ctx.turn.bot ?? ctx.bot ?? "";
      const site = args.site === undefined ? undefined : siteOrigin(args.site);
      const saved = ctx.test ? [] : await botLogins(bot);
      showLogins(ctx, { bot, site, label: args.label });
      return reply({ logins: saved, message: "Saved logins is open. Waiting for your choice." });
    } catch { return reply({ error: "Saved logins could not open. Choose a bot with a computer and a secure site address, and check the safety switch." }, true); }
  })], ["saved_logins"]);
}

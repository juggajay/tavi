// An order at a shop other than his chosen grocery shop (18 December 2026). The page hold (hq/holds/page-hold.ts) holds a
// bot's press of a shop's own order button; ask_to_order puts one Approve card on his screen, the same kind of card as
// every other, saying which shop and what is being ordered as far as the page showed it. His tap lets one press of that
// button through, on that shop only, within a few minutes. His own words "order it" are not the yes: the card is, as for
// every order and every spend. Never covered by a yes for the whole task.
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx } from "../../brain/turn.js";
import { registerOperation, requestOperationApproval } from "../../broker/broker.js";
import { getBot } from "../bots.js";
import { getSettings } from "../../store/settings.js";
import { lastHeldPress } from "../holds/page-hold.js";
import { openOrderPass, shopHost, onShop, ORDER_PASS_MS } from "../holds/passes.js";

export const OPERATION = "browser.order";
const minutes = Math.round(ORDER_PASS_MS / 60_000);
const grant = z.object({ bot: z.string().min(1).max(80), host: z.string().min(1).max(253), button: z.string().min(1).max(60), title: z.string().max(120),
  shows: z.string().max(900), what: z.string().min(1).max(300) });

registerOperation(OPERATION, {
  account: "Bot's browser",
  declined: "The order was not placed.",
  view: (g) => {
    const v = grant.parse(g), name = getBot(v.bot)?.name ?? v.bot;
    return { subject: `Let ${name} place an order at ${v.host}`, rows: [
      { label: "Shop", value: v.host },
      { label: "Button", value: v.button },
      ...(v.title ? [{ label: "Page", value: v.title }] : []),
      { label: "The page shows", value: v.shows || "Nothing more could be read from the page." },
      { label: `${name} says`, value: v.what },
      { label: "Your tap allows", value: `One press of that button on ${v.host}, within ${minutes} minutes.` },
    ] };
  },
  run: async (g) => {
    const v = grant.parse(g), bot = getBot(v.bot);
    if (!bot?.computer) return { status: "refused", message: "That bot no longer has a computer, so nothing was ordered." };
    const pass = openOrderPass(v.bot, v.host, "card");
    if (!pass) return { status: "refused", message: "That shop's address could not be read, so nothing was ordered." };
    return { status: "accepted", message: `Approved: one press of "${v.button}" on ${v.host} within ${minutes} minutes. Press it once now, then check the shop's confirmation and tell him what it says. Do not press it again.` };
  },
});

export function shopOrderTools(ctx: TurnCtx) {
  const reply = (text: string, isError = false) => ({ ...(isError ? { isError } : {}), content: [{ type: "text" as const, text }] });
  return testSafe(ctx, [tool("ask_to_order",
    `Ask the owner to approve one order on a shop's website in your own browser. Use it after Tavi has held your press of the shop's final order or pay button, for any shop except his chosen grocery shop (groceries there use review_groceries and may_order_groceries). In what, say plainly what is being ordered and the total. It puts an Approve card on his screen with that shop, that button and what the page shows. Then wait for the system line with his answer. His tap lets one press of that button through on that shop within ${minutes} minutes; press it once, then check the confirmation. His words in the conversation are not the yes: only his tap is. Never on a quiet look.`,
    { what: z.string().trim().min(3).max(300) },
    async (a) => {
      if (ctx.unasked) return reply("A quiet look never orders anything. Tell him what you found instead.", true);
      const id = ctx.turn.bot ?? ctx.bot ?? "", bot = getBot(id);
      if (!bot?.computer) return reply("Only a bot with its own computer can order in its browser.", true);
      const held = lastHeldPress(id);
      if (!held) return reply("Tavi has not held an order press of yours in the last 15 minutes. Go to the shop's final order page and press its order button once: Tavi holds it and tells you. Then call this.", true);
      const grocer = shopHost(getSettings()["home.shop"] ?? "");
      if (grocer && onShop(held.host, grocer)) return reply("This is his chosen grocery shop. Use review_groceries and may_order_groceries: his yes to that review lets the press through.", true);
      const view = requestOperationApproval(OPERATION, { bot: id, host: held.host, button: held.label, title: held.title, shows: held.summary, what: a.what }, { jobId: ctx.turn.job_id ?? undefined });
      return reply(`Asked: the Approve card is on his screen (${view.subject}). Say one short sentence that it is waiting for his tap, then wait for the system line. Do not press the button before it.`);
    })], []);
}

import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx } from "../../brain/turn.js";
import { change, words, cartShape, trolleyShape } from "../../home/shape.js";
import { orderYes, reviewOrder, recordOrder, proposeHomeSettings, homeSettingsShape } from "../../home/orders.js";
import { getSettings } from "../../store/settings.js";
import { ownerRequested } from "../turns/requester.js";
import { getBot } from "../bots.js";
import { currentCard } from "../cards/index.js";
import { changePantry, lookPantry } from "../../home/store.js";
import { showHome } from "../../home/cards.js";

const reply = (value: unknown, isError = false) => ({ isError, content: [{ type: "text" as const, text: JSON.stringify(value) }] });
export function homeTools(ctx: TurnCtx) {
  const safe = (fn: () => unknown) => { try {
    const bot = getBot(ctx.turn.bot ?? ctx.bot ?? "");
    const servers = bot && (currentCard(bot.id)?.servers ?? bot.servers);
    if (!bot || (servers !== "all" && !servers?.includes("home"))) throw new Error("This job card does not grant home tools.");
    return reply(fn());
  } catch (error) { return reply({ error: error instanceof z.ZodError ? error.issues.slice(0, 2).map(issue => issue.message).join(" ") : (error as Error).message }, true); } };
  return testSafe(ctx, [
    tool("change_pantry", "Keep the food record current in one batch: add, use a numeric amount, set the amount left, mark low or gone, or mark a staple with keep. Read a shelf, fridge or receipt photo yourself and call this tool with source photo. For amounts in words set what remains. Gone keeps future deliveries. When the owner says an expected delivery is not coming, use clearComing and set the actual amount left.", { changes: z.array(change).min(1).max(200) }, async a => safe(() => changePantry(a.changes))),
    tool("look_in_pantry", "Check food before planning meals or a shop. Returns food, low things, short staples and covered, short or missing ingredients. checkAmounts lists amounts that need judgement instead of guessing coverage. Coming food stays separate until delivery day. Amounts compare only with the same numeric unit.", { ingredients: z.array(z.object({ name: words, amount: words.optional() }).strict()).max(200).optional() }, async a => safe(() => lookPantry(a.ingredients, !ctx.test))),
    tool("show_pantry", "Show the food record grouped by where it is kept on the owner's screen. They can tick gone or edit amounts themselves.", {}, async () => safe(() => showHome(ctx, { view: "pantry" }))),
    tool("show_trolley", "Show the owner what is in the shop's trolley now, as a clean list with each product's photo, size and price and the total. Use it whenever he asks to see, check or look at the trolley or cart, and when you have finished filling it. Read every line from the shop's own trolley first, each with its picture (the product photo's web address shown beside it). It asks him nothing and is not an order review. Never use a page, table or old card for this.", { trolley: trolleyShape, noPhotos: z.boolean().optional().describe("True only when the shop's page shows no product photos at all.") }, async a => safe(() => {
      if (!a.noPhotos && !a.trolley.lines.some(line => line.picture)) throw new Error("Give each line its picture: the product photo's own web address, read from the shop's page (the address of the photo shown beside that thing in the trolley). Then call this again. If the shop's page truly shows no photos, call again with noPhotos true.");
      showHome(ctx, { view: "trolley", trolley: a.trolley, checked: Date.now() });
      return { shown: "Your trolley", things: a.trolley.lines.length, total: a.trolley.total, message: "The list is on the owner's screen. Say one or two sentences: how many things, the total, and anything he must decide." };
    })),
    tool("review_groceries", "Only when the owner wants to order: review the complete current cart from the chosen shop site and ask him the ordering question. To let him look at the trolley, use show_trolley instead. The review covers each line price is the whole line, fees separate, savings (discounts, vouchers and credits off the whole order) separate, total is what will be charged. Give each line its picture, the product photo's own web address from the shop's page, so the owner sees what each thing is. Include every swap and missing thing and the delivery or pick-up time and day. Shows a card. Give say word for word as your answer, with nothing after it, so the owner's next words answer this question. A changed cart always needs a new review.", { cart: cartShape, noPhotos: z.boolean().optional().describe("True only when the shop's page shows no product photos at all.") }, async a => safe(() => {
      // The owner asked for the cart as a list with each product's photo. A bot that leaves them all out is asked
      // once for them before any review exists, so he is never shown a list of empty boxes.
      if (!a.noPhotos && !a.cart.lines.some(line => line.picture)) throw new Error("Give each line its picture: the product photo's own web address, read from the shop's page (the address of the photo shown beside that thing in the cart or search results). Then call this again. If the shop's page truly shows no photos, call again with noPhotos true.");
      const review = reviewOrder(ctx, a.cart); showHome(ctx, { view: "review", review: review.id });
      return { review: review.id, say: review.say, message: "Say these words as your whole answer, then wait. The card also has Approve." };
    })),
    tool("may_order_groceries", "May this exact grocery cart be placed now? Supply the complete cart as it stands now and the review id. Only the app's recorded tap or the owner's own next words can authorize it. No claimed yes or quoted words are accepted. A yes is single use: press the final button at once, once, then record the confirmation. Never order on scheduled or unasked work.", { review: words, cart: cartShape }, async a => safe(() => orderYes(ctx, a))),
    tool("record_grocery_order", "Only after the shop confirms an order you just received permission for: record its order number, matching total and expected delivery day. Ordered things become coming food, counted from that day. Never retry a purchase when confirmation is unclear.", { review: words, number: words, total: z.number().finite().nonnegative(), expected: words }, async a => safe(() => {
      const result = recordOrder(ctx, a); showHome(ctx, { view: "review", review: a.review }); return result;
    })),
    tool("grocery_settings", "Show grocery settings, or ask to change the shop site, dollar limit on the owner's word, or switch for ordering on their word. Defaults: no shop, 300 dollars, off. Turning on, choosing a different site or raising the limit needs their tap. Never handle a sign-in or payment detail.", { patch: homeSettingsShape.optional() }, async a => safe(() => {
      if (a.patch && (ctx.background || ctx.turn.background || ownerRequested(ctx.turn.job_id) !== true)) throw new Error("Wait for the owner to ask for grocery settings.");
      const result = a.patch ? ctx.test ? { message: "This would ask to change grocery settings. Nothing was saved." } : proposeHomeSettings(a.patch) : undefined;
      showHome(ctx, { view: "settings" }); const s = getSettings();
      return { settings: { shop: s["home.shop"], limit: s["home.limit"], onYourWord: s["home.word"] }, message: result?.message };
    })),
  ], ["look_in_pantry", "show_pantry", "show_trolley", "grocery_settings"]);
}
export const makeHomeServer = (ctx: TurnCtx) => createSdkMcpServer({ name: "home", version: "0.1.0", tools: homeTools(ctx) });

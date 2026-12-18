import { tool } from "@anthropic-ai/claude-agent-sdk";
import { testSafe, type TurnCtx } from "../../brain/turn.js";
import { ownerRequested } from "../turns/requester.js";
import { createItem, publishItem } from "../../store/items.js";
import { LESSON_INPUT, proposeLesson } from "../../ways/lessons.js";
import { HISTORY_INPUT, HISTORY_WORDS, historyFor } from "../../ways/history.js";
import { waysScreen } from "../../ways/service.js";
import { getBot } from "../bots.js";
import { cardNote } from "../needs.js";

export function waysTools(ctx: TurnCtx) {
  return testSafe(ctx, [tool("ways_of_working", "Open Ways of working when asked what you have learned to do or to show saved ways. The owner reads, keeps or puts away saved steps here.", {}, async () => {
    if (ctx.background || ctx.turn.background || ownerRequested(ctx.turn.job_id) !== true) return { isError: true, content: [{ type: "text", text: "Wait for the owner to ask before opening Ways of working." }] };
    if (ctx.test) ctx.turn.persist = false;
    const item = createItem(ctx.turn, { kind: "ways", title: "Ways of working", source: "Your bots", payload: { practice: ctx.test } });
    publishItem(item, ctx.turn);
    // Told only that the card was open, a bot with a saved way said it had none. So it is given what the card shows:
    // its own saved ways and corrections, and for the lead each other bot's by name.
    let shown: unknown = "The list could not be read just now; the card on the owner's screen will show it.";
    try {
      const me = ctx.turn.bot ?? ctx.bot ?? "";
      const all = (await waysScreen()).bots.map(b => ({ bot: b.name, id: b.id, corrections: b.lessons.map(l => l.rule), saved_ways: b.ways.map(w => ({ name: w.name, what: w.description, used: w.use_count, kept_exactly_as_is: w.locked, put_away: w.state === "archived" })) }));
      shown = getBot(me)?.lead ? all.map(({ id: _id, ...rest }) => rest) : all.filter(b => b.id === me).map(({ id: _id, ...rest }) => rest);
    } catch { /* The card still opens. */ }
    return { content: [{ type: "text", text: JSON.stringify({ message: "Ways of working is open on the owner's screen. Say in a sentence or two what is saved, from this list only.", shown }) }] };
  }), tool("propose_lesson", "When the owner corrects how you work, fix it now. Propose one short rule for next time, in their words, with what they said. Only on an asked turn. The owner must tap to keep it. Never propose changes to approval, taps, reviews, limits or the safety switch. After a decline do not raise it again in this conversation.", LESSON_INPUT.shape, async args => {
    try {
      const proposed = proposeLesson(ctx, args);
      // (a card waiting for his tap: whether an app of his has it up now, and where)
      const told = "approval" in proposed && proposed.approval && !("allowed_for_this_task" in proposed) ? await cardNote(proposed.approval) : {};
      return { content: [{ type: "text", text: JSON.stringify({ ...proposed, ...told }) }] };
    }
    catch (e) { return { isError: true, content: [{ type: "text", text: e instanceof Error && !e.name.includes("Zod") ? e.message : "Use one short rule and the owner's words that prompted it." }] }; }
  }), tool("search_history", HISTORY_WORDS, HISTORY_INPUT.shape, async args => {
    try { return { content: [{ type: "text", text: JSON.stringify(historyFor(ctx, args)) }] }; }
    catch { return { isError: true, content: [{ type: "text", text: "Use valid local days, words to find and your own bot's conversations. The lead can search all bots." }] }; }
  })], ["ways_of_working", "search_history"]);
}

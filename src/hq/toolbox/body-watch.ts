// The Watch's tools, in the Health group (body). read_watch reads what the Watch's daily packet (and the history
// import) brought, as the app worked it out: read-only on any turn. watch_setup gives the set-up steps; putting them on
// his screen (show) only on a turn he asked for, never on a test turn. Every figure and sentence is the app's own
// (src/body/watch.ts); the key is never seen, said or asked for.
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx } from "../../brain/turn.js";
import { createItem, publishItem } from "../../store/items.js";
import { watchForBot } from "../../body/watch.js";
import { setupRows, setupText } from "../../body/watch-steps.js";
import { RESTING_LATE, WORKOUTS_ROUTE } from "../../body/watch-words.js";
import { bodyGuard, DAY_LIMITS, FIXED_LINES, NEVER_SAY } from "./body-guard.js";

export const WATCH_LIMITS = `These are trends against his own normal, worked out by the app from what his Watch recorded; they are not medical readings. ${NEVER_SAY}, and say the app's fixed sentences as they are. ${FIXED_LINES} When no packet has arrived for 2 days (no_packet is set), say so plainly and point him to the set-up steps (watch_setup) rather than guessing how he slept or recovered.`;
const ROUTE_FACTS = `${WORKOUTS_ROUTE} With the Shortcut alone no workouts are listed and none is called unlogged. ${RESTING_LATE}`;

export function bodyWatchTools(ctx: TurnCtx) {
  const { safe, asked, client } = bodyGuard(ctx);
  return testSafe(ctx, [
    tool("read_watch", `Read what his Apple Watch recorded, as the app worked it out: for each day, sleep (asleep, in bed and the stages), resting pulse, the recovery measure (the Watch's overnight heart rate variability, called "recovery measure (Watch)"), steps, activity and workouts (and the logged gym session each went with), with the app's own sentence for the day; his usuals over the last 28 days; how regular his sleep times are; the flags for the newest day (run down: resting pulse up and recovery down two or three days running; a short night; an unusual resting pulse over several days); and when the last packet came. days: how many days back, 7 when left out, up to 28. Read-only, on any turn. A strength workout with nothing logged is named so you can ask him what he did; never log it for him without asking. ${ROUTE_FACTS} ${WATCH_LIMITS} ${DAY_LIMITS}`,
      { days: z.number().int().min(1).max(28).optional() }, async a => safe(() => ({ ...watchForBot(a.days ?? 7), note: WATCH_LIMITS }))),
    tool("watch_setup", `The steps to set up the Watch's daily packet from his iPhone, and the two ways side by side: the free Apple Shortcut (about 30 minutes to build by hand once, run each morning by an automation when he opens an app; no workouts; the resting pulse a day late) or the paid app Health Auto Export (a few settings; everything, workouts too). A ready-made shortcut can't be made on a Windows PC, so it is built by hand. Walk him through a step or two at a time, waiting for him. show: true puts the steps on his screen, only when he asks for that on this turn. The key is the one from Settings, Siri on your iPhone: you never see, say or ask for it, and his own iCloud link to the shortcut would carry it, so it must never be shared. Steps marked "to confirm on the phone" could not be checked; if one doesn't match his screen, ask what he sees. The full address is on the PC in Health, Body, Set up the daily packet. ${WORKOUTS_ROUTE}`,
      { show: z.boolean().optional() }, async a => safe(() => {
        const steps = setupText();
        if (!a.show) return { steps, workouts: WORKOUTS_ROUTE, on_screen: "nothing" };
        asked("Show the set-up steps");
        if (ctx.test) return { steps, workouts: WORKOUTS_ROUTE, on_screen: "nothing", message: "This is a test turn: nothing was shown." };
        publishItem(createItem(ctx.turn, { kind: "note", title: "Send your Watch's figures to Tavi", source: "Health: the daily packet", payload: { rows: setupRows(), text: `One Apple Shortcut, built once by hand (about 30 minutes), sends last night's figures each morning; or the paid app Health Auto Export sends everything. ${WORKOUTS_ROUTE} Steps marked (to confirm on the phone) could not be checked. The address is on the PC: Health, Body, Set up the daily packet.` } }), ctx.turn);
        const where = client();
        return { steps, workouts: WORKOUTS_ROUTE, on_screen: "the set-up steps", where: where === "phone" ? "his phone" : where === "desktop" ? "his desktop" : "kept as a card" };
      })),
  ], ["read_watch", "watch_setup"]);
}

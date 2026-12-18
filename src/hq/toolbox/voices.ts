// Telling voices apart on a call (a trial, 18 December 2026): started, stopped and forgotten by asking a bot. The work is
// in src/voices/voices.ts; this only passes on what the owner asked and says what came of it. A bot is only ever given
// names here: never a voice's print or any sound.
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TurnCtx } from "../../brain/turn.js";
import { voices } from "../../voices/voices.js";
import { ownerRequested } from "../turns/requester.js";

const reply = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });

export function voicesTools(ctx: TurnCtx) {
  return [
    tool("voices", "Tell people's voices apart on a voice call, only when the owner asks (\"tell our voices apart\", \"learn our voices\", \"add Mia\", \"who do you know?\", \"forget Sam's voice\", \"forget all the voices\"). start: on the call that is on now, the PC listens to the call's sound; for the next two minutes each person who says hello with their name (\"Hi, I'm Sam\") is learnt, and voices learnt before are known at once. Then ask everyone to say hello and their name, one at a time; you don't need to repeat their names back. Ask again to add someone. From then on each line of the call you are given starts with who said it, in brackets, or [not sure who]. stop: no more on this call. forget: one person's voice (name). forget_all: every voice. list: who is known, and whether it is on. Voices are kept on this PC only, until forgotten.", {
      action: z.enum(["start", "stop", "forget", "forget_all", "list"]),
      name: z.string().trim().min(1).max(40).optional(),
    }, async (args) => {
      if (args.action === "list") return reply(voices.state());
      if (ctx.test) return reply({ ...voices.state(), note: "Test run: nothing was changed." });
      if (ctx.background || ctx.external.size || ownerRequested(ctx.turn.job_id) === false) return reply({ error: "Only the owner's own request can change this. Ask in a fresh turn." });
      if (args.action === "start") return reply(await voices.start());
      if (args.action === "stop") return reply({ on: false, was_on: voices.stop() });
      if (args.action === "forget_all") return reply({ forgotten: voices.forgetAll(), known: [] });
      if (!args.name) return reply({ error: "Say whose voice to forget." });
      const gone = voices.forget(args.name);
      return reply(gone ? { forgotten: gone, known: voices.names() } : { error: `No voice called ${args.name} is kept.`, known: voices.names() });
    }),
  ];
}

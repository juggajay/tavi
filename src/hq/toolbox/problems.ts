// report_problem, in the team group every bot has (the harness audit of 9 December 2026): a way for a bot to say its
// setup stopped it or made the work worse, so problems with the tools and set-up come to light. It records the report
// (src/store/problems.ts), fixes nothing and never interrupts the owner.
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx } from "../../brain/turn.js";
import { PROBLEM_KINDS, reportProblem } from "../../store/problems.js";

const reply = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const shape = {
  kind: z.enum(PROBLEM_KINDS),
  tool: z.string().trim().max(120).optional().describe("The tool's name, when one tool is the problem"),
  detail: z.string().trim().min(1).max(1000).describe("Your own words about your tools or setup, up to 1000 characters: what you tried and what went wrong. Never his words, names or what a file says."),
};

export function problemTools(ctx: TurnCtx) {
  return testSafe(ctx, [
    tool(
      "report_problem",
      "Use when your setup stopped you or made the work worse: a tool failed or gave a wrong result, a tool or file you " +
        "needed is not there, a sign-in no longer works, or your instructions conflict. It records the problem in the app's " +
        "own problem list (the same kind, tool and bot once a day, with a count). It fixes nothing and tells the owner " +
        "nothing now: carry on, and tell him only what affects his result. Never tell the owner to contact a developer.",
      shape,
      async (input) => {
        const bot = ctx.turn.bot ?? ctx.bot;
        if (!bot) return reply({ error: "Only a bot on the team can report a problem." });
        const parsed = z.object(shape).safeParse(input);
        if (!parsed.success) return reply({ error: "Choose one of the kinds and write at most 1000 characters of detail." });
        reportProblem({ bot, ...parsed.data });
        return reply({ said: "Recorded in the problem list. It fixes nothing and he is not told now; carry on." });
      },
    ),
  ], []);
}

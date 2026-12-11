import { z } from "zod";

/** job: the title of the piece of work he asked for (start_work) that this question came from. Only such a card offers
 *  "Allow for this job" (engines/approvals.ts).
 *  request: the question came from his own conversation turn. Only such a card offers "Allow for this request".
 *  plain: one sentence made in code from the engine's reason (engines/plain-command.ts), shown first; the command and
 *  the reason sit behind Details. A card from before 11 December 2026 has none. */
export const ENGINE_APPROVAL = z.object({
  bot: z.string().max(25), botName: z.string().max(80),
  plain: z.string().max(300).optional(),
  command: z.string().max(30000), description: z.string().max(10000),
  state: z.enum(["open", "done"]), message: z.string().max(300),
  job: z.string().max(120).optional(),
  request: z.literal(true).optional(),
});
export type EngineApproval = z.infer<typeof ENGINE_APPROVAL>;

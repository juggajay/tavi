import { z } from "zod";

export const ENGINE_APPROVAL = z.object({
  bot: z.string().max(25), botName: z.string().max(80),
  command: z.string().max(30000), description: z.string().max(10000),
  state: z.enum(["open", "done"]), message: z.string().max(300),
});
export type EngineApproval = z.infer<typeof ENGINE_APPROVAL>;

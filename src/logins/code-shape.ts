import { z } from "zod";

// A card carries the request and its outcome, never the owner's code or a picture.
export const CODE_ASK = z.object({
  bot: z.string().max(25), botName: z.string().max(120), site: z.string().min(1).max(80),
  expires: z.number(), practice: z.boolean(),
  state: z.enum(["open", "typing", "done"]), message: z.string().max(300),
}).strict();
export type CodeAsk = z.infer<typeof CODE_ASK>;
export const validCode = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9]{4,12}$/.test(value);

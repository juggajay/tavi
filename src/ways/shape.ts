import { z } from "zod";

export const WAY_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const WAY_ACTION = z.enum(["lock", "unlock", "archive", "restore"]);
export const WAY = z.object({
  name: z.string().regex(WAY_NAME), description: z.string().max(2000),
  use_count: z.number().int().nonnegative(), locked: z.boolean(), state: z.enum(["active", "archived"]),
  created_at: z.string().nullable(), last_used_at: z.string().nullable(), last_patched_at: z.string().nullable(),
}).strict();
export type Way = z.infer<typeof WAY>;
export const WAYS_PAYLOAD = z.object({ practice: z.boolean().optional() }).strict();
export type WaysPayload = z.infer<typeof WAYS_PAYLOAD>;
export type Lesson = { id: string; rule: string; prompted: string; kept_at: string };
export type WaysScreen = { bots: { id: string; name: string; ways: Way[]; lessons: Lesson[]; error: string }[] };
export const wayList = (value: unknown) => z.array(WAY).max(1000).parse(value);
export const wayText = (value: unknown) => z.object({ text: z.string().max(204800).refine(text => new TextEncoder().encode(text).length <= 204800) }).strict().parse(value);

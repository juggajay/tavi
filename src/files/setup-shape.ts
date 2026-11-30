import { z } from "zod";
export const FILE_SETUP = z.object({ practice: z.boolean(), origin: z.object({ client: z.enum(["phone", "desktop", "legacy"]), id: z.string().max(200) }).optional() }).strict();
export type FileSetupPayload = z.infer<typeof FILE_SETUP>;

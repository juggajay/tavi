import { z } from "zod";

// Only the form's starting hints belong in a saved card.
export const LOGINS_PAYLOAD = z.object({ bot: z.string().max(25).optional(), site: z.string().max(2000).optional(), label: z.string().max(80).optional(), practice: z.boolean().optional() }).strict();
export type LoginsPayload = z.infer<typeof LOGINS_PAYLOAD>;

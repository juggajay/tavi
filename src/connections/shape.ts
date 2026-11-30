import { z } from "zod";
export const CONNECTIONS_PAYLOAD = z.object({ selected: z.string().max(80).optional(), practice: z.boolean().optional() });
export type ConnectionsPayload = z.infer<typeof CONNECTIONS_PAYLOAD>;
export type Level = "off" | "look" | "change";
export type KeptTool = { name: string; description: string; inputSchema: Record<string, unknown>; look: boolean };
export type Kept = { level: Level; bots: string[]; enabled: string[]; tools: KeptTool[]; revision: string };

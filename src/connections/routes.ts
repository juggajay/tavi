import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { connectorStates, setPermission } from "../connectors/claudeai.js";
import { listBots } from "../hq/bots.js";
import { connectionsService, type Connections } from "./service.js";

type Host = { isLocal(req: IncomingMessage): boolean; sameOrigin(req: IncomingMessage): boolean; readBody(req: IncomingMessage): Promise<string>; send(res: ServerResponse, status: number, body: unknown): unknown };
const actionShape = z.discriminatedUnion("action", [
  z.object({ action: z.literal("connect"), id: z.string() }).strict(),
  z.object({ action: z.literal("cancel"), id: z.string() }).strict(),
  z.object({ action: z.literal("disconnect"), id: z.string() }).strict(),
  z.object({ action: z.literal("check"), id: z.string() }).strict(),
  z.object({ action: z.literal("level"), id: z.string(), level: z.enum(["off", "look", "change"]) }).strict(),
  z.object({ action: z.literal("choose"), id: z.string(), bots: z.array(z.string()).max(100), enabled: z.array(z.string()).max(150) }).strict(),
  z.object({ action: z.literal("claude"), server: z.string().max(200), read: z.boolean(), write: z.boolean() }).strict(),
]);
export async function handleConnections(req: IncomingMessage, res: ServerResponse, url: URL, h: Host, service: Connections = connectionsService()) {
  if (url.pathname !== "/api/connections") return false;
  const pc = h.isLocal(req);
  if (req.method !== "GET" && !h.sameOrigin(req)) { h.send(res, 403, { error: "This page cannot change connections." }); return true; }
  try {
    if (req.method === "POST") {
      const b = actionShape.parse(JSON.parse(await h.readBody(req)));
      if (!pc && b.action !== "level") { h.send(res, 403, { error: "Do this on the PC." }); return true; }
      if (b.action === "connect") await service.connect(b.id);
      if (b.action === "cancel") service.cancel(b.id);
      if (b.action === "disconnect") await service.disconnect(b.id);
      if (b.action === "level") service.setLevel(b.id, b.level, pc);
      if (b.action === "check") await service.check(b.id);
      if (b.action === "choose") service.choose(b.id, b.bots, b.enabled);
      if (b.action === "claude") {
        if (!connectorStates().connectors.some(c => c.server === b.server)) throw new Error("That connector is not available.");
        setPermission(b.server, { read: b.read, write: b.write });
      }
    } else if (req.method !== "GET") { h.send(res, 405, { error: "Use the Connections page." }); return true; }
    h.send(res, 200, { pc, connections: service.list(), bots: listBots().map(b => ({ id: b.id, name: b.name })), claude: connectorStates().connectors.map(c => ({ server: c.server, label: c.label, what: c.what, status: c.status, permission: c.permission })) });
  } catch (error) {
    const message = error instanceof z.ZodError || error instanceof SyntaxError ? "Check the connection choice and try again." : error instanceof Error ? error.message : "The connection could not be changed.";
    h.send(res, 400, { error: message });
  }
  return true;
}

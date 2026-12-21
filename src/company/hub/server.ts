// The company line's HTTP side: loopback only, JSON only, and every route but the health check needs a person's secret
// (Authorization: Bearer <secret>). The sender of a message is decided from that secret alone: a request body that
// names a sender is refused, so one person's Tavi can never send as another.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { CompanyError, MAX_TO, MAX_WORDS, PERSON_ID, openStore, type CompanyStore, type Message, type Person } from "./store.js";

export const DEFAULT_PORT = 3085;
export const HOST = "127.0.0.1";
const MAX_BODY = 64 * 1024;
const SENDER_WORDS = /^(from|sender|by|as|who|author|person)$/i;

/** The hub's own config (company.json in its folder): only the port for now. Written with the default if missing. */
export function readConfig(dir: string): { port: number } {
  const file = path.join(path.resolve(dir), "company.json");
  if (!existsSync(file)) { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify({ port: DEFAULT_PORT }, null, 2) + "\n"); }
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, "utf8")); } catch { throw new CompanyError(`${file} is not valid JSON. Fix it or delete it to go back to port ${DEFAULT_PORT}.`); }
  const port = (raw as { port?: unknown })?.port ?? DEFAULT_PORT;
  if (!Number.isInteger(port) || (port as number) < 1024 || (port as number) > 65535) throw new CompanyError(`The port in ${file} must be a whole number from 1024 to 65535.`);
  return { port: port as number };
}

const sendSchema = z.object({
  to: z.array(z.string().regex(PERSON_ID)).min(1).max(MAX_TO),
  words: z.string().min(1).max(MAX_WORDS),
  reply_to: z.string().regex(/^msg_[a-f0-9]{16}$/).nullable().optional(),
  urgent: z.boolean().optional(),
  key: z.string().regex(/^[A-Za-z0-9_.:-]{8,80}$/),
}).strict();
const idsSchema = z.object({ ids: z.array(z.string()).max(100) }).strict();

const shownPerson = (p: Person) => ({ id: p.id, name: p.name, names: p.names });
const shownMessage = (store: CompanyStore, m: Message) => ({ id: m.id, from: m.from, from_name: store.getPerson(m.from)?.name ?? m.from, to: m.to, to_name: store.getPerson(m.to)?.name ?? m.to, words: m.words, made_at: m.made_at, reply_to: m.reply_to, urgent: m.urgent, delivered_at: m.delivered_at, seen_at: m.seen_at });

function answer(res: ServerResponse, status: number, value: unknown) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new CompanyError("That request is too big.", 413);
    parts.push(chunk as Buffer);
  }
  const text = Buffer.concat(parts).toString("utf8");
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw new CompanyError("Send JSON."); }
}

/** One request: who is asking (from the secret), then what they asked. */
export async function handle(store: CompanyStore, req: IncomingMessage, res: ServerResponse) {
  try {
    // A web page in a browser on this PC must never reach the line: browsers always say where a request came from.
    if (req.headers.origin) throw new CompanyError("The company line takes requests from Tavi only.", 403);
    const url = new URL(req.url ?? "/", "http://line.invalid");
    if (req.method === "GET" && url.pathname === "/v1/health") return answer(res, 200, { ok: true });
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const me = store.whoHas(auth);
    if (!me) throw new CompanyError("That key is not one the company line knows.", 401);
    const route = `${req.method} ${url.pathname}`;
    switch (route) {
      case "GET /v1/people": return answer(res, 200, { you: shownPerson(me), people: store.people().map(shownPerson) });
      case "GET /v1/folder": return answer(res, 200, { path: store.sharedFolder() });
      case "GET /v1/messages/waiting": return answer(res, 200, { messages: store.waiting(me.id).map((m) => shownMessage(store, m)) });
      case "GET /v1/messages/recent": {
        const r = store.recent(me.id, Number(url.searchParams.get("limit") ?? 20) || 20);
        return answer(res, 200, { sent: r.sent.map((m) => shownMessage(store, m)), received: r.received.map((m) => shownMessage(store, m)) });
      }
      case "POST /v1/messages": {
        const body = await readBody(req);
        const named = body && typeof body === "object" ? Object.keys(body).filter((k) => SENDER_WORDS.test(k)) : [];
        if (named.length) throw new CompanyError("Leave out who a message is from: the company line knows that from the key alone.");
        const input = sendSchema.safeParse(body);
        if (!input.success) throw new CompanyError("Please check the fields: to (people's ids), words, key, and optionally reply_to and urgent.");
        const sent = store.send(me.id, input.data);
        return answer(res, 200, { messages: sent.messages.map((m) => shownMessage(store, m)), repeated: sent.repeated });
      }
      case "POST /v1/messages/delivered":
      case "POST /v1/messages/seen": {
        const input = idsSchema.safeParse(await readBody(req));
        if (!input.success) throw new CompanyError("Give ids: a list of message ids.");
        const marked = route.endsWith("delivered") ? store.delivered(me.id, input.data.ids) : store.seen(me.id, input.data.ids);
        return answer(res, 200, { marked });
      }
      default: throw new CompanyError("There is no such request on the company line.", 404);
    }
  } catch (error) {
    if (error instanceof CompanyError) return answer(res, error.status, { error: error.message });
    return answer(res, 500, { error: "The company line could not finish that request." });
  }
}

/** Starts the line on loopback. port 0 takes any free port (tests); the default comes from the folder's company.json. */
export async function startHub(o: { dir: string; port?: number }): Promise<{ server: Server; store: CompanyStore; port: number; url: string; close: () => Promise<void> }> {
  const store = openStore(o.dir);
  const port = o.port ?? readConfig(o.dir).port;
  const server = createServer((req, res) => { void handle(store, req, res); });
  server.keepAliveTimeout = 1000;
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, HOST, () => { server.off("error", reject); resolve(); }); });
  } catch (error) {
    store.close();
    throw (error as NodeJS.ErrnoException).code === "EADDRINUSE" ? new CompanyError(`Port ${port} is already in use. Is the company line already running? Change the port in company.json if something else uses it.`) : error;
  }
  const bound = (server.address() as { port: number }).port;
  let closed = false;
  return {
    server, store, port: bound, url: `http://${HOST}:${bound}`,
    close: async () => {
      if (closed) return; closed = true;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

// This Tavi's side of the company line's HTTP requests. Every request carries this person's key; nothing in a request
// says who it is from (the line works that out from the key). A send carries an id of its own, so trying it again after
// a lost answer gives back the message already made instead of sending it twice.
import { getSecret } from "../store/secrets.js";
import { SECRET_NAME, type CompanyLine } from "./config.js";

/** The line did not answer (not running, or the request timed out). */
export class LineDown extends Error {}
/** The line answered, and refused (its own words in the message). */
export class LineRefused extends Error { constructor(message: string, readonly status: number) { super(message); } }

export type LinePerson = { id: string; name: string; names: string[] };
export type LineMessage = { id: string; from: string; from_name: string; to: string; to_name: string; words: string; made_at: string; reply_to: string | null; urgent: boolean; delivered_at: string | null; seen_at: string | null };
export type SendInput = { to: string[]; words: string; reply_to?: string | null; urgent?: boolean; key: string };

export const DOWN_WORDS = "The company line is not answering just now (it may not be running on this PC).";

export function lineClient(line: CompanyLine, o: { fetch?: typeof fetch; secret?: () => string | undefined; timeoutMs?: number; retryMs?: number } = {}) {
  const fetcher = o.fetch ?? fetch;
  let key: string | undefined;
  const secret = () => key ??= (o.secret ?? (() => getSecret<string>(SECRET_NAME)))();
  async function call<T>(method: "GET" | "POST", route: string, body?: unknown): Promise<T> {
    const k = secret();
    if (!k) throw new LineRefused("This Tavi has no key for the company line. Add this person again on the PC with tavi-company add.", 401);
    let res: Response;
    try {
      res = await fetcher(line.hub + route, {
        method, signal: AbortSignal.timeout(o.timeoutMs ?? 5000),
        headers: { authorization: `Bearer ${k}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch { throw new LineDown(DOWN_WORDS); }
    let data: unknown;
    try { data = await res.json(); } catch { throw new LineDown(DOWN_WORDS); }
    if (!res.ok) throw new LineRefused(typeof (data as { error?: unknown })?.error === "string" ? (data as { error: string }).error : "The company line refused that.", res.status);
    return data as T;
  }
  return {
    people: () => call<{ you: LinePerson; people: LinePerson[] }>("GET", "/v1/people"),
    folder: async () => (await call<{ path: string | null }>("GET", "/v1/folder")).path,
    waiting: async () => (await call<{ messages: LineMessage[] }>("GET", "/v1/messages/waiting")).messages,
    delivered: (ids: string[]) => call<{ marked: number }>("POST", "/v1/messages/delivered", { ids }),
    seen: (ids: string[]) => call<{ marked: number }>("POST", "/v1/messages/seen", { ids }),
    recent: (limit = 20) => call<{ sent: LineMessage[]; received: LineMessage[] }>("GET", `/v1/messages/recent?limit=${Math.max(1, Math.min(50, Math.floor(limit)))}`),
    /** Sends once, trying again (with the same id) when the line did not answer: at most three tries. */
    send: async (input: SendInput) => {
      for (let attempt = 1; ; attempt++) {
        try { return await call<{ messages: LineMessage[]; repeated: boolean }>("POST", "/v1/messages", input); }
        catch (error) {
          if (!(error instanceof LineDown) || attempt >= 3) throw error;
          await new Promise((resolve) => setTimeout(resolve, (o.retryMs ?? 400) * attempt));
        }
      }
    },
  };
}
export type LineClient = ReturnType<typeof lineClient>;

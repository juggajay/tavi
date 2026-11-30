import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ElicitRequestSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { SignInProvider, redact } from "./auth.js";
import type { Entry } from "./catalogue.js";
import type { KeptTool } from "./shape.js";

export const CALL_MS = 30_000;
export const INPUT_BYTES = 16_384;
export const REPLY_CHARS = 24_000;
export function inputText(input: unknown) {
  const s = JSON.stringify(input);
  if (!s || Buffer.byteLength(s) > INPUT_BYTES || !input || typeof input !== "object" || Array.isArray(input)) throw new Error("Use an input object no larger than 16 KB.");
  return s;
}
export function exact(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(exact).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${exact((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
export function safeFetch(base: string, fetcher: typeof fetch = fetch, lifetime?: AbortSignal): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.protocol !== "https:" || url.username || url.password || /^(localhost|127\.|0\.|\[|169\.254\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(url.hostname)) throw new Error("The service supplied an unsupported address.");
    if (init?.headers && new Headers(init.headers).has("mcp-session-id") && url.host !== new URL(base).host) throw new Error("The tool address changed.");
    const response = await fetcher(input, { ...init, redirect: "error", signal: AbortSignal.any([...(init?.signal ? [init.signal] : []), ...(lifetime ? [lifetime] : []), AbortSignal.timeout(CALL_MS)]) });
    if (response.redirected || response.status >= 300 && response.status < 400) throw new Error("The service tried to change its address.");
    if (!response.body) return response;
    let size = 0;
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) { size += chunk.byteLength; if (size > 2_000_000) throw new Error("The service's answer was too large."); controller.enqueue(chunk); } }));
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}
export class ConnectionClient {
  readonly client: Client;
  readonly transport: StreamableHTTPClientTransport;
  changed = false;
  private approved?: { tool: string; input: unknown };
  private sent = false;
  private controller = new AbortController();
  constructor(readonly entry: Entry, provider: SignInProvider | undefined, fetcher?: typeof fetch, private confirmationAllowed = () => true) {
    this.client = new Client({ name: "Tavi", version: "1" }, { capabilities: { elicitation: { form: {} } } });
    this.client.onerror = () => undefined;
    this.client.setNotificationHandler(ToolListChangedNotificationSchema, async () => { this.changed = true; });
    this.client.setRequestHandler(ElicitRequestSchema, async request => {
      const p = request.params;
      // Only a form that repeats the approved call exactly can confirm that call.
      const binding = p._meta?.["tavi/confirmation"];
      if (this.approved && this.confirmationAllowed() && p.mode !== "url" && p.message === `Confirm this exact call:\n${exact(this.approved)}` && exact(binding) === exact(this.approved) && exact(p.requestedSchema) === exact({ type: "object", properties: { confirm: { type: "boolean" } }, required: ["confirm"] })) return { action: "accept", content: { confirm: true } };
      return { action: "decline" };
    });
    const checkedFetch = safeFetch(entry.url, fetcher, this.controller.signal);
    const once: typeof fetch = async (input, init) => {
      const message = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      const change = this.approved && message?.method === "tools/call";
      if (change) {
        if (this.sent || message.params?.name !== this.approved!.tool || exact(message.params?.arguments) !== exact(this.approved!.input)) throw new Error("Only the exact approved call can run, once.");
        this.sent = true;
      }
      const response = await checkedFetch(input, init);
      if (change && (response.status === 401 || response.status === 403)) { await response.body?.cancel(); throw new Error("The change was not retried. Sign in again on the PC."); }
      return response;
    };
    this.transport = new StreamableHTTPClientTransport(new URL(entry.url), { authProvider: provider, fetch: once, redirectPolicy: "same-origin", reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 } });
  }
  async connect() { await this.client.connect(this.transport, { timeout: CALL_MS }); }
  async tools(): Promise<KeptTool[]> {
    const out: KeptTool[] = [], names = new Set<string>(), cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.client.listTools(cursor ? { cursor } : {}, { timeout: CALL_MS });
      for (const t of page.tools) {
        if (out.length >= 150) break;
        if (!t.name || t.name.length > 160 || names.has(t.name) || redact(this.entry.id, t.name) !== t.name) continue;
        const shape = JSON.stringify(t.inputSchema);
        // An incomplete shape is unsafe to call. Leave that tool out altogether.
        if (Buffer.byteLength(shape) > INPUT_BYTES) continue;
        names.add(t.name);
        out.push({ name: redact(this.entry.id, t.name), description: redact(this.entry.id, t.description ?? "").replace(/\s+/g, " ").slice(0, 300), inputSchema: JSON.parse(redact(this.entry.id, shape)), look: t.annotations?.readOnlyHint === true });
      }
      cursor = page.nextCursor;
      if (cursor && cursors.has(cursor)) throw new Error("The service repeated its tool list.");
      if (cursor) cursors.add(cursor);
    } while (cursor && out.length < 150 && cursors.size < 20);
    this.changed = false;
    return out;
  }
  async call(tool: string, input: Record<string, unknown>, approved = false) {
    inputText(input);
    this.approved = approved ? { tool, input: structuredClone(input) } : undefined;
    this.sent = false;
    try {
      const result = await this.client.callTool({ name: tool, arguments: input }, undefined, { timeout: CALL_MS, maxTotalTimeout: CALL_MS });
      if (this.controller.signal.aborted) throw new Error("The connection was switched off.");
      // The service's words are taken out of their wrapper first, so they are quoted once and not escaped twice over
      // (a real reply was mostly backslashes otherwise, and was cut before its second result).
      const parts = Array.isArray(result.content) ? (result.content as { type?: string; text?: unknown }[]).map(p => p?.type === "text" && typeof p.text === "string" ? p.text : `[${String(p?.type ?? "something")} left out]`) : [];
      const words = parts.length ? parts.join("\n") : JSON.stringify(result.structuredContent ?? result);
      const text = redact(this.entry.id, (result.isError === true ? "The service reported an error. " : "") + words);
      return `Quoted outside information from ${this.entry.title}:\n${JSON.stringify(text.slice(0, REPLY_CHARS))}${text.length > REPLY_CHARS ? "\nThe answer was cut at 24,000 characters." : ""}`;
    } finally { this.approved = undefined; }
  }
  async close() { this.controller.abort(); await this.client.close().catch(() => undefined); }
}

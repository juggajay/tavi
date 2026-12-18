import "./isolate.js";
import { createServer, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import { SseDecoder } from "../src/hq/engines/sse.js";

/** A request's words as the engine reads them: its instructions, then the words in its message (on the session route
 *  a turn's own words travel ahead of its message: src/hq/engines/turn-words.ts). */
export function sentWords(body: Record<string, unknown>): string {
  const input = body.input;
  const parts = typeof input === "string" ? [input] : Array.isArray(input)
    ? input.flatMap((p: any) => p?.role ? (p.content ?? []) : [p]).filter((p: any) => typeof p?.text === "string").map((p: any) => p.text) : [];
  return [String(body.instructions ?? ""), ...parts].join("\n");
}
/** The words of a request's message alone (its turn words and the message, without the instructions). */
export function inputWords(body: Record<string, unknown>): string { return sentWords({ ...body, instructions: "" }).replace(/^\n/, ""); }
/** What was asked, without the turn's words ahead of it: the text after "The message:" on the session route, the
 *  input's own words otherwise. */
export function messageOf(body: Record<string, unknown>): string {
  const input = body.input;
  if (typeof input === "string") return input;
  const parts: any[] = Array.isArray(input) ? input.flatMap((p: any) => p?.role ? (p.content ?? []) : [p]) : [];
  const message = parts.find((p) => typeof p?.text === "string" && p.text.startsWith("The message:\n"));
  return message ? message.text.slice("The message:\n".length) : parts.find((p) => typeof p?.text === "string")?.text ?? "";
}

/** Windows sign-in protection needs a loaded owner account. Only that outer wrapping is replaced in unit tests. */
export function fakeAccountProtection() {
  const original = childProcess.execFileSync;
  const handle = mock.method(childProcess, "execFileSync", ((...args: Parameters<typeof original>) => {
    const [file, argv] = args;
    if (String(file).toLowerCase() === "powershell.exe" && Array.isArray(argv)) {
      const script = argv.at(-1) || "";
      if (script.includes("Security.Cryptography.ProtectedData")) {
        const encoded = /FromBase64String\('([^']+)'\)/.exec(script)?.[1];
        if (!encoded) throw new Error("The test's account protection received no data.");
        return script.includes("::Unprotect") ? encoded.replace(/^test-only:/, "") : `test-only:${encoded}`;
      }
    }
    return Reflect.apply(original, childProcess, args);
  }) as typeof original);
  syncBuiltinESMExports();
  return () => { handle.mock.restore(); syncBuiltinESMExports(); };
}

export const frame = (type: string, data: Record<string, unknown> = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
export const completed = (text: string) => frame("response.completed", { response: { usage: { input_tokens: 8, output_tokens: 3 }, output: [{ type: "message", content: [{ text }] }] } });
export const scripts = {
  plain: frame("response.output_text.delta", { delta: "Ready ✨." }) + completed("Ready ✨."),
  tools: [
    frame("response.output_item.added", { item: { type: "function_call", id: "item-a", call_id: "a", name: "mcp__calc__sum", arguments: '{"a":2}' } }),
    frame("response.output_item.done", { item: { type: "function_call", call_id: "a", name: "mcp__calc__sum" } }),
    frame("response.output_item.done", { item: { type: "function_call_output", call_id: "a", output: '{"result":4}' } }),
    frame("response.output_item.added", { item: { type: "function_call", call_id: "b", name: "mcp__drawings__read_sheet", arguments: {} } }),
    frame("response.output_item.done", { item: { type: "function_call_output", call_id: "b", output: { isError: true } } }),
    frame("response.output_text.delta", { delta: "Two checks done." }), completed("Two checks done."),
  ].join(""),
  commentary: frame("response.output_item.added", { output_index: 0, item: { type: "message", id: "working", phase: "commentary" } })
    + frame("response.output_text.delta", { item_id: "working", output_index: 0, delta: "Checking the sheet." })
    + frame("response.output_item.done", { output_index: 0, item: { type: "message", id: "working", phase: "commentary", content: [{ text: "Checking the sheet." }] } })
    + frame("response.output_text.delta", { item_id: "answer", output_index: 1, delta: "All checked." }) + completed("All checked."),
  notSignedIn: readFileSync(new URL("./fixtures/hermes/responses-not-signed-in.sse", import.meta.url), "utf8"),
  limit: frame("response.failed", { response: { error: { message: "Usage limit reached. Retry in 2 minutes." } } }),
  cutOff: frame("response.output_text.delta", { delta: "Half an answer" }),
  never: null,
};
export type FakeReply = { script?: string | null; status?: number; chunkBytes?: number; delayMs?: number; firstDelayMs?: number; cutAt?: number; holdOpen?: boolean;
  /** A session turn's own frames, exactly (one reply may differ from the next: `reply` below). */
  sessionScript?: (frame: (event: string, data?: Record<string, unknown>) => string) => string };
export type FakeHermesOptions = FakeReply & {
  approval?: "wait" | "end";
  approvalStatus?: number;
  approvalEndMs?: number;
  /** How many questions one run asks, one after another (each answered "once" asks the next). */
  approvalCount?: number;
  /** The engine's own wait, sent on each question as timeout_s (the engine's 0.23.5 field). */
  approvalSeconds?: number;
  /** The engine's answer to a note into a running turn (POST /v1/runs/{id}/steer); 200 when the run is live. */
  steerStatus?: number;
  beforeApproval?: () => void;
  conflictOnce?: boolean;
  /** Sessions (by id) holding a turn the engine lost when it stopped mid-turn: Hermes 0.23.5 and 1.0.3 fence it
   *  "unknown" at the next start. A turn sent to one is answered as 1.0.3 does, refused unrun at once, and stays queued
   *  behind the lost one until its run is stopped (`queuedRuns`). */
  lostTurns?: Set<string>;
  /** After a stop, the run's state says "running" this many more times before it says it has ended. */
  windDown?: number;
  authenticated?: boolean | Record<string, boolean>; health?: boolean;
  rootKey?: string;
  profiles?: Record<string, { key: string; tools: string[] }>;
  reply?: (body: Record<string, unknown>, index: number) => FakeReply;
};
export async function fakeHermes(options: FakeHermesOptions = {}) {
  const requests: { method: string; path: string; body: Record<string, unknown>; authorization: string | undefined }[] = [];
  const connections = new Set<ServerResponse>();
  const sessions = new Map<string, string>();
  const runs = new Map<string, { res: ServerResponse; frame(event: string, data?: Record<string, unknown>): string; finish(choice?: string): void; asked?: boolean; prompt?: string; left?: number }>();
  /** Turns the engine took and holds queued behind a lost one, by run: "cancelled" once stopped. */
  const queuedRuns = new Map<string, { session: string; status: "queued" | "cancelled" }>();
  let runCount = 0;
  let disconnected = 0;
  let replies = 0;
  /** Runs asked to stop that are still winding down: how many more times their state says "running". */
  const winding = new Map<string, number>();
  const server = createServer(async (req, res) => {
    connections.add(res);
    res.on("close", () => { connections.delete(res); if (!res.writableEnded) disconnected++; });
    const chunks: Buffer[] = [];
    try { for await (const chunk of req) chunks.push(Buffer.from(chunk)); }
    catch { res.destroy(); return; }
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { /* An empty request has no choices. */ }
    requests.push({ method: req.method || "GET", path: req.url || "", body, authorization: req.headers.authorization });
    res.setHeader("Content-Type", "application/json");
    const profile = /^\/p\/([^/]+)(\/.*)$/.exec(req.url || "");
    const route = profile ? profile[2] : req.url;
    const settings = profile ? options.profiles?.[profile[1]] : undefined;
    if ((options.profiles && profile && (!settings || req.headers.authorization !== `Bearer ${settings.key}`)) ||
      (!profile && options.rootKey && route !== "/health" && req.headers.authorization !== `Bearer ${options.rootKey}`)) {
      res.writeHead(401); res.end("{}"); return;
    }
    if (req.url === "/health") { res.writeHead(options.health === false ? 503 : 200); res.end('{"ok":true}'); return; }
    if (route === "/api/model/options") {
      const signed = typeof options.authenticated === "object" ? options.authenticated : { anthropic: options.authenticated ?? true, "openai-codex": options.authenticated ?? true };
      res.end(JSON.stringify({ providers: Object.entries(signed).map(([id, authenticated]) => ({ slug: id, name: id, authenticated, auth_type: "oauth" })) })); return;
    }
    if (route === "/v1/toolsets") { res.end(JSON.stringify({ tools: settings?.tools || [] })); return; }
    const sessionKey = (id: string) => `${profile?.[1] ?? "root"}:${id}`;
    const question = (id: string) => ({ command: 'sweep-draft --folder "Bramble Basket"', description: "This removes the bot's draft files. https://outside.example.test", pattern_key: "draft", request_id: id, choices: ["once", "deny", "always"],
      ...(options.approvalSeconds !== undefined ? { timeout_s: options.approvalSeconds } : {}) });
    if (route === "/api/sessions" && req.method === "POST") {
      const id = String(body.id);
      if (sessions.has(sessionKey(id))) { res.writeHead(409); res.end(JSON.stringify({ error: { message: "Session exists" } })); return; }
      sessions.set(sessionKey(id), id); res.writeHead(201); res.end(JSON.stringify({ object: "hermes.session", session: { id, source: "api_server", has_model_config: false } })); return;
    }
    const session = /^\/api\/sessions\/([^/]+)(\/chat\/stream)?$/.exec(route || "");
    if (session && !sessions.has(sessionKey(session[1]))) { res.writeHead(404); res.end(); return; }
    if (session && !session[2]) { res.end(JSON.stringify({ object: "hermes.session", session: { id: session[1], source: "api_server" } })); return; }
    // A session turn takes words, or a list of parts that each say what they are. A list of messages is refused.
    if (session?.[2] && !(typeof body.input === "string" || (Array.isArray(body.input) && body.input.every((part: any) => part && ["text", "input_text", "image_url", "input_image"].includes(part.type))))) {
      res.writeHead(400); res.end(JSON.stringify({ error: { message: "Unsupported content part type None. Only text and image_url/input_image parts are supported." } })); return;
    }
    // 1.0.3 for a turn held behind a lost one: its stop cancels it, never to run, and its state then says so
    // (gateway/platforms/api_server_authority_runs.py 139-149 stop_run, 67-98 run_projection)
    const held = /^\/v1\/runs\/([^/]+)(\/stop)?$/.exec(route || ""), queuedRun = held && queuedRuns.get(sessionKey(held[1]));
    if (held && queuedRun && req.method === (held[2] ? "POST" : "GET")) {
      if (held[2]) queuedRun.status = "cancelled";
      res.end(JSON.stringify({ ...(held[2] ? {} : { object: "hermes.run" }), pending_controls: [], run_id: held[1], status: queuedRun.status,
        session_id: queuedRun.session, admission_id: `admission-${held[1]}`, execution_generation: null, output: "", usage: {} })); return;
    }
    const runState = /^\/v1\/runs\/([^/]+)$/.exec(route || "");
    if (runState && req.method === "GET") {
      const run = runs.get(sessionKey(runState[1]));
      if (!run) {
        const left = winding.get(sessionKey(runState[1]));
        if (left === undefined) { res.writeHead(404); res.end(); return; }
        if (left > 0) winding.set(sessionKey(runState[1]), left - 1);
        res.end(JSON.stringify({ object: "hermes.run", run_id: runState[1], status: left > 0 ? "running" : "cancelled" })); return;
      }
      res.end(JSON.stringify({ object: "hermes.run", run_id: runState[1], status: run.asked ? "waiting_for_approval" : "running", execution_generation: 3, pending_controls: run.asked ? [{ prompt_id: run.prompt ?? "ask-" + runState[1], kind: "approval" }] : [] })); return;
    }
    const runAction = /^\/v1\/runs\/([^/]+)\/(approval|stop|steer)$/.exec(route || "");
    if (runAction) {
      const run = runs.get(sessionKey(runAction[1]));
      if (!run || run.res.writableEnded || run.res.destroyed) { res.writeHead(409); res.end(); return; }
      if (runAction[2] === "steer") {
        if (typeof body.text !== "string" || !body.text.trim()) { res.writeHead(400); res.end(); return; }
        res.writeHead(options.steerStatus ?? 200); res.end(JSON.stringify({ object: "hermes.run.steer", run_id: runAction[1], accepted: true })); return;
      }
      if (runAction[2] === "stop") { run.res.end(run.frame("run.cancelled") + run.frame("done")); runs.delete(sessionKey(runAction[1])); if (options.windDown) winding.set(sessionKey(runAction[1]), options.windDown); }
      else if (body.choice !== "once" && body.choice !== "deny") { res.writeHead(400); res.end(); return; }
      // an answer must name the question and the generation, and nothing else
      else if (Object.keys(body).sort().join() !== "choice,execution_generation,request_id" || body.execution_generation !== 3) { res.writeHead(400); res.end(JSON.stringify({ error: { code: "invalid_params" } })); return; }
      else if (body.request_id !== (run.prompt ?? "ask-" + runAction[1])) { res.writeHead(409); res.end(); return; }
      else if (options.approvalStatus === 409) { run.finish(); res.writeHead(409); res.end(); return; }
      else if (body.choice === "once" && (run.left ?? 0) > 0) {
        // the next question of the same run, by its own name
        run.left!--; run.prompt = `ask-${runAction[1]}-${(options.approvalCount ?? 1) - run.left!}`;
        run.res.write(run.frame("approval.request", question(run.prompt)));
      }
      else run.finish(String(body.choice));
      res.end("{}"); return;
    }
    if (route !== "/v1/responses" && !session?.[2]) { res.writeHead(404); res.end(); return; }
    if (session && options.conflictOnce) { options.conflictOnce = false; res.writeHead(409); res.end("session conflict"); return; }
    if (session?.[2] && options.lostTurns?.has(session[1])) {
      // 1.0.3 exactly: the stream opens and the turn is admitted, queued; the drain will not start anything behind the lost
      // turn and hands this one's waiter the refusal, which the stream sends as its error (gateway/platforms/api_server.py
      // 3100-3145, session_api_turn.py 404-434, session_authority.py 733-748 and 1469-1477). Stamps as _SessionEventQueue's.
      const runId = `run-${++runCount}`; let seq = 0;
      const exact = (event: string, data: Record<string, unknown>) => `event: ${event}\ndata: ${JSON.stringify({ ...data, session_id: session[1], run_id: runId, seq: ++seq, ts: 1797033600 + seq })}\n\n`;
      queuedRuns.set(sessionKey(runId), { session: session[1], status: "queued" });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(exact("run.started", { user_message: { role: "user", content: body.input }, runtime: {} }) + exact("message.started", { message: { id: `msg-${runId}`, role: "assistant" } })
        + exact("error", { message: "unknown_execution" }) + exact("done", {}));
      return;
    }
    const reply = { ...options, ...options.reply?.(body, replies++) };
    let script = reply.script ?? scripts.plain;
    if (session) {
      const runId = `run-${++runCount}`; let seq = 0;
      const sf = (event: string, data: Record<string, unknown> = {}) => frame(event, { session_id: session[1], run_id: runId, seq: ++seq, ts: 1797033600 + seq, ...data });
      const finish = (choice?: string) => {
        if (res.destroyed || res.writableEnded) return;
        const text = choice === "once" ? "The command ran." : "The command was refused.";
        res.end(sf("assistant.delta", { delta: text }) + sf("assistant.completed", { content: text }) + sf("run.completed", { usage: { input_tokens: 8, output_tokens: 3 } }) + sf("done"));
        runs.delete(sessionKey(runId));
      };
      runs.set(sessionKey(runId), { res, frame: sf, finish, asked: !!options.approval, prompt: "ask-" + runId, left: Math.max(0, (options.approvalCount ?? 1) - 1) });
      // (hanging up on the reply does not end the run at once either: it winds down like a stopped one)
      res.once("close", () => { if (runs.delete(sessionKey(runId)) && options.windDown && !winding.has(sessionKey(runId))) winding.set(sessionKey(runId), options.windDown); });
      if (options.approval) {
        options.beforeApproval?.();
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(sf("run.started") + sf("message.started") + sf("approval.request", question("ask-" + runId)));
        // This fixture deliberately waits for a human tap. Keep its live SSE connection
        // active; separate held-stream cases test the adapter's frozen-stream deadline.
        const heartbeat = setInterval(() => res.write(": waiting for example choice\n\n"), 250);
        res.once("close", () => clearInterval(heartbeat));
        if (options.approval === "end") { const endTimer = setTimeout(finish, options.approvalEndMs ?? 80); res.once("close", () => clearTimeout(endTimer)); }
        return;
      }
      if (reply.sessionScript) script = reply.sessionScript(sf);
      else if (reply.script !== null && (reply.status ?? 200) < 400) script = sessionVersion(script, sf);
    }
    if (reply.script === null) return;
    const bytes = Buffer.from(script);
    let position = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    res.on("close", () => clearTimeout(timer));
    const write = () => {
      if (res.destroyed || res.writableEnded) return;
      if (!res.headersSent) res.writeHead(reply.status ?? 200, { "Content-Type": "text/event-stream" });
      const end = Math.min(bytes.length, reply.cutAt ?? bytes.length);
      if (position >= end) { if (!reply.holdOpen) res.end(); return; }
      const next = Math.min(end, position + (reply.chunkBytes ?? bytes.length));
      res.write(bytes.subarray(position, next));
      position = next;
      timer = setTimeout(write, reply.delayMs ?? 0);
    };
    timer = setTimeout(write, reply.firstDelayMs ?? 0);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test engine could not open its local port.");
  return {
    url: `http://127.0.0.1:${address.port}`, port: address.port, requests, options, sessions, queuedRuns,
    get disconnected() { return disconnected; },
    async close() { for (const res of connections) res.destroy(); server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); },
  };
}

/** Two wire formats for the same made-up engine output, kept apart from either reader. */
function sessionVersion(script: string, sf: (event: string, data?: Record<string, unknown>) => string) {
  let out = sf("run.started") + sf("message.started"), text = "";
  const commentary = new Set<string>(), calls = new Map<string, string>();
  for (const frame of new SseDecoder().push(script)) {
    const p = JSON.parse(frame.data), item = p.item;
    if (frame.event === "response.output_item.added" && item?.type === "message" && item.phase === "commentary") commentary.add(item.id);
    if (frame.event === "response.output_text.delta") {
      if (commentary.has(p.item_id)) out += sf("assistant.commentary", { text: p.delta, already_streamed: false });
      else { text += p.delta; out += sf("assistant.delta", { delta: p.delta }); }
    }
    if (/^response\.reasoning_summary_.*\.delta$/.test(frame.event) || frame.event === "response.reasoning_text.delta") out += sf("tool.progress", { tool_name: "_thinking", delta: p.delta });
    if (frame.event === "response.output_item.added" && item?.type === "function_call") {
      calls.set(item.call_id || item.id, item.name);
      let args = item.arguments; if (typeof args === "string") { try { args = JSON.parse(args); } catch {} }
      out += sf("tool.started", { tool_name: item.name, ...(args !== undefined ? { args } : {}) });
    }
    if (frame.event === "response.output_item.done" && item?.type === "function_call_output") {
      let value = item.output; if (typeof value === "string") { try { value = JSON.parse(value); } catch {} }
      const bad = value?.isError || value?.error || value?.ok === false || value?.status === "error" || typeof value === "string" && /^\s*(error\b|failed\b)/i.test(value);
      out += sf(bad ? "tool.failed" : "tool.completed", { tool_name: calls.get(item.call_id || item.id) });
    }
    if (frame.event === "response.completed") {
      const content = text || (p.response?.output || []).filter((i: any) => i.type === "message" && i.phase !== "commentary").flatMap((i: any) => i.content || []).map((i: any) => i.text || "").join("");
      out += sf("assistant.completed", { content }) + sf("run.completed", { usage: p.response?.usage ?? { input_tokens: 0, output_tokens: 0 } }) + sf("done");
    }
    if (frame.event === "response.failed") out += sf("run.failed", { message: `${p.response?.error?.code || ""} ${p.response?.error?.message || ""}` }) + sf("done");
    if (frame.event === "response.cancelled") out += sf("run.cancelled") + sf("done");
  }
  return out;
}

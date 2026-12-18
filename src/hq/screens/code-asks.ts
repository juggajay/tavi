import type { IncomingMessage, ServerResponse } from "node:http";
import type { Bot } from "../contract.js";
import type { TurnCtx } from "../../brain/turn.js";
import type { Computer } from "./service.js";
import { createItem, getItem, publishItem, updateItem } from "../../store/items.js";
import { itemBot } from "../ownership.js";
import { audit } from "../../store/log.js";
import { validCode, type CodeAsk } from "../../logins/code-shape.js";
import { typeCode, type TypedCode } from "./code-typing.js";
import { openTyping } from "../holds/passes.js";

type Card = Extract<ReturnType<typeof createItem>, { kind: "code_ask" }>;
export type CodeDeps = {
  bot(id: string): Bot | undefined; computer(bot: Bot): Computer; open(): boolean;
  picture(id: string): Promise<Buffer>; reserve(id: string): () => void;
  notice(id: string, text: string): void; now?(): number;
};
export class CodeAsks {
  private active = new Map<string, Card>();
  private pictures = new Map<string, Set<Promise<Buffer>>>();
  private closed = false;
  constructor(private deps: CodeDeps) {}
  private key(bot: string, practice: boolean) { return practice ? `practice:${bot}` : bot; }
  private now() { return this.deps.now?.() ?? Date.now(); }
  private reason(bot?: Bot) {
    if (this.closed || !this.deps.open()) return "Open the safety switch before typing a code.";
    if (!bot?.computer) return "This bot has no computer.";
    const screen = this.deps.computer(bot);
    if (screen.state !== "ready") return "The bot's computer is not ready.";
    if (screen.controlledBy === "owner") return "Hand back the mouse and keyboard before typing a code.";
    return "";
  }
  ask(ctx: TurnCtx, site: string) {
    const bot = this.deps.bot(ctx.turn.bot ?? ctx.bot ?? "");
    const why = this.reason(bot);
    if (why) throw new Error(why);
    if (!site.trim() || site.length > 80 || /[\r\n\0]/.test(site)) throw new Error("Use a site name of 1 to 80 characters.");
    const key = this.key(bot!.id, ctx.test), old = this.active.get(key);
    if (old?.payload.state === "typing") throw new Error("Wait for the code being typed before asking again.");
    if (old) updateItem(old.id, { payload: { state: "done", message: "Replaced by a new code card." } });
    if (ctx.test) ctx.turn.persist = false;
    const item = createItem(ctx.turn, { kind: "code_ask", title: "Texted code", source: "Your code goes only to this bot's browser",
      payload: { bot: bot!.id, botName: bot!.name, site: site.trim(), expires: this.now() + 600_000, practice: ctx.test, state: "open", message: "" } }) as Card;
    this.active.set(key, item);
    publishItem(item, ctx.turn, true, false, old?.id);
    return item;
  }
  status(bot: string, id: string): CodeAsk {
    const item = getItem(id);
    if (item?.kind !== "code_ask" || item.payload.bot !== bot || itemBot(item) !== bot) throw new Error("Open this bot's own code card.");
    const key = this.key(bot, item.payload.practice), current = this.active.get(key);
    if (item.payload.state !== "done" && (current?.id !== id || (item.payload.state === "open" && this.now() >= item.payload.expires))) {
      updateItem(id, { payload: { state: "done", message: "This code card has expired. Ask the bot for a new one." } });
      if (current?.id === id) this.active.delete(key);
      return { ...item.payload, state: "done", message: "This code card has expired. Ask the bot for a new one." };
    }
    return item.payload;
  }
  async picture(bot: string, id: string, again: boolean) {
    const state = this.status(bot, id), why = this.reason(this.deps.bot(bot));
    if (why) throw new Error(why);
    if (state.state === "typing" || this.active.get(bot)?.payload.state === "typing" || (state.state !== "open" && !again)) throw new Error("Choose Look again to see the screen now.");
    const work = this.deps.picture(bot);
    const pending = this.pictures.get(bot) ?? new Set<Promise<Buffer>>(); pending.add(work); this.pictures.set(bot, pending);
    try { return await work; }
    finally { pending.delete(work); if (!pending.size) this.pictures.delete(bot); }
  }
  async submit(botId: string, id: string, code: unknown): Promise<CodeAsk> {
    if (!validCode(code)) throw new Error("Use 4 to 12 letters or digits, with no spaces.");
    const state = this.status(botId, id);
    if (state.practice) throw new Error("This is practice. Nothing can be typed from this card.");
    if (state.state !== "open") throw new Error("This code card has already ended. Ask the bot for a new one.");
    // Claim before waiting. Even a failed attempt cannot be sent twice.
    updateItem(id, { payload: { state: "typing", message: "Typing your code..." } });
    this.active.get(botId)!.payload.state = "typing";
    let release: (() => void) | undefined;
    let result: TypedCode = { ok: false, host: "", message: "The code could not be typed. Ask the bot for a new code card." };
    const bot = this.deps.bot(botId), box = JSON.stringify(bot?.box);
    const allowed = () => this.now() < state.expires && !this.reason(this.deps.bot(botId)) && JSON.stringify(this.deps.bot(botId)?.box) === box;
    try {
      const why = this.reason(bot);
      if (why) result.message = why;
      else {
        release = this.deps.reserve(botId);
        await Promise.allSettled(this.pictures.get(botId) ?? []);
        // The page hold lets Tavi's own typing of his code through, for this moment only (hq/holds/passes.ts).
        const typed = await openTyping(botId);
        try { result = await typeCode(bot!, code, allowed); }
        finally { await typed(); }
      }
    } catch { /* A browser or transport error may contain the input. Keep fixed words only. */ }
    finally { code = undefined; release?.(); }
    const next = updateItem(id, { payload: { state: "done", message: result.message } }) as Card;
    this.active.delete(botId);
    audit("user", result.ok ? "code.typed" : "code.not_typed", botId, { host: result.host });
    this.deps.notice(botId, result.ok ? "The owner typed the code." : `The code could not be typed. ${result.message}`);
    return next.payload;
  }
  close() { this.closed = true; this.active.clear(); }
}

let mounted: CodeAsks | undefined;
export function installCodeAsks(deps: CodeDeps) {
  mounted?.close(); const service = new CodeAsks(deps); mounted = service;
  return () => { service.close(); if (mounted === service) mounted = undefined; };
}
export function askForCode(ctx: TurnCtx, site: string) {
  if (!mounted) throw new Error("The bot's computer is not ready.");
  return mounted.ask(ctx, site);
}

// The owner route reads its own small body. Never hand raw parser or transport errors to a caller or logger.
export async function codeRoute(req: IncomingMessage, res: ServerResponse, route: string): Promise<boolean> {
  const match = /^\/bots\/([a-z0-9][a-z0-9-]{0,24})\/code-asks\/(itm_[a-f0-9]+)(\/picture)?$/.exec(route);
  if (!match) return false;
  const send = (status: number, value: unknown) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(value)); };
  let buffers: Buffer[] = [];
  try {
    if (!mounted) { send(503, { error: "The bot's computer is not ready." }); return true; }
    if (req.method === "GET" && match[3]) {
      const value = await mounted.picture(match[1], match[2], new URL(req.url!, "http://local").searchParams.get("again") === "1");
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); res.end(value);
    } else if (req.method === "GET") send(200, mounted.status(match[1], match[2]));
    else if (req.method === "POST" && !match[3]) {
      let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 1024) throw new Error(); buffers.push(Buffer.from(chunk)); }
      let value: any;
      try { value = JSON.parse(Buffer.concat(buffers).toString("utf8")); }
      catch { send(400, { error: "Use 4 to 12 letters or digits, with no spaces." }); return true; }
      if (!value || Object.keys(value).length !== 1 || !validCode(value.code)) { send(400, { error: "Use 4 to 12 letters or digits, with no spaces." }); return true; }
      const code = value.code; value.code = undefined; value = undefined;
      send(200, await mounted.submit(match[1], match[2], code));
    } else send(405, { error: "This code card cannot do that." });
  } catch {
    // Read safe state separately: it cannot include any submitted input or remote error text.
    let state: CodeAsk | undefined;
    try { state = mounted?.status(match[1], match[2]); } catch {}
    send(400, { error: state?.practice ? "This is practice. Nothing can be typed from this card." : state?.state === "done" ? "This code card has ended. Ask the bot for a new one." : "The code could not be typed. Check the computer and ask for a new code card." });
  } finally { for (const buffer of buffers) buffer.fill(0); buffers = []; }
  return true;
}

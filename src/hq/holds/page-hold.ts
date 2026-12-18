// The page hold (18 December 2026): Tavi's own link to each bot's browser, which puts page-script.ts in every page and
// frame, keeps it told what is let through (passes.ts), and hears what it held. When it holds something, the bot's
// running turn is told in plain words why and what it can do instead (steer.ts), and the record keeps it.
//
// What it stops: the ordinary press of a shop's order or pay button and ordinary typing into password and card boxes,
// which is how an over-eager bot would actually do it. What it does not stop: a page's script being told to send the
// order itself (a form sent from script, a request the page makes), the bot's raw browser commands or terminal, a
// browser the bot starts itself, a final button labelled only Continue or Next, and anything while this link is down.
// A dropped link is recorded and made again; while it is down, new pages are not held.
import { WebSocket } from "ws";
import type { Bot } from "../contract.js";
import { screenPorts } from "../../guard/fence.js";
import { audit } from "../../store/log.js";
import { pageScript, WORLD, BINDING, KEY } from "./page-script.js";
import { passState, onPassChange, closeOrderPass, onShop } from "./passes.js";
import { tellLiveRun } from "./steer.js";

export type HeldPress = { bot: string; host: string; label: string; title: string; summary: string; path: string; at: number };
const plain = (text: unknown, max: number) => String(text ?? "").replace(/[\u0000-\u001f\u007f"`]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const hostOf = (text: unknown) => { const h = String(text ?? "").toLowerCase(); return /^[a-z0-9.-]{1,253}$/.test(h) ? h : "this site"; };

/** The plain words a bot's running turn is told when something is held. */
export const HOLD_WORDS = {
  order: (host: string, label: string) => `(Tavi) Held: the "${label}" press on ${host} did not go through, and nothing was ordered. Placing an order needs his yes first. For groceries from his chosen shop, use review_groceries and may_order_groceries. For any other order, call ask_to_order and wait: his tap on that card lets one press through on this shop. Do not look for another way to press it.`,
  again: (host: string, label: string) => `(Tavi) That "${label}" press on ${host} came a moment before his yes reached the page, so it did not go through and nothing was ordered. Press it once more, once.`,
  password: (host: string) => `(Tavi) Held: typing into a password box on ${host} did not go through. Bots never type passwords. Use browser_vault (list, then fill with its handle) for a saved login, or call saved_logins so he can save one.`,
  card: (host: string) => `(Tavi) Held: typing card details on ${host} did not go through, and the box was put back as it was. Bots never type card numbers or card security codes. Stop and tell him what the page needs; he can enter card details himself by taking control of your screen.`,
};

const presses = new Map<string, HeldPress>();
/** The last order press held on this bot's browser, if it was in the last 15 minutes (for the Approve card). */
export function lastHeldPress(bot: string, now = Date.now()): HeldPress | undefined {
  const p = presses.get(bot);
  return p && now - p.at <= 15 * 60_000 ? p : undefined;
}
/** Tests only: a press as the page would report it. */
export function noteHeldPress(p: HeldPress) { presses.set(p.bot, p); }

type Tell = (bot: string, text: string) => Promise<"told" | "untold">;
export type PageHoldOptions = { tell?: Tell; retryMs?: readonly number[]; callMs?: number; quietMs?: number };
type Pending = { resolve(value: any): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };
type Target = { type: string; contexts: Map<number, string> };

/** One bot's link: made, kept and made again while the bot's computer is ready. */
class Link {
  private socket?: WebSocket;
  private next = 0;
  private waiting = new Map<number, Pending>();
  private targets = new Map<string, Target>();
  private pages = new Set<string>();
  private wanted = true;
  private tries = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private everLinked = false;
  private saidAt = new Map<string, number>();
  private beat?: ReturnType<typeof setInterval>;
  linked = false;
  constructor(readonly bot: string, private port: number, private o: Required<PageHoldOptions>) { void this.connect(); }

  stop() {
    this.wanted = false; clearTimeout(this.timer);
    this.socket?.terminate(); this.drop();
  }
  private drop() {
    clearInterval(this.beat);
    for (const w of this.waiting.values()) { clearTimeout(w.timer); w.reject(new Error("closed")); }
    this.waiting.clear(); this.targets.clear(); this.pages.clear();
    if (this.linked) { this.linked = false; audit("system", "hold.link_lost", this.bot, { why: "Tavi's link to the bot's browser dropped; it is being made again. New pages are not held until it is." }); }
  }
  private later() {
    if (!this.wanted) return;
    const gaps = this.o.retryMs;
    this.timer = setTimeout(() => void this.connect(), gaps[Math.min(this.tries++, gaps.length - 1)]);
    this.timer.unref?.();
  }
  private async connect() {
    if (!this.wanted) return;
    let address: string;
    try {
      const response = await fetch(`http://127.0.0.1:${this.port}/json/version`, { redirect: "error", signal: AbortSignal.timeout(2000) });
      const info = response.ok ? await response.json() as { webSocketDebuggerUrl?: unknown } : undefined;
      const url = new URL(String(info?.webSocketDebuggerUrl ?? ""));
      if (url.protocol !== "ws:" || url.hostname !== "127.0.0.1" || url.port !== String(this.port) || url.username || url.password || url.search || url.hash ||
        !/^\/devtools\/browser\/[A-Za-z0-9_-]+$/.test(url.pathname)) throw new Error("not the browser");
      address = url.href;
    } catch { this.later(); return; }
    if (!this.wanted) return;
    const socket = new WebSocket(address, { followRedirects: false, handshakeTimeout: 2000 });
    this.socket = socket;
    socket.on("message", (raw) => this.message(raw));
    socket.on("error", () => {});
    socket.on("close", () => { if (this.socket === socket) { this.socket = undefined; this.drop(); this.later(); } });
    socket.on("open", async () => {
      try {
        await this.send("Target.setDiscoverTargets", { discover: true });
        this.tries = 0; this.linked = true;
        // The pages hold only while Tavi keeps speaking to them (page-script.ts): every ten seconds.
        this.beat = setInterval(() => void this.tellPages(), 10_000); this.beat.unref?.();
        audit("system", "hold.link_made", this.bot, { again: this.everLinked });
        this.everLinked = true;
      } catch { socket.terminate(); }
    });
  }
  private send(method: string, params: unknown, sessionId?: string): Promise<any> {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("closed"));
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error("slow")); }, this.o.callMs);
      this.waiting.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }), (error) => {
        if (error) { clearTimeout(timer); this.waiting.delete(id); reject(error); }
      });
    });
  }
  private message(raw: unknown) {
    let m: { id?: number; method?: string; params?: any; result?: unknown; error?: unknown; sessionId?: string };
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (typeof m.id === "number") {
      const w = this.waiting.get(m.id);
      if (!w) return;
      clearTimeout(w.timer); this.waiting.delete(m.id);
      if (m.error) w.reject(new Error("refused")); else w.resolve(m.result);
      return;
    }
    const p = m.params ?? {}, session = m.sessionId;
    switch (m.method) {
      case "Target.targetCreated":
        // ("attached" says only that someone is: the bot's own browser tool usually is.)
        if (p.targetInfo?.type === "page" && typeof p.targetInfo.targetId === "string" && !this.pages.has(p.targetInfo.targetId)) {
          this.pages.add(p.targetInfo.targetId);
          void this.send("Target.attachToTarget", { targetId: p.targetInfo.targetId, flatten: true }).catch(() => { this.pages.delete(p.targetInfo.targetId); });
        }
        return;
      case "Target.attachedToTarget": {
        const type = String(p.targetInfo?.type ?? ""), id = String(p.sessionId ?? "");
        if (!id || this.targets.has(id)) return;
        if (type !== "page" && type !== "iframe") { void this.send("Runtime.runIfWaitingForDebugger", {}, id).catch(() => {}); return; }
        this.targets.set(id, { type, contexts: new Map() });
        void this.prepare(id);
        return;
      }
      case "Target.targetDestroyed": this.pages.delete(String(p.targetId ?? "")); return;
      case "Target.detachedFromTarget": this.targets.delete(String(p.sessionId ?? "")); return;
      case "Runtime.executionContextCreated":
        if (session && p.context?.name === WORLD && typeof p.context.id === "number") {
          this.targets.get(session)?.contexts.set(p.context.id, String(p.context.origin ?? ""));
          void this.tellPage(session, p.context.id);
        }
        return;
      // A frame with a new document: made sure it holds (below), as the browser does not always run the script there.
      case "Page.frameNavigated":
        if (session && this.targets.has(session) && typeof p.frame?.id === "string") void this.ensure(session, p.frame.id);
        return;
      case "Runtime.executionContextDestroyed": this.targets.get(session ?? "")?.contexts.delete(p.executionContextId); return;
      case "Runtime.executionContextsCleared": this.targets.get(session ?? "")?.contexts.clear(); return;
      case "Runtime.bindingCalled":
        if (p.name === BINDING && typeof p.payload === "string" && p.payload.length <= 8000 && session && this.targets.get(session)?.contexts.has(p.executionContextId)) void this.held(p.payload);
        return;
    }
  }
  private async prepare(session: string) {
    try {
      await this.send("Runtime.addBinding", { name: BINDING, executionContextName: WORLD }, session);
      await this.send("Runtime.enable", {}, session);
      await this.send("Page.addScriptToEvaluateOnNewDocument", { source: pageScript(), worldName: WORLD, runImmediately: true }, session);
      await this.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, session);
      await this.send("Page.enable", {}, session);
      const tree = await this.send("Page.getFrameTree", {}, session);
      const frames: string[] = [];
      const walk = (node: any) => { if (typeof node?.frame?.id === "string") frames.push(node.frame.id); for (const child of node?.childFrames ?? []) walk(child); };
      walk(tree?.frameTree);
      await Promise.allSettled(frames.map((frame) => this.ensure(session, frame)));
    } catch { /* a page that closed while being prepared */ }
    void this.send("Runtime.runIfWaitingForDebugger", {}, session).catch(() => {});
  }
  /** The frame's document holds: the hold's own world in it, with the script (which runs once in a world). */
  private async ensure(session: string, frameId: string) {
    try {
      const world = await this.send("Page.createIsolatedWorld", { frameId, worldName: WORLD }, session);
      if (typeof world?.executionContextId === "number") await this.send("Runtime.evaluate", { expression: pageScript(), contextId: world.executionContextId }, session);
    } catch { /* a frame that went away */ }
  }
  private stateWords() {
    const s = passState(this.bot);
    return JSON.stringify({ order: s.order ? { host: s.order.host, id: String(s.order.until), left: s.order.until - Date.now() } : null, owner: s.owner, typing: s.typing });
  }
  private tellPage(session: string, context: number) {
    return this.send("Runtime.evaluate", { expression: `globalThis[${JSON.stringify(KEY)}] && globalThis[${JSON.stringify(KEY)}].set(${this.stateWords()})`, contextId: context }, session).catch(() => {});
  }
  /** How many pages and frames hold now (tests). */
  heard() { return [...this.targets.values()].reduce((n, t) => n + t.contexts.size, 0); }
  /** Tests only: the link drops as if the browser had gone away for a moment. */
  dropForTest() { this.socket?.terminate(); }
  /** Every page and frame is told the state now. */
  async tellPages() {
    await Promise.allSettled([...this.targets].flatMap(([session, t]) => [...t.contexts.keys()].map((c) => this.tellPage(session, c))));
  }
  private async held(payload: string) {
    let what: Record<string, unknown>;
    try { what = JSON.parse(payload); } catch { return; }
    const host = hostOf(what.host), label = plain(what.label, 60) || "order";
    const kind = String(what.kind);
    if (kind === "used") {
      const pass = passState(this.bot).order;
      if (pass && String(pass.until) === String(what.pass)) closeOrderPass(this.bot);
      audit("system", "hold.order_let_through", this.bot, { host, button: label, why: pass?.why ?? null, approval: pass?.ref ?? null });
      return;
    }
    if (kind === "order") {
      presses.set(this.bot, { bot: this.bot, host, label, title: plain(what.title, 120), summary: String(what.summary ?? "").slice(0, 900), path: plain(what.path, 200), at: Date.now() });
      const pass = passState(this.bot).order;
      if (pass && onShop(host, pass.host)) {
        // His yes is open for this shop, but this page had not heard yet: it hears now, and the bot presses once more.
        audit("system", "hold.order", this.bot, { host, button: label, pass: "not yet on the page" });
        await this.tellPages();
        await this.say("again", HOLD_WORDS.again(host, label), 0);
        return;
      }
      audit("system", "hold.order", this.bot, { host, button: label });
      await this.say("order", HOLD_WORDS.order(host, label));
      return;
    }
    if (kind === "password" || kind === "card-box" || kind === "card-number") {
      audit("system", "hold.secret", this.bot, { host, what: kind === "password" ? "password" : "card" });
      await this.say(kind === "password" ? "password" : "card", kind === "password" ? HOLD_WORDS.password(host) : HOLD_WORDS.card(host));
    }
  }
  /** Tells the bot's running turn, at most once in ten seconds for the same kind of hold. */
  private async say(kind: string, text: string, quietMs = this.o.quietMs) {
    const now = Date.now(), last = this.saidAt.get(kind) ?? 0;
    if (quietMs && now - last < quietMs) return;
    this.saidAt.set(kind, now);
    const result = await this.o.tell(this.bot, text);
    if (result === "untold") audit("system", "hold.untold", this.bot, { kind, why: "no running turn took the words" });
  }
}

export class PageHolds {
  private links = new Map<string, { link: Link; port: number }>();
  private off: () => void;
  private o: Required<PageHoldOptions>;
  constructor(options: PageHoldOptions = {}) {
    this.o = { tell: options.tell ?? tellLiveRun, retryMs: options.retryMs ?? [1000, 2000, 5000, 10_000, 30_000], callMs: options.callMs ?? 5000, quietMs: options.quietMs ?? 10_000 };
    this.off = onPassChange((bot) => this.links.get(bot)?.link.tellPages());
  }
  /** Hold this bot's browser (its computer is ready). The same bot again changes nothing. */
  watch(bot: Bot) {
    let port: number;
    try {
      if (!bot.computer || bot.box.user !== `bot-${bot.id}`) return this.unwatch(bot.id);
      port = screenPorts(bot.box.user, bot.box).cdpPort;
    } catch { return this.unwatch(bot.id); }
    const now = this.links.get(bot.id);
    if (now?.port === port) return;
    now?.link.stop();
    this.links.set(bot.id, { link: new Link(bot.id, port, this.o), port });
  }
  /** Its computer stopped or went: the link is let go (the pages keep what they were told until they close). */
  unwatch(id: string) { const now = this.links.get(id); if (now) { now.link.stop(); this.links.delete(id); } }
  linked(id: string) { return !!this.links.get(id)?.link.linked; }
  /** Every page of this bot's browser is told the state now (tests, and passes that must reach the page first). */
  async tellPages(id: string) { await this.links.get(id)?.link.tellPages(); }
  /** How many pages and frames of this bot's browser hold now (tests). */
  heard(id: string) { return this.links.get(id)?.link.heard() ?? 0; }
  /** Tests only: the link drops for a moment. */
  dropForTest(id: string) { this.links.get(id)?.link.dropForTest(); }
  close() { this.off(); for (const id of [...this.links.keys()]) this.unwatch(id); }
}

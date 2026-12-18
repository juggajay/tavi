import { WebSocket } from "ws";
import type { Bot } from "../contract.js";
import { screenPorts } from "../../guard/fence.js";
import { validCode } from "../../logins/code-shape.js";

export const PAGE_REASON = "I can't tell which page is waiting for the code.";
export const FIELD_REASON = "Nothing on the bot's screen is ready for typing.";
export type TypedCode = { ok: boolean; host: string; message: string };
const failed = (message: string, host = ""): TypedCode => ({ ok: false, host, message });

// Return only focus, field readiness and the host. Do not read any page words or field values.
export const focusedField = `(() => {
  let e = document.activeElement;
  while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement;
  const visible = document.visibilityState === 'visible' && document.hasFocus();
  const r = e?.getBoundingClientRect(), s = e && getComputedStyle(e);
  const field = e && (e.tagName === 'TEXTAREA' || e.isContentEditable ||
    (e.tagName === 'INPUT' && ['text','tel','number','password','email','search','url'].includes(e.type)));
  return { visible, typing: !!(field && !e.disabled && !e.readOnly && !e.closest('[inert],[aria-disabled="true"],[aria-readonly="true"]') &&
    e.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true}) !== false &&
    r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth &&
    s.visibility === 'visible' && s.display !== 'none' && s.opacity !== '0'), host: location.hostname };
})()`;

export function channel(address: string) {
  const socket = new WebSocket(address, { followRedirects: false, handshakeTimeout: 1000, maxPayload: 64 * 1024 });
  let next = 0;
  const waiting = new Map<number, { resolve(value: any): void; reject(): void; timer: ReturnType<typeof setTimeout> }>();
  const stop = () => { for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(); } waiting.clear(); };
  socket.on("error", stop); socket.on("close", stop);
  socket.on("message", raw => {
    try {
      const value = JSON.parse(String(raw)), w = waiting.get(value.id);
      if (!w) return;
      clearTimeout(w.timer); waiting.delete(value.id);
      if (value.error) w.reject(); else w.resolve(value.result);
    } catch { stop(); }
  });
  const opened = new Promise<void>((resolve, reject) => {
    socket.once("open", resolve); socket.once("error", () => reject(new Error())); socket.once("close", () => reject(new Error()));
  });
  return {
    async send(method: string, params: unknown) {
      await opened;
      return new Promise<any>((resolve, reject) => {
        const id = ++next, no = () => reject(new Error());
        const timer = setTimeout(() => { waiting.delete(id); no(); }, 1000);
        waiting.set(id, { resolve, reject: no, timer });
        socket.send(JSON.stringify({ id, method, params }), error => { if (error) { clearTimeout(timer); waiting.delete(id); no(); } });
      });
    },
    close() { stop(); socket.terminate(); },
  };
}

export async function typeCode(bot: Bot, code: string, allowed: () => boolean): Promise<TypedCode> {
  if (!validCode(code)) return failed("Use 4 to 12 letters or digits, with no spaces.");
  const connections: ReturnType<typeof channel>[] = [];
  let host = "";
  try {
    if (!allowed() || bot.box.user !== `bot-${bot.id}`) return failed("The bot's computer is not ready.");
    const { cdpPort } = screenPorts(bot.box.user, bot.box);
    const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { redirect: "error", signal: AbortSignal.timeout(1000) });
    if (!response.ok) return failed(PAGE_REASON);
    const pages: unknown = await response.json();
    if (!Array.isArray(pages) || pages.length > 40) return failed(PAGE_REASON);
    const candidates = pages.filter(p => p?.type === "page");
    const answers = await Promise.all(candidates.map(async p => {
      let link: ReturnType<typeof channel> | undefined;
      try {
        const url = new URL(p.webSocketDebuggerUrl);
        if (url.protocol !== "ws:" || url.hostname !== "127.0.0.1" || url.port !== String(cdpPort) ||
          url.username || url.password || url.search || url.hash || !/^\/devtools\/page\/[A-Za-z0-9_-]+$/.test(url.pathname)) return null;
        link = channel(url.href); connections.push(link);
        const read = async () => (await link!.send("Runtime.evaluate", { expression: focusedField, returnByValue: true, timeout: 800 })).result?.value;
        // The whole page probe, including connecting, gets one second.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const state = await Promise.race([read(), new Promise<never>((_, reject) => { timer = setTimeout(() => { link?.close(); reject(new Error()); }, 1000); })]).finally(() => clearTimeout(timer));
        if (state?.visible !== true) return null;
        return { link, read, state };
      } catch { return null; }
    }));
    const focused = answers.filter(a => a !== null);
    if (focused.length !== 1) return failed(PAGE_REASON);
    const page = focused[0]!;
    if (page.state.typing !== true) return failed(FIELD_REASON);
    host = page.state.host;
    if (typeof host !== "string" || !/^[a-z0-9.-]{1,253}$/i.test(host)) return failed(PAGE_REASON);
    for (const character of code) {
      const state = await page.read();
      if (!allowed()) return failed("Typing stopped because the bot's computer is no longer available.", host);
      if (state?.visible !== true || state.host !== host) return failed(PAGE_REASON, host);
      if (state.typing !== true) return failed(FIELD_REASON, host);
      await page.link.send("Input.dispatchKeyEvent", { type: "char", text: character });
    }
    return { ok: true, host, message: `Typed into ${host}.` };
  } catch { return failed("The code could not be typed. Ask for a new code card before trying again.", host); }
  finally { code = ""; for (const link of connections) link.close(); }
}

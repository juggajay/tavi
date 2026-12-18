// A page on a bot's own computer, opened in its own browser (18 December 2026). The engine's browser tool refuses every
// private or loopback address for a browser it reaches by a control address, which is how the bots' browsers are
// reached, and its one switch for that opens everything private (the home network, this PC's own ports) to every page
// read. Here the browser and the terminal are the same fenced computer, so a bot's own server (localhost) or a file it
// made (~/projects) is no further than its terminal already reaches. This opens exactly those, and nothing else, by the
// browser's own control port, the way the code typing reaches it (code-typing.ts), from this PC's side.
//
// What counts as the bot's own (ownPage, seenOwn) is decided from the words of the address alone: only the names
// localhost, 127.0.0.1 and [::1], written so, with a port; never a name that leads there, an address with a name and @
// before the computer's name, a backslash, a space or a hidden character; never a Tavi port (the fence's own list,
// box/fence.sh). A file must be under /home/<its user>/projects, with no step back out. After it opens, the tab's address
// is read again for a few seconds: a page that sent the browser on to anywhere else is closed.
import type { Bot } from "../contract.js";
import { screenPorts } from "../../guard/fence.js";
import { channel } from "./code-typing.js";

/** Tavi's own ports on a bot's computer (the bots' fence refuses them too, box/fence.sh): its screen, its browser's
 *  control port, the engine and the terminal's door. Never a page a bot made. */
export const OWN_WORKINGS: [number, number][] = [[2222, 2222], [5910, 6009], [8650, 8749], [9210, 9309]];
const workings = (port: number) => OWN_WORKINGS.some(([a, b]) => port >= a && port <= b);
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const OWN_PAGE_WORDS = {
  notOwn: "That is not a page on your own computer, so it was not opened. This opens only a server you started on your computer (http://localhost:8000/, or 127.0.0.1 or [::1], with its port) or a file under ~/projects. Open other addresses with your browser tools as usual.",
  otherName: (host: string) => `This opens only the names localhost, 127.0.0.1 and [::1] on your own computer, written just so. "${host}" is another name, so it was not opened, even if it leads to your computer. Use http://localhost:<port>/.`,
  userInfo: "That address has words and an @ before the computer's name, which can hide where it really goes, so it was not opened. Write it with nothing before the name, for example http://localhost:8000/.",
  plain: "That address has a space, a backslash or a hidden character, which can change where it goes, so it was not opened. Write it plainly, for example http://localhost:8000/.",
  port: "Give the port your server listens on, from 1 to 65535, for example http://localhost:8000/. Nothing was opened.",
  workings: (port: number) => `Port ${port} is one of your computer's own workings (its screen, its browser or the engine), not a page you made, so it was not opened. Start your page's server on another port, such as 8000.`,
  notProjects: "That file is not under ~/projects, so it was not opened. Keep what you build in ~/projects/<name> and open it from there, for example ~/projects/booking-page/index.html.",
  elsewhere: (where: string) => `The page sent your browser on to ${where}, which is not on your own computer, so that tab was closed. Open other sites with your browser tools as usual.`,
  browser: "Your browser is not up just now, so nothing was opened. Say so; he can look at your computer in the panel once it is running again.",
} as const;

export type OwnPage = { url: string; kind: "server" | "file" };

/** The address to open for what the bot asked, or the words for why not. user: the bot's Linux user (bot-<id>). */
export function ownPage(asked: string, user: string): OwnPage | string {
  const s = asked.trim();
  // (control characters, and DEL; a backslash; nothing else is checked here, since a file's name may have spaces)
  if (/[\u0000-\u001f\u007f\\]/.test(s)) return OWN_PAGE_WORDS.plain;
  if (/^file:/i.test(s)) return ownFile(s, user, true);
  if (/^(~|\$HOME)\//.test(s) || s.startsWith("/")) return ownFile(s, user, false);
  const withScheme = /^(localhost|127\.0\.0\.1|\[::1\]):\d/i.test(s) ? `http://${s}` : s;
  const m = /^(https?):\/\/([^/?#]*)(.*)$/i.exec(withScheme);
  if (!m) return OWN_PAGE_WORDS.notOwn;
  if (/\s/.test(withScheme)) return OWN_PAGE_WORDS.plain;
  const [, scheme, authority, rest] = m;
  if (authority.includes("@")) return OWN_PAGE_WORDS.userInfo;
  const hp = /^(.*?)(?::(\d*))?$/.exec(authority)!;
  const host = hp[1].toLowerCase();
  if (!LOOPBACK.has(host)) return host ? OWN_PAGE_WORDS.otherName(hp[1].slice(0, 80)) : OWN_PAGE_WORDS.notOwn;
  if (!hp[2] || !/^\d{1,5}$/.test(hp[2])) return OWN_PAGE_WORDS.port;
  const port = Number(hp[2]);
  if (port < 1 || port > 65535) return OWN_PAGE_WORDS.port;
  if (workings(port)) return OWN_PAGE_WORDS.workings(port);
  let url: URL;
  try { url = new URL(`${scheme.toLowerCase()}://${host}:${port}${rest}`); } catch { return OWN_PAGE_WORDS.notOwn; }
  // (the address as the browser will read it must say the same: the same name, the same port, no name before it)
  const defaultPort = (url.protocol === "http:" && port === 80) || (url.protocol === "https:" && port === 443);
  if (url.hostname !== host || url.username || url.password || url.port !== (defaultPort ? "" : String(port))) return OWN_PAGE_WORDS.notOwn;
  return { url: url.href, kind: "server" };
}

/** A file under the bot's own ~/projects, as a file address, or why not. */
function ownFile(s: string, user: string, isUrl: boolean): OwnPage | string {
  const home = `/home/${user}`;
  let parts: string[];
  let tail = "";
  if (isUrl) {
    let url: URL;
    try { url = new URL(s); } catch { return OWN_PAGE_WORDS.notOwn; }
    if (url.protocol !== "file:" || url.host !== "" || url.username || url.password) return OWN_PAGE_WORDS.notOwn;
    try { parts = url.pathname.split("/").map((p) => decodeURIComponent(p)); } catch { return OWN_PAGE_WORDS.plain; }
    tail = url.search + url.hash;
  } else {
    const p = s.startsWith("~/") ? `${home}/${s.slice(2)}` : s.startsWith("$HOME/") ? `${home}/${s.slice(6)}` : s;
    parts = p.split("/");
  }
  if (parts.some((p) => /[\u0000-\u001f\u007f\\/]/.test(p))) return OWN_PAGE_WORDS.plain;
  // Never a step back, written or hidden: a path that climbs out of ~/projects is refused, not followed.
  if (parts.some((p) => p === "..")) return OWN_PAGE_WORDS.notProjects;
  const clean = parts.filter((p) => p !== "" && p !== ".");
  const base = ["home", user, "projects"];
  if (clean.length <= base.length || base.some((b, i) => clean[i] !== b)) return OWN_PAGE_WORDS.notProjects;
  return { url: `file:///${clean.map(encodeURIComponent).join("/")}${s.endsWith("/") && !tail ? "/" : ""}${tail}`, kind: "file" };
}

/** Whether a tab's address, as the browser reports it after opening, is still on the bot's own computer. */
export function seenOwn(seen: string, user: string): boolean {
  let url: URL;
  try { url = new URL(seen); } catch { return false; }
  if (url.protocol === "file:") {
    if (url.host !== "") return false;
    let parts: string[];
    try { parts = url.pathname.split("/").filter(Boolean).map((p) => decodeURIComponent(p)); } catch { return false; }
    return parts.length > 3 && parts[0] === "home" && parts[1] === user && parts[2] === "projects" && !parts.some((p) => p === ".." || p.includes("/"));
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username || url.password || !LOOPBACK.has(url.hostname)) return false;
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  return !workings(port);
}

/** Only an address's start is said back to the bot for a page that went elsewhere. */
const originOf = (seen: string) => { try { const u = new URL(seen); return u.origin !== "null" ? u.origin : `${u.protocol}…`; } catch { return "another address"; } };

export type Opened = { ok: true; url: string } | { ok: false; words: string };
/** Tests shorten the wait. watchMs: how long the tab's address is read again after opening. */
export const OWN_PAGE_TIMING = { watchMs: 3000, everyMs: 200 };

/**
 * Open the address in a new tab of the bot's own browser, by its control port on this PC's loopback, and bring that tab
 * to the front. port: its browser's control port (screenPorts). Every message to the browser is checked as the code
 * typing's are: the control address it gives must be this loopback port's, with nothing added.
 */
export async function openOnOwnBrowser(port: number, page: OwnPage, user: string): Promise<Opened> {
  let link: ReturnType<typeof channel> | undefined;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, { redirect: "error", signal: AbortSignal.timeout(1000) });
    if (!response.ok) return { ok: false, words: OWN_PAGE_WORDS.browser };
    const version = await response.json() as { webSocketDebuggerUrl?: unknown };
    const address = new URL(String(version.webSocketDebuggerUrl));
    if (address.protocol !== "ws:" || address.hostname !== "127.0.0.1" || address.port !== String(port) ||
      address.username || address.password || address.search || address.hash || !/^\/devtools\/browser\/[A-Za-z0-9_-]+$/.test(address.pathname))
      return { ok: false, words: OWN_PAGE_WORDS.browser };
    link = channel(address.href);
    const made = await link.send("Target.createTarget", { url: page.url });
    const targetId = made?.targetId;
    if (typeof targetId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(targetId)) return { ok: false, words: OWN_PAGE_WORDS.browser };
    await link.send("Target.activateTarget", { targetId });
    let last = page.url;
    const end = Date.now() + OWN_PAGE_TIMING.watchMs;
    for (;;) {
      const info = await link.send("Target.getTargetInfo", { targetId }).catch(() => undefined);
      const seen = info?.targetInfo?.url;
      // (a blank or not-loaded tab is still the one asked for; an error page keeps the address asked for, or none)
      if (typeof seen === "string" && seen && seen !== "about:blank" && !seen.startsWith("chrome-error:")) {
        if (!seenOwn(seen, user)) {
          await link.send("Target.closeTarget", { targetId }).catch(() => undefined);
          return { ok: false, words: OWN_PAGE_WORDS.elsewhere(originOf(seen)) };
        }
        last = seen;
      }
      if (Date.now() >= end) break;
      await new Promise((resolve) => setTimeout(resolve, OWN_PAGE_TIMING.everyMs));
    }
    return { ok: true, url: last };
  } catch { return { ok: false, words: OWN_PAGE_WORDS.browser }; }
  finally { link?.close(); }
}

/** A bot's browser control port, from its saved screen numbers (checked as the fence checks them). */
export const browserPort = (bot: Bot) => screenPorts(bot.box.user, bot.box).cdpPort;

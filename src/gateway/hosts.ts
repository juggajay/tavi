// Which addresses this gateway is really served at (reviewed 8 December). It listens on this PC's loopback; the phone
// reaches it through Tailscale Serve, which hands requests in on loopback with the phone's own Host (this PC's tailnet
// name, as https on 443 or 8443). The Origin check alone compared a page's Origin with the Host it sent, so a web page
// whose own name was made to resolve to 127.0.0.1 (DNS rebinding) was "same origin" with itself and could use every
// door. So every request and WebSocket must name one of these hosts:
//  - 127.0.0.1, localhost or [::1] on the gateway's own port (the desktop app, the PC's browser, Tavi's own scripts);
//  - the address the gateway was told to listen on (HOST), on its port, when that is not a wildcard;
//  - this PC's own Tailscale name(s) and tailnet addresses, read from `tailscale status` (never written down here), on
//    any port: nobody outside his tailnet can make a page answer to those names.
// The bots never come this way: their toolbox has its own listener (src/hq/toolbox/server.ts) with a key for each bot.
import { execFile } from "node:child_process";
import type { IncomingMessage } from "node:http";

export type Tailnet = { names: string[]; addresses: string[] };
const TAILSCALE = "C:\\Program Files\\Tailscale\\tailscale.exe";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const WILDCARD = new Set(["", "0.0.0.0", "::", "[::]"]);

/** This PC's own names and addresses on the tailnet, from `tailscale status --json` (read only). */
export function readTailscale(): Promise<Tailnet> {
  return new Promise((resolve) => execFile(TAILSCALE, ["status", "--json"], { windowsHide: true, timeout: 5000 }, (error, stdout) => {
    if (error) return resolve({ names: [], addresses: [] });
    try {
      const status = JSON.parse(String(stdout)) as { Self?: { DNSName?: unknown; TailscaleIPs?: unknown }; CertDomains?: unknown };
      const ips: unknown = status.Self?.TailscaleIPs;
      const names = [status.Self?.DNSName, ...(Array.isArray(status.CertDomains) ? status.CertDomains : [])].filter((n): n is string => typeof n === "string");
      resolve({ names, addresses: Array.isArray(ips) ? ips.filter((a): a is string => typeof a === "string") : [] });
    } catch { resolve({ names: [], addresses: [] }); }
  }));
}

let reader: () => Promise<Tailnet> = readTailscale;
let known = new Set<string>();
let triedAt = -Infinity;
let reading: Promise<void> | null = null;
/** Tests give made-up tailnet names here instead of this PC's. */
export function useTailnetReader(read: () => Promise<Tailnet>) { reader = read; known = new Set(); triedAt = -Infinity; }

const bracket = (address: string) => address.includes(":") && !address.startsWith("[") ? `[${address}]` : address;
/** Read this PC's tailnet names again, at most every ten seconds (a strange Host can't make it run more often). */
export function refreshTailnet(): Promise<void> {
  if (reading) return reading;
  if (Date.now() - triedAt < 10_000) return Promise.resolve();
  triedAt = Date.now();
  reading = reader().then((t) => {
    const next = new Set([...t.names.map((n) => n.trim().toLowerCase().replace(/\.$/, "")), ...t.addresses.map((a) => bracket(a.trim().toLowerCase()))].filter(Boolean));
    if (next.size) known = next; // a failed read keeps what was known
  }, () => undefined).finally(() => { reading = null; });
  return reading;
}

/** A Host header as name and port (http's 80 when it has none). Null when it cannot be one. */
export function splitHost(host: string | undefined): { name: string; port: number } | null {
  const h = (host ?? "").trim().toLowerCase();
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/.exec(h);
  return m ? { name: m[1], port: m[2] === undefined ? 80 : Number(m[2]) } : null;
}

/** Is this Host one the gateway is served at, as far as is known now? port: the port it is listening on. */
export function hostServed(host: string | undefined, port: number, bind = process.env.HOST ?? "127.0.0.1"): boolean {
  const h = splitHost(host);
  if (!h) return false;
  if (LOOPBACK.has(h.name)) return h.port === port;
  const b = bind.trim().toLowerCase();
  if (!WILDCARD.has(b) && bracket(b) === h.name) return h.port === port;
  return known.has(h.name);
}

/** The same, reading this PC's tailnet names again first when the Host is not yet known (Tailscale may start later). */
export async function servedAt(req: IncomingMessage, port: number): Promise<boolean> {
  if (hostServed(req.headers.host, port)) return true;
  const h = splitHost(req.headers.host);
  if (!h || LOOPBACK.has(h.name)) return false;
  await refreshTailnet();
  return hostServed(req.headers.host, port);
}

/** Plain words for a refusal: why, and what works. */
export const hostRefused = (port: number) =>
  `This address is not one Tavi is served at, so nothing was done. On this PC open http://127.0.0.1:${port}; on your phone use Tavi's Tailscale address.`;

/**
 * Changes only his own apps' pages may ask for: every change under /api/hq (access to his PC, a message or a room as him,
 * a bot's tools, computer, card, engine or removal, the safety switch, sign-ins, routines, looks, Health, logins...) and
 * under /api/v2 (the PC app: Siri keys, which act as him; folders the bots read; what is remembered about him; offers,
 * routines, jobs, the browser's sign-ins, uploads), and settings. Every caller of these is a page of his apps, and a
 * browser always sends Origin with a change (the Origin check then holds it to this gateway's own host), so a request with
 * none is a program on this PC, such as a command a bot ran on it while access was open. The doors with their own keys
 * (the iPhone app's /api/app, Siri's /api/shortcut, a scan's /api/scan ticket) and the PC-only set-up (/api/setup, whose
 * restart the desktop app's own window process calls with no Origin) are not here.
 */
export function ownPageOnly(method: string | undefined, pathname: string): boolean {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  return pathname.startsWith("/api/hq/") || pathname.startsWith("/api/v2/") || pathname === "/api/settings";
}
export const ownPageRefused = "Only Tavi's own app can do that: this request came from a program, not one of Tavi's pages, so nothing was done. Use the app on this PC or on your phone.";

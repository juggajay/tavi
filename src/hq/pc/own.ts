// Tavi's own addresses on this PC: what a command, pc_open (and later the Cua tools) must not reach while access is open,
// because a request there is Tavi calling itself (handing control back to itself, say). Shared, so every part asks one
// question the same way:
//  - this PC's loopback and "any address", in every form a URL or a command may write them (localhost., [::1],
//    ::ffff:127.0.0.1, 127.1, 2130706433, 0.0.0.0, [::]);
//  - this PC's own Tailscale name and addresses: Tailscale Serve hands a request on them to Tavi's gateway. The name is
//    read with `tailscale status --json` (read-only, as the gateway reads the phone's address), the addresses from this
//    PC's own network adapters; never a name written into the code;
//  - Tavi's own ports: the gateway's real one, read as the gateway reads it (PORT, else 3077), the toolbox's and the
//    safety switch's, on any host (a name can lead back to loopback).
import { execFile } from "node:child_process";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { PORTS } from "../contract.js";
import { inTest } from "./hands/helper.js";
import { commandEnv } from "./run/env.js";

export type Tailnet = { names: string[]; addresses: string[] };

/** What this PC is, replaceable in tests (which use made-up names and addresses only). */
export const ownDeps = {
  /** The gateway's own port, read the way the gateway reads it (src/gateway/server.ts: PORT, else 3077). */
  gatewayPort: (): number => Number(process.env.PORT ?? 3077),
  /** This PC's own network adapters. */
  interfaces: (): ReturnType<typeof networkInterfaces> => networkInterfaces(),
  /** Whether `tailscale status` may be read: never in a test, only on Windows. */
  lookup: (): boolean => process.platform === "win32" && !inTest(),
};

let learned: Tailnet | null = null;
let learnedAt = 0;
let learning: Promise<void> | null = null;
const FRESH_MS = 10 * 60_000;

/** Tests: a made-up Tailscale name and addresses for this PC (null forgets them). */
export function setTailnet(t: Tailnet | null) { learned = t; learnedAt = t ? Date.now() : 0; }

/** Reads this PC's Tailscale name and addresses once (again after ten minutes). Read-only; never in a test. */
export function learnTailnet(): Promise<void> {
  if (learning) return learning;
  if (!ownDeps.lookup() || (learned && Date.now() - learnedAt < FRESH_MS)) return Promise.resolve();
  const exe = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe");
  learning = new Promise<void>((resolve) => {
    execFile(exe, ["status", "--json"], { windowsHide: true, timeout: 5000, env: commandEnv(process.env), maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      learnedAt = Date.now();
      if (!err) {
        try {
          const self = (JSON.parse(String(stdout)) as { Self?: { DNSName?: unknown; TailscaleIPs?: unknown } }).Self ?? {};
          const dns = typeof self.DNSName === "string" ? plainHost(self.DNSName) : "";
          const ips = Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs.filter((x): x is string => typeof x === "string").map(plainHost).filter(Boolean) : [];
          learned = { names: dns ? [dns, dns.split(".")[0]] : [], addresses: ips };
        } catch { /* not Tailscale's answer: the adapters still say which addresses are this PC's */ }
      }
      resolve();
    });
  }).finally(() => { learning = null; });
  return learning;
}
// Read when the pc tools load, so the name is known before a bot's first command.
void learnTailnet();

/**
 * A host as a URL reads it: lower case, without a final dot, IPv4 in plain dotted form (127.1, 2130706433 and 0x7f000001
 * are 127.0.0.1), IPv6 without brackets in its short form (::ffff:127.0.0.1 is ::ffff:7f00:1). "" when it is no host.
 */
export function plainHost(raw: string): string {
  let h = String(raw ?? "").trim().toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (!h) return "";
  try {
    const parsed = new URL(`http://${h.includes(":") ? `[${h}]` : h}/`).hostname;
    h = parsed.startsWith("[") ? parsed.slice(1, -1) : parsed;
  } catch { /* not a host a URL can have: compared as written */ }
  return h.replace(/\.$/, "");
}

/** Loopback or "any address" on this PC, in any of its written forms. */
export function isLoopbackHost(raw: string): boolean {
  const h = plainHost(raw);
  if (!h) return false;
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (/^127\.\d+\.\d+\.\d+$/.test(h) || h === "0.0.0.0" || h === "::1" || h === "::") return true;
  // An IPv4 address inside IPv6 (::ffff:a.b.c.d), as a URL writes it: ::ffff:7f00:1.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (mapped) {
    const high = parseInt(mapped[1], 16), low = parseInt(mapped[2], 16);
    return high >> 8 === 127 || (high === 0 && low === 0);
  }
  return false;
}

const inTailnetRange = (h: string) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(h) || /^fd7a:115c:a1e0:/.test(h);

/** This PC's own Tailscale names (its full *.ts.net name and its short name) and addresses, as far as is known now. */
export function tailnetSelf(): Tailnet {
  if (!learned || Date.now() - learnedAt >= FRESH_MS) void learnTailnet();
  const addresses = new Set(learned?.addresses ?? []);
  try {
    for (const list of Object.values(ownDeps.interfaces())) for (const a of list ?? []) {
      const h = plainHost(a.address);
      if (inTailnetRange(h)) addresses.add(h);
    }
  } catch { /* no adapters to read: what Tailscale said still counts */ }
  return { names: [...new Set(learned?.names ?? [])].filter(Boolean), addresses: [...addresses] };
}

/** This PC's own Tailscale name or address (another device on his tailnet is not this PC). */
export function isTailnetSelf(raw: string): boolean {
  const h = plainHost(raw);
  if (!h) return false;
  const self = tailnetSelf();
  return self.names.includes(h) || self.addresses.includes(h);
}

/** Tavi's own ports: the gateway's real one, the toolbox's, the safety switch's, and the team's usual one. */
export function taviPorts(): number[] {
  const ports = new Set<number>([PORTS.toolbox, PORTS.guard, PORTS.hq]);
  const gateway = ownDeps.gatewayPort();
  if (Number.isInteger(gateway) && gateway > 0 && gateway < 65536) ports.add(gateway);
  return [...ports].sort((a, b) => a - b);
}

/**
 * Is this Tavi's own address? host: as a URL gives it or as written; port: as written ("" or none: the scheme's own).
 * True for this PC's loopback, "any address" and own Tailscale name or addresses on any port, and for any host on one
 * of Tavi's own ports.
 */
export function isTaviAddress(host: string, port?: string | number | null): boolean {
  if (port !== undefined && port !== null && port !== "" && taviPorts().includes(Number(port))) return true;
  return isLoopbackHost(host) || isTailnetSelf(host);
}

/** The same question of a whole address ("http://localhost.:3100/..."); false when it is not one. */
export function isTaviUrl(url: string | URL): boolean {
  let u: URL;
  try { u = typeof url === "string" ? new URL(url) : url; } catch { return false; }
  return isTaviAddress(u.hostname, u.port);
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const OWN_WHY = "Tavi itself, which a command may not call";

/**
 * In a command's words: the first mention of Tavi's own address, or null. Narrower than isTaviAddress on purpose:
 * loopback counts only with one of Tavi's ports, because a command may well call his own local programs
 * (http://localhost:5173). A speed bump: it reads the words as sent, not an address the command builds as it runs.
 */
export function taviMention(text: string): { what: string; why: string } | null {
  const ports = taviPorts();
  const list = ports.join("|");
  const portWords = (p: string) => ({ what: `Tavi's own port ${p}`, why: OWN_WHY });
  const selfWords = { what: "this PC's own Tailscale name or address", why: OWN_WHY };

  // Every address written as one (http://, https://, ws://, ...): its host and port, as a URL reads them.
  for (const m of text.matchAll(/[a-z][a-z0-9+.-]*:\/\/([^\s'"<>()\\/?#`]+)/gi)) {
    const authority = m[1].slice(m[1].lastIndexOf("@") + 1);
    const at = /^(\[[^\]]*\]|[^:]*)(?::(\d*))?/.exec(authority);
    const host = at?.[1] ?? "", port = at?.[2] ?? "";
    if (port && ports.includes(Number(port))) return portWords(port);
    if (isTailnetSelf(host)) return selfWords;
  }
  // A port written after a colon or as -Port, wherever it is.
  const port = new RegExp(`:(${list})(?!\\d)|-port\\s*[:=]?\\s*['"]?(${list})(?!\\d)`, "i").exec(text);
  if (port) return portWords(port[1] ?? port[2]);
  // Loopback named with one of the ports on its own (TcpClient('127.0.0.1', 3100)).
  const loop = /(^|[^\w.-])(localhost\.?|[\w-]+\.localhost\.?|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|0\.0\.0\.0|\[?::1\]?|\[::\]|\[?::ffff:(127\.[\d.]+|7f[0-9a-f]{2}:[0-9a-f]{1,4})\]?)(?=$|[^\w-])/i.test(text);
  const bare = new RegExp(`(^|[^\\w.])(${list})(?![\\w.])`).exec(text);
  if (loop && bare) return portWords(bare[2]);
  // This PC's own Tailscale name or address, written anywhere.
  const self = tailnetSelf();
  const [full] = self.names;
  if (full && new RegExp(`(^|[^\\w.-])${esc(full)}\\.?($|[^\\w-])`, "i").test(text)) return selfWords;
  for (const ip of text.match(/(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?![\w.])/g) ?? []) if (isTailnetSelf(ip)) return selfWords;
  for (const ip of text.match(/(?<![\w:.])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:.])/gi) ?? []) if (ip.includes("::") || ip.split(":").length === 8) { if (isTailnetSelf(ip)) return selfWords; }
  return null;
}

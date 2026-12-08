// Tavi's own iPhone app, linked once for hands-free voice (the voice contract, section 1). A narrow door:
//  - he asks for a link in Settings on the PC or on the phone's link page (his own apps only: a same-origin request from
//    this PC, or from the tailnet); Tavi makes a one-time ticket, good for 10 minutes, kept in memory as a SHA-256 only
//    (a restart ends every ticket);
//  - the app sends the ticket back once, with its device name. The answer carries a new key (32 random bytes, as 64
//    lowercase hex) and Tavi's address. Only the key's SHA-256 is kept here, with the name and when it was made and last
//    used; the key is never shown, logged or put in an address;
//  - every later call carries the key in X-Tavi-App. It is compared as a hash, in constant time, against every linked
//    app's. It lets the app start, steer and end a voice conversation as the owner, and nothing else;
//  - a bad ticket or key gets one plain refusal, the same whatever was wrong. Bad tries are counted by the address they
//    came from, and after the first few each refusal waits longer before it is sent;
//  - the doors answer only over this PC's loopback, as Tailscale Serve hands the phone's requests in, never by Funnel.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { db, nowIso } from "../store/db.js";
import { audit } from "../store/log.js";
import { addressOf, reachable } from "./tailnet.js";

export const CONTRACT = 1;
export const TICKET_MS = 10 * 60_000;
export const LINK_REFUSED = "This link can't be used.";
export const KEY_REFUSED = "Not allowed.";
/** The header the app's key travels in (lower case, as Node gives headers). */
export const KEY_HEADER = "x-tavi-app";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const KEY = /^[0-9a-f]{64}$/;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type LinkedApp = { id: string; name: string; made_at: string; last_used: string | null };
export type BotLine = { id: string; name: string; lead: boolean };

/* ---------------- tickets ---------------- */

let phoneBase: () => Promise<string | null> = async () => null;
/** Where a link made on the PC gets Tavi's own address for the phone (server.ts: this PC's Tailscale name). */
export function usePhoneBase(fn: () => Promise<string | null>) {
  phoneBase = fn;
}
/** Said on the PC when there is no address for the phone: Tailscale isn't up, or its name couldn't be read. */
export const NO_TAILSCALE = "Tavi couldn't read this PC's Tailscale address. Is Tailscale running?";

/**
 * A lookup that can fail for now (Tailscale not up yet when Tavi starts): an answer is kept for good; a failure (null,
 * or an error) isn't, so the next ask looks again. Asks at the same moment share one lookup.
 */
export function keepFound(look: () => Promise<string | null>): () => Promise<string | null> {
  let found: string | null = null;
  let going: Promise<string | null> | null = null;
  return () => {
    if (found !== null) return Promise.resolve(found);
    going ??= look().catch(() => null).then((v) => {
      going = null;
      if (v) found = v;
      return v || null;
    });
    return going;
  };
}

type Ticket = { ref: string; host: string; expires: number };
const tickets = new Map<string, Ticket>();
let made: number[] = [];

function sweep(now: number) {
  for (const [h, t] of tickets) if (t.expires <= now) tickets.delete(h);
}

/** The address part of Tavi's own https address (the phone's), checked. */
export function hostOf(base: string | null | undefined): string {
  if (!base) return "";
  try {
    const u = new URL(base);
    return u.protocol === "https:" && !u.username && !u.password ? u.host : "";
  } catch {
    return "";
  }
}

/**
 * A new one-time ticket (his own apps only: the route checks that). host: the address his phone reaches Tavi by. Up to
 * three are open at once (the oldest goes) and twenty are made in an hour.
 */
export function makeLinkTicket(o: { host: string }, now = Date.now()) {
  const host = o.host.trim().toLowerCase();
  if (!host || /^(localhost|127\.|\[?::1)/i.test(host)) throw new Error("Tavi needs the address your phone uses. Open Tavi on your phone once, then try again.");
  if (!/^[a-z0-9.-]{1,253}(:\d{1,5})?$/.test(host)) throw new Error("This PC's address could not be read.");
  sweep(now);
  made = made.filter((t) => now - t < 3_600_000);
  if (made.length >= 20) throw new Error("That's a lot of links in an hour. Try again later.");
  const open = [...tickets.entries()].sort((a, b) => a[1].expires - b[1].expires);
  while (open.length >= 3) tickets.delete(open.shift()![0]);
  const token = randomBytes(32).toString("base64url");
  const t: Ticket = { ref: randomBytes(8).toString("hex"), host, expires: now + TICKET_MS };
  tickets.set(sha(token), t);
  made.push(now);
  audit("user", "app.ticket", t.ref, { expires: new Date(t.expires).toISOString() }); // the ticket's own random ref, never the ticket
  const ticketUrl = `https://${host}/api/app/link/${token}`;
  return { link: `taviar://link?ticket=${encodeURIComponent(ticketUrl)}`, expires_at: new Date(t.expires).toISOString(), minutes: TICKET_MS / 60_000 };
}

/** A device name as the contract allows: 1 to 40 characters, no control characters. */
export function deviceName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const n = v.replace(/\s+/g, " ").trim();
  if (/[\u0000-\u001f\u007f-\u009f]/.test(v)) return null;
  const length = [...n].length;
  return length >= 1 && length <= 40 ? n : null;
}

/** The name the app sent, made one the contract allows rather than refused (a refusal spends the ticket for nothing):
 * control characters dropped (a line break as a space), spaces closed up, cut to 40 characters; nothing left, or no
 * name at all, is "iPhone". */
export function cleanDeviceName(v: unknown): string {
  const n = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f]/g, (c) => (/\s/.test(c) ? " " : "")).replace(/\s+/g, " ").trim() : "";
  return [...n].slice(0, 40).join("").trim() || "iPhone";
}

/* ---------------- keys ---------------- */

const hashOf = (key: string) => Buffer.from(sha(key), "hex");
function matches(key: string, removed: boolean): { id: string; name: string } | null {
  if (!KEY.test(key)) return null;
  const want = hashOf(key);
  let found: { id: string; name: string } | null = null;
  // every row is compared, whatever matched first, so the time taken says nothing about which one did
  for (const r of db.prepare(`SELECT id, name, key_hash FROM app_links WHERE removed_at IS ${removed ? "NOT " : ""}NULL`).all() as { id: string; name: string; key_hash: string }[]) {
    const have = Buffer.from(r.key_hash, "hex");
    if (have.length === want.length && timingSafeEqual(have, want) && !found) found = { id: r.id, name: r.name };
  }
  return found;
}

/** The linked app a key belongs to, or null. */
export function checkAppKey(key: string | undefined): { id: string; name: string } | null {
  return key ? matches(key, false) : null;
}

export const listApps = () => db.prepare("SELECT id, name, made_at, last_used FROM app_links WHERE removed_at IS NULL ORDER BY made_at").all() as LinkedApp[];

/** Take a linked app away: its key gets the plain refusal from now on. */
export function removeApp(id: string): boolean {
  const r = db.prepare("UPDATE app_links SET removed_at = ? WHERE id = ? AND removed_at IS NULL").run(nowIso(), id);
  if (r.changes) audit("user", "app.removed", id, {});
  return r.changes > 0;
}

/** A new key for a device the ticket was for. Linking a device of the same name again replaces its older key (older:
 * the apps replaced, whose live call must end: their key can no longer close it). */
function linkApp(name: string, now = nowIso()) {
  const key = randomBytes(32).toString("hex");
  const id = `app_${randomBytes(8).toString("hex")}`;
  const older = db.prepare("SELECT id FROM app_links WHERE name = ? AND removed_at IS NULL").all(name) as { id: string }[];
  db.prepare("UPDATE app_links SET removed_at = ? WHERE name = ? AND removed_at IS NULL").run(now, name);
  db.prepare("INSERT INTO app_links (id, name, key_hash, made_at) VALUES (?, ?, ?, ?)").run(id, name, sha(key), now);
  audit("user", "app.linked", id, { name, ...(older.length ? { replaces: older.map((o) => o.id) } : {}) }); // the name only, never the key
  return { id, key, older: older.map((o) => o.id) };
}

/* ---------------- bad tries, by address ---------------- */

const bad = new Map<string, number[]>();
/** The first few bad tries from an address are answered at once; after that each waits twice as long, up to 8 s. */
export function badTry(address: string, door: "link" | "voice", why: string, now = Date.now()): number {
  const list = (bad.get(address) ?? []).filter((t) => now - t < 600_000);
  list.push(now);
  bad.delete(address);
  bad.set(address, list);
  while (bad.size > 1000) bad.delete(bad.keys().next().value!);
  // every refusal is on the record while they are few; when something keeps trying, every twentieth
  if (list.length <= 20 || list.length % 20 === 0) audit("system", "app.refused", null, { door, why, in_ten_minutes: list.length });
  return list.length <= 3 ? 0 : Math.min(8000, 250 * 2 ** (list.length - 4));
}
/** For the tests: forget every ticket and count. */
export function resetAppDoor() {
  tickets.clear();
  made = [];
  bad.clear();
}

const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(value));
};

async function readSmall(req: IncomingMessage, max: number): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) return null;
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/* ---------------- the doors ---------------- */

/**
 * The app's key on one of its voice calls: the linked app, or null once the plain refusal has been sent (after its
 * wait, for an address that keeps getting it wrong). Only over the tailnet or this PC's loopback, never Funnel.
 */
export async function admitApp(req: IncomingMessage, res: ServerResponse): Promise<{ id: string; name: string } | null> {
  const key = String(req.headers[KEY_HEADER] ?? "");
  const app = reachable(req) ? checkAppKey(key) : null;
  if (app) {
    db.prepare("UPDATE app_links SET last_used = ? WHERE id = ?").run(nowIso(), app.id);
    return app;
  }
  const why = !reachable(req) ? "not over the tailnet" : !key ? "no key" : matches(key, true) ? "removed" : "wrong key";
  req.resume(); // what an unknown sender sent is not read
  const wait = badTry(addressOf(req), "voice", why);
  if (wait) await sleep(wait);
  json(res, 401, { error: KEY_REFUSED });
  return null;
}

/**
 * POST /api/app/link/<ticket>, from the app with { name }: 201 { key, base, bots, contract }, the ticket used up. Any
 * other outcome is 404 { error: "This link can't be used." } and nothing more. True when it answered. on.removed: an
 * app whose key this link replaced (the same device name), so its live call can be ended.
 */
export async function handleAppLink(req: IncomingMessage, res: ServerResponse, url: URL, bots: () => BotLine[], on: { removed?(id: string): void } = {}, now = Date.now()): Promise<boolean> {
  const m = /^\/api\/app\/link\/([^/]*)$/.exec(url.pathname);
  if (!m) return false;
  const refuse = async (why: string | null) => {
    req.resume();
    const wait = why ? badTry(addressOf(req), "link", why, now) : 0;
    if (wait) await sleep(wait);
    json(res, 404, { error: LINK_REFUSED });
    return true;
  };
  if (req.method !== "POST") return refuse("not a POST");
  if (!reachable(req)) return refuse("not over the tailnet");
  sweep(now);
  const h = TOKEN.test(m[1]) ? sha(m[1]) : null;
  const t = h ? tickets.get(h) : undefined;
  if (!h || !t) return refuse("unknown or ended ticket");
  tickets.delete(h); // one use, whatever comes next
  const raw = await readSmall(req, 4096).catch(() => null);
  if (raw === null) {
    audit("system", "app.link_failed", t.ref, { why: "the body was too big or broken" });
    return refuse(null); // the ticket was right: not a guess, so not counted
  }
  let sent: unknown;
  try { sent = (JSON.parse(raw) as { name?: unknown } | null)?.name; } catch { sent = undefined; }
  const { id, key, older } = linkApp(cleanDeviceName(sent));
  json(res, 201, { key, base: `https://${t.host}`, bots: bots(), contract: CONTRACT });
  audit("user", "app.ticket_used", t.ref, { app: id });
  for (const o of older) on.removed?.(o);
  return true;
}

/**
 * Where he links and removes apps, in his own apps:
 *   POST   /api/app-link/ticket      a new link (on the PC, or the phone's link page over the tailnet)
 *   GET    /api/app-link/apps        the linked apps (PC only)
 *   DELETE /api/app-link/apps/<id>   remove one (PC only)
 * Every change needs a same-origin page of his apps (an Origin header that matches), as his other set-up actions do.
 */
export async function handleLinkSetup(req: IncomingMessage, res: ServerResponse, url: URL, h: {
  isLocal(req: IncomingMessage): boolean; sameOrigin(req: IncomingMessage): boolean; removed?(id: string): void;
}): Promise<boolean> {
  if (url.pathname !== "/api/app-link/ticket" && url.pathname !== "/api/app-link/apps" && !url.pathname.startsWith("/api/app-link/apps/")) return false;
  const local = h.isLocal(req);
  const ownPage = !!req.headers.origin && h.sameOrigin(req);
  if (url.pathname === "/api/app-link/ticket") {
    if (req.method !== "POST") return json(res, 405, { error: "Use POST." }), true;
    if (!ownPage || (!local && !reachable(req))) return json(res, 403, { error: "Make the link from Tavi's own app." }), true;
    req.resume();
    const host = local ? hostOf(await phoneBase().catch(() => null)) : String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "");
    if (local && !host) return json(res, 400, { error: NO_TAILSCALE }), true;
    try {
      return json(res, 200, makeLinkTicket({ host })), true;
    } catch (e) {
      return json(res, 400, { error: e instanceof Error ? e.message : "The link could not be made." }), true;
    }
  }
  if (!local) return json(res, 404, { error: "Only available on the PC." }), true;
  if (url.pathname === "/api/app-link/apps" && req.method === "GET") return json(res, 200, { apps: listApps() }), true;
  const one = /^\/api\/app-link\/apps\/(app_[a-f0-9]{16})$/.exec(url.pathname);
  if (one && req.method === "DELETE") {
    if (!ownPage) return json(res, 403, { error: "origin not allowed" }), true;
    if (!removeApp(one[1])) return json(res, 404, { error: "That app isn't linked." }), true;
    h.removed?.(one[1]);
    return json(res, 200, { apps: listApps() }), true;
  }
  return json(res, 404, { error: "not found" }), true;
}

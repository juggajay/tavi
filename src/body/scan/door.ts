// The door Tavi's own iPhone app uses to send a body scan (scan-contract.md): the one-time ticket, each file by PUT,
// then done. The app has no sign-in cookie and holds no key, so the address itself is the permission:
//  - two separate 32-byte random tokens (43 characters): one in the ticket address the phone page hands the app, one in
//    the upload address the ticket gives it; only their SHA-256 is kept, in memory; nothing logs a token;
//  - one scan per ticket, 30 minutes, dead after done succeeds or at expiry (its half-sent files removed);
//  - only over the paths the Shortcut door is reached by, and stricter: the connection must come from this PC's own
//    loopback (Tailscale Serve hands the phone's requests in there), and a forwarded request must come from a tailnet
//    address (100.64.0.0/10 or fd7a:115c:a1e0::/48), never through Funnel;
//  - names by the contract's rule (a-z 0-9 . _ - / only, no empty, "." or ".." part, at most 4 parts and 200 letters:
//    the rule the app's own test double checks), each file at most max_file_bytes, 300 MB in all, 400 files in a
//    folder; files are written under the data folder's body/scans/incoming/<random ref>/, which nothing serves, and
//    nothing is run or parsed but the contract's formats (scan.json, and the depth and confidence frames it names);
//  - ticket fetches and failed PUTs are counted per ticket, and unknown tokens across the door, with a pause when
//    something is guessing.
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { audit } from "../../store/log.js";
import { INCOMING_DIR, takeIn } from "./service.js";
import { decodeDepthU16, MAX_FRAMES, readScanJson, validName } from "./read-contract.js";

export const LIFETIME_MS = 30 * 60_000;
export const MAX_FILE = 8_000_000;
export const MAX_TOTAL = 300 * 1024 * 1024;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** uploadHash: the upload token's hash, made when the ticket is fetched (a fetch again makes a new one and ends the old). */
type Ticket = { ref: string; created: number; expires: number; gets: number; failures: number; sizes: Map<string, number>; total: number; host: string; setUp: string | null; busy: number; uploadHash: string | null };
const byTicket = new Map<string, Ticket>(), byUpload = new Map<string, Ticket>();
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
let unknown: number[] = [], pausedUntil = 0, made: number[] = [];

export const PROTOCOL = { distance_m: [1.8, 2.8], seconds: [20, 45], fps: 5, countdown_s: 8, steps: 8, step_s: 3.5 };
export const WORDS = { ready: "Stand on your mark, arms out a little.", turn: "Turn a little.", done: "Done. You can relax." };

/** Forget tickets past their time (and the files they left). */
function sweep(now: number) {
  for (const [h, t] of byTicket) if (t.expires <= now || t.failures >= 20) {
    byTicket.delete(h);
    if (t.uploadHash) byUpload.delete(t.uploadHash);
    rmSync(path.join(INCOMING_DIR, t.ref), { recursive: true, force: true });
  }
}
const live = (t: Ticket) => [...byTicket.values()].includes(t);
/** For the tests: forget every ticket and count. */
export function resetDoor() { for (const t of byTicket.values()) t.expires = 0; sweep(Date.now()); unknown = []; pausedUntil = 0; made = []; }

/** A new ticket for his phone page (the owner's own apps only: hq/api.ts checks that). host: the address the phone
 * reached Tavi by (Tailscale Serve's name). setUp: the set-up test group this scan belongs to, when it is one. */
export function makeTicket(o: { host: string; onPc: boolean; setUp?: string | null }, now = Date.now()) {
  if (o.onPc || !o.host || /^(localhost|127\.|\[?::1)/i.test(o.host)) throw new Error("Start a scan from Health on your phone: the Tavi app needs the address your phone uses.");
  if (!/^[a-z0-9.-]{1,253}(:\d{1,5})?$/i.test(o.host)) throw new Error("This PC's address could not be read.");
  sweep(now);
  made = made.filter(t => now - t < 3_600_000);
  if (made.length >= 20) throw new Error("That's a lot of scans in an hour. Try again later.");
  // at most a few open at once: the oldest goes
  const open = [...byTicket.values()].sort((a, b) => a.created - b.created);
  while (open.length >= 3) { const t = open.shift()!; t.expires = 0; }
  sweep(now);
  const ticketToken = randomBytes(32).toString("base64url");
  const t: Ticket = { ref: randomBytes(12).toString("hex"), created: now, expires: now + LIFETIME_MS, gets: 0, failures: 0, sizes: new Map(), total: 0, host: o.host, setUp: o.setUp ?? null, busy: 0, uploadHash: null };
  byTicket.set(hash(ticketToken), t);
  made.push(now);
  audit("user", "scan.ticket", t.ref, { expires: new Date(t.expires).toISOString() });
  const ticketUrl = `https://${o.host}/api/scan/ticket/${ticketToken}`;
  return { ticket_url: ticketUrl, app_url: `taviar://scan?ticket=${encodeURIComponent(ticketUrl)}`, expires_at: new Date(t.expires).toISOString() };
}

/** Only from this PC's loopback, and a forwarded request only from a tailnet address (never Funnel). */
export function reachable(req: IncomingMessage) {
  const remote = req.socket.remoteAddress ?? "";
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote)) return false;
  if (req.headers["tailscale-funnel-request"]) return false;
  const fwd = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim();
  if (!fwd) return !req.headers["x-forwarded-host"];
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(fwd)) return true;
  return /^fd7a:115c:a1e0:/i.test(fwd);
}
const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(value));
};
function guessed(now: number) {
  unknown = unknown.filter(t => now - t < 600_000);
  unknown.push(now);
  if (unknown.length >= 30) { pausedUntil = now + 600_000; audit("system", "scan.door_paused", null, { in_ten_minutes: unknown.length }); }
}

/** Everything under /api/scan/. True when it answered. */
export async function handleScanDoor(req: IncomingMessage, res: ServerResponse, url: URL, now = () => Date.now()): Promise<boolean> {
  if (!url.pathname.startsWith("/api/scan/")) return false;
  const refuse = (status: number, error: string) => { req.resume(); json(res, status, { ok: false, error }); return true; };
  if (!reachable(req)) return refuse(403, "Not allowed.");
  if (now() < pausedUntil) return refuse(429, "Too many tries. Wait a few minutes.");
  sweep(now());
  const ticketPath = /^\/api\/scan\/ticket\/([^/]+)$/.exec(url.pathname);
  if (ticketPath) {
    if (req.method !== "GET") return refuse(405, "Use GET.");
    const t = TOKEN.test(ticketPath[1]) ? byTicket.get(hash(ticketPath[1])) : undefined;
    if (!t) { guessed(now()); return refuse(404, "That scan ticket has expired. Start the scan again from Health on your phone."); }
    if (++t.gets > 10) return refuse(429, "That ticket was asked for too many times. Start the scan again.");
    if (t.busy > 0) return refuse(409, "Files are arriving for this ticket already.");
    const uploadToken = randomBytes(32).toString("base64url");
    if (t.uploadHash) byUpload.delete(t.uploadHash);
    t.uploadHash = hash(uploadToken); byUpload.set(t.uploadHash, t);
    json(res, 200, {
      version: 1, kind: "body-scan", title: "Body scan",
      upload_url: `https://${t.host}/api/scan/up/${uploadToken}`,
      expires_at: new Date(t.expires).toISOString().replace(/\.\d{3}Z$/, "Z"), return_url: `https://${t.host}/app/phone.html#health-scan`,
      max_file_bytes: MAX_FILE, protocol: PROTOCOL, words: WORDS,
    });
    return true;
  }
  const up = /^\/api\/scan\/up\/([^/]+)\/(.+)$/.exec(url.pathname);
  if (!up) return refuse(404, "Not found.");
  const t = TOKEN.test(up[1]) ? byUpload.get(hash(up[1])) : undefined;
  if (!t) { guessed(now()); return refuse(404, "This upload address has ended. Start the scan again from Health on your phone."); }
  const fail = (status: number, error: string) => { t.failures++; if (t.failures >= 20) { t.expires = 0; sweep(now()); } return refuse(status, error); };
  const folder = path.join(INCOMING_DIR, t.ref);
  if (up[2] === "done") {
    if (req.method !== "POST") return fail(405, "Use POST.");
    return finish(req, res, t, folder, fail, now);
  }
  if (req.method !== "PUT") return fail(405, "Use PUT.");
  const name = up[2];
  if (!validName(name) || name.endsWith(".part")) return fail(400, "File names use only a-z 0-9 . _ - /.");
  const length = Number(req.headers["content-length"]);
  if (Number.isFinite(length) && length > MAX_FILE) return fail(413, `Each file may be up to ${MAX_FILE} bytes.`);
  const before = t.sizes.get(name) ?? 0;
  const dir = name.includes("/") ? name.split("/")[0] : "";
  if (!t.sizes.has(name) && (t.sizes.size >= 3 * MAX_FRAMES + 5 || (dir && [...t.sizes.keys()].filter(k => k.startsWith(`${dir}/`)).length >= MAX_FRAMES))) return fail(413, `A scan may have up to ${MAX_FRAMES} frames.`);
  // a file's name may not also be a folder another file is in (a/b and a/b/c), on this PC's disk
  if ([...t.sizes.keys()].some(k => k.startsWith(`${name}/`) || name.startsWith(`${k}/`))) return fail(400, "That name clashes with another file's.");
  const target = path.join(folder, ...name.split("/")), part = `${target}.part`;
  mkdirSync(path.dirname(target), { recursive: true });
  t.busy++;
  const ok = await new Promise<{ bytes: number } | { error: string; status: number }>(resolve => {
    let bytes = 0, done = false;
    const out = createWriteStream(part);
    const stop = (error: string, status: number) => { if (done) return; done = true; req.unpipe(out); out.destroy(); rmSync(part, { force: true }); req.resume(); resolve({ error, status }); };
    req.on("data", (c: Buffer) => {
      bytes += c.length;
      if (bytes > MAX_FILE) stop(`Each file may be up to ${MAX_FILE} bytes.`, 413);
      else if (t.total - before + bytes > MAX_TOTAL) stop("The scan is over 300 MB.", 413);
    });
    req.on("error", () => stop("The file did not arrive whole. Send it again.", 400));
    req.on("aborted", () => stop("The file did not arrive whole. Send it again.", 400));
    out.on("error", () => stop("The file could not be kept on the PC.", 500));
    out.on("finish", () => { if (done) return; done = true; resolve({ bytes }); });
    req.pipe(out);
  });
  t.busy--;
  if ("error" in ok) return fail(ok.status, ok.error);
  if (!live(t)) { rmSync(part, { force: true }); return refuse(404, "This upload address has ended."); }
  renameSync(part, target);
  t.sizes.set(name, ok.bytes); t.total += ok.bytes - before;
  json(res, 200, { ok: true, bytes: ok.bytes });
  return true;
}

async function finish(req: IncomingMessage, res: ServerResponse, t: Ticket, folder: string, fail: (s: number, e: string) => boolean, now: () => number) {
  const chunks: Buffer[] = []; let size = 0;
  for await (const c of req) { size += (c as Buffer).length; if (size > 1_000_000) return fail(413, "The list of files is too long."); chunks.push(c as Buffer); }
  let body: { files?: unknown };
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return fail(400, "Send the list of files as JSON."); }
  const listed = Array.isArray(body?.files) ? body.files as { name?: unknown; bytes?: unknown }[] : null;
  if (!listed || listed.length > 3 * MAX_FRAMES + 5 || listed.some(f => !validName(f?.name) || typeof f.bytes !== "number")) return fail(400, "Send the list of files as { files: [{ name, bytes }] }.");
  if (t.busy > 0) return fail(409, "A file is still arriving. Send done when every file is up.");
  const missing = new Set<string>();
  for (const f of listed) { const have = t.sizes.get(f.name as string); if (have === undefined || have !== f.bytes || !existsSync(path.join(folder, ...(f.name as string).split("/")))) missing.add(f.name as string); }
  if (!t.sizes.has("scan.json")) missing.add("scan.json");
  if (missing.has("scan.json")) { json(res, 200, { ok: false, missing: [...missing] }); return true; }
  let s: ReturnType<typeof readScanJson>;
  try { s = readScanJson(readFileSync(path.join(folder, "scan.json"))); } catch (e) { return fail(400, (e as Error).message); }
  for (const f of s.frames) for (const n of [f.depth, f.confidence, f.colour]) if (n && !t.sizes.has(n)) missing.add(n);
  if (missing.size) { json(res, 200, { ok: false, missing: [...missing].sort() }); return true; }
  // one depth frame read now, so a wrong size or encoding is said at once
  try { decodeDepthU16(readFileSync(path.join(folder, ...s.frames[0].depth.split("/"))), s.depth.width, s.depth.height, s.frames[0].depth); }
  catch (e) { return fail(400, (e as Error).message); }
  // done: the address ends now, and the scan is taken in to be measured
  t.expires = 0;
  const kept = folder + ".taken";
  renameSync(folder, kept);
  sweep(now());
  const scan = takeIn({ kind: "contract", from: kept, device: [s.device?.model, s.device?.system].filter(Boolean).join(", "), taken_at: s.captured_at, frames: s.frames.length, set_up: t.setUp });
  audit("user", "scan.received", scan.id, { frames: s.frames.length, bytes: t.total });
  json(res, 200, { ok: true, scan: scan.id });
  return true;
}
/** Leftover half-sent uploads from before a restart. */
export function clearIncoming(now = Date.now()) {
  if (!existsSync(INCOMING_DIR)) return;
  const kept = new Set([...byTicket.values()].map(t => t.ref));
  for (const name of readdirSync(INCOMING_DIR)) { if (kept.has(name) || name.startsWith("up_")) continue; const p = path.join(INCOMING_DIR, name); try { if (now - statSync(p).mtimeMs > LIFETIME_MS) rmSync(p, { recursive: true, force: true }); } catch { /* gone */ } }
}

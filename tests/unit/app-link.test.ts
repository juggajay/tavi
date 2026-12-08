// The linked iPhone app's door (src/gateway/appLink.ts): one-time tickets made only from his own apps, the exchange for
// a key, the key checked as a hash, plain refusals, bad tries slowed by address, and neither a ticket nor a key ever in
// the record. Run against a small server that routes exactly as the gateway does.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { db } from "../../src/store/db.js";
import {
  admitApp, badTry, checkAppKey, CONTRACT, deviceName, handleAppLink, handleLinkSetup, KEY_REFUSED, LINK_REFUSED, listApps,
  makeLinkTicket, removeApp, resetAppDoor, TICKET_MS, usePhoneBase,
} from "../../src/gateway/appLink.js";

const isLocal = (req: IncomingMessage) => {
  const host = (req.headers.host ?? "").split(":")[0];
  const proxied = !!(req.headers["x-forwarded-for"] || req.headers["tailscale-user-login"] || req.headers["x-forwarded-host"]);
  return (host === "localhost" || host === "127.0.0.1") && !proxied;
};
const sameOrigin = (req: IncomingMessage) => {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === ((req.headers["x-forwarded-host"] as string | undefined) ?? req.headers.host); } catch { return false; }
};
const bots = () => [{ id: "pebble", name: "Pebble", lead: true }, { id: "tim", name: "Tim", lead: false }];
const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://local");
  if (url.pathname.startsWith("/api/app/link/") && await handleAppLink(req, res, url, bots)) return;
  if (await handleLinkSetup(req, res, url, { isLocal, sameOrigin })) return;
  if (url.pathname === "/api/app/voice/check") {
    const app = await admitApp(req, res);
    if (app) { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: true, app: app.id })); }
    return;
  }
  res.writeHead(404); res.end();
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const call = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(base + path, init);
  const text = await r.text();
  return { status: r.status, text, data: (() => { try { return JSON.parse(text); } catch { return text; } })() };
};
const post = (path: string, body: unknown, headers: Record<string, string> = {}) => call(path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const ticketPath = (link: string) => {
  assert.match(link, /^taviar:\/\/link\?ticket=/);
  const inner = decodeURIComponent(link.slice("taviar://link?ticket=".length));
  const u = new URL(inner);
  assert.equal(u.protocol, "https:");
  assert.match(u.pathname, /^\/api\/app\/link\/[A-Za-z0-9_-]{43}$/, "32 or more random URL-safe characters");
  return { url: inner, host: u.host, path: u.pathname, token: u.pathname.split("/").at(-1)! };
};
const secrets: string[] = [];
let failed = true;
try {
  /* ---------- tickets ---------- */
  assert.throws(() => makeLinkTicket({ host: "localhost:3100" }), /address your phone uses/);
  assert.throws(() => makeLinkTicket({ host: "" }), /address your phone uses/);
  assert.throws(() => makeLinkTicket({ host: "tavi.example/evil" }), /could not be read/);
  const first = makeLinkTicket({ host: "tavi.example" });
  assert.equal(first.minutes, 10);
  assert.ok(Math.abs(new Date(first.expires_at).getTime() - (Date.now() + TICKET_MS)) < 5000, "good for 10 minutes");
  const t1 = ticketPath(first.link);
  assert.equal(t1.host, "tavi.example");
  secrets.push(t1.token);

  // the exchange: 201 with the key, the address, the team and the contract number; the key from random bytes
  const linked = await post(t1.path, { name: "Test Phone" });
  assert.equal(linked.status, 201, linked.text);
  assert.deepEqual(Object.keys(linked.data).sort(), ["base", "bots", "contract", "key"]);
  assert.match(linked.data.key, /^[0-9a-f]{64}$/);
  assert.equal(linked.data.base, "https://tavi.example", "the same host as the ticket");
  assert.equal(linked.data.contract, CONTRACT);
  assert.deepEqual(linked.data.bots, bots());
  const key: string = linked.data.key;
  secrets.push(key);
  const row = db.prepare("SELECT * FROM app_links").get() as Record<string, string | null>;
  assert.equal(row.name, "Test Phone");
  assert.match(String(row.key_hash), /^[0-9a-f]{64}$/);
  assert.notEqual(row.key_hash, key, "only a hash of the key is kept");
  assert.equal(row.last_used, null);

  // one use: the same ticket again is the plain refusal and nothing more
  const again = await post(t1.path, { name: "Test Phone" });
  assert.equal(again.status, 404);
  assert.deepEqual(again.data, { error: LINK_REFUSED });

  // a made-up ticket, a malformed one, a GET, an expired one: all the same refusal
  for (const path of ["/api/app/link/" + "A".repeat(43), "/api/app/link/short", "/api/app/link/" + "A".repeat(44)]) {
    const r = await post(path, { name: "x" });
    assert.equal(r.status, 404); assert.deepEqual(r.data, { error: LINK_REFUSED });
  }
  resetAppDoor();
  const viaGet = ticketPath(makeLinkTicket({ host: "tavi.example" }).link);
  assert.equal((await call(viaGet.path)).status, 404, "a GET never uses a ticket");
  const old = ticketPath(makeLinkTicket({ host: "tavi.example" }, Date.now() - TICKET_MS - 1000).link);
  assert.deepEqual((await post(old.path, { name: "Test Phone" })).data, { error: LINK_REFUSED }, "after 10 minutes the ticket is gone");
  // a missing or too long device name is cleaned rather than refused (app-link-fixes has the cases); a body far too big
  // uses the ticket up (one use), with the same refusal
  {
    const t = ticketPath(makeLinkTicket({ host: "tavi.example" }).link);
    assert.deepEqual((await post(t.path, { name: "x".repeat(5000) })).data, { error: LINK_REFUSED });
    assert.equal((await post(t.path, { name: "Test Phone" })).status, 404, "and the ticket is used up");
    resetAppDoor(); // (so the bad tries above don't slow the next round)
  }
  assert.equal(deviceName("  Test   Phone  "), "Test Phone");
  assert.equal(deviceName("x".repeat(40)), "x".repeat(40));
  // only over the tailnet or this PC's loopback, never through Funnel
  for (const headers of [{ "x-forwarded-for": "203.0.113.5" }, { "x-forwarded-for": "100.64.0.0", "tailscale-funnel-request": "?1" }] as Record<string, string>[]) {
    const t = ticketPath(makeLinkTicket({ host: "tavi.example" }).link);
    assert.deepEqual((await post(t.path, { name: "Test Phone" }, headers)).data, { error: LINK_REFUSED }, JSON.stringify(headers));
  }
  // a tailnet address is fine
  resetAppDoor();
  const viaTailnet = ticketPath(makeLinkTicket({ host: "tavi.example" }).link);
  const second = await post(viaTailnet.path, { name: "Second Phone" }, { "x-forwarded-for": "100.64.0.0" });
  assert.equal(second.status, 201);
  secrets.push(second.data.key, viaTailnet.token);
  // three open at most (the oldest goes), twenty in an hour
  resetAppDoor();
  const open = [1, 2, 3, 4].map(() => ticketPath(makeLinkTicket({ host: "tavi.example" }).link));
  assert.equal((await post(open[0].path, { name: "x" })).status, 404, "the oldest of four went");
  resetAppDoor();
  for (let i = 0; i < 20; i++) makeLinkTicket({ host: "tavi.example" });
  assert.throws(() => makeLinkTicket({ host: "tavi.example" }), /a lot of links/);
  resetAppDoor();

  /* ---------- keys ---------- */
  assert.equal(checkAppKey(key)?.name, "Test Phone");
  assert.equal(checkAppKey(key.toUpperCase()), null, "exactly 64 lowercase hex");
  assert.equal(checkAppKey(key.slice(0, 63) + (key.endsWith("0") ? "1" : "0")), null);
  assert.equal(checkAppKey(""), null);
  assert.equal(checkAppKey(undefined), null);
  const ok = await call("/api/app/voice/check", { headers: { "X-Tavi-App": key } });
  assert.equal(ok.status, 200);
  assert.ok((db.prepare("SELECT last_used FROM app_links WHERE name = 'Test Phone'").get() as { last_used: string | null }).last_used, "when it was last used");
  for (const headers of [{} as Record<string, string>, { "X-Tavi-App": "0".repeat(64) }, { "X-Tavi-App": "not a key" }, { Authorization: `Bearer ${key}` }]) {
    const r = await call("/api/app/voice/check", { headers });
    assert.equal(r.status, 401); assert.deepEqual(r.data, { error: KEY_REFUSED }, "one plain refusal, no reason");
  }
  // the right key from outside the tailnet is refused the same way
  assert.deepEqual((await call("/api/app/voice/check", { headers: { "X-Tavi-App": key, "x-forwarded-for": "203.0.113.9" } })).data, { error: KEY_REFUSED });

  /* ---------- slowing, by address ---------- */
  resetAppDoor();
  const t0 = Date.now();
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => badTry("fd7a:115c:a1e0::50", "voice", "wrong key", t0 + n)), [0, 0, 0, 250, 500, 1000, 2000, 4000, 8000, 8000]);
  assert.equal(badTry("fd7a:115c:a1e0::51", "voice", "wrong key", t0), 0, "another address is not slowed");
  assert.equal(badTry("fd7a:115c:a1e0::50", "voice", "wrong key", t0 + 11 * 60_000), 0, "ten minutes on, it starts again");
  resetAppDoor();
  const timed = async (headers: Record<string, string>) => { const s = Date.now(); const r = await call("/api/app/voice/check", { headers }); return { status: r.status, ms: Date.now() - s }; };
  for (let i = 0; i < 3; i++) assert.ok((await timed({ "X-Tavi-App": "f".repeat(64), "x-forwarded-for": "fd7a:115c:a1e0::60" })).ms < 600, "the first few at once");
  for (let i = 0; i < 2; i++) await timed({ "X-Tavi-App": "f".repeat(64), "x-forwarded-for": "fd7a:115c:a1e0::60" });
  const slowed = await timed({ "X-Tavi-App": "f".repeat(64), "x-forwarded-for": "fd7a:115c:a1e0::60" });
  assert.equal(slowed.status, 401); assert.ok(slowed.ms >= 950, `the sixth waits a second (${slowed.ms} ms)`);
  const good = await timed({ "X-Tavi-App": key, "x-forwarded-for": "fd7a:115c:a1e0::60" });
  assert.equal(good.status, 200); assert.ok(good.ms < 600, "a good key from the same address is not held up");
  assert.ok((await timed({ "X-Tavi-App": "f".repeat(64), "x-forwarded-for": "fd7a:115c:a1e0::61" })).ms < 600, "another address is not slowed");
  // bad tickets count the same way
  resetAppDoor();
  for (let i = 0; i < 3; i++) await post("/api/app/link/" + "B".repeat(43), { name: "x" }, { "x-forwarded-for": "fd7a:115c:a1e0::70" });
  const s = Date.now();
  assert.equal((await post("/api/app/link/" + "B".repeat(43), { name: "x" }, { "x-forwarded-for": "fd7a:115c:a1e0::70" })).status, 404);
  assert.ok(Date.now() - s >= 240, "the fourth bad ticket waits");
  resetAppDoor();

  /* ---------- where he makes links and removes apps ---------- */
  usePhoneBase(async () => "https://tavi.example");
  const fromPc = { Origin: base, "Content-Type": "application/json" };
  const made = await call("/api/app-link/ticket", { method: "POST", headers: fromPc });
  assert.equal(made.status, 200, made.text);
  assert.equal(ticketPath(made.data.link).host, "tavi.example", "a link made on the PC points at the phone's address");
  assert.equal(made.data.minutes, 10);
  const phone = { Origin: "https://tavi.example", "x-forwarded-for": "100.64.0.0", "x-forwarded-host": "tavi.example" };
  const fromPhone = await call("/api/app-link/ticket", { method: "POST", headers: phone });
  assert.equal(fromPhone.status, 200, fromPhone.text);
  assert.equal(ticketPath(fromPhone.data.link).host, "tavi.example", "the address the phone used");
  // not without a page of his own, not from another site, not from outside the tailnet, never by GET
  assert.equal((await call("/api/app-link/ticket", { method: "POST" })).status, 403, "no Origin: refused");
  assert.equal((await call("/api/app-link/ticket", { method: "POST", headers: { Origin: "https://elsewhere.example" } })).status, 403);
  assert.equal((await call("/api/app-link/ticket", { method: "POST", headers: { ...phone, "x-forwarded-for": "203.0.113.5" } })).status, 403);
  assert.equal((await call("/api/app-link/ticket", { method: "POST", headers: { ...phone, "tailscale-funnel-request": "?1" } })).status, 403);
  assert.equal((await call("/api/app-link/ticket")).status, 405);
  usePhoneBase(async () => null);
  assert.match((await call("/api/app-link/ticket", { method: "POST", headers: fromPc })).data.error, /Tailscale address\. Is Tailscale running\?/, "no phone address yet: said plainly");
  // the list and Remove are on the PC only
  assert.equal((await call("/api/app-link/apps", { headers: phone })).status, 404);
  const listed = await call("/api/app-link/apps");
  assert.deepEqual(listed.data.apps.map((a: { name: string }) => a.name).sort(), ["Second Phone", "Test Phone"]);
  assert.ok(listed.data.apps.every((a: Record<string, unknown>) => !("key_hash" in a)), "no hash leaves the PC");
  const id = listed.data.apps.find((a: { name: string }) => a.name === "Test Phone").id;
  assert.equal((await call(`/api/app-link/apps/${id}`, { method: "DELETE" })).status, 403, "Remove needs his own page");
  assert.equal((await call(`/api/app-link/apps/${id}`, { method: "DELETE", headers: { ...phone } })).status, 404, "not from the phone");
  const removed = await call(`/api/app-link/apps/${id}`, { method: "DELETE", headers: { Origin: base } });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.data.apps.map((a: { name: string }) => a.name), ["Second Phone"]);
  assert.equal(checkAppKey(key), null, "a removed app's key is refused");
  assert.deepEqual((await call("/api/app/voice/check", { headers: { "X-Tavi-App": key } })).data, { error: KEY_REFUSED });
  assert.equal(removeApp(id), false);
  // linking a device of the same name again replaces its older key
  const relink = ticketPath(makeLinkTicket({ host: "tavi.example" }).link);
  const newer = await post(relink.path, { name: "Second Phone" });
  secrets.push(newer.data.key, relink.token);
  assert.equal(checkAppKey(second.data.key), null, "the older key of that device stops working");
  assert.equal(checkAppKey(newer.data.key)?.name, "Second Phone");
  assert.equal(listApps().length, 1);

  /* ---------- the record ---------- */
  const rows = db.prepare("SELECT event, ref, detail FROM audit_log WHERE event LIKE 'app.%'").all() as { event: string; ref: string | null; detail: string | null }[];
  for (const e of ["app.ticket", "app.linked", "app.refused", "app.removed", "app.ticket_used", "app.link_failed"]) assert.ok(rows.some((r) => r.event === e), `${e} is on the record`);
  assert.ok(rows.some((r) => r.event === "app.refused" && /removed/.test(r.detail ?? "")), "a removed key's refusal says so on the record (never to the caller)");
  const everything = JSON.stringify(db.prepare("SELECT * FROM audit_log").all()) + JSON.stringify(db.prepare("SELECT * FROM app_links").all());
  for (const secret of secrets) assert.ok(!everything.includes(secret), "no ticket or key in the database's record");
  failed = false;
  console.log("app-link: tickets (one use, 10 minutes, his own apps only), keys as hashes, plain refusals, slowing by address and a clean record passed");
} finally {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  if (failed) process.exitCode = 1;
}

// The body scan sent by Tavi's own iPhone app, end to end as the contract says (scan-contract.md): a ticket made for the
// phone, the one-time ticket fetched, every file PUT, done (with files missing, then whole), the scan taken in and
// measured in a worker, the upload address ended after done, expiry, bad names, the size and frame caps, the counts on
// fetches and failures, the network paths (this PC or the tailnet only, never Funnel), and the owner's routes' checks.
// A made-up scan (scan-synth.ts) encoded exactly as the contract says: u16 millimetres, zlib. Made-up data only.
import { TEST_DIR } from "../isolate.js"; // first
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { setSetting } from "../../src/store/proactive.js";
import { handleScanDoor, makeTicket, resetDoor, LIFETIME_MS, MAX_FILE } from "../../src/body/scan/door.js";
import { deleteScan, getScan, listScans, measuring, removeRaw, SCANS_DIR, setOptions } from "../../src/body/scan/service.js";
import { readContractScan } from "../../src/body/scan/read-contract.js";
import { applyOptions, checkOptions } from "../../src/body/scan/shape.js";
import { synthScan } from "./scan-synth.js";
import { rig } from "./hq-api-fixture.test.js";

setSetting("time.zone", "Australia/Sydney");
const PHONE = { "x-forwarded-for": "100.64.0.0", "x-forwarded-host": "tavi.example" }; // a made-up phone on the tailnet

/* ---------- a made-up scan, as the app would send it ---------- */
const s = synthScan({ res: "256x192", fps: 2 });
const jpeg = (k: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]), Buffer.alloc(64, k), Buffer.from([0xff, 0xd9])]);
const files = new Map<string, Buffer>();
const frames = s.frames.map((f, k) => {
  const d = f.depth(), u16 = Buffer.alloc(d.length * 2);
  for (let i = 0; i < d.length; i++) u16.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(d[i] * 1000))), 2 * i);
  const n = String(k).padStart(6, "0");
  files.set(`depth/${n}.z`, deflateSync(u16));
  files.set(`colour/${n}.jpg`, jpeg(k));
  if (k % 2 === 0) files.set(`conf/${n}.z`, deflateSync(Buffer.alloc(d.length, 2)));
  return { i: k, t: f.t, depth: `depth/${n}.z`, colour: `colour/${n}.jpg`, ...(k % 2 === 0 ? { confidence: `conf/${n}.z` } : {}), gravity: s.gravity, phase: f.phase };
});
const scanJson = {
  version: 1, kind: "body-scan", app: { name: "TaviAR", version: "0.2.0", build: "57" }, device: { model: "iPhone17,2", system: "iOS 27.2" },
  captured_at: "2026-12-06T21:58:12Z", source: "lidar-avfoundation", orientation: "portrait",
  depth: { width: s.width, height: s.height, unit: "mm", encoding: "u16le-zlib", filtered: false }, colour: { width: 1440, height: 1920, encoding: "jpeg" },
  intrinsics: { ...s.intrinsics, reference_width: s.width, reference_height: s.height }, gravity: s.gravity, frames,
  protocol: { countdown_s: 8, steps: 8, step_s: 3.5, turn_started_t: 2, turn_ended_t: 30 }, checks: { distance_m: 2.2, body_in_frame: true, moved_tripod: false }, notes: [],
  extra_field_from_a_newer_app: { ignored: true },
};
files.set("scan.json", Buffer.from(JSON.stringify(scanJson)));

/* ---------- the door on a real server ---------- */
const server: Server = createServer((req, res) => { void handleScanDoor(req, res, new URL(req.url ?? "/", "http://local")).then(done => { if (!done) { res.writeHead(404); res.end(); } }); });
await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const call = async (p: string, o: { method?: string; body?: Buffer | string; headers?: Record<string, string> } = {}) => {
  const r = await fetch(base + p, { method: o.method ?? "GET", headers: { ...PHONE, ...(o.body ? { "Content-Type": "application/octet-stream" } : {}), ...o.headers }, body: typeof o.body === "string" || o.body === undefined ? o.body : new Uint8Array(o.body) });
  const text = await r.text();
  return { status: r.status, data: (() => { try { return JSON.parse(text); } catch { return text; } })() };
};
const pathOf = (u: string) => new URL(u).pathname;

// The ticket: only for his phone, never from the PC (the app needs the phone's address).
assert.throws(() => makeTicket({ host: "127.0.0.1:3077", onPc: true }), /from Health on your phone/);
const made = makeTicket({ host: "tavi.example", onPc: false });
assert.match(made.app_url, /^taviar:\/\/scan\?ticket=https%3A%2F%2Ftavi\.example%2Fapi%2Fscan%2Fticket%2F[A-Za-z0-9_-]{43}$/);
assert.ok(Math.abs(Date.parse(made.expires_at) - Date.now() - LIFETIME_MS) < 5000, "30 minutes");
// The network paths: another network and Funnel are refused before anything else.
assert.equal((await call(pathOf(made.ticket_url), { headers: { "x-forwarded-for": "203.0.113.9" } })).status, 403, "not a tailnet address");
assert.equal((await call(pathOf(made.ticket_url), { headers: { "tailscale-funnel-request": "?1" } })).status, 403, "never through Funnel");
const ticket = await call(pathOf(made.ticket_url));
assert.equal(ticket.status, 200);
assert.deepEqual(Object.keys(ticket.data).sort(), ["expires_at", "kind", "max_file_bytes", "protocol", "return_url", "title", "upload_url", "version", "words"]);
assert.equal(ticket.data.kind, "body-scan"); assert.equal(ticket.data.max_file_bytes, MAX_FILE);
assert.match(ticket.data.upload_url, /^https:\/\/tavi\.example\/api\/scan\/up\/[A-Za-z0-9_-]{43}$/);
assert.equal(ticket.data.return_url, "https://tavi.example/app/phone.html#health-scan");
const up = pathOf(ticket.data.upload_url);

// Bad names and sizes: refused, nothing kept.
for (const bad of ["depth/..%2F..%2Fharness.db", "DEPTH/000001.z", "depth//000001.z", "a/b/c/d/e.z", "depth/000001.z.part", "depth/with%20space.z", "depth/000001.z%00"]) assert.equal((await call(`${up}/${bad}`, { method: "PUT", body: Buffer.from("x") })).status, 400, bad);
assert.equal((await call(`${up}/depth/000000.z`, { method: "PUT", body: Buffer.alloc(MAX_FILE + 1) })).status, 413, "one file over the cap");
assert.equal((await call(`${up}/depth/000000.z`, { method: "GET" })).status, 405);
// Every file but one frame, then done: that frame is missing.
const names = [...files.keys()].filter(n => n !== "scan.json" && n !== "depth/000003.z");
for (const n of names) { const r = await call(`${up}/${n}`, { method: "PUT", body: files.get(n)! }); assert.equal(r.status, 200, n); assert.deepEqual(r.data, { ok: true, bytes: files.get(n)!.length }); }
let done = await call(`${up}/done`, { method: "POST", body: JSON.stringify({ files: names.map(n => ({ name: n, bytes: files.get(n)!.length })) }) });
assert.deepEqual(done.data, { ok: false, missing: ["scan.json"] }, "the description comes last");
await call(`${up}/scan.json`, { method: "PUT", body: files.get("scan.json")! });
done = await call(`${up}/done`, { method: "POST", body: JSON.stringify({ files: [...names, "scan.json"].map(n => ({ name: n, bytes: files.get(n)!.length })) }) });
assert.deepEqual(done.data, { ok: false, missing: ["depth/000003.z"] }, "a frame scan.json names that never came");
done = await call(`${up}/done`, { method: "POST", body: JSON.stringify({ files: [{ name: "colour/000001.jpg", bytes: 3 }] }) });
assert.deepEqual(done.data, { ok: false, missing: ["colour/000001.jpg", "depth/000003.z"] }, "a size that doesn't match");
await call(`${up}/depth/000003.z`, { method: "PUT", body: files.get("depth/000003.z")! });
done = await call(`${up}/done`, { method: "POST", body: JSON.stringify({ files: [...files.keys()].map(n => ({ name: n, bytes: files.get(n)!.length })) }) });
assert.equal(done.status, 200); assert.equal(done.data.ok, true); assert.match(done.data.scan, /^scan_[a-f0-9]{16}$/);
const id = done.data.scan as string;
// The address ends after done: a PUT, another done and the ticket all refused.
assert.equal((await call(`${up}/depth/000000.z`, { method: "PUT", body: files.get("depth/000000.z")! })).status, 404, "a second use of a finished ticket");
assert.equal((await call(`${up}/done`, { method: "POST", body: "{}" })).status, 404);
assert.equal((await call(pathOf(made.ticket_url))).status, 404);
assert.deepEqual(readdirSync(path.join(SCANS_DIR, "incoming")), [], "nothing left half-sent");

/* ---------- taken in, read back, measured in a worker ---------- */
assert.equal(getScan(id)!.state, "measuring");
await measuring();
const scan = getScan(id)!;
assert.equal(scan.state, "measured", scan.why); assert.equal(scan.source, "tavi-app"); assert.equal(scan.frames, s.frames.length);
assert.equal(scan.device, "iPhone17,2, iOS 27.2"); assert.equal(scan.taken_at, "2026-12-06T21:58:12.000Z"); assert.equal(scan.local_day, "2026-12-07");
assert.ok(scan.figures?.ok); const fig = scan.figures as Extract<typeof scan.figures, { ok: true }>;
assert.ok(Math.abs(fig.height.cm - s.truth.height) <= 1, `height ${fig.height.cm}`);
assert.ok(Math.abs(fig.widths.waist.cm - s.truth.torso(fig.landmarks.waist / 100).width) <= 1, "the waist's width from the uploaded frames");
assert.ok(scan.files.raw && scan.files.kind === "contract" && scan.files.thumbs >= 1, JSON.stringify(scan.files));
const back = readContractScan(path.join(SCANS_DIR, id, "raw"));
assert.equal(back.frames.length, s.frames.length); assert.deepEqual(back.intrinsics, s.intrinsics); assert.equal(back.source, "lidar-avfoundation");
const d0 = back.frames[0].depth(), o0 = s.frames[0].depth();
assert.ok(d0.every((x, i) => Math.abs(x - Math.round(o0[i] * 1000) / 1000) < 1e-6), "millimetres as sent");
assert.equal(back.frames[0].conf!()!.length, s.width * s.height); assert.equal(back.frames[1].conf, null, "confidence left out of a frame");
assert.deepEqual(back.frames[2].colour!(), jpeg(2));
// Reading options (for when a phone's conventions differ): a quarter turn each way gives the frames back as sent.
const turned = readContractScan(path.join(SCANS_DIR, id, "raw"), { rotate: 90 }), turnedBack = applyOptions(turned, { rotate: 270 });
assert.equal(turned.width, s.height); assert.equal(turned.height, s.width);
assert.deepEqual(turnedBack.frames[0].depth(), d0); assert.ok(Math.abs(turnedBack.intrinsics.cx - back.intrinsics.cx) < 1e-9 && Math.abs(turnedBack.intrinsics.cy - back.intrinsics.cy) < 1e-9);
assert.deepEqual(turnedBack.gravity!.map(x => Math.round(x * 1e9) / 1e9), back.gravity!.map(x => Math.round(x * 1e9) / 1e9));
const mirrored = applyOptions(back, { mirror: true, gravity_sign: -1, principal: "mirrored" });
assert.equal(mirrored.frames[0].depth()[0], d0[s.width - 1]); assert.equal(mirrored.gravity![1], -back.gravity![1]);
assert.throws(() => checkOptions({ rotate: 45 }), /0, 90, 180 or 270/); assert.throws(() => checkOptions({ colour: true }), /can't be read/);
removeRaw(id);
assert.ok(!existsSync(path.join(SCANS_DIR, id, "raw")) && getScan(id)!.files.raw === false && getScan(id)!.figures?.ok, "the raw recording removed, the figures kept");
assert.throws(() => setOptions(id, { rotate: 90 }), /raw recording was removed/);

/* ---------- what the app's own test double accepts: frame numbers with gaps, its own file names ---------- */
{
  const t = makeTicket({ host: "tavi.example", onPc: false });
  const u = pathOf((await call(pathOf(t.ticket_url))).data.upload_url);
  const sent = new Map<string, Buffer>();
  const list = [0, 1, 4, 5, 9].map((i, k) => { const n = `depth/frame-${i}.z`; sent.set(n, files.get(`depth/${String(k).padStart(6, "0")}.z`)!); return { i, t: k * 0.4, depth: n, phase: "still" as const }; });
  sent.set("notes/conventions.txt", Buffer.from("made up")); // a name the contract's rule allows, kept and never read
  sent.set("scan.json", Buffer.from(JSON.stringify({ ...scanJson, frames: list, notes: ["Rotated 90 degrees clockwise from the sensor."] })));
  for (const [n, b] of sent) assert.equal((await call(`${u}/${n}`, { method: "PUT", body: b })).status, 200, n);
  const ok = await call(`${u}/done`, { method: "POST", body: JSON.stringify({ files: [...sent].map(([name, b]) => ({ name, bytes: b.length })) }) });
  assert.equal(ok.data.ok, true, JSON.stringify(ok.data));
  const gaps = readContractScan(path.join(SCANS_DIR, ok.data.scan, "raw"));
  assert.deepEqual(gaps.frames.map(f => f.i), [0, 1, 4, 5, 9]); assert.equal(gaps.frames[2].depth().length, s.width * s.height);
  assert.ok(gaps.notes.includes("The app noted: Rotated 90 degrees clockwise from the sensor."));
  await measuring();
  const few = getScan(ok.data.scan)!;
  assert.equal(few.state, "refused"); assert.match(few.why, /Too few usable frames/); assert.deepEqual(few.files.capture, ["The app noted: Rotated 90 degrees clockwise from the sensor."], "the app's own notes kept for the capture details");
  deleteScan(ok.data.scan);
}

/* ---------- expiry, counts and the pause ---------- */
const old = makeTicket({ host: "tavi.example", onPc: false }, Date.now() - LIFETIME_MS - 1000);
assert.equal((await call(pathOf(old.ticket_url))).status, 404, "an expired ticket");
const t2 = makeTicket({ host: "tavi.example", onPc: false });
for (let k = 0; k < 10; k++) assert.equal((await call(pathOf(t2.ticket_url))).status, 200);
assert.equal((await call(pathOf(t2.ticket_url))).status, 429, "fetched too many times");
const t3 = makeTicket({ host: "tavi.example", onPc: false });
const up3 = pathOf((await call(pathOf(t3.ticket_url))).data.upload_url);
// too many frames
for (let k = 0; k < 400; k++) assert.equal((await call(`${up3}/depth/${String(k).padStart(6, "0")}.z`, { method: "PUT", body: Buffer.from([k & 255]) })).status, 200);
assert.equal((await call(`${up3}/depth/000400.z`, { method: "PUT", body: Buffer.from([1]) })).status, 413, "over 400 frames");
// a done whose frame can't be read as the description says: refused with the reason
await call(`${up3}/scan.json`, { method: "PUT", body: Buffer.from(JSON.stringify({ ...scanJson, frames: [{ i: 0, t: 0, depth: "depth/000000.z" }] })) });
const unreadable = await call(`${up3}/done`, { method: "POST", body: JSON.stringify({ files: [{ name: "scan.json", bytes: files.get("scan.json")!.length }] }) });
assert.equal(unreadable.status, 200, "listed size differs: missing");
const bad = await call(`${up3}/done`, { method: "POST", body: JSON.stringify({ files: [] }) });
assert.equal(bad.status, 400); assert.match(bad.data.error, /depth frames in this scan could not be read: depth\/000000\.z/);
// 20 failed PUTs end the ticket
for (let k = 0; k < 20; k++) await call(`${up3}/BAD`, { method: "PUT", body: Buffer.from("x") });
assert.equal((await call(`${up3}/depth/000001.z`, { method: "PUT", body: Buffer.from([1]) })).status, 404, "ended after 20 failures");
// guessing: 30 unknown addresses pause the door for everyone
for (let k = 0; k < 30; k++) await call(`/api/scan/up/${"A".repeat(42)}${k % 10}/done`, { method: "POST", body: "{}" });
const t4 = makeTicket({ host: "tavi.example", onPc: false });
assert.equal((await call(pathOf(t4.ticket_url))).status, 429, "paused while something guesses");
resetDoor();

/* ---------- the owner's routes: his apps only ---------- */
const r = await rig();
try {
  const list = await r.request("/body/scans", "GET", undefined, true);
  assert.equal(list.status, 200); assert.deepEqual(list.data.scans.map((x: { id: string }) => x.id), [id]);
  const fromPhone = await r.request("/body/scans/ticket", "POST", {}, true, { "x-forwarded-host": "tavi.example" });
  assert.equal(fromPhone.status, 200, fromPhone.text); assert.match(fromPhone.data.app_url, /^taviar:\/\/scan\?ticket=/);
  assert.equal((await r.request("/body/scans/ticket", "POST", {})).status, 400, "not from the PC");
  for (const headers of [{ origin: "https://elsewhere.invalid" }, { "x-tavi-agent": "1" }] as Record<string, string>[]) {
    assert.equal((await r.request("/body/scans", "GET", undefined, false, headers)).status, 403);
    assert.equal((await r.request("/body/scans/ticket", "POST", {}, true, headers)).status, 403);
    assert.equal((await r.request(`/body/scans/${id}`, "DELETE", undefined, false, headers)).status, 403);
    assert.equal((await fetch(`${r.base}/api/hq/body/scans/${id}/thumb/0`, { headers })).status, 403);
  }
  const pic = await fetch(`${r.base}/api/hq/body/scans/${id}/thumb/0`, { headers: { "x-forwarded-for": "100.64.0.0" } });
  assert.equal(pic.status, 200); assert.equal(pic.headers.get("content-type"), "image/jpeg"); assert.equal(pic.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.equal((await r.request(`/body/scans/${id}/thumb/9`)).status, 404);
  assert.equal((await r.request("/body/scans/scan_0000000000000000")).status, 400);
  assert.equal((await r.request(`/body/scans/${id}/../../harness.db`)).status, 404);
  assert.equal((await r.request(`/body/scans/${id}`, "DELETE", undefined, true)).status, 200);
} finally { await r.close(); }
assert.equal(listScans().length, 0); assert.ok(!existsSync(path.join(SCANS_DIR, id)), "deleted with its files");
assert.throws(() => deleteScan(id), /no longer here/);
server.close();
console.log(`scan-upload: ticket, ${files.size} files PUT, done, measured in a worker; the door's limits and the owner's routes checked (${TEST_DIR ? "isolated" : ""})`);

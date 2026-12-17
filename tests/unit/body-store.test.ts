// Kept body checks: the upgrade step, saving with the recording in the isolated data folder, listing, working one out
// again, deleting, and the owner's routes with the same sign-in checks as the other team routes. Made-up data only.
import { TEST_DIR } from "../isolate.js"; // first
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { earlier } from "../../src/shared/earlier.js";
import { db, MIGRATIONS } from "../../src/store/db.js";
import { BODY_DIR, getCheck, listChecks, readRaw } from "../../src/body/store.js";
import { checksScreen, removeCheck, reworkCheck, takeCheck } from "../../src/body/service.js";
import { setSetting } from "../../src/store/proactive.js";
import { rig } from "./hq-api-fixture.test.js";
import { synth } from "./body-synth.js";

setSetting("time.zone", "Australia/Sydney");
/* ---------- the upgrade step ---------- */
assert.match(MIGRATIONS[29], /CREATE TABLE body_checks/);
const columns = (db.prepare("PRAGMA table_info(body_checks)").all() as { name: string }[]).map(c => c.name);
assert.deepEqual(columns, ["id", "kind", "taken_at", "local_day", "quality", "values_json", "words", "raw"]);
assert.equal(BODY_DIR, path.join(TEST_DIR, "body"), "recordings go in the isolated data folder");

/* ---------- save, list, read, work out again, delete ---------- */
const recording = synth({ bpm: 64, jitter: 3, noise: 0.1 }).input;
const taps = { kind: "alert" as const, length_ms: 180000, device: "Test phone", trials: Array.from({ length: 30 }, (_, i) => ({ outcome: "tap" as const, wait: 3000, rt: 290 + i })) };
const morning = takeCheck(recording, new Date("2026-12-06T21:00:00Z"));
assert.equal(morning.kind, "pulse"); assert.equal(morning.quality, "good"); assert.equal(morning.local_day, "2026-12-07", "the day in his time zone");
assert.match(morning.id, /^body_[a-f0-9]{16}$/);
assert.match(morning.words, /^Pulse 64\. That's within the adult resting range of 60 to 100\. Recovery measure \d+\. Building your normal: 1 of 7 days\.$/);
const alert = takeCheck(taps, new Date("2026-12-07T03:00:00Z"));
assert.equal(alert.words, "Median 305 ms, 0 lapses. This was a practice run. A lapse is an answer slower than 425 ms; short sleep is what brings them on. None of your 30 answers was that slow. Building your usual: 1 of 3 tests.");
const files = readdirSync(BODY_DIR).sort();
assert.deepEqual(files, [`${alert.id}.json.gz`, `${morning.id}.json.gz`].sort(), "a small file for each recording");
assert.deepEqual(readRaw(morning.id), JSON.parse(JSON.stringify(recording)), "the recording is kept as it was sent");
assert.deepEqual(listChecks().map(c => c.id), [alert.id, morning.id], "newest first");
assert.deepEqual(listChecks({ kind: "pulse" }).map(c => c.id), [morning.id]);
assert.deepEqual(listChecks({ limit: 1 }).map(c => c.id), [alert.id]);
assert.ok(!JSON.stringify(getCheck(morning.id)).includes(".json.gz"), "where it is kept never leaves the store");
db.prepare("UPDATE body_checks SET values_json='{}', words='' WHERE id=?").run(morning.id);
assert.deepEqual(reworkCheck(morning.id), morning, "worked out again from its recording, the same answer");
assert.throws(() => takeCheck({ kind: "pulse", segments: [], fps: 30, torch: false }), /could not be read/);
assert.throws(() => takeCheck({ kind: "alert", trials: [{ outcome: "tap", wait: 3000, rt: -1 }], length_ms: 180000 }), /could not be read/);
const screen = checksScreen(new Date("2026-12-07T05:00:00Z"));
assert.equal(screen.pulse.last?.id, morning.id); assert.equal(screen.alert.last?.id, alert.id);
assert.equal(screen.pulse.normal_words, "Building your normal: 1 of 7 days."); assert.equal(screen.alert.usual_words, "Building your usual: 1 of 3 tests.");
removeCheck(alert.id);
assert.equal(getCheck(alert.id), null); assert.ok(!existsSync(path.join(BODY_DIR, `${alert.id}.json.gz`)), "deleting takes the recording too");
assert.throws(() => removeCheck(alert.id), /no longer here/);

/* ---------- the owner's routes ---------- */
const r = await rig();
try {
  const page = await r.request("/body");
  assert.equal(page.status, 200); assert.equal(page.data.pulse.last.id, morning.id); assert.equal(page.data.alert.last, null);
  // From the phone, like the Watches routes: allowed. From another website or Tavi's own browser: refused.
  const sent = await r.request("/body/checks", "POST", taps, true);
  assert.equal(sent.status, 200, sent.text); assert.equal(sent.data.kind, "alert"); assert.match(sent.data.words, /practice run/);
  assert.equal((await r.request("/body/checks", "POST", taps, false, { origin: "https://elsewhere.invalid" })).status, 403);
  assert.equal((await r.request("/body", "GET", undefined, false, { origin: "https://elsewhere.invalid" })).status, 403);
  assert.equal((await r.request("/body", "GET", undefined, false, { "x-tavi-agent": "1" })).status, 403);
  assert.equal((await r.request(`/body/checks/${morning.id}`, "DELETE", undefined, false, { [earlier.agentHeader]: "1" })).status, 403);
  assert.equal(getCheck(morning.id)?.id, morning.id, "a refused delete deletes nothing");
  const list = await r.request("/body/checks?kind=alert&limit=5", "GET", undefined, true);
  assert.deepEqual(list.data.checks.map((c: { id: string }) => c.id), [sent.data.id]);
  assert.equal((await r.request("/body/checks?kind=height")).status, 400);
  assert.equal((await r.request("/body/checks?limit=lots")).status, 400);
  const bad = await r.request("/body/checks", "POST", { kind: "alert", trials: "none" });
  assert.equal(bad.status, 400); assert.equal(bad.data.error, "That check could not be read. Take it again.");
  const one = await r.request(`/body/checks/${morning.id}`, "GET", undefined, true);
  assert.equal(one.data.words, morning.words); assert.ok(!one.text.includes("segments") && !one.text.includes(".gz"));
  assert.equal((await r.request("/body/checks/body_0000000000000000")).status, 400);
  assert.equal((await r.request("/body/checks/../../secrets")).status, 404);
  const gone = await r.request(`/body/checks/${sent.data.id}`, "DELETE", undefined, true);
  assert.equal(gone.status, 200); assert.equal(getCheck(sent.data.id), null);
} finally { await r.close(); }
console.log("Body checks are kept with their recordings in the data folder, listed, worked out again and deleted; the routes refuse other sites and Tavi's browser.");

// A Record3D recording brought in from his own apps in 4 MB pieces (resumable: a piece at the wrong offset is told
// where to start again), taken in and measured; then what the bots read of it (read_scans: figures and the app's
// words only, never a file, a frame or a picture; on any turn), open_health landing on the Body scan section, the
// day record's line, and the Health export's body-scans.csv (figures, never frames). Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { setSetting } from "../../src/store/proactive.js";
import { bodyRoute } from "../../src/body/routes.js";
import { measuring, getScan } from "../../src/body/scan/service.js";
import { CHUNK } from "../../src/body/scan/page-upload.js";
import { daySummary } from "../../src/body/day-parts.js";
import { healthExport } from "../../src/body/export.js";
import { unzip } from "../../src/shared/zip.js";
import { createBot } from "../../src/hq/bots.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { bodyMeasureTools } from "../../src/hq/toolbox/body-measure.js";
import { bodyTools } from "../../src/hq/toolbox/body.js";
import { bus } from "../../src/events.js";
import type { Item } from "../../src/shared/protocol.js";
import { synthScan } from "./scan-synth.js";
import { r3dOf } from "./scan-r3d-fixture.js";

fakeAccountProtection();
setSetting("time.zone", "Australia/Sydney");
const route = async (tail: string, method = "GET", data?: unknown, stream?: Buffer) => {
  let status = 0, value: unknown;
  await bodyRoute(`/body${tail.split("?")[0]}`, method, new URL(`http://local/api/hq/body${tail}`), async () => (data ?? {}) as Record<string, unknown>, (s, v) => { status = s; value = v; }, () => undefined, { stream: stream ? Readable.from([stream]) : undefined });
  return { status, value: value as Record<string, unknown> };
};

/* ---------- brought in from his apps, in pieces ---------- */
const s = synthScan({ res: "256x192", fps: 2.5 }), file = r3dOf(s);
assert.ok(file.length > CHUNK * 2, "a recording of several pieces");
await assert.rejects(route("/scans/upload", "POST", { name: "holiday.mov", bytes: file.length }), /Record3D recording/);
await assert.rejects(route("/scans/upload", "POST", { name: "big.r3d", bytes: 500 * 1048576 }), /over 400 MB/);
const start = await route("/scans/upload", "POST", { name: "turn.r3d", bytes: file.length });
const id = start.value.id as string;
assert.match(id, /^up_[a-f0-9]{16}$/); assert.equal(start.value.chunk, CHUNK);
let r = await route(`/scans/upload/${id}?offset=0`, "PUT", undefined, file.subarray(0, CHUNK));
assert.equal(r.value.received, CHUNK);
r = await route(`/scans/upload/${id}?offset=0`, "PUT", undefined, file.subarray(0, CHUNK));
assert.deepEqual([r.value.received, r.value.again], [CHUNK, true], "a piece sent twice: told where it got to");
assert.equal((await route(`/scans/upload/${id}`)).value.received, CHUNK, "resumable: where it got to");
await assert.rejects(route(`/scans/upload/${id}/done`, "POST", {}), /Only \d+ of \d+ bytes arrived/);
await assert.rejects(route(`/scans/upload/${id}?offset=${CHUNK}`, "PUT", undefined, Buffer.alloc(CHUNK + 4096)), /larger than it should be/);
for (let at = (await route(`/scans/upload/${id}`)).value.received as number; at < file.length; at += CHUNK) {
  r = await route(`/scans/upload/${id}?offset=${at}`, "PUT", undefined, file.subarray(at, at + CHUNK));
  assert.equal(r.value.received, Math.min(file.length, at + CHUNK));
}
const done = await route(`/scans/upload/${id}/done`, "POST", {});
const scanId = (done.value.scan as { id: string }).id;
await assert.rejects(route(`/scans/upload/${id}`), /upload has ended/);
await measuring();
const scan = getScan(scanId)!;
assert.equal(scan.state, "measured", scan.why); assert.equal(scan.source, "record3d");

/* ---------- the day record and the export ---------- */
const part = daySummary(scan.local_day).parts.measure;
assert.match(part.words, /^Body scan: neck \d+\.\d cm, chest \d+\.\d cm, waist \d+\.\d cm, hips \d+\.\d cm/, "the scan's girths in the day record");
const zipped = unzip(healthExport({}).data);
const csv = zipped.find(f => f.name === "body-scans.csv")!.data.toString("utf8");
assert.match(csv, /girth_waist_cm,\d+\.\d/); assert.ok(!zipped.some(f => /\.(depth|r3d|png)$|rgbd\//.test(f.name)), "figures, never frames");

/* ---------- the tools ---------- */
const lead = createBot({ id: "main", name: "Main", servers: ["calc"] });
const shown: Item[] = []; bus.on("item", (e: { item: Item }) => shown.push(e.item));
let job = 0;
const turn = (o: { asked?: boolean; background?: boolean; client?: "phone" | "desktop" } = {}): TurnCtx => {
  const ctx = newTurnCtx(); ctx.bot = lead.id; ctx.turn.bot = lead.id; ctx.turn.job_id = `job-${++job}`;
  if (o.asked !== undefined) noteRequester(ctx.turn.job_id, o.asked);
  if (o.background) { ctx.background = true; ctx.turn.background = true; }
  if (o.client) ctx.turn.origin = { client: o.client, id: `${o.client}-1` };
  return ctx;
};
const call = async (tools: typeof bodyTools, ctx: TurnCtx, name: string, args: Record<string, unknown> = {}) => {
  const out = await tools(ctx).find(t => t.name === name)!.handler(args as never, {});
  return JSON.parse((out.content[0] as { text: string }).text);
};
const read = await call(bodyMeasureTools, turn({ background: true }), "read_scans", { days: 30 });
assert.equal(read.scans.length, 1); assert.equal(read.scans[0].state, "measured"); assert.equal(typeof read.scans[0].girths_cm.Waist, "number");
assert.equal(read.noise_line, "Repeat test not done yet: take small changes as noise.");
assert.ok(read.latest.words.some((w: string) => /^Waist \d+\.\d cm\. The first scan figure\.$/.test(w)));
const text = JSON.stringify(read);
assert.ok(!/scan_[a-f0-9]{16}|\.r3d|rgbd|\.jpg|thumb|base64|raw/.test(text), "no ids, files, frames or pictures");
assert.match(bodyMeasureTools(turn()).find(t => t.name === "read_scans")!.description, /never give or work out a body fat figure from a scan/);
const opened = await call(bodyTools, turn({ asked: true, client: "phone" }), "open_health", { section: "scans" });
assert.equal(opened.message, "The Body scan page is open on his phone.");
assert.deepEqual(shown.at(-1)!.payload, { view: "scans", part: "body" });
const desk = await call(bodyTools, turn({ asked: true, client: "desktop" }), "open_health", { section: "scans" });
assert.equal(desk.message, "The Health space is open on his desktop at Body, Body scan.");
console.log("scan-tools: a recording brought in in pieces and measured; the day record, the export, read_scans and open_health's section");

// Body scans on the PC: a recording taken in (from the app's upload door, or a Record3D file brought in), kept in the
// data folder under body/scans/<id>/ (raw/ the recording as it came, thumbs/ a few colour frames, model.json.gz the small
// model), measured one at a time in a worker thread, and its girths written to the daily record (source scan, ref the
// scan) so tape and scan sit on the same charts. The raw recording is kept by default so it can be measured again
// after an engine fix; he can remove it, or delete the whole scan. Nothing here goes to a bot or a model.
import { Worker } from "node:worker_threads";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { DATA_DIR, db } from "../../store/db.js";
import { localDay } from "../../time.js";
import { addFact, changed, removeFactsFor } from "../day.js";
import { measureFile, type Job, type Out } from "./measure-file.js";
import type { Result } from "./engine.js";
import { checkOptions, type ReadOptions } from "./shape.js";
import { repeatScans } from "./repeat.js";

export const SCANS_DIR = path.join(DATA_DIR, "body", "scans");
export const INCOMING_DIR = path.join(SCANS_DIR, "incoming");
export const SCAN_ID = /^scan_[a-f0-9]{16}$/;
export type ScanSource = "tavi-app" | "record3d";
export type ScanState = "measuring" | "measured" | "refused" | "failed";
type Row = { id: string; taken_at: string; local_day: string; source: ScanSource; device: string; frames: number; quality: string; state: ScanState; why: string; figures_json: string; files: string; note: string; engine: number; set_up: string | null; options_json: string; created_at: string };
export type Files = { raw: boolean; kind?: "contract" | "r3d"; model: boolean; thumbs: number; raw_bytes?: number; capture?: string[] };
export type ScanView = { id: string; taken_at: string; local_day: string; source: ScanSource; device: string; frames: number; quality: string; state: ScanState; why: string; figures: Result | null; files: Files; note: string; set_up: string | null; options: ReadOptions; progress?: number };

const view = (r: Row): ScanView => ({
  id: r.id, taken_at: r.taken_at, local_day: r.local_day, source: r.source, device: r.device, frames: r.frames, quality: r.quality, state: r.state, why: r.why,
  figures: r.figures_json && r.figures_json !== "{}" ? JSON.parse(r.figures_json) : null, files: JSON.parse(r.files || "{}"), note: r.note, set_up: r.set_up,
  options: JSON.parse(r.options_json || "{}"),
  ...(progress.has(r.id) ? { progress: progress.get(r.id) } : {}),
});
const dirOf = (id: string) => { if (!SCAN_ID.test(id)) throw new Error("That scan is no longer here."); return path.join(SCANS_DIR, id); };
const rawFile = (id: string, kind: "contract" | "r3d") => kind === "r3d" ? path.join(dirOf(id), "raw", "recording.r3d") : path.join(dirOf(id), "raw");
const folderBytes = (p: string): number => { if (!existsSync(p)) return 0; try { return readdirSync(p, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? folderBytes(path.join(p, e.name)) : statSync(path.join(p, e.name)).size), 0); } catch { return 0; } };

export function getScan(id: string): ScanView | null {
  if (!SCAN_ID.test(id)) return null;
  const r = db.prepare("SELECT * FROM body_scans WHERE id = ?").get(id) as Row | undefined;
  return r ? view(r) : null;
}
/** Newest first. */
export function listScans(o: { fromDay?: string; limit?: number } = {}): ScanView[] {
  const rows = db.prepare(`SELECT * FROM body_scans${o.fromDay ? " WHERE local_day >= ?" : ""} ORDER BY taken_at DESC, rowid DESC LIMIT ?`).all(...(o.fromDay ? [o.fromDay] : []), o.limit ?? 500) as Row[];
  return rows.map(view);
}

/** Take a recording in: move it into its own folder, keep a row, and queue its measuring. from: the app's upload
 * folder (contract) or a Record3D file (r3d), already checked by the door that received it. */
export function takeIn(o: { kind: "contract" | "r3d"; from: string; device?: string; taken_at?: string; frames?: number; set_up?: string | null }, now = new Date()): ScanView {
  const id = `scan_${randomBytes(8).toString("hex")}`, dir = dirOf(id);
  mkdirSync(path.join(dir, "raw"), { recursive: true });
  if (o.kind === "contract") { rmSync(path.join(dir, "raw"), { recursive: true, force: true }); renameSync(o.from, path.join(dir, "raw")); }
  else renameSync(o.from, rawFile(id, "r3d"));
  const at = o.taken_at && !Number.isNaN(Date.parse(o.taken_at)) && Date.parse(o.taken_at) <= now.getTime() + 60_000 ? new Date(o.taken_at) : now;
  const files: Files = { raw: true, kind: o.kind, model: false, thumbs: 0, raw_bytes: o.kind === "r3d" ? statSync(rawFile(id, "r3d")).size : folderBytes(rawFile(id, "contract")) };
  db.prepare("INSERT INTO body_scans(id,taken_at,local_day,source,device,frames,state,files,set_up,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(id, at.toISOString(), localDay(at), o.kind === "r3d" ? "record3d" : "tavi-app", (o.device ?? "").slice(0, 120), o.frames ?? 0, "measuring", JSON.stringify(files), o.set_up ?? null, now.toISOString());
  changed("scan");
  queue(id);
  return getScan(id)!;
}

/* ---------- measuring, one at a time ---------- */
const progress = new Map<string, number>();
const waiting: string[] = [];
let running: Promise<void> | null = null;
let inProcess = process.env.LH_SCAN_IN_PROCESS === "1";
/** Measure (again) a kept scan: queued behind any other. */
export function queue(id: string) {
  if (!waiting.includes(id)) waiting.push(id);
  progress.set(id, 0);
  db.prepare("UPDATE body_scans SET state = 'measuring', why = '' WHERE id = ?").run(id);
  if (!running) running = drain();
}
/** Resolves when every queued scan has been measured (the tests wait on it). */
export const measuring = () => running ?? Promise.resolve();
async function drain() {
  while (waiting.length) {
    const id = waiting.shift()!;
    try { await measureOne(id); }
    catch (error) { db.prepare("UPDATE body_scans SET state = 'failed', why = ? WHERE id = ?").run(error instanceof Error ? error.message.slice(0, 300) : "The scan could not be measured.", id); progress.delete(id); changed("scan"); }
  }
  running = null;
}
function runJob(job: Job, onProgress: (p: number) => void): Promise<Out> {
  if (inProcess) return measureFile(job, onProgress);
  return new Promise((resolve, reject) => {
    let started = false, settled = false;
    let worker: Worker;
    try { worker = new Worker(new URL("./worker.ts", import.meta.url), { workerData: job }); }
    catch { inProcess = true; resolve(measureFile(job, onProgress)); return; }
    worker.on("message", (m: { type: string; p?: number; why?: string } & Partial<Out>) => {
      started = true;
      if (m.type === "progress") onProgress(m.p ?? 0);
      else if (m.type === "done") { settled = true; resolve({ result: m.result!, thumbs: (m.thumbs ?? []).map(b => Buffer.from(b)), model: m.model ?? null, scan: m.scan! }); void worker.terminate(); }
      else if (m.type === "failed") { settled = true; reject(new Error(m.why)); void worker.terminate(); }
    });
    worker.on("error", error => {
      if (settled) return;
      settled = true;
      // a worker that could not even start (no TypeScript loader in it): measure here instead, and from now on
      if (!started) { inProcess = true; measureFile(job, onProgress).then(resolve, reject); }
      else reject(error);
    });
    worker.on("exit", code => { if (!settled) { settled = true; reject(new Error(`The measuring stopped (${code}).`)); } });
  });
}
async function measureOne(id: string) {
  const s = getScan(id);
  if (!s) return;
  if (!s.files.raw || !s.files.kind) throw new Error("The raw recording was removed, so this scan can't be measured again.");
  const job: Job = { kind: s.files.kind, path: rawFile(id, s.files.kind), options: s.options };
  const out = await runJob(job, p => { progress.set(id, Math.round(p * 100) / 100); });
  save(id, out);
}
/** Keep what the measuring found: the figures, the girths as facts, the thumbnails and the model. */
function save(id: string, out: Out) {
  const s = getScan(id);
  if (!s) return;
  const dir = dirOf(id), r = out.result;
  const files: Files = { ...s.files };
  rmSync(path.join(dir, "thumbs"), { recursive: true, force: true });
  if (out.thumbs.length) { mkdirSync(path.join(dir, "thumbs"), { recursive: true }); out.thumbs.forEach((b, k) => writeFileSync(path.join(dir, "thumbs", `${k}.jpg`), b)); }
  files.thumbs = out.thumbs.length;
  // what the phone said about how it captured (its conventions), kept for the scan's capture details
  files.capture = out.scan.notes.slice(0, 30);
  if (out.model) { writeFileSync(path.join(dir, "model.json.gz"), gzipSync(JSON.stringify(out.model))); files.model = true; }
  else { rmSync(path.join(dir, "model.json.gz"), { force: true }); files.model = false; }
  const at = out.scan.captured_at && !Number.isNaN(Date.parse(out.scan.captured_at)) && Date.parse(out.scan.captured_at) <= Date.now() + 60_000 ? out.scan.captured_at : s.taken_at;
  db.prepare("UPDATE body_scans SET state = ?, why = ?, quality = ?, figures_json = ?, files = ?, engine = ?, frames = ?, device = ?, taken_at = ?, local_day = ? WHERE id = ?")
    .run(r.ok ? "measured" : "refused", r.ok ? "" : r.why, r.ok ? r.quality : "", JSON.stringify(r), JSON.stringify(files), r.engine, out.scan.frames, (s.device || out.scan.device).slice(0, 120), new Date(at).toISOString(), localDay(new Date(at)), id);
  writeFacts(id);
  progress.delete(id);
  // part of the set-up test: his noise worked out again from every scan of the group
  if (s.set_up && r.ok) repeatScans(s.set_up);
  changed("scan"); changed("measure");
}
/** The scan's girths as daily-record facts (source scan), so they sit beside the tape's. */
export function writeFacts(id: string) {
  removeFactsFor("scan", id);
  const s = getScan(id);
  if (!s || s.state !== "measured" || !s.figures?.ok) return;
  for (const [key, g] of Object.entries(s.figures.girths)) {
    if (g.cm === null || g.withheld) continue;
    addFact({ source: "scan", kind: `girth_${key}`, value: g.cm, unit: "cm", day: s.local_day, at: s.taken_at, ref: id, detail: { seen: g.seen, agree: g.agree } });
  }
}

/* ---------- what he can change ---------- */
export function setNote(id: string, note: unknown) {
  if (typeof note !== "string" || note.length > 500) throw new Error("Write a note of up to 500 letters.");
  if (!getScan(id)) throw new Error("That scan is no longer here.");
  db.prepare("UPDATE body_scans SET note = ? WHERE id = ?").run(note.trim(), id);
  changed("scan");
  return getScan(id)!;
}
/** How the frames are read (a turn, a mirror, gravity's sign, the principal point), kept and measured again with it. */
export function setOptions(id: string, options: unknown) {
  const s = getScan(id);
  if (!s) throw new Error("That scan is no longer here.");
  if (!s.files.raw) throw new Error("The raw recording was removed, so this scan can't be read again.");
  const o = checkOptions(options);
  db.prepare("UPDATE body_scans SET options_json = ? WHERE id = ?").run(JSON.stringify(o), id);
  queue(id);
  return getScan(id)!;
}
/** The raw recording, gone; the figures, the model and the thumbnails stay. */
export function removeRaw(id: string) {
  const s = getScan(id);
  if (!s) throw new Error("That scan is no longer here.");
  if (s.state === "measuring") throw new Error("Wait until the scan has been measured.");
  rmSync(path.join(dirOf(id), "raw"), { recursive: true, force: true });
  db.prepare("UPDATE body_scans SET files = ? WHERE id = ?").run(JSON.stringify({ ...s.files, raw: false, raw_bytes: 0 }), id);
  changed("scan");
  return getScan(id)!;
}
/** The whole scan, gone: its row, its facts and every file. */
export function deleteScan(id: string) {
  const s = getScan(id);
  if (!s) throw new Error("That scan is no longer here.");
  const k = waiting.indexOf(id); if (k >= 0) waiting.splice(k, 1);
  db.prepare("DELETE FROM body_scans WHERE id = ?").run(id);
  removeFactsFor("scan", id);
  rmSync(dirOf(id), { recursive: true, force: true });
  progress.delete(id);
  changed("scan"); changed("measure");
  return { deleted: id };
}
/** A thumbnail (JPEG bytes) or null. */
export function thumb(id: string, k: number): Buffer | null {
  if (!SCAN_ID.test(id) || !Number.isInteger(k) || k < 0 || k > 7) return null;
  const p = path.join(SCANS_DIR, id, "thumbs", `${k}.jpg`);
  return existsSync(p) ? readFileSync(p) : null;
}
/** The small model (stage 3), or null. */
export function model(id: string): unknown | null {
  if (!SCAN_ID.test(id)) return null;
  const p = path.join(SCANS_DIR, id, "model.json.gz");
  return existsSync(p) ? JSON.parse(gunzipSync(readFileSync(p)).toString("utf8")) : null;
}
/** After a restart: scans left measuring are measured again (or failed when their recording is gone). */
export function resumeMeasuring() {
  for (const r of db.prepare("SELECT id FROM body_scans WHERE state = 'measuring'").all() as { id: string }[]) {
    const s = getScan(r.id)!;
    if (s.files.raw && !waiting.includes(r.id)) queue(r.id);
    else if (!s.files.raw) db.prepare("UPDATE body_scans SET state = 'failed', why = ? WHERE id = ?").run("The raw recording is gone, so it can't be measured.", r.id);
  }
}

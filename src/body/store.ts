// Kept body checks: a row each in body_checks, and what the phone sent in a small file of its own under the data
// folder (body/<id>.json.gz), so a reading can be worked out again after a fix. Neither the file nor its name ever
// leaves through the routes or the bots' tools.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { DATA_DIR, db } from "../store/db.js";
import type { BodyCheck, Kind } from "./shape.js";

export const BODY_DIR = path.join(DATA_DIR, "body");
const RAW = /^body\/(body_[a-f0-9]{16})\.json\.gz$/;
type Row = { id: string; kind: Kind; taken_at: string; local_day: string; quality: BodyCheck["quality"]; values_json: string; words: string; raw: string | null };
const view = (r: Row): BodyCheck => ({ id: r.id, kind: r.kind, taken_at: r.taken_at, local_day: r.local_day, quality: r.quality, values: JSON.parse(r.values_json), words: r.words });
const file = (raw: string | null) => raw && RAW.test(raw) ? path.join(DATA_DIR, raw) : null;

/** Keep a check and what the phone sent for it. */
export function saveCheck(check: BodyCheck, raw: unknown): BodyCheck {
  mkdirSync(BODY_DIR, { recursive: true });
  const name = `body/${check.id}.json.gz`;
  writeFileSync(path.join(DATA_DIR, name), gzipSync(JSON.stringify(raw)));
  try {
    db.prepare("INSERT INTO body_checks(id,kind,taken_at,local_day,quality,values_json,words,raw) VALUES(?,?,?,?,?,?,?,?)")
      .run(check.id, check.kind, check.taken_at, check.local_day, check.quality, JSON.stringify(check.values), check.words, name);
  } catch (error) { rmSync(path.join(DATA_DIR, name), { force: true }); throw error; }
  return check;
}
/** Newest first. */
export function listChecks(o: { kind?: Kind; limit?: number; fromDay?: string } = {}): BodyCheck[] {
  const where: string[] = [], args: (string | number)[] = [];
  if (o.kind) { where.push("kind = ?"); args.push(o.kind); }
  if (o.fromDay) { where.push("local_day >= ?"); args.push(o.fromDay); }
  const sql = `SELECT * FROM body_checks${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY taken_at DESC, rowid DESC${o.limit ? " LIMIT ?" : ""}`;
  return (db.prepare(sql).all(...args, ...(o.limit ? [o.limit] : [])) as Row[]).map(view);
}
export function getCheck(id: string): BodyCheck | null {
  const row = db.prepare("SELECT * FROM body_checks WHERE id = ?").get(id) as Row | undefined;
  return row ? view(row) : null;
}
/** Change a check's worked-out values and words (after working it out again). */
export function rewriteCheck(check: BodyCheck) {
  db.prepare("UPDATE body_checks SET quality = ?, values_json = ?, words = ? WHERE id = ?").run(check.quality, JSON.stringify(check.values), check.words, check.id);
}
/** The phone's recording for a check, as it was sent; null when it is not kept. */
export function readRaw(id: string): unknown {
  const row = db.prepare("SELECT raw FROM body_checks WHERE id = ?").get(id) as { raw: string | null } | undefined;
  const at = file(row?.raw ?? null);
  return at && existsSync(at) ? JSON.parse(gunzipSync(readFileSync(at)).toString("utf8")) : null;
}
/** Gone for good: the row, its recording, a skin session's photo and thumbnail, and a face check's diary photo. */
export function deleteCheck(id: string): boolean {
  const row = db.prepare("SELECT raw FROM body_checks WHERE id = ?").get(id) as { raw: string | null } | undefined;
  if (!row) return false;
  db.prepare("DELETE FROM body_checks WHERE id = ?").run(id);
  const at = file(row.raw);
  if (at) rmSync(at, { force: true });
  if (/^body_[a-f0-9]{16}$/.test(id)) for (const end of [".jpg", ".thumb.jpg", ".face.jpg"]) rmSync(path.join(BODY_DIR, id + end), { force: true });
  return true;
}

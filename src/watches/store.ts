import { db } from "../store/db.js";
import type { Watch } from "./shape.js";

export const allWatches = (): Watch[] => (db.prepare("SELECT record_json FROM watches ORDER BY rowid").all() as { record_json: string }[]).map(r => JSON.parse(r.record_json));
export const getWatch = (id: string): Watch | undefined => { const row = db.prepare("SELECT record_json FROM watches WHERE id=?").get(id) as { record_json: string } | undefined; return row ? JSON.parse(row.record_json) : undefined; };
export function saveWatch(w: Watch) {
  db.prepare("INSERT INTO watches(id,bot,record_json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET record_json=excluded.record_json").run(w.id, w.bot, JSON.stringify(w));
}
export function atomic<T>(fn: () => T): T {
  db.exec("SAVEPOINT watch_write");
  try { const result = fn(); db.exec("RELEASE watch_write"); return result; }
  catch (e) { db.exec("ROLLBACK TO watch_write; RELEASE watch_write"); throw e; }
}

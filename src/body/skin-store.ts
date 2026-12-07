// The skin spots he keeps an eye on (body_spots), and each photo session's photo and thumbnail as files in the data
// folder's body folder beside the other check recordings: <session id>.jpg and <session id>.thumb.jpg. A file is only
// ever found from a session id of the right shape, never from a name sent in.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { db, newId } from "../store/db.js";
import { BODY_DIR, listChecks } from "./store.js";
import type { BodyCheck } from "./shape.js";
import type { SkinValues, Spot } from "./skin-shape.js";

const SESSION = /^body_[a-f0-9]{16}$/;
export const SPOT_ID = /^spot_[a-f0-9]{16}$/;

export function addSpot(o: { name: string; area: string; side: string; notes: string }, now = new Date()): Spot {
  const spot: Spot = { id: newId("spot"), name: o.name, area: o.area, side: o.side, notes: o.notes, created_at: now.toISOString(), archived_at: null };
  db.prepare("INSERT INTO body_spots(id,name,area,side,notes,created_at,archived_at) VALUES(?,?,?,?,?,?,NULL)").run(spot.id, spot.name, spot.area, spot.side, spot.notes, spot.created_at);
  return spot;
}
export const getSpot = (id: string) => (SPOT_ID.test(id) ? db.prepare("SELECT * FROM body_spots WHERE id = ?").get(id) as Spot | undefined : undefined) ?? null;
/** Oldest first, so his list stays in the order he made it. */
export const listSpots = () => db.prepare("SELECT * FROM body_spots ORDER BY created_at, rowid").all() as Spot[];
export function changeSpot(id: string, o: { name?: string; area?: string; side?: string; notes?: string; archived_at?: string | null }) {
  const now = getSpot(id);
  if (!now) return null;
  const next = { ...now, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) } as Spot;
  db.prepare("UPDATE body_spots SET name=?, area=?, side=?, notes=?, archived_at=? WHERE id=?").run(next.name, next.area, next.side, next.notes, next.archived_at, id);
  return next;
}
export const removeSpotRow = (id: string) => db.prepare("DELETE FROM body_spots WHERE id = ?").run(id).changes > 0;

/** A spot's photo sessions, oldest first. */
export const spotSessions = (spot: string): BodyCheck[] =>
  listChecks({ kind: "skin" }).filter(c => (c.values as SkinValues).spot === spot).reverse();

const fileOf = (id: string, which: "photo" | "thumb") => SESSION.test(id) ? path.join(BODY_DIR, `${id}${which === "photo" ? ".jpg" : ".thumb.jpg"}`) : null;
export const photoName = (id: string, which: "photo" | "thumb") => `${id}${which === "photo" ? ".jpg" : ".thumb.jpg"}`;
export function writePhotos(id: string, photo: Buffer, thumb: Buffer) {
  mkdirSync(BODY_DIR, { recursive: true });
  try { writeFileSync(fileOf(id, "photo")!, photo, { flag: "wx" }); writeFileSync(fileOf(id, "thumb")!, thumb, { flag: "wx" }); }
  catch (error) { removePhotos(id); throw error; }
}
export function readPhoto(id: string, which: "photo" | "thumb"): Buffer | null {
  const at = fileOf(id, which);
  return at && existsSync(at) ? readFileSync(at) : null;
}
export function removePhotos(id: string) { for (const which of ["photo", "thumb"] as const) { const at = fileOf(id, which); if (at) rmSync(at, { force: true }); } }

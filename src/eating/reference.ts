// The Australian food data on this PC, read-only: <data>/food-data/current.json names the file the set-up made
// (src/eating/fetch.ts). A new file is picked up by itself (current.json is looked at again when it changes). When the
// data is not here yet, the food log still works with his own foods and says how to fetch it.
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../store/db.js";
import type { Figures } from "./figures.js";
import type { Measure } from "./portions.js";

export const FOOD_FOLDER = () => path.join(DATA_DIR, "food-data");
export type RefRow = Figures & { key: string; name: string; source: "ausnut" | "afcd"; survey_id: string | null; caffeine_mg: number | null; density: number | null };
type Current = { file: string; built_at: string; foods: number; measures: number; sources: { file: string; title: string }[] };
let open: { stamp: string; db: DatabaseSync; current: Current } | null = null;

/** The reference data, or null when the set-up has not fetched it yet. */
export function referenceDb(): { db: DatabaseSync; current: Current } | null {
  const pointer = path.join(FOOD_FOLDER(), "current.json");
  let stamp: string;
  try { const s = statSync(pointer); stamp = `${s.mtimeMs}:${s.size}`; } catch { close(); return null; }
  if (open?.stamp === stamp) return open;
  close();
  try {
    const current = JSON.parse(readFileSync(pointer, "utf8")) as Current;
    if (!/^reference-[\w-]+\.db$/.test(current.file)) return null;
    const file = path.join(FOOD_FOLDER(), current.file);
    if (!existsSync(file)) return null;
    const db = new DatabaseSync(file, { readOnly: true });
    open = { stamp, db, current };
    return open;
  } catch (error) {
    console.error("The food data could not be opened.", (error as Error).name);
    return null;
  }
}
export function close() { try { open?.db.close(); } catch { /* already */ } open = null; }

/** Said at every food entry point (the phone's Add food, the desktop's Food, the bots' answers) while the food data is
 * missing: plainly, with the one command that fetches it; his own foods, labels and barcodes work all the same. */
export const REFERENCE_MISSING = "The Australian food data isn't on this PC yet, so only your own foods, labels and barcodes are found. To fetch it once (about 5 MB, a few seconds), run this on the PC: node scripts/eating/fetch-food-data.mjs";
/** Whether the food data is here, and its credit. */
export function referenceStatus() {
  const r = referenceDb();
  return r
    ? { ready: true as const, foods: r.current.foods, measures: r.current.measures, built_at: r.current.built_at, sources: r.current.sources.map(s => s.title) }
    : { ready: false as const, words: REFERENCE_MISSING };
}
export function refFood(key: string): RefRow | null {
  const r = referenceDb();
  return r ? (r.db.prepare("SELECT * FROM foods WHERE key = ?").get(key) as RefRow | undefined) ?? null : null;
}
export function refMeasures(key: string): Measure[] {
  const r = referenceDb();
  return r ? r.db.prepare("SELECT unit, size, detail, brand, grams, ml FROM measures WHERE key = ? AND unit <> 'density' ORDER BY rowid").all(key) as Measure[] : [];
}
/** Foods whose names hold every word (as the start of a word): the words already cleaned to letters and digits. */
export function refMatch(words: string[], limit = 80, any = false): RefRow[] {
  const r = referenceDb();
  if (!r || !words.length) return [];
  const q = words.map(w => `"${w.replace(/"/g, "")}"*`).join(any ? " OR " : " AND ");
  try {
    return r.db.prepare(`SELECT f.* FROM foods_fts JOIN foods f ON f.key = foods_fts.key WHERE foods_fts MATCH ? ORDER BY bm25(foods_fts) LIMIT ?`).all(q, limit) as RefRow[];
  } catch { return []; }
}

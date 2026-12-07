// The Australian food data, converted on this PC (the files are share-alike, so they are never committed: the set-up
// fetches them and this turns them into a small SQLite file in the data folder, opened read-only by the app).
// Three files are read: AUSNUT 2023 food nutrient profiles and food measures, and AFCD Release 3 nutrient profiles
// (per 100 g). AUSNUT foods come first (they have the portion measures); AFCD adds the foods AUSNUT lacks.
// Every column is found by its header words, not its place, and the converter says what it found; a sheet or column it
// cannot find stops it with a message naming what it looked for and what was there. Nothing here opens the main
// database, so the set-up can run beside a running Tavi.
import { DatabaseSync } from "node:sqlite";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Figures } from "./figures.js";

export class DataProblem extends Error {}
export type Sheet = { name: string; rows: unknown[][] };
export type RefFood = Figures & { key: string; name: string; source: "ausnut" | "afcd"; survey_id: string | null; caffeine_mg: number | null };
export type RefMeasure = { key: string; unit: string; size: string; detail: string; brand: string; grams: number; ml: number | null };
export type Log = (line: string) => void;

/** A header as written, made comparable: lower case, one space, no space just inside brackets. */
export const header = (v: unknown) => String(v ?? "").toLowerCase().replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").trim();
const KEY = /^[a-z]\d{5,7}$/i;

type Field = { name: string; label: string; patterns: RegExp[]; optional?: boolean };
/** The per-100 g columns, by header words. label: what the message says it looked for. */
export const PROFILE_FIELDS: Field[] = [
  { name: "key", label: "Public Food Key", patterns: [/^public food key$/] },
  { name: "name", label: "Food Name", patterns: [/^food name$/] },
  { name: "survey_id", label: "Survey ID", patterns: [/^survey id$/], optional: true },
  { name: "kj", label: "Energy with dietary fibre (kJ)", patterns: [/^energy,? with dietary fibre(, equated)? \(kj\)$/] },
  { name: "protein_g", label: "Protein (g)", patterns: [/^protein \(g\)$/] },
  { name: "fat_g", label: "Fat, total (g) or Total fat (g)", patterns: [/^(fat, total|total fat) \(g\)$/] },
  { name: "sat_fat_g", label: "Total saturated fat (g)", patterns: [/^total saturated fat(ty acids)?(, equated)? \(g\)$/] },
  { name: "carb_g", label: "Available carbohydrate, with sugar alcohols (g)", patterns: [/^available carbohydrate, with sugar alcohols \(g\)$/] },
  { name: "sugars_g", label: "Total sugars (g)", patterns: [/^total sugars \(g\)$/] },
  { name: "fibre_g", label: "Dietary fibre (g)", patterns: [/^(total )?dietary fibre \(g\)$/] },
  { name: "sodium_mg", label: "Sodium (Na) (mg)", patterns: [/^sodium \(na\) \(mg\)$/] },
  { name: "alcohol_g", label: "Alcohol (g)", patterns: [/^alcohol \(g\)$/] },
  { name: "caffeine_mg", label: "Caffeine (mg)", patterns: [/^caffeine \(mg\)$/], optional: true },
];
export const MEASURE_FIELDS: Field[] = [
  { name: "key", label: "Public food key", patterns: [/^public food key$/] },
  { name: "quantity", label: "Quantity", patterns: [/^quantity$/], optional: true },
  { name: "unit", label: "Descriptor 1", patterns: [/^descriptor 1$/] },
  { name: "size", label: "Descriptor 2", patterns: [/^descriptor 2$/], optional: true },
  { name: "detail", label: "Descriptor 3", patterns: [/^descriptor 3$/], optional: true },
  { name: "brand", label: "Descriptor 4", patterns: [/^descriptor 4$/], optional: true },
  { name: "grams", label: "Gram amount", patterns: [/^gram amount$/] },
  { name: "ml", label: "Volume", patterns: [/^volume$/], optional: true },
];

/** A number from a cell: numbers as they are, numeric words read, anything else (a blank, "tr", "n/a") null. */
export function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? v : null;
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/,/g, "");
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
}
const text = (v: unknown) => (v === null || v === undefined ? "" : String(v)).replace(/\s+/g, " ").trim();

/** Where a sheet's header row is (the first of its first 20 rows with a cell matching the key column). */
function headerRow(sheet: Sheet, key: RegExp[]) {
  for (let r = 0; r < Math.min(20, sheet.rows.length); r++) if ((sheet.rows[r] ?? []).some(c => key.some(p => p.test(header(c))))) return r;
  return -1;
}
/** Each field's column in a header row; a missing required one stops with what was looked for and what is there. */
function columns(sheet: Sheet, row: number, fields: Field[], file: string, log: Log) {
  const heads = (sheet.rows[row] ?? []).map(header);
  const found: Record<string, number> = {};
  const missing: Field[] = [];
  for (const f of fields) {
    const at = heads.findIndex(h => f.patterns.some(p => p.test(h)));
    if (at >= 0) found[f.name] = at;
    else if (!f.optional) missing.push(f);
    else log(`  (no ${f.label} column in "${sheet.name}"; left empty)`);
  }
  if (missing.length) {
    throw new DataProblem(`${file}: the sheet "${sheet.name}" has no column for ${missing.map(f => `"${f.label}"`).join(", ")}. Its columns are: ${heads.filter(Boolean).slice(0, 80).join(" | ")}. The file's layout may have changed: the converter (src/eating/reference-build.ts) needs its column names updated.`);
  }
  log(`  "${sheet.name}", header row ${row + 1}: ${fields.filter(f => f.name in found).map(f => `${f.label} = column ${found[f.name] + 1}`).join("; ")}`);
  return found;
}
/** The sheet holding a table: its header row has every pattern given. prefer: a sheet name to choose first. */
function pick(sheets: Sheet[], must: RegExp[][], file: string, what: string, prefer?: (s: Sheet) => boolean) {
  const fits = sheets.map(s => ({ s, row: headerRow(s, must[0]) })).filter(({ s, row }) => row >= 0 && must.every(m => (s.rows[row] ?? []).some(c => m.some(p => p.test(header(c))))));
  const chosen = (prefer && fits.find(f => prefer(f.s))) ?? fits[0];
  if (!chosen) throw new DataProblem(`${file}: no sheet holds ${what}. Its sheets are: ${sheets.map(s => `"${s.name}"`).join(", ")}. Each was looked at for a header row with ${must.map(m => m[0].source).join(" and ")}.`);
  return chosen;
}

/** Foods with figures per 100 g from a nutrient profiles workbook (AUSNUT 2023 or AFCD Release 3). */
export function mapProfiles(sheets: Sheet[], file: string, source: RefFood["source"], log: Log, minFoods = 500): RefFood[] {
  const energy = PROFILE_FIELDS.find(f => f.name === "kj")!.patterns;
  const { s, row } = pick(sheets, [PROFILE_FIELDS[0].patterns, energy], file, "per-100 g nutrient profiles (a Public Food Key and an energy column)",
    sh => /100\s*g/i.test(sh.name) || /100\s*g/i.test(text(sh.rows[0]?.[0])));
  log(`${file}: reading "${s.name}"`);
  const at = columns(s, row, PROFILE_FIELDS, file, log);
  const foods: RefFood[] = [];
  let unread = 0, odd = 0, skipped = 0;
  for (const cells of s.rows.slice(row + 1)) {
    const key = text(cells[at.key]), name = text(cells[at.name]);
    if (!KEY.test(key) || !name) { if (cells.some(c => c !== null && c !== "")) skipped++; continue; }
    const v = (k: string) => {
      if (!(k in at)) return null;
      const raw = cells[at[k]], n = num(raw);
      if (n === null && raw !== null && raw !== undefined && text(raw) !== "") unread++;
      return n;
    };
    const food: RefFood = {
      key: key.toUpperCase(), name, source, survey_id: "survey_id" in at ? text(cells[at.survey_id]) || null : null,
      kj: v("kj"), protein_g: v("protein_g"), fat_g: v("fat_g"), sat_fat_g: v("sat_fat_g"), carb_g: v("carb_g"),
      sugars_g: v("sugars_g"), fibre_g: v("fibre_g"), sodium_mg: v("sodium_mg"), alcohol_g: v("alcohol_g"), caffeine_mg: v("caffeine_mg"),
    };
    if (food.kj === null || food.kj > 4000) { odd++; continue; }
    foods.push(food);
  }
  log(`  ${foods.length} foods read${skipped ? `, ${skipped} rows without a food key skipped` : ""}${odd ? `, ${odd} left out with no energy figure or an impossible one` : ""}${unread ? `, ${unread} cells were not numbers (kept as not known)` : ""}`);
  if (foods.length < minFoods) throw new DataProblem(`${file}: only ${foods.length} foods could be read from "${s.name}" (at least ${minFoods} were expected). The file's layout may have changed.`);
  return foods;
}

/** Portion measures from the AUSNUT 2023 food measures workbook: "1 slice, regular" is 33 g. */
export function mapMeasures(sheets: Sheet[], file: string, log: Log, minMeasures = 500): RefMeasure[] {
  const { s, row } = pick(sheets, [MEASURE_FIELDS[0].patterns, MEASURE_FIELDS.find(f => f.name === "grams")!.patterns], file, "food measures (a Public food key and a Gram amount column)");
  log(`${file}: reading "${s.name}"`);
  const at = columns(s, row, MEASURE_FIELDS, file, log);
  const out: RefMeasure[] = [];
  let skipped = 0;
  for (const cells of s.rows.slice(row + 1)) {
    const key = text(cells[at.key]), unit = text(cells[at.unit]).toLowerCase();
    const quantity = "quantity" in at ? num(cells[at.quantity]) ?? 1 : 1, grams = num(cells[at.grams]);
    if (!KEY.test(key) || !unit || grams === null || grams <= 0 || quantity <= 0) { if (cells.some(c => c !== null && c !== "")) skipped++; continue; }
    const ml = "ml" in at ? num(cells[at.ml]) : null;
    out.push({
      key: key.toUpperCase(), unit, size: "size" in at ? text(cells[at.size]).toLowerCase() : "", detail: "detail" in at ? text(cells[at.detail]).toLowerCase() : "",
      brand: "brand" in at ? text(cells[at.brand]) : "", grams: unit === "density" ? grams : grams / quantity, ml: ml && ml > 0 ? ml / quantity : null,
    });
  }
  log(`  ${out.length} measures read${skipped ? `, ${skipped} rows skipped (no key, descriptor or gram amount)` : ""}`);
  if (out.length < minMeasures) throw new DataProblem(`${file}: only ${out.length} measures could be read from "${s.name}" (at least ${minMeasures} were expected). The file's layout may have changed.`);
  return out;
}

/** AUSNUT first; AFCD adds the foods AUSNUT does not have. */
export function mergeFoods(ausnut: RefFood[], afcd: RefFood[]) {
  const byKey = new Map(ausnut.map(f => [f.key, f]));
  for (const f of afcd) if (!byKey.has(f.key)) byKey.set(f.key, f);
  return [...byKey.values()];
}

export const REFERENCE_VERSION = 1;
export type Sources = { file: string; title: string; sha256?: string; bytes?: number; from?: string }[];
/** Write the reference file: foods, measures, a word index, and what it was made from. out must not exist yet. */
export function buildReference(out: string, foods: RefFood[], measures: RefMeasure[], sources: Sources, now = new Date()) {
  const d = new DatabaseSync(out);
  try {
    d.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE foods (key TEXT PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL, survey_id TEXT,
        kj REAL, protein_g REAL, fat_g REAL, sat_fat_g REAL, carb_g REAL, sugars_g REAL, fibre_g REAL, sodium_mg REAL, alcohol_g REAL,
        caffeine_mg REAL, density REAL);
      CREATE TABLE measures (key TEXT NOT NULL, unit TEXT NOT NULL, size TEXT NOT NULL, detail TEXT NOT NULL, brand TEXT NOT NULL, grams REAL NOT NULL, ml REAL);
      CREATE INDEX measures_key ON measures(key);
      CREATE VIRTUAL TABLE foods_fts USING fts5(key UNINDEXED, name, tokenize = 'unicode61 remove_diacritics 2');
    `);
    const known = new Set(foods.map(f => f.key));
    const density = new Map<string, number>();
    for (const m of measures) if (m.unit === "density" && known.has(m.key) && (!density.has(m.key) || !m.size)) density.set(m.key, m.grams);
    d.exec("BEGIN");
    const food = d.prepare("INSERT INTO foods VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"), fts = d.prepare("INSERT INTO foods_fts(key, name) VALUES (?, ?)");
    for (const f of foods) {
      food.run(f.key, f.name, f.source, f.survey_id, f.kj, f.protein_g, f.fat_g, f.sat_fat_g, f.carb_g, f.sugars_g, f.fibre_g, f.sodium_mg, f.alcohol_g, f.caffeine_mg, density.get(f.key) ?? null);
      fts.run(f.key, f.name);
    }
    const measure = d.prepare("INSERT INTO measures VALUES (?,?,?,?,?,?,?)");
    let kept = 0;
    for (const m of measures) if (known.has(m.key)) { measure.run(m.key, m.unit, m.size, m.detail, m.brand, m.grams, m.ml); kept++; }
    const meta = d.prepare("INSERT INTO meta VALUES (?, ?)");
    meta.run("version", String(REFERENCE_VERSION));
    meta.run("built_at", now.toISOString());
    meta.run("foods", String(foods.length));
    meta.run("measures", String(kept));
    meta.run("sources", JSON.stringify(sources));
    d.exec("COMMIT");
    return { foods: foods.length, measures: kept };
  } catch (error) {
    try { d.exec("ROLLBACK"); } catch { /* not in one */ }
    throw error;
  } finally { d.close(); }
}

/* ---------- reading a workbook through the project's own Python (openpyxl), as the file reader does ---------- */
const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "../..");
export const PYTHON = process.platform === "win32" ? path.join(ROOT, ".venv", "Scripts", "python.exe") : path.join(ROOT, ".venv", "bin", "python");
const run = promisify(execFile);
/** Every sheet of a workbook, as rows of cells. */
export async function readWorkbook(file: string, python = PYTHON): Promise<Sheet[]> {
  const work = mkdtempSync(path.join(tmpdir(), "tavi-food-"));
  try {
    const out = path.join(work, "sheets.json");
    await run(python, ["-I", path.join(here, "sheets.py"), file, out], { windowsHide: true, timeout: 300_000, maxBuffer: 4 * 1024 * 1024 });
    return (JSON.parse(readFileSync(out, "utf8")) as { sheets: Sheet[] }).sheets;
  } catch (error) {
    if (error instanceof SyntaxError) throw new DataProblem(`${path.basename(file)} could not be read as a workbook.`);
    const e = error as { code?: string; stderr?: string; message: string };
    if (e.code === "ENOENT") throw new DataProblem(`The project's Python is missing (${python}). Run the set-up first: it installs the reader for workbooks.`);
    throw new DataProblem(`${path.basename(file)} could not be read as a workbook: ${(e.stderr || e.message).trim().split("\n").at(-1)}`);
  } finally { rmSync(work, { recursive: true, force: true }); }
}

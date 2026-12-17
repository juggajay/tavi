// "Export my Health data": one zip made on this PC, in open formats, with a short README inside saying what each file
// is. The daily record (CSV: the Watch's figures, the training and food days, weighings), the body checks (CSV; the skin
// spot photos as JPEG files with a small index; the face check's figures, never its diary photos), the gym (OpenWeight
// JSON for workouts and routines, and one row per set), the food log and his own foods and targets (CSV), and body
// weight (CSV). Never a key, a sign-in or a setting: only
// what he logged and what the app worked out from it. from and to: days written 2026-12-07 (everything when left out).
import { db } from "../store/db.js";
import { isoLocal, exportFile, type Span } from "../training/transfer.js";
import { isDay } from "./day.js";
import { NAMES, type Kind } from "./shape.js";
import { readPhoto } from "./skin-store.js";
import { placeWords } from "./skin.js";
import { zip, type ZipFile } from "../shared/zip.js";
import { localDay } from "../time.js";
import path from "node:path";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { newId } from "../store/db.js";
import { MODELS_DIR, registerMadeFile } from "../files/library.js";

/** Keep a Health file among the files Tavi made (models/health/<id>/, which the drawings never read and nothing indexes),
 * for him to open or save: the same way a made workbook is kept. Returns its row (file_id for the download). */
export async function keepHealthFile(name: string, data: string | Buffer, extra: Record<string, unknown> = {}) {
  const dir = path.join(MODELS_DIR, "health", newId("file"));
  await mkdir(dir, { recursive: true });
  if ((await realpath(dir)).toLowerCase() !== path.resolve(dir).toLowerCase()) throw new Error("The made-files folder cannot be a link.");
  const out = path.join(dir, name);
  await writeFile(out, data, { flag: "wx" });
  return registerMadeFile(out, { kind: "health-export", format: path.extname(name).slice(1), ...extra });
}

type Cell = string | number | null | undefined;
const cell = (v: Cell) => { const s = v === null || v === undefined ? "" : String(v); return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (rows: Cell[][]) => rows.map(r => r.map(cell).join(",")).join("\r\n") + "\r\n";
/** Never in an export: the parts of a check that are pictures' insides or positions, not figures. */
const SKIN_LEAVE_OUT = new Set(["outline", "photo", "thumb", "coin", "long", "short"]);

function span(o: Span) {
  for (const d of [o.from, o.to]) if (d !== undefined && !isDay(d)) throw new Error("Write the days as 2026-12-07.");
  if (o.from && o.to && o.from > o.to) throw new Error("The first day comes after the last.");
  return { from: o.from ?? "0000-01-01", to: o.to ?? "9999-12-31" };
}

const README = (o: Span, made: string, counts: Record<string, number>) => `Your Health data from Tavi
${o.from || o.to ? `Days ${o.from ?? "from the start"} to ${o.to ?? "today"}` : "Everything"}, made ${made}.

These are plain files any spreadsheet or text editor opens. Times are your own local time with its offset
(2026-12-07T06:30:00+11:00). Weights are in kilograms, distances in metres, energy in Calories (kcal) with kilojoules
beside. Nothing here is a medical record: these are your own figures and the app's comparisons with your own normal.

daily-record.csv     Everything as facts against your day (${counts.facts} rows): the Watch's figures (sleep, resting pulse,
                     recovery measure, steps, workouts and more; source "watch"), each finished workout's totals
                     (source "training"), each day's food totals (source "food") and your weighings (source "weight").
                     detail holds the rest of a fact as JSON.
checks.csv           Your body checks (${counts.checks}): the morning check, alertness test, eye check, face check, vision
                     test and skin spot photos, each with its figures (JSON) and the words the app said at the time. A
                     reading that could not be read has no figures. The face diary's photos stay on the PC: not in here.
skin/index.csv       Each skin spot photo (${counts.photos}): the spot, where it is, the day and its widths in mm, and the
skin/*.jpg           photo itself (as taken, and its close-up).
training/workouts-openweight.json   Your finished workouts in the OpenWeight format (openweight.dev), which other
                     training apps can read.
training/routines-openweight.json   Your routines as OpenWeight programmes (days, exercises, sets, reps and next weights).
training/sets.csv    One row per set you ticked, every field.
food/log.csv         Everything you logged eating or drinking (${counts.food}): when, the meal, what, how much, the figures
                     as eaten and how sure they are (exact, close or rough).
food/my-foods.csv    Your own foods: packets you scanned, labels you photographed and meals you saved, per 100 g or mL.
food/targets.csv     Your own targets, if you set any.
body-weight.csv      Your weighings with the app's smoothed trend.
body-scans.csv       Your body scans' figures (height, girths, widths, depths, volumes), or why a scan or a girth
                     wasn't measured. The recordings themselves stay on the PC. Tape measurements are in
                     daily-record.csv (source manual, kinds girth_...).

Not in here: any key, password or sign-in, and none of Tavi's settings.
`;

/** The zip's files and its name. */
export function healthExport(o: Span = {}, now = new Date()): { name: string; data: Buffer; counts: Record<string, number> } {
  const { from, to } = span(o), made = isoLocal(now);
  const files: ZipFile[] = [];
  // The daily record.
  const facts = db.prepare("SELECT local_day, at, source, kind, value, unit, detail_json FROM body_facts WHERE local_day >= ? AND local_day <= ? ORDER BY local_day, at, rowid").all(from, to) as { local_day: string; at: string; source: string; kind: string; value: number | null; unit: string; detail_json: string }[];
  files.push({ name: "daily-record.csv", data: csv([["day", "time", "source", "kind", "value", "unit", "detail"], ...facts.map(f => [f.local_day, isoLocal(f.at), f.source, f.kind, f.value, f.unit, f.detail_json === "{}" ? "" : f.detail_json])]) });
  // The body checks, and the skin spot photos as files.
  const checks = db.prepare("SELECT id, kind, taken_at, local_day, quality, values_json, words FROM body_checks WHERE local_day >= ? AND local_day <= ? ORDER BY taken_at, rowid").all(from, to) as { id: string; kind: Kind; taken_at: string; local_day: string; quality: string; values_json: string; words: string }[];
  const spots = new Map((db.prepare("SELECT id, name, area, side FROM body_spots").all() as { id: string; name: string; area: string; side: string }[]).map(s => [s.id, s]));
  const photos: Cell[][] = [["file", "close-up", "spot", "where", "day", "width_mm", "across_mm", "area_mm2", "words"]], pictures: ZipFile[] = [];
  const rows = checks.map(c => {
    const values = JSON.parse(c.values_json) as Record<string, unknown>;
    if (c.kind === "skin") {
      for (const k of SKIN_LEAVE_OUT) delete values[k];
      const spot = spots.get(String(values.spot)), safe = (spot?.name ?? "spot").replace(/[^\w-]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "spot";
      const photo = readPhoto(c.id, "photo"), thumb = readPhoto(c.id, "thumb"), base = `skin/${c.local_day}-${safe}-${c.id.slice(-6)}`;
      if (photo) pictures.push({ name: `${base}.jpg`, data: photo });
      if (thumb) pictures.push({ name: `${base}-close-up.jpg`, data: thumb });
      photos.push([photo ? `${base}.jpg` : "", thumb ? `${base}-close-up.jpg` : "", spot?.name ?? "", spot ? placeWords(spot.area, spot.side) : "", c.local_day, values.width_mm as number, values.across_mm as number, values.area_mm2 as number, c.words]);
      values.spot = spot?.name ?? "";
    }
    return [c.local_day, isoLocal(c.taken_at), NAMES[c.kind] ?? c.kind, c.quality === "poor" ? "could not be read" : c.quality, c.quality === "poor" ? "" : JSON.stringify(values), c.words];
  });
  files.push({ name: "checks.csv", data: csv([["day", "time", "check", "reading", "figures", "words"], ...rows]) });
  files.push({ name: "skin/index.csv", data: csv(photos) }, ...pictures);
  // The gym, as the gym's own export makes it.
  const ow = exportFile("openweight", { from: o.from, to: o.to }, now), sets = exportFile("sets_csv", { from: o.from, to: o.to }, now), routines = exportFile("routines", {}, now);
  files.push({ name: "training/workouts-openweight.json", data: ow.text }, { name: "training/routines-openweight.json", data: routines.text }, { name: "training/sets.csv", data: sets.text });
  // Food: the log, his foods, his targets.
  const log = db.prepare(`SELECT at, local_day, meal, words, name, amount, unit, portion, kj, protein_g, fat_g, sat_fat_g, carb_g, sugars_g, fibre_g, sodium_mg, alcohol_g, confidence, how, estimated_by, counter, note
    FROM eating_log WHERE local_day >= ? AND local_day <= ? ORDER BY at, rowid`).all(from, to) as Record<string, Cell>[];
  const cal = (kj: Cell) => typeof kj === "number" ? Math.round(kj / 4.184) : null;
  files.push({ name: "food/log.csv", data: csv([["day", "time", "meal", "said", "food", "amount", "unit", "portion", "calories", "kj", "protein_g", "fat_g", "sat_fat_g", "carb_g", "sugars_g", "fibre_g", "sodium_mg", "alcohol_g", "how_sure", "how_logged", "estimated_by", "counted_as", "note"],
    ...log.map(e => [e.local_day, isoLocal(String(e.at)), e.meal, e.words, e.name, e.amount, e.unit === "ml" ? "mL" : e.unit, e.portion, cal(e.kj), e.kj, e.protein_g, e.fat_g, e.sat_fat_g, e.carb_g, e.sugars_g, e.fibre_g, e.sodium_mg, e.alcohol_g, e.confidence, e.how, e.estimated_by, e.counter, e.note])]) });
  const foods = db.prepare("SELECT kind, name, brand, basis, kj, protein_g, fat_g, sat_fat_g, carb_g, sugars_g, fibre_g, sodium_mg, alcohol_g, serve_g, serve_name, source, barcode, items_json FROM eating_foods ORDER BY name").all() as Record<string, Cell>[];
  files.push({ name: "food/my-foods.csv", data: csv([["kind", "name", "brand", "per_100", "calories", "kj", "protein_g", "fat_g", "sat_fat_g", "carb_g", "sugars_g", "fibre_g", "sodium_mg", "alcohol_g", "serve", "serve_name", "from", "barcode", "meal_parts"],
    ...foods.map(f => [f.kind, f.name, f.brand, f.basis === "meal" ? "whole meal" : f.basis === "ml" ? "100 mL" : "100 g", cal(f.kj), f.kj, f.protein_g, f.fat_g, f.sat_fat_g, f.carb_g, f.sugars_g, f.fibre_g, f.sodium_mg, f.alcohol_g, f.serve_g, f.serve_name, f.source, f.barcode, f.items_json === "[]" ? "" : f.items_json])]) });
  const targets = db.prepare("SELECT key, value, low FROM eating_targets ORDER BY key").all() as { key: string; value: number; low: number | null }[];
  files.push({ name: "food/targets.csv", data: csv([["target", "value", "low_end"], ...targets.map(t => [t.key, t.value, t.low])]) });
  // Body weight with its trend.
  files.push({ name: "body-weight.csv", data: exportFile("weight_csv", { from: o.from, to: o.to }, now).text });
  // Body scans: the figures only (never a frame or a picture of him).
  const scans = db.prepare("SELECT local_day, taken_at, source, state, why, quality, figures_json FROM body_scans WHERE local_day >= ? AND local_day <= ? ORDER BY taken_at").all(from, to) as { local_day: string; taken_at: string; source: string; state: string; why: string; quality: string; figures_json: string }[];
  const scanRows: Cell[][] = [];
  for (const s of scans) {
    const f = JSON.parse(s.figures_json) as { ok?: boolean; height?: { cm: number }; girths?: Record<string, { cm: number | null; withheld?: string }>; widths?: Record<string, { cm: number }>; depths?: Record<string, { cm: number }>; volumes?: Record<string, number> };
    if (!f.ok) { scanRows.push([s.local_day, isoLocal(s.taken_at), s.source, s.state, "", "", "", s.why]); continue; }
    scanRows.push([s.local_day, isoLocal(s.taken_at), s.source, s.state, s.quality, "height", f.height?.cm ?? "", ""]);
    for (const [k, g] of Object.entries(f.girths ?? {})) scanRows.push([s.local_day, isoLocal(s.taken_at), s.source, s.state, s.quality, `girth_${k}_cm`, g.cm ?? "", g.withheld ?? ""]);
    for (const [k, w] of Object.entries(f.widths ?? {})) scanRows.push([s.local_day, isoLocal(s.taken_at), s.source, s.state, s.quality, `width_${k}_cm`, w.cm, ""]);
    for (const [k, d] of Object.entries(f.depths ?? {})) scanRows.push([s.local_day, isoLocal(s.taken_at), s.source, s.state, s.quality, `depth_${k}_cm`, d.cm, ""]);
    for (const [k, v] of Object.entries(f.volumes ?? {})) scanRows.push([s.local_day, isoLocal(s.taken_at), s.source, s.state, s.quality, `volume_${k}_litres`, v, ""]);
  }
  files.push({ name: "body-scans.csv", data: csv([["day", "time", "source", "state", "quality", "figure", "value", "note"], ...scanRows]) });
  const counts = { facts: facts.length, checks: checks.length, photos: photos.length - 1, food: log.length, workouts: ow.count, sets: sets.count };
  files.unshift({ name: "README.txt", data: README(o, made, counts) });
  const stamp = localDay(now);
  return { name: `tavi-health-${o.from || o.to ? `${o.from ?? "start"}-to-${o.to ?? stamp}` : stamp}.zip`, data: zip(files, now), counts };
}

// His own targets, if he sets any: none by default and never suggested by the app. Each is a figure for the day, or a
// range (protein 120 to 160 g). When he gives his body weight and asks about protein, 1.2 to 2.0 g a kg is given as
// general information for active adults; it is saved only if he then sets it himself.
import { db, nowIso } from "../store/db.js";
import { cal, grouped, kjFromCal, round } from "./figures.js";

export const TARGET_KEYS = ["energy_kj", "protein_g", "fat_g", "sat_fat_g", "carb_g", "sugars_g", "fibre_g", "sodium_mg", "water_ml", "std_drinks"] as const;
export type TargetKey = (typeof TARGET_KEYS)[number];
export type Target = { key: TargetKey; value: number; low: number | null };
const NAMES: Record<TargetKey, [string, string]> = {
  energy_kj: ["energy", "Cal"], protein_g: ["protein", "g"], fat_g: ["fat", "g"], sat_fat_g: ["saturated fat", "g"], carb_g: ["carbohydrate", "g"], sugars_g: ["sugars", "g"],
  fibre_g: ["fibre", "g"], sodium_mg: ["sodium", "mg"], water_ml: ["water", "mL"], std_drinks: ["standard drinks", ""],
};
const MAX: Record<TargetKey, number> = { energy_kj: 40000, protein_g: 600, fat_g: 500, sat_fat_g: 300, carb_g: 1500, sugars_g: 800, fibre_g: 200, sodium_mg: 20000, water_ml: 10000, std_drinks: 30 };

export function targets(): Target[] {
  return (db.prepare("SELECT key, value, low FROM eating_targets").all() as Target[]).filter(t => (TARGET_KEYS as readonly string[]).includes(t.key))
    .sort((a, b) => TARGET_KEYS.indexOf(a.key) - TARGET_KEYS.indexOf(b.key));
}
export type TargetsIn = Partial<Record<TargetKey, number | null>> & { energy_cal?: number | null; protein_low_g?: number | null; clear?: TargetKey[] };
/** Set (or clear) his own targets. energy_cal is turned into kJ; a null or a key in clear removes that target. */
export function setTargets(input: TargetsIn) {
  const now = nowIso();
  const want: Partial<Record<TargetKey, number | null>> = { ...input };
  if (input.energy_cal !== undefined) want.energy_kj = input.energy_cal === null ? null : kjFromCal(input.energy_cal);
  for (const k of input.clear ?? []) want[k] = null;
  for (const k of TARGET_KEYS) {
    if (!(k in want)) continue;
    const v = want[k];
    if (v === null) { db.prepare("DELETE FROM eating_targets WHERE key = ?").run(k); continue; }
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > MAX[k]) throw new Error(`Give ${NAMES[k][0]} as a figure above nothing and up to ${MAX[k].toLocaleString("en-AU")}.`);
    const low = k === "protein_g" && typeof input.protein_low_g === "number" ? input.protein_low_g : null;
    if (low !== null && (low <= 0 || low > v)) throw new Error("A protein range goes from the lower figure up to the higher one.");
    db.prepare("INSERT INTO eating_targets(key,value,low,updated_at) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, low=excluded.low, updated_at=excluded.updated_at").run(k, round(v, 1), low, now);
  }
  return targets();
}
/** General information only: the protein range often given for active adults, for his weight. */
export function proteinInfo(kg: number) {
  if (!(kg >= 20 && kg <= 400)) throw new Error("Give a body weight in kilograms, between 20 and 400.");
  const low = Math.round(kg * 1.2), high = Math.round(kg * 2.0);
  return { low_g: low, high_g: high, words: `As general information, 1.2 to 2.0 g of protein a kg of body weight a day is often given for active adults: for ${round(kg, 1)} kg that is ${low} to ${high} g. It is his choice whether to set a target; nothing is set unless he says so.` };
}
const figure = (k: TargetKey, v: number) => k === "energy_kj" ? grouped(cal(v)) : grouped(v);
/** One neutral line: where the day sits against his own targets. Never "over" or "under". */
export function targetsLine(day: Partial<Record<TargetKey, number>>, list = targets()) {
  if (!list.length) return "";
  const parts = list.map(t => {
    const [name, unit] = NAMES[t.key], have = figure(t.key, day[t.key] ?? 0);
    const want = t.low !== null ? `${figure(t.key, t.low)} to ${figure(t.key, t.value)}` : figure(t.key, t.value);
    return `${name} ${have}${unit ? ` ${unit}` : ""} of ${want}`;
  });
  return `Your targets: ${parts.join(", ")}.`;
}
export const targetName = (k: TargetKey) => NAMES[k];

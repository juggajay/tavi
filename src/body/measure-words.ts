// Body measurements: the sites, their daily-record kinds, the shapes the apps read and every sentence, made in code from
// stored figures. No imports, so the phone and the desktop use the same words. Tape and scan figures share a kind
// (girth_waist ...) and are told apart by their source (manual, scan); they are drawn differently and never joined into
// one line. Centimetres for girths (the brief's unit, to one decimal), per cent and kilograms for a scale's figures.

import { WAIST_HEIGHT } from "./ranges.js";

export type SiteKey =
  | "neck" | "shoulders" | "chest" | "waist" | "hips"
  | "upper_arm_l" | "upper_arm_r" | "forearm_l" | "forearm_r" | "thigh_l" | "thigh_r" | "calf_l" | "calf_r";
export type CompositionKey = "body_fat" | "lean_mass";
export type MeasureKey = SiteKey | CompositionKey;
export type MeasureDef = { key: MeasureKey; name: string; kind: string; unit: "cm" | "%" | "kg"; min: number; max: number; short: string };

/** The tape sites, in the order the apps list them: girths in cm, as a tape goes round. */
export const SITES: MeasureDef[] = [
  { key: "neck", name: "Neck", short: "neck", kind: "girth_neck", unit: "cm", min: 20, max: 80 },
  { key: "shoulders", name: "Shoulders", short: "shoulders", kind: "girth_shoulders", unit: "cm", min: 60, max: 200 },
  { key: "chest", name: "Chest", short: "chest", kind: "girth_chest", unit: "cm", min: 50, max: 200 },
  { key: "waist", name: "Waist (at the navel)", short: "waist", kind: "girth_waist", unit: "cm", min: 40, max: 200 },
  { key: "hips", name: "Hips", short: "hips", kind: "girth_hips", unit: "cm", min: 50, max: 200 },
  { key: "upper_arm_l", name: "Upper arm, left", short: "left upper arm", kind: "girth_upper_arm_l", unit: "cm", min: 12, max: 70 },
  { key: "upper_arm_r", name: "Upper arm, right", short: "right upper arm", kind: "girth_upper_arm_r", unit: "cm", min: 12, max: 70 },
  { key: "forearm_l", name: "Forearm, left", short: "left forearm", kind: "girth_forearm_l", unit: "cm", min: 12, max: 60 },
  { key: "forearm_r", name: "Forearm, right", short: "right forearm", kind: "girth_forearm_r", unit: "cm", min: 12, max: 60 },
  { key: "thigh_l", name: "Thigh, left", short: "left thigh", kind: "girth_thigh_l", unit: "cm", min: 25, max: 120 },
  { key: "thigh_r", name: "Thigh, right", short: "right thigh", kind: "girth_thigh_r", unit: "cm", min: 25, max: 120 },
  { key: "calf_l", name: "Calf, left", short: "left calf", kind: "girth_calf_l", unit: "cm", min: 15, max: 70 },
  { key: "calf_r", name: "Calf, right", short: "right calf", kind: "girth_calf_r", unit: "cm", min: 15, max: 70 },
];
/** A body-composition scale's or a DEXA report's figures, kept as he gave them (never worked out from a scan). */
export const COMPOSITION: MeasureDef[] = [
  { key: "body_fat", name: "Body fat", short: "body fat", kind: "body_fat_pct", unit: "%", min: 2, max: 75 },
  { key: "lean_mass", name: "Lean mass", short: "lean mass", kind: "lean_mass_kg", unit: "kg", min: 15, max: 200 },
];
export const MEASURES: MeasureDef[] = [...SITES, ...COMPOSITION];
export const MEASURE_KINDS = MEASURES.map(m => m.kind);
export const measureByKey = (key: string) => MEASURES.find(m => m.key === key) ?? null;
export const measureByKind = (kind: string) => MEASURES.find(m => m.kind === kind) ?? null;
/** Where a scale's or a report's figures came from, as he said it. */
export const FROM = ["scale", "dexa", "other"] as const;
export type From = (typeof FROM)[number];
export const FROM_NAMES: Record<From, string> = { scale: "a scale", dexa: "a DEXA report", other: "another source" };

/** Said once, small, beside the tape figures. */
export const TAPE_NOTE = "Measuring yourself with a tape usually repeats to about 2 cm, so a change smaller than that may be the tape.";
/** Said beside a scale's or a report's body fat figure. */
export const COMPOSITION_NOTE = "Body fat and lean mass are kept as your scale or report gave them; different machines give different figures, so compare a machine with itself.";

export type MeasureSource = "tape" | "scan";
/** One figure on one day. id: the fact's id (a tape entry can be deleted by its day). */
export type MeasureEntry = { id: string; day: string; value: number; source: MeasureSource; from?: string };
/** One site's line over time: tape and scan apart, each with its own first, previous and last. */
export type MeasureLine = {
  key: MeasureKey; name: string; unit: string;
  tape: MeasureEntry[]; scan: MeasureEntry[];
  words: string | null;
};
export type MeasureScreen = { lines: MeasureLine[]; tape_days: { day: string; count: number }[]; note: string; composition_note: string; last_day: string | null };

const round1 = (n: number) => Math.round(n * 10) / 10;
export const fmt = (n: number, unit: string) => `${round1(n).toFixed(1)}${unit === "%" ? "%" : ` ${unit}`}`;
/** "2 Mar", or "2 Mar 2025" in another year than `today`. */
export function dayWords(day: string, today: string) {
  const d = new Date(`${day}T12:00:00Z`);
  const words = d.toLocaleDateString("en-AU", { timeZone: "UTC", day: "numeric", month: "short" });
  return day.slice(0, 4) === today.slice(0, 4) ? words : `${words} ${day.slice(0, 4)}`;
}
/** "down 1.8 cm since 2 Mar" / "up 0.4 cm since ..." / "the same as on ..." */
export function changeWords(now: number, then: number, thenDay: string, today: string, unit: string) {
  const d = round1(now - then);
  if (d === 0) return `the same as on ${dayWords(thenDay, today)}`;
  return `${d > 0 ? "up" : "down"} ${fmt(Math.abs(d), unit)} since ${dayWords(thenDay, today)}`;
}
/** One site's sentence from its own entries of one source: "Waist 86.0 cm (tape, 7 Dec), down 1.5 cm since 12 Oct." */
export function lineWords(def: Pick<MeasureDef, "name" | "unit">, entries: readonly MeasureEntry[], today: string, noise?: number | null): string | null {
  if (!entries.length) return null;
  const last = entries[entries.length - 1], first = entries[0], prev = entries.length > 1 ? entries[entries.length - 2] : null;
  const label = def.name.replace(/ \(at the navel\)$/, "");
  const head = `${label} ${fmt(last.value, def.unit)} (${last.source === "scan" ? "scan" : "tape"}, ${dayWords(last.day, today)})`;
  if (!prev) return `${head}. The first ${last.source === "scan" ? "scan figure" : "entry"}.`;
  const changes = [changeWords(last.value, prev.value, prev.day, today, def.unit)];
  if (first !== prev) changes.push(changeWords(last.value, first.value, first.day, today, def.unit));
  const tail = noise !== undefined && noise !== null && Math.abs(last.value - prev.value) < noise ? ` That is within ${fmt(noise, def.unit)}, this way of measuring's own spread.` : "";
  return `${head}, ${changes.join(", and ")}.${tail}`;
}
/** The waist against his height (ranges.ts: NICE NG246), from the waist's latest figure and the height a body scan
 * measured: where it sits, said plainly, with the guideline's own words for each band. */
export function waistHeightWords(waist: number, height: number) {
  const r = Math.round(waist / height * 100) / 100, at = r.toFixed(2), range = `${WAIST_HEIGHT.low.toFixed(2)} to ${(WAIST_HEIGHT.increased - 0.01).toFixed(2)}`;
  const head = `With your scanned height of ${Math.round(height)} cm, your waist is ${at} of your height`;
  if (r < WAIST_HEIGHT.low) return `${head}, under the guideline range of ${range}.`;
  if (r < WAIST_HEIGHT.increased) return `${head}, within the guideline range of ${range}.`;
  if (r < WAIST_HEIGHT.high) return `${head}. The guideline range is ${range}; ${WAIST_HEIGHT.increased.toFixed(2)} to ${(WAIST_HEIGHT.high - 0.01).toFixed(2)} counts as increased risk.`;
  return `${head}. The guideline range is ${range}; ${WAIST_HEIGHT.high.toFixed(2)} or more counts as high risk.`;
}
/** The day record's sentence for a day's figures of one source: "Tape: waist 86.0 cm, chest 104.0 cm." */
export function dayWordsFor(source: MeasureSource, figures: readonly { def: MeasureDef; value: number }[]) {
  const list = (fs: readonly { def: MeasureDef; value: number }[]) => fs.map(f => `${f.def.short} ${fmt(f.value, f.def.unit)}`).join(", ");
  const girths = figures.filter(f => f.def.unit === "cm"), other = figures.filter(f => f.def.unit !== "cm");
  return [girths.length ? `${source === "scan" ? "Body scan" : "Tape"}: ${list(girths)}.` : "", other.length ? `As given: ${list(other)}.` : ""].filter(Boolean).join(" ");
}

// The link to the Home bot's record of food in the house (src/home). When he logs eating something the house record
// holds ("had a tin of tuna"), the house item is found by his own linked product (eating_foods.house_key) or by name,
// so the figures are that product's; and the house count is taken down through the Home code's own change
// (changePantry, action "use") when the amounts are a plain count or the same measure. Otherwise the house item is
// handed back for the bot to change with the Home tools. The house record's own shapes have no barcode, so the link
// between a scanned or label product and the house item is kept on this side (house_key), and nothing about grocery
// ordering or its approvals is touched.
import { changePantry, pantry } from "../home/store.js";
import type { Food as HouseFood } from "../home/shape.js";
import { localDay } from "../time.js";
import { db } from "../store/db.js";
import { findFood, fit, tokens } from "./find.js";

export const houseKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");
export type HouseItem = { name: string; amount: string; place: string };
const view = (f: HouseFood): HouseItem => ({ name: f.name, amount: f.amount, place: f.place });

/** The house item his words (or a product's name) mean, if one clearly does. */
export function houseMatch(words: string, linkedKey?: string | null): HouseItem | null {
  let foods: HouseFood[];
  try { foods = pantry(localDay(), false); } catch { return null; }
  if (linkedKey) { const f = foods.find(x => houseKey(x.name) === linkedKey); if (f) return view(f); }
  const q = tokens(words, true);
  if (!q.length) return null;
  const scored = foods.map(f => ({ f, s: fit(q, f.name, [], true) })).filter(x => x.s >= 0.85).sort((a, b) => b.s - a.s);
  if (!scored.length || (scored[1] && scored[0].s - scored[1].s < 0.03)) return null;
  return view(scored[0].f);
}
/** Protein foods the house record holds now (10 g or more of protein a 100 g, by his own linked food or the food data
 * when it is certain), up to `limit` names, for the joined-up protein line. Read through the Home code's own read
 * (nothing is saved: an arrived order is not written by this read), never the grocery order. */
export const PROTEIN_PER_100 = 10;
export function houseProtein(limit = 3): string[] {
  let foods: HouseFood[];
  try { foods = pantry(localDay(), false); } catch { return []; }
  const out: string[] = [];
  for (const f of foods) {
    if (out.length >= limit) break;
    if (/^0(\s|$)/.test(f.amount.trim()) || !f.name.trim()) continue;
    const mine = db.prepare("SELECT protein_g FROM eating_foods WHERE house_key = ? AND protein_g IS NOT NULL ORDER BY updated_at DESC").get(houseKey(f.name)) as { protein_g: number } | undefined;
    let protein = mine?.protein_g ?? null;
    if (protein === null) { const found = findFood(f.name); protein = found.certain && found.best ? found.best.per100.protein_g : null; }
    if (protein !== null && protein >= PROTEIN_PER_100) out.push(f.name.trim());
  }
  return out;
}
/** The product of his that is linked to a house item, if any. */
export function linkedFood(item: HouseItem): string | null {
  return (db.prepare("SELECT id FROM eating_foods WHERE house_key = ? ORDER BY updated_at DESC").get(houseKey(item.name)) as { id: string } | undefined)?.id ?? null;
}
/** Link one of his foods to a house item, so the two agree (kept on this side only). */
export function linkHouse(foodId: string, item: HouseItem) {
  db.prepare("UPDATE eating_foods SET house_key = ? WHERE id = ?").run(houseKey(item.name), foodId);
}

const UNIT_SAME: Record<string, string> = { tin: "can", tins: "can", can: "can", cans: "can", bottle: "bottle", bottles: "bottle", packet: "packet", packets: "packet", pack: "packet", packs: "packet",
  bar: "bar", bars: "bar", slice: "slice", slices: "slice", piece: "piece", pieces: "piece", tub: "tub", tubs: "tub", jar: "jar", jars: "jar", carton: "carton", cartons: "carton", egg: "egg", eggs: "egg" };
const MASS: Record<string, number> = { g: 1, gram: 1, grams: 1, kg: 1000 }, VOL: Record<string, number> = { ml: 1, l: 1000, litre: 1000, litres: 1000 };
/** How much to take off the house amount, in its own unit, or null when the two can't be compared. */
export function houseUse(amount: string, eaten: { count: number | null; unit: string | null; grams?: number | null; ml?: number | null }): string | null {
  const m = /^(\d+(?:\.\d+)?)\s*(.*)$/.exec(amount.trim());
  if (!m) return null;
  const unit = m[2].toLowerCase().trim();
  const n = (v: number) => String(Math.round(v * 1000) / 1000);
  if (MASS[unit] && eaten.grams) return `${n(eaten.grams / MASS[unit])} ${m[2]}`;
  if (VOL[unit] && eaten.ml) return `${n(eaten.ml / VOL[unit])} ${m[2]}`;
  if (eaten.count === null) return null;
  if (!unit) return eaten.unit === null || ["serve"].includes(eaten.unit) ? n(eaten.count) : null;
  const theirs = UNIT_SAME[unit] ?? UNIT_SAME[unit.split(" ").at(-1) ?? ""];
  if (theirs && (eaten.unit === theirs || (eaten.unit === null && theirs))) return `${n(eaten.count)} ${m[2]}`;
  return null;
}
/** Take what he ate off the house record through its own change. */
export function useFromHouse(item: HouseItem, use: string) {
  const after = changePantry([{ name: item.name, action: "use", amount: use, source: "said" }]);
  const now = after.find(f => houseKey(f.name) === houseKey(item.name));
  return { name: item.name, took: use, left: now?.amount ?? "0" };
}

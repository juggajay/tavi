// A small made-up Australian food table for the food log's tests, written into the test's own data folder the way the
// set-up writes the real one (reference-<time>.db and current.json). Names follow the real data's style ("Food, kind,
// form"); every figure is invented. Never real rows: the real files are share-alike and never committed.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../../src/store/db.js";
import { buildReference, type RefFood, type RefMeasure } from "../../src/eating/reference-build.js";
import { close } from "../../src/eating/reference.js";

const f = (key: string, name: string, kj: number, protein_g: number, fat_g: number, carb_g: number, o: Partial<RefFood> = {}): RefFood => ({
  key, name, source: "ausnut", survey_id: null, kj, protein_g, fat_g, sat_fat_g: Math.round(fat_g * 0.4 * 10) / 10, carb_g,
  sugars_g: Math.round(carb_g * 0.3 * 10) / 10, fibre_g: 1, sodium_mg: 50, alcohol_g: 0, caffeine_mg: null, ...o,
});
export const FOODS: RefFood[] = [
  f("F900001", "Banana, cavendish, peeled, raw", 400, 1.2, 0.3, 21),
  f("F900002", "Banana, cooked", 520, 1.3, 3, 21),
  f("F900003", "Banana chip", 2100, 2, 30, 58),
  f("F900010", "Milk, cow, fluid, regular fat (~3.5%)", 270, 3.4, 3.6, 4.8),
  f("F900011", "Milk, cow, fluid, skim (~0.1%)", 150, 3.6, 0.1, 5),
  f("F900012", "Milk, cow, fluid, regular fat (~3.5%), lactose free", 268, 3.3, 3.5, 4.7),
  f("F900020", "Breakfast cereal, whole wheat, biscuit, added vitamins", 1480, 12, 1.4, 67),
  f("F900030", "Bread, white, commercial", 1050, 8.5, 2.5, 45),
  f("F900031", "Bread, white, commercial, toasted", 1240, 10, 3, 53),
  f("F900040", "Chicken, breast, lean, grilled", 640, 30, 3.5, 0),
  f("F900041", "Chicken, breast, lean, raw", 420, 23, 1, 0),
  f("F900050", "Tuna, canned in springwater, drained", 520, 25, 2.5, 0),
  f("F900051", "Tuna, canned in oil, drained", 920, 24, 14, 0),
  f("F900060", "Rice, white, cooked", 660, 2.6, 0.3, 34),
  f("F900070", "Beer, full strength", 150, 0.4, 0, 2.5, { alcohol_g: 3.6 }),
  f("F900080", "Wine, red", 330, 0.2, 0, 0.5, { alcohol_g: 11 }),
  f("F900090", "Oil, olive", 3700, 0, 100, 0),
  f("F900100", "Egg, chicken, whole, raw", 530, 12.5, 8.5, 0.3),
  f("F900200", "Lentil, red, dried", 1400, 24, 1.5, 48, { source: "afcd" }),
  f("F900110", "Coffee, flat white/cappuccino/latte, single shot & cow's milk", 200, 1.6, 1.8, 2.4),
];
const m = (key: string, unit: string, grams: number, size = "", ml: number | null = null): RefMeasure => ({ key, unit, size, detail: "", brand: "", grams, ml });
export const MEASURES: RefMeasure[] = [
  m("F900001", "banana", 140, "large"), m("F900001", "banana", 120, "medium"), m("F900001", "banana", 75, "small"),
  m("F900010", "density", 1.03, "", 1), m("F900010", "cup", 257.5, "", 250),
  m("F900011", "density", 1.03, "", 1), m("F900012", "density", 1.03, "", 1),
  m("F900020", "biscuit", 17), m("F900020", "cup", 40, "", 250),
  m("F900030", "slice", 32, "regular"), m("F900030", "slice", 44, "thick"),
  m("F900031", "slice", 27, "regular"),
  m("F900050", "can", 95, "small"), m("F900051", "can", 95, "small"),
  m("F900060", "density", 0.76), m("F900060", "cup", 185, "", 250),
  m("F900070", "density", 1.01, "", 1), m("F900070", "can", 377, "", 375), m("F900070", "bottle", 377, "", 375),
  m("F900080", "density", 0.99, "", 1),
  m("F900090", "density", 0.92, "", 1), m("F900090", "tablespoon", 18.4, "", 20),
  m("F900100", "egg", 50), m("F900100", "density", 1.02, "", 1),
  m("F900110", "density", 1.02, "", 1),
];
/** Put the made-up table in place for this test's data folder. */
export function madeUpReference(foods = FOODS, measures = MEASURES) {
  const folder = path.join(DATA_DIR, "food-data");
  mkdirSync(folder, { recursive: true });
  close();
  const file = `reference-${Date.now()}.db`;
  const built = buildReference(path.join(folder, file), foods, measures, [{ file: "made-up.xlsx", title: "Made-up food table" }]);
  writeFileSync(path.join(folder, "current.json"), JSON.stringify({ file, built_at: new Date().toISOString(), ...built, sources: [{ file: "made-up.xlsx", title: "Made-up food table" }] }));
  return built;
}

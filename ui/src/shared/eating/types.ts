// What the food routes send back, as the apps read it (the server's own shapes are in src/eating; these mirror the
// parts the apps use). Every figure is worked out on the PC; the apps only show it.
import type { Figures } from "../../../../src/eating/figures";
export type { Figures };
export type Meal = "breakfast" | "lunch" | "dinner" | "snack";
export type Entry = Figures & {
  id: string; at: string; local_day: string; meal: Meal; words: string; name: string; food_ref: string | null; amount: number | null; unit: "g" | "ml"; portion: string;
  kj: number; confidence: "exact" | "close" | "rough"; how: string; estimated_by: string; counter: string; note: string;
};
export type Totals = Record<keyof Figures, number> & { cal: number; rough_kj: number; rough_share: number; water_ml: number; coffees: number; std_drinks: number; entries: number };
export type Target = { key: string; value: number; low: number | null };
export type Credit = { short: string; words: string; link: string };
export type FoodScreen = {
  day: string; today: boolean; entries: Entry[]; totals: Totals; words: string; meals: { meal: Meal; entries: Entry[]; kj: number }[]; targets: Target[]; meal_now: Meal;
  recent: Entry[]; usual: { ref: string; name: string; kind: string; uses: number }[];
  reference: { ready: true; foods: number; built_at: string; sources: string[] } | { ready: false; words: string };
  credits: { fsanz: Credit; off: Credit };
};
export type FoodLine = { ref: string; name: string; short: string; brand: string; kind: string; basis: "g" | "ml" | "meal"; per100: Figures };
export type Choose = { ref: string | null; name: string; short: string; brand: string; kind: string; source: string; basis: "g" | "ml" | "meal"; unit: string; per100: Figures; portions: { label: string; amount: number }[]; items: unknown[] };
export type Lookup = ({ found: true; from: string; credit: string | null; product: { barcode: string; name: string; brand: string; basis: "g" | "ml"; serve_g: number | null }; choose: Choose })
  | { found: false; reason: string; words: string };
export const MEAL_NAMES: Record<Meal, string> = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snacks" };
export const cal = (kj: number) => Math.round(kj / 4.184);
export const grouped = (n: number) => Math.round(n).toLocaleString("en-AU");
export const energy = (kj: number) => `${grouped(cal(kj))} Cal (${grouped(kj)} kJ)`;

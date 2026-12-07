// The food log's figures: which nutrients are kept, scaling per-100 figures to an amount, Calories from kilojoules, the
// confidence words and standard drinks. No imports, so the phone and desktop apps use the same code. Energy is kept in
// kJ (what Australian labels and the food data use) and shown as Calories (kJ / 4.184, whole number) with kJ beside.

export const NUTRIENTS = ["kj", "protein_g", "fat_g", "sat_fat_g", "carb_g", "sugars_g", "fibre_g", "sodium_mg", "alcohol_g"] as const;
export type Nutrient = (typeof NUTRIENTS)[number];
/** Figures per 100 g or 100 mL, or as eaten. null: not known (never guessed). */
export type Figures = Record<Nutrient, number | null>;
export const LABELS: Record<Nutrient, string> = {
  kj: "Energy", protein_g: "Protein", fat_g: "Fat", sat_fat_g: "Saturated fat", carb_g: "Carbohydrate", sugars_g: "Sugars",
  fibre_g: "Fibre", sodium_mg: "Sodium", alcohol_g: "Alcohol",
};
export const UNITS: Record<Nutrient, string> = { kj: "kJ", protein_g: "g", fat_g: "g", sat_fat_g: "g", carb_g: "g", sugars_g: "g", fibre_g: "g", sodium_mg: "mg", alcohol_g: "g" };

export const CONFIDENCES = ["exact", "close", "rough"] as const;
export type Confidence = (typeof CONFIDENCES)[number];
/** What each confidence word means, in the apps and in the tools' answers. */
export const CONFIDENCE_WORDS: Record<Confidence, string> = {
  exact: "from a label or barcode, with the amount stated",
  close: "from the food data, with a stated or standard portion",
  rough: "an estimate from a description or a photo",
};
export const MEALS = ["breakfast", "lunch", "dinner", "snack"] as const;
export type Meal = (typeof MEALS)[number];
export const HOWS = ["said", "scanned", "snapped", "typed", "repeated"] as const;
export type How = (typeof HOWS)[number];

/** kJ per gram, for the label check and nothing else. */
export const KJ_PER_G = { protein_g: 17, carb_g: 17, fat_g: 37, fibre_g: 8, alcohol_g: 29 } as const;
/** An Australian standard drink holds 10 g of alcohol. */
export const STANDARD_DRINK_G = 10;

export const round = (n: number, places = 1) => Math.round(n * 10 ** places) / 10 ** places;
export const empty = (): Figures => ({ kj: null, protein_g: null, fat_g: null, sat_fat_g: null, carb_g: null, sugars_g: null, fibre_g: null, sodium_mg: null, alcohol_g: null });
/** Each figure to a sensible number of places: kJ and mg whole, grams to one place. */
export const tidy = (f: Figures): Figures => {
  const out = empty();
  for (const k of NUTRIENTS) { const v = f[k]; out[k] = v === null || v === undefined || !Number.isFinite(v) ? null : k === "kj" || k === "sodium_mg" ? Math.round(v) : round(v, 1); }
  return out;
};
/** Per-100 figures to an amount (g or mL). */
export function scaled(per100: Figures, amount: number): Figures {
  const out = empty();
  for (const k of NUTRIENTS) { const v = per100[k]; out[k] = v === null || v === undefined ? null : v * amount / 100; }
  return tidy(out);
}
/** Figures added together (unknowns count as nothing, and the sum stays a number). */
export function added(list: readonly Partial<Figures>[]): Record<Nutrient, number> {
  const out = Object.fromEntries(NUTRIENTS.map(k => [k, 0])) as Record<Nutrient, number>;
  for (const f of list) for (const k of NUTRIENTS) out[k] += f[k] ?? 0;
  for (const k of NUTRIENTS) out[k] = k === "kj" || k === "sodium_mg" ? Math.round(out[k]) : round(out[k], 1);
  return out;
}
/** Calories from kilojoules, whole. */
export const cal = (kj: number) => Math.round(kj / 4.184);
export const kjFromCal = (c: number) => Math.round(c * 4.184);
/** 1850 -> "1,850". */
export const grouped = (n: number) => Math.round(n).toLocaleString("en-AU");
/** "1,850 Cal (7,740 kJ)". */
export const energyWords = (kj: number) => `${grouped(cal(kj))} Cal (${grouped(kj)} kJ)`;
export const standardDrinks = (alcoholG: number) => round(alcoholG / STANDARD_DRINK_G, 1);

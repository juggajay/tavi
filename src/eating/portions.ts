// Amounts in his words: "2 slices", "1 cup", "a medium banana", "150 g", "half a cup", "about 1.5 cups". A parsed amount
// is turned into grams (or mL) for one food: by the food's own measures from AUSNUT 2023 where it has them ("1 slice,
// regular" is 33 g), else by a small table of household measures of our own (an Australian cup 250 mL, tablespoon
// 20 mL, teaspoon 5 mL; a slice of bread about 35 g), else by his food's serve. When none fits, the answer is a
// question, never a guess. No imports beyond the figures, so the apps can use it.
import type { Confidence } from "./figures.js";

export type Measure = { unit: string; size: string; detail: string; brand: string; grams: number; ml: number | null };
export type Parsed = {
  count: number | null; unit: string | null; size: string | null; grams: number | null; ml: number | null;
  /** "about", "around", "roughly": an estimated amount (stored as rough). */
  about: boolean;
  /** The food words left once the amount is taken out. */
  rest: string;
  /** Words the amount implies about the food ("a tin of tuna": canned). */
  hints: string[];
  /** The amount as he said it, for the entry ("2 slices"). */
  said: string;
};

const NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  half: 0.5, quarter: 0.25, couple: 2, dozen: 12, "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3,
};
/** Mass and volume: to grams or mL. */
const MASS: Record<string, number> = { g: 1, gm: 1, gms: 1, gram: 1, grams: 1, gramme: 1, grammes: 1, kg: 1000, kgs: 1000, kilo: 1000, kilos: 1000, kilogram: 1000, kilograms: 1000 };
const VOLUME: Record<string, number> = { ml: 1, mls: 1, millilitre: 1, millilitres: 1, milliliter: 1, milliliters: 1, l: 1000, litre: 1000, litres: 1000, liter: 1000, liters: 1000 };
/** Household measures (our own table): mL each. Australian tablespoon 20 mL. */
export const HOUSEHOLD: Record<string, number> = { cup: 250, tablespoon: 20, teaspoon: 5, glass: 250 };
/** Words for a counted thing, and what each is called in the food measures. */
const UNIT_WORDS: Record<string, string> = {
  cup: "cup", cups: "cup", tablespoon: "tablespoon", tablespoons: "tablespoon", tbsp: "tablespoon", tbs: "tablespoon", tbsps: "tablespoon",
  teaspoon: "teaspoon", teaspoons: "teaspoon", tsp: "teaspoon", tsps: "teaspoon", glass: "glass", glasses: "glass",
  slice: "slice", slices: "slice", piece: "piece", pieces: "piece", can: "can", cans: "can", tin: "can", tins: "can",
  bottle: "bottle", bottles: "bottle", stubby: "bottle", stubbies: "bottle", packet: "packet", packets: "packet", pack: "packet", packs: "packet",
  bar: "bar", bars: "bar", serve: "serve", serves: "serve", serving: "serve", servings: "serve", portion: "serve", portions: "serve",
  fillet: "fillet", fillets: "fillet", handful: "handful", handfuls: "handful", scoop: "scoop", scoops: "scoop", sachet: "sachet", sachets: "sachet",
  stick: "stick", sticks: "stick", cob: "cob", cobs: "cob", bowl: "bowl", bowls: "bowl", tub: "tub", tubs: "tub", carton: "carton", cartons: "carton",
  pouch: "pouch", pouches: "pouch", square: "square", squares: "square", rasher: "rasher", rashers: "rasher", block: "block", blocks: "block",
  steak: "steak", steaks: "steak", chop: "chop", chops: "chop", row: "row", rows: "row", cube: "cube", cubes: "cube", shot: "shot", shots: "shot",
};
/** Measures that are not a thing you count ("2 weetbix" never means 2 cups). */
const NOT_COUNTED = new Set(["density", "cup", "tablespoon", "teaspoon", "millilitres", "handful", "serve", "bowl", "glass"]);
const SIZES = new Set(["small", "medium", "large", "regular", "thick", "thin", "big", "mini", "extra large", "jumbo", "standard"]);
const SIZE_SAME: Record<string, string> = { big: "large", standard: "regular", jumbo: "large" };
const ABOUT = new Set(["about", "around", "roughly", "approximately", "approx", "maybe", "some", "nearly", "almost", "~"]);
const JOIN = new Set(["of", "x", "&"]);
/** A drink with no density in the food data is taken as 1 g a mL. */
export const LIQUID = /\b(water|juice|milk|drink|beer|wine|cider|coffee|tea|soft drink|cordial|soda|lemonade|cola|smoothie|shake|kombucha|spirit|vodka|whisk(e)?y|rum|gin|broth|stock)\b/i;

const num = (t: string): number | null => {
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  if (/^\d+\/\d+$/.test(t)) { const [a, b] = t.split("/").map(Number); return b ? a / b : null; }
  return NUMBERS[t] ?? null;
};
const tokens = (s: string) => s.toLowerCase().replace(/(\d)([a-z])/g, "$1 $2").replace(/([a-z])(\d)/g, "$1 $2").replace(/[,;()!?]/g, " ").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);

/** Take the amount out of his words: what is left is the food. */
export function parseAmount(words: string): Parsed {
  const t = tokens(words), keep: string[] = [], said: string[] = [];
  let count: number | null = null, unit: string | null = null, size: string | null = null, grams: number | null = null, ml: number | null = null, about = false;
  const hints: string[] = [];
  for (let i = 0; i < t.length; i++) {
    const w = t[i];
    if (ABOUT.has(w)) { about = true; continue; }
    let n = num(w);
    // "one and a half", "1 1/2", "a half"
    if (n !== null) {
      if (["a", "an"].includes(w) && ["half", "quarter", "couple", "dozen"].includes(t[i + 1])) continue;
      let j = i + 1;
      if (t[j] === "and" && t[j + 1] === "a" && t[j + 2] === "half") { n += 0.5; j += 3; }
      else if (/^\d+\/\d+$/.test(t[j] ?? "")) { n += num(t[j])!; j += 1; }
      if (t[j] === "of" || t[j] === "a") { if (n < 1 || w === "couple" || w === "dozen") j++; }
      const next = t[j];
      const mass = next ? MASS[next] : undefined, vol = next ? VOLUME[next] : undefined;
      if (mass && /^\d|^[½¼¾⅓⅔]$|half|quarter/.test(w)) { grams = (grams ?? 0) + n * mass; said.push(`${fmt(n)} ${next}`); i = j; continue; }
      if (vol && /^\d|^[½¼¾⅓⅔]$|half|quarter/.test(w)) { ml = (ml ?? 0) + n * vol; said.push(`${fmt(n)} ${next}`); i = j; continue; }
      if (["a", "an"].includes(w) && !next) { keep.push(w); continue; }
      // a size before the unit or food: "a medium banana", "2 large eggs"
      let k = j, sz: string | null = null;
      if (next && SIZES.has(next)) { sz = SIZE_SAME[next] ?? next; k = j + 1; }
      else if (next === "extra" && t[j + 1] === "large") { sz = "extra large"; k = j + 2; }
      const u = t[k] ? UNIT_WORDS[t[k]] : undefined;
      if (count === null) {
        count = n; if (sz) size = sz;
        if (u) {
          unit = u; if (t[k] === "tin" || t[k] === "tins" || u === "can") hints.push("canned");
          said.push([fmt(n), sz, t[k]].filter(Boolean).join(" "));
          i = k; if (JOIN.has(t[i + 1])) i++;
        } else { said.push([fmt(n), sz].filter(Boolean).join(" ")); i = k - 1; }
        continue;
      }
    }
    if (SIZES.has(w) && size === null && count === null) { size = SIZE_SAME[w] ?? w; continue; }
    // "glass of red wine", "bowl of porridge": a unit first means one of it
    if (UNIT_WORDS[w] && unit === null && count === null && grams === null && ml === null && !keep.length && t.length > i + 1) {
      count = 1; unit = UNIT_WORDS[w]; if (unit === "can") hints.push("canned"); said.push(`1 ${UNIT_WORDS[w]}`);
      if (JOIN.has(t[i + 1])) i++;
      continue;
    }
    if (UNIT_WORDS[w] && unit === null && (grams !== null || ml !== null || (keep.length && count !== null))) {
      unit = UNIT_WORDS[w]; if (unit === "can") hints.push("canned");
      continue;
    }
    if (JOIN.has(w) && (unit || count !== null) && !keep.length) continue;
    keep.push(w);
  }
  return { count, unit, size, grams: grams === null ? null : Math.round(grams * 10) / 10, ml: ml === null ? null : Math.round(ml * 10) / 10, about, rest: keep.join(" "), hints, said: said.join(" ") };
}
const fmt = (n: number) => n === 0.5 ? "half" : n === 0.25 ? "a quarter" : String(Math.round(n * 100) / 100);

/** One food, as far as amounts are concerned. */
export type PortionFood = {
  name: string; basis: "g" | "ml" | "meal"; measures: Measure[]; density: number | null;
  serve_g: number | null; serve_name: string;
  /** label or barcode figures (exact when the amount is stated), else food data (close). */
  exactFigures: boolean;
};
export type Portion =
  | { ok: true; amount: number; unit: "g" | "ml"; portion: string; confidence: Confidence; how: string }
  | { ok: false; ask: string; options?: string[] };

const stem = (w: string) => w.replace(/ies$/, "y").replace(/oes$/, "o").replace(/(?<![su])s$/, "");
const plural = (n: number, w: string) => n <= 1 ? w : w.endsWith("y") && !/[aeiou]y$/.test(w) ? `${w.slice(0, -1)}ies` : /(s|sh|ch|x)$/.test(w) ? `${w}es` : `${w}s`;
/** The food as a question says it: "milk, cow" for "Milk, cow, fluid, unflavoured, not further defined". */
const said = (name: string) => name.replace(/,?\s*not further defined/i, "").split(",").slice(0, 2).join(",").trim().toLowerCase();
const amountWords = (n: number, unit: string, size?: string | null) => `${fmt(n)}${size ? ` ${size}` : ""} ${plural(n, unit)}`;

/** Choose among a food's measures with one unit: the size he said, else regular/medium/plain; a real choice is asked. */
function chooseMeasure(list: Measure[], size: string | null, what: string): Measure | { ask: string; options: string[] } {
  if (size) {
    const hit = list.find(m => m.size === size || m.detail === size);
    if (hit) return hit;
  }
  const plain = list.filter(m => !m.size || ["regular", "medium", "standard"].includes(m.size));
  const pool = plain.length ? plain : list;
  const lo = Math.min(...pool.map(m => m.grams)), hi = Math.max(...pool.map(m => m.grams));
  if (hi <= lo * 1.1) return pool[0];
  const options = [...new Set(pool.map(m => [m.size, m.detail, m.ml ? `${Math.round(m.ml)} mL` : `${Math.round(m.grams)} g`].filter(Boolean).join(", ")))];
  return { ask: `Which ${what}: ${options.join(" or ")}?`, options };
}

/** The amount of one food he means, in g or mL, with how sure it is. */
export function portionFor(food: PortionFood, p: Parsed, stated: { grams?: number; ml?: number } = {}): Portion {
  const base: Confidence = food.exactFigures ? "exact" : "close";
  const sure = (c: Confidence): Confidence => p.about ? "rough" : c;
  const grams = stated.grams ?? p.grams, ml = stated.ml ?? p.ml;
  const dens = food.density ?? (LIQUID.test(food.name) ? 1 : null);
  const name = said(food.name);
  if (grams !== null && grams !== undefined) {
    if (food.basis === "ml") return dens ? { ok: true, amount: round(grams / dens), unit: "ml", portion: `${fmt(grams)} g`, confidence: sure("close"), how: "grams" } : { ok: false, ask: `How many mL of ${name}?` };
    return { ok: true, amount: grams, unit: "g", portion: `${fmt(grams)} g`, confidence: sure(base), how: "grams" };
  }
  if (ml !== null && ml !== undefined) return fromMl(food, ml, `${fmt(ml)} mL`, sure(base), sure);
  const count = p.count ?? (p.unit || p.size ? 1 : null);
  if (count === null) {
    if (food.basis === "meal") return { ok: true, amount: 1, unit: "g", portion: "1 meal", confidence: base, how: "meal" };
    return { ok: false, ask: `About how much ${name}?` };
  }
  const unit = p.unit;
  if (unit) {
    const own = food.measures.filter(m => m.unit === unit || stem(m.unit) === unit || m.unit.split(/[\s/]+/).includes(unit));
    if (own.length) {
      const m = chooseMeasure(own, p.size, unit);
      if ("ask" in m) return { ok: false, ask: m.ask, options: m.options };
      return { ok: true, amount: round(m.grams * count), unit: "g", portion: amountWords(count, unit, m.size && m.size !== "regular" ? m.size : null), confidence: sure("close"), how: "measure" };
    }
    if (unit === "serve" && food.serve_g) return { ok: true, amount: round(food.serve_g * count), unit: food.basis === "ml" ? "ml" : "g", portion: `${fmt(count)} ${plural(count, "serve")} (${fmt(food.serve_g)} ${food.basis === "ml" ? "mL" : "g"})`, confidence: sure(base), how: "serve" };
    const serveWord = food.serve_name.toLowerCase().split(/\s+/).at(-1) ?? "";
    if (food.serve_g && serveWord && (UNIT_WORDS[serveWord] ?? stem(serveWord)) === unit) {
      return { ok: true, amount: round(food.serve_g * count), unit: food.basis === "ml" ? "ml" : "g", portion: amountWords(count, unit), confidence: sure(base), how: "serve" };
    }
    if (unit === "glass" && ALCOHOLIC.test(food.name)) return { ok: false, ask: `How big a glass of ${name}, in mL?` };
    if (HOUSEHOLD[unit]) {
      // a cup of a solid needs its density (from the food data); without one, ask
      return fromMl(food, HOUSEHOLD[unit] * count, amountWords(count, unit), sure("close"), sure, `${amountWords(count, unit)} of ${name}`);
    }
    if (unit === "slice" && /\b(bread|toast)\b/i.test(food.name)) return { ok: true, amount: round(35 * count), unit: "g", portion: amountWords(count, "slice"), confidence: sure("close"), how: "household" };
    return { ok: false, ask: `How much is ${amountWords(count, unit)} of ${name}, in grams?` };
  }
  // A count with no unit: "2 weetbix", "a medium banana", "an egg", "a flat white".
  if (food.serve_g && food.basis !== "meal") return { ok: true, amount: round(food.serve_g * count), unit: food.basis === "ml" ? "ml" : "g", portion: `${fmt(count)} ${plural(count, food.serve_name || "serve")}`, confidence: sure(base), how: "serve" };
  if (food.basis === "meal") return { ok: true, amount: count, unit: "g", portion: `${fmt(count)} ${plural(count, "meal")}`, confidence: base, how: "meal" };
  const counted = food.measures.filter(m => !NOT_COUNTED.has(m.unit));
  const words = new Set(p.rest.split(" ").map(stem));
  const named = counted.filter(m => m.unit.split(/[\s/]+/).some(u => words.has(stem(u))));
  const units = [...new Set((named.length ? named : counted).map(m => m.unit))];
  if (units.length === 1) {
    const list = (named.length ? named : counted).filter(m => m.unit === units[0]);
    const m = chooseMeasure(list, p.size, units[0]);
    if ("ask" in m) return { ok: false, ask: m.ask, options: m.options };
    return { ok: true, amount: round(m.grams * count), unit: "g", portion: amountWords(count, units[0], p.size ?? (m.size && m.size !== "regular" ? m.size : null)), confidence: sure("close"), how: "measure" };
  }
  if (units.length > 1) return { ok: false, ask: `${fmt(count)} what of ${name}: ${units.slice(0, 5).map(u => plural(count, u)).join(", ")}?`, options: units.slice(0, 5) };
  // A drink with no counted measure is a cup of it (250 mL, our household table), unless it holds alcohol.
  if (dens && LIQUID.test(food.name) && !ALCOHOLIC.test(food.name)) return fromMl(food, HOUSEHOLD.cup * count, `${amountWords(count, "cup")} (${fmt(HOUSEHOLD.cup * count)} mL)`, sure("close"), sure);
  return { ok: false, ask: `How much is ${fmt(count)} of ${name}, in grams?` };
}
const ALCOHOLIC = /\b(wine|champagne|prosecco|spirit|liqueur|port|sherry|beer|cider|vodka|whisk(e)?y|rum|gin)\b/i;
function fromMl(food: PortionFood, ml: number, saidAs: string, c: Confidence, sure: (c: Confidence) => Confidence, what = said(food.name)): Portion {
  if (food.basis === "ml") return { ok: true, amount: round(ml), unit: "ml", portion: saidAs, confidence: c, how: "ml" };
  const dens = food.density ?? (LIQUID.test(food.name) ? 1 : null);
  if (!dens) return { ok: false, ask: `About how many grams is ${what}?` };
  return { ok: true, amount: round(ml * dens), unit: "g", portion: saidAs, confidence: food.density ? c : sure("close"), how: "ml" };
}
const round = (n: number) => Math.round(n * 10) / 10;

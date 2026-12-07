// Finding a food from his words: his own foods (products, labels, his meals) and what he has eaten lately come first,
// then the Australian food data. Plain words ("weetbix", "full cream milk", "chicken breast grilled") go through a small
// table of everyday words of our own, then every word must start a word of the food's name. Each name is scored in code:
// 0.7 x how well his words are covered + 0.3 x how little else the name says (plain words such as raw or commercial
// count little, words that change the food such as dried, juice or cake count a lot), with a little for the name's first
// word matching. A match is certain when the best is 0.8 or more and nothing within 0.04 of it differs by more than
// 12% (or 60 kJ) in energy or 15% (or 1.5 g) in protein per 100 g: close variants that change nothing are not asked
// about; real choices ("the tuna: in oil or springwater?") are.
import { db } from "../store/db.js";
import { addDays, localDay } from "../time.js";
import { empty, type Figures } from "./figures.js";
import type { Measure } from "./portions.js";
import { refFood, refMatch, refMeasures, type RefRow } from "./reference.js";

export type MealItem = { name: string; food_ref: string | null; amount: number | null; unit: "g" | "ml"; portion: string };
export type Candidate = {
  ref: string; name: string; brand: string;
  kind: "his" | "reference" | "basic"; source: string; basis: "g" | "ml" | "meal";
  per100: Figures; density: number | null; serve_g: number | null; serve_name: string;
  measures: Measure[]; items: MealItem[]; barcode: string | null; house_key: string | null;
  score: number; uses: number;
};
export type Found = { certain: boolean; best: Candidate | null; others: Candidate[]; words: string };
export type FoodRow = Figures & {
  id: string; kind: string; name: string; brand: string; basis: "g" | "ml" | "meal"; serve_g: number | null; serve_name: string; source: string;
  source_id: string | null; barcode: string | null; house_key: string | null; items_json: string; checked_json: string; uses: number; last_used: string | null;
  created_at: string; updated_at: string;
};

const FILLER = new Set(["and", "or", "with", "in", "of", "the", "a", "an", "on", "from", "for", "some", "my", "nfd", "s"]);
/** Everyday words to the food data's own words (our own table). */
const SYNONYMS: [RegExp, string][] = [
  [/\bweet[\s-]?bix\b|\bweeties\b/g, "breakfast cereal whole wheat biscuit"],
  [/\bfull[\s-]?cream\b/g, "regular fat"],
  [/\b(lite|light)\s+milk\b/g, "milk reduced fat"],
  [/\bskinny\b/g, "skim"],
  [/\boj\b/g, "orange juice"],
  [/\bsnags?\b/g, "sausage"],
  [/\bspag(hetti)?\s+bol(ognese)?\b/g, "spaghetti bolognese"],
  [/\btoast\b/g, "bread toasted"],
  [/\b(flat\s+whites?|lattes?|cappuccinos?|cappucinos?)\b/g, "coffee flat white"],
  [/\b(long|short)\s+blacks?\b/g, "coffee $1 black"],
  [/\bchook\b/g, "chicken"],
  [/\bcuppa\b/g, "tea"],
  [/\bspuds?\b/g, "potato"],
  [/\b(bickies?|biccies?|bikkies?)\b/g, "biscuit"],
  [/\b(sanga|sanger|sambo)s?\b/g, "sandwich"],
  [/\bavo\b/g, "avocado"],
  [/\b(brekky|brekkie)\b/g, ""],
];
/** Words that describe the plain, usual form: they cost little when he didn't say them. */
const PLAIN = new Set(["raw", "fresh", "peeled", "unpeeled", "commercial", "plain", "regular", "whole", "unflavoured", "lean", "flesh", "cow", "fluid",
  "natural", "standard", "fat", "added", "vitamin", "vitamins", "folate", "fe", "zn", "ca", "iodine", "fortified", "unfortified", "purchased", "single", "shot", "drained", "medium",
  "unsalted", "skin", "made"]);
const NFD = new Set(["not", "further", "defined"]);
/** Words that change the food: they cost a lot when he didn't say them. */
const HEAVY = new Set(["cooked", "dried", "dry", "frozen", "canned", "powder", "uncooked", "juice", "flavoured", "sweetened", "chocolate", "fried", "battered",
  "crumbed", "homemade", "sauce", "cake", "muffin", "bread", "sandwich", "sushi", "snack", "mix", "infant", "baby", "formula", "burger", "pie", "soup", "salad",
  "dealcoholised", "alcoholised", "reduced", "diet", "intense", "light", "low", "free", "toasted", "baked", "roasted", "grilled", "boiled", "stewed", "smoked",
  "pickled", "concentrate", "decaffeinated", "instant", "fast", "chain", "takeaway", "prepared", "imitation", "substitute", "alternative", "lactose", "skim",
  "preserved", "microwaved", "steamed", "poached", "braised", "casseroled", "barbecued", "bbq", "sauteed", "stir", "mashed", "roast", "spread", "beverage",
  "flour", "meal", "paste", "chip", "crisp", "bar", "drink", "cereal", "dish"]);

export const stem = (w: string) => w.length > 3 ? w.replace(/ies$/, "y").replace(/oes$/, "o").replace(/(?<![su])s$/, "") : w;
/** Letters and digits, lower case, filler words and single letters gone, plurals made single. */
export function tokens(s: string, synonyms = false): string[] {
  let t = s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/['’]s\b/g, "").replace(/&/g, " and ");
  if (synonyms) for (const [from, to] of SYNONYMS) t = t.replace(from, to);
  return t.replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(w => w.length > 1 && !FILLER.has(w) && !/\d/.test(w)).map(stem);
}
/** The start of a word, for the word index: loose enough to find "berries" from "berry". */
const prefix = (w: string) => w.length > 4 ? w.replace(/[yoe]$/, "") : w;

/** How well a name fits his words (see the top of the file). The food data's names put what the food is first
 * ("Banana, cavendish, peeled, raw" is a banana; "Banana chip" is a chip): a word of the name's first part that he
 * didn't say changes the food, and his words covering all of the first part count a little extra. */
export function fit(q: string[], fullName: string, hints: string[] = [], his = false) {
  // The name's parts: comma chunks. A chunk with "or" or "/" lists alternatives ("fresh or frozen", "flat white/latte"),
  // and so do the single cooking words just before it ("baked, roasted, fried, grilled or BBQ"): such a list costs
  // only its cheapest choice, or nothing when he named one of them.
  type Seg = { toks: string[]; chunk: number; aside?: boolean };
  const groups: Seg[][] = [];
  const asides: string[] = [];
  const plain = fullName.replace(/\(([^)]*)\)/g, (_, inner: string) => { asides.push(inner); return " "; });
  plain.split(",").map(c => c.trim()).filter(Boolean).forEach((c, chunk) => {
    let segs = c.split(/\s+or\s+|\//).map(s => ({ toks: tokens(s), chunk })).filter(s => s.toks.length);
    if (!segs.length) return;
    // only short words on each side are choices ("fresh or frozen"); "oats mixed with dried fruit or flavours" is one thing
    if (segs.length > 1 && segs.some(s => s.toks.length > 2)) segs = [{ toks: segs.flatMap(s => s.toks), chunk }];
    if (segs.length > 1) while (groups.length > 1 && groups.at(-1)!.length === 1 && groups.at(-1)![0].toks.length === 1 && HEAVY.has(groups.at(-1)![0].toks[0])) segs.unshift(groups.pop()![0]);
    groups.push(segs);
  });
  // what the name says in brackets ("(~3.5%)", "(gai lan)") can be matched but costs nothing when it isn't
  for (const a of asides) { const toks = tokens(a); if (toks.length) groups.push([{ toks, chunk: 99, aside: true }]); }
  const all = groups.flatMap(g => g.flatMap(s => s.toks));
  if (!q.length || !all.length) return 0;
  // "Nut, almond, raw": a one-word kind first, then the food; the food is what he names.
  const category = groups.length > 1 && groups[0].length === 1 && groups[0][0].toks.length === 1 && CATEGORY.has(groups[0][0].toks[0]);
  const used = new Set<string>();
  let covered = 0;
  for (const w of q) {
    let best = 0, at = "";
    groups.forEach((g, gi) => g.forEach((s, si) => s.toks.forEach((n, ti) => {
      const id = `${gi}.${si}.${ti}`;
      const v = n === w ? 1 : n.startsWith(w) ? (n.length - w.length <= 2 ? 0.8 : 0.6) : w.startsWith(n) && n.length >= 4 && w.length - n.length <= 2 ? 0.85 : 0;
      if (v > best || (v === best && v > 0 && !used.has(id) && used.has(at))) { best = v; at = id; }
    })));
    covered += best; if (at) used.add(at);
  }
  const cost = (n: string, gi: number) => hints.some(h => n.startsWith(h)) || NFD.has(n) || groups[gi][0].aside ? 0 : gi === 0 && category ? 0.3 : PLAIN.has(n) ? 0.2 : HEAVY.has(n) || (gi === 0 && !category && !his) ? 2 : 1;
  let extra = 0;
  groups.forEach((g, gi) => {
    const segCost = (s: Seg, si: number) => s.toks.reduce((sum, n, ti) => sum + (used.has(`${gi}.${si}.${ti}`) ? 0 : cost(n, gi)), 0);
    const hit = g.map((s, si) => ({ s, si })).filter(({ s, si }) => s.toks.some((_, ti) => used.has(`${gi}.${si}.${ti}`)));
    extra += Math.min(...(hit.length ? hit : g.map((s, si) => ({ s, si }))).map(({ s, si }) => segCost(s, si)));
  });
  const hinted = hints.some(h => all.some(n => n.startsWith(h))) ? 0.03 : 0;
  const hg = category ? 1 : 0;
  const whole = (gi: number) => groups[gi]?.some((s, si) => s.toks.every((_, ti) => used.has(`${gi}.${si}.${ti}`)));
  const head = (category ? groups.some((g, gi) => gi > 0 && !g[0].aside && whole(gi)) : whole(hg)) ? 0.06 : 0;
  const nfd = all.includes("further") && all.includes("defined") ? 0.02 : 0;
  return 0.7 * (covered / q.length) + 0.3 / (1 + 0.5 * extra) + head + hinted + nfd;
}
/** One-word kinds the food data puts before the food ("Nut, almond", "Spread, yeast"). */
const CATEGORY = new Set(["nut", "seed", "spread", "fish", "cheese", "herb", "spice", "lolly", "confectionery"]);
/** What a plain word usually means when he doesn't say: an egg is a hen's egg. */
const USUAL: [RegExp, string[]][] = [[/\beggs?\b/, ["chicken"]], [/\bbananas?\b/, ["cavendish"]]];
export const isNfd = (name: string) => /not further defined/i.test(name);
/** A name short enough to say: "Milk, cow" for "Milk, cow, fluid, unflavoured, not further defined". */
export const shortName = (name: string) => name.replace(/,?\s*not further defined/i, "").split(",").slice(0, 2).join(",").trim();

const figuresOf = (r: Partial<Figures>): Figures => ({ ...empty(), ...Object.fromEntries(Object.entries(r).filter(([k]) => k in empty())) }) as Figures;
export const BASICS: Omit<Candidate, "score" | "uses">[] = [
  { ref: "basic:water", name: "Water", brand: "", kind: "basic", source: "basic", basis: "ml", per100: { kj: 0, protein_g: 0, fat_g: 0, sat_fat_g: 0, carb_g: 0, sugars_g: 0, fibre_g: 0, sodium_mg: 0, alcohol_g: 0 },
    density: 1, serve_g: 250, serve_name: "glass", measures: [{ unit: "glass", size: "", detail: "", brand: "", grams: 250, ml: 250 }, { unit: "bottle", size: "", detail: "", brand: "", grams: 600, ml: 600 }], items: [], barcode: null, house_key: null },
];
export function fromRef(r: RefRow, withMeasures = false): Omit<Candidate, "score" | "uses"> {
  return { ref: `ref:${r.key}`, name: r.name, brand: "", kind: "reference", source: r.source, basis: "g", per100: figuresOf(r), density: r.density,
    serve_g: null, serve_name: "", measures: withMeasures ? refMeasures(r.key) : [], items: [], barcode: null, house_key: null };
}
export function fromFood(f: FoodRow): Omit<Candidate, "score" | "uses"> {
  return { ref: f.id, name: f.name, brand: f.brand, kind: "his", source: f.source, basis: f.basis, per100: figuresOf(f), density: null,
    serve_g: f.serve_g, serve_name: f.serve_name, measures: [], items: JSON.parse(f.items_json), barcode: f.barcode, house_key: f.house_key };
}
export const foodRows = () => db.prepare("SELECT * FROM eating_foods ORDER BY uses DESC, name").all() as FoodRow[];
export const foodRow = (id: string) => (db.prepare("SELECT * FROM eating_foods WHERE id = ?").get(id) as FoodRow | undefined) ?? null;

/** What he has eaten lately: food ref -> how often in the last 90 days. */
function recentUses(now = new Date()) {
  const since = addDays(localDay(now), -90);
  return new Map((db.prepare("SELECT food_ref, COUNT(*) n FROM eating_log WHERE food_ref IS NOT NULL AND local_day >= ? GROUP BY food_ref").all(since) as { food_ref: string; n: number }[]).map(r => [r.food_ref, r.n]));
}

/** Every food that could be meant, best first (for a search list), with no judgement of certainty. */
export function searchFoods(words: string, o: { limit?: number; hints?: string[]; now?: Date } = {}): Candidate[] {
  const q = tokens(words, true), hints = [...(o.hints ?? []), ...USUAL.filter(([re]) => re.test(words.toLowerCase())).flatMap(([, h]) => h)].map(stem);
  if (!q.length) return [];
  const uses = recentUses(o.now);
  const out: Candidate[] = [];
  const add = (c: Omit<Candidate, "score" | "uses">, bonus: number) => {
    const used = uses.get(c.ref) ?? 0;
    // his own names are his words, not the data's "Food, kind" style; a brand can be said but costs nothing when it isn't
    const s = fit(q, c.brand ? `${c.name} (${c.brand})` : c.name, hints, c.kind !== "reference");
    if (s < 0.45) return;
    out.push({ ...c, score: s + bonus + (used ? 0.06 + Math.min(0.04, used * 0.01) : 0), uses: used });
  };
  for (const f of foodRows()) add(fromFood(f), 0.15);
  for (const b of BASICS) add(b, 0.05);
  let refs = refMatch(q.map(prefix), 200);
  if (!refs.length && q.length > 1) refs = refMatch(q.map(prefix), 80, true);
  // AUSNUT 2023 lists the foods Australians reported eating; AFCD-only foods (an emu egg) come after them.
  for (const r of refs) add(fromRef(r), r.source === "ausnut" ? 0.05 : 0);
  const rank = (c: Candidate) => c.kind === "his" ? 0 : c.kind === "basic" ? 1 : c.source === "ausnut" ? 2 : 3;
  out.sort((a, b) => b.score - a.score || rank(a) - rank(b) || a.name.length - b.name.length);
  return out.slice(0, o.limit ?? 20);
}

const MARGIN = 0.04, MIN = 0.8;
/** Two foods close enough that choosing between them changes nothing that matters. */
export function alike(a: Candidate, b: Candidate) {
  if (a.basis === "meal" || b.basis === "meal") return a.ref === b.ref;
  const kj = [a.per100.kj ?? 0, b.per100.kj ?? 0], p = [a.per100.protein_g ?? 0, b.per100.protein_g ?? 0], al = [a.per100.alcohol_g ?? 0, b.per100.alcohol_g ?? 0];
  return Math.abs(kj[0] - kj[1]) <= Math.max(0.12 * kj[0], 60) && Math.abs(p[0] - p[1]) <= Math.max(0.15 * p[0], 1.5) && Math.abs(al[0] - al[1]) <= Math.max(0.15 * al[0], 0.5);
}
/** The food his words mean: certain, or the likely ones to ask him about. A "not further defined" food is the data's
 * figure for when the kind isn't known: it is used without asking only when the kinds it stands for are alike. */
export function findFood(words: string, o: { hints?: string[]; now?: Date } = {}): Found {
  const list = searchFoods(words, { ...o, limit: 12 });
  const best = list[0] ?? null;
  if (!best) return { certain: false, best: null, others: [], words };
  // the foods an "X, not further defined" stands for: those whose names hold all its other words
  const stands = isNfd(best.name) ? tokens(best.name).filter(w => !NFD.has(w)) : [];
  const covers = (c: Candidate) => { const t = new Set(tokens(c.name)); return stands.length > 0 && stands.every(w => t.has(w)); };
  const near = list.slice(1).filter(c => best.score - c.score < MARGIN || covers(c));
  const certain = best.score >= MIN && near.every(c => alike(best, c));
  const others = list.slice(1, 5);
  for (const c of [best, ...others]) if (c.kind === "reference") c.measures = refMeasures(c.ref.slice(4));
  return { certain, best, others, words };
}
/** One food by its ref, with its measures: "ref:F000262", a food_ id, or a basic. */
export function candidate(ref: string): Candidate | null {
  if (ref.startsWith("basic:")) { const b = BASICS.find(x => x.ref === ref); return b ? { ...b, score: 1, uses: 0 } : null; }
  if (ref.startsWith("ref:")) {
    const r = refMatchKey(ref.slice(4));
    return r ? { ...fromRef(r, true), score: 1, uses: 0 } : null;
  }
  const f = foodRow(ref);
  return f ? { ...fromFood(f), score: 1, uses: f.uses } : null;
}
const refMatchKey = (key: string) => /^[A-Z]\d{5,7}$/.test(key) ? refFood(key) : null;

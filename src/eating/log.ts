// The food log: each thing eaten with its figures as eaten and how sure they are. exact: a label or barcode with the
// amount stated; close: the food data with a stated or standard portion; rough: an estimate from a description or a
// photo (and anything a bot estimated itself, always marked so). An item that can't be matched confidently is not saved:
// the likely foods come back so the bot can ask. Every save, change or delete works the day's totals out again in code
// and rewrites that day's facts in the daily record (one fact a kind, replaced, never added twice).
import { db, newId, nowIso } from "../store/db.js";
import { addDays, atLocal, localDay, minutesOfDay } from "../time.js";
import { addFact, changed, isDay, removeFactsFor } from "../body/day.js";
import { added, cal, empty, energyWords, grouped, NUTRIENTS, round, scaled, standardDrinks, tidy, type Confidence, type Figures, type How, type Meal, MEALS } from "./figures.js";
import { candidate, findFood, foodRow, shortName, type Candidate, type FoodRow, type MealItem } from "./find.js";
import { parseAmount, portionFor, type Parsed } from "./portions.js";
import { keepProduct, lookupBarcode, type Product } from "./products.js";
import { checkPanel, type PanelFigures } from "./label.js";
import { houseMatch, houseUse, linkedFood, linkHouse, type HouseItem } from "./house.js";
import { targets, targetsLine, type TargetKey } from "./targets.js";

export type Entry = Figures & {
  id: string; at: string; local_day: string; meal: Meal; words: string; name: string; food_ref: string | null; amount: number | null; unit: "g" | "ml"; portion: string;
  kj: number; confidence: Confidence; how: How; estimated_by: string; counter: string; photo: string | null; note: string; batch: string | null; created_at: string;
};
type Draft = Pick<Entry, "words" | "name" | "food_ref" | "amount" | "unit" | "portion" | "confidence" | "how" | "estimated_by" | "counter"> & Figures & { kj: number };
export type Estimate = Partial<Figures> & { kj: number; grams?: number };
export type ItemIn = { words: string; food_ref?: string; barcode?: string; grams?: number; ml?: number; portion?: string; count?: number; amount_said?: boolean; estimate?: Estimate };
export type Choice = { name: string; ref: string; per_100: { kj: number | null; protein_g: number | null }; basis: string };
export type Outcome =
  | { status: "ready"; words: string; drafts: Draft[]; house: HouseItem | null; parsed: Parsed; product?: Product }
  | { status: "ask"; words: string; question: string; candidates: Choice[] }
  | { status: "unknown"; words: string; question: string };

/** Breakfast before 10:30, a snack to 11:30, lunch to 14:30, a snack to 17:00, dinner to 21:30, else a snack. */
export function guessMeal(at = new Date()): Meal {
  const m = minutesOfDay(at);
  return m >= 240 && m < 630 ? "breakfast" : m < 690 && m >= 630 ? "snack" : m >= 690 && m < 870 ? "lunch" : m >= 870 && m < 1020 ? "snack" : m >= 1020 && m < 1290 ? "dinner" : "snack";
}
const MEAL_TIME: Record<Meal, [number, number]> = { breakfast: [8, 0], lunch: [12, 30], dinner: [18, 30], snack: [15, 0] };
const COFFEE = /\b(coffee|espresso|latte|cappuccino|flat white|long black|short black|macchiato|mocha|piccolo|cortado)\b/i;
/** Which quick counter an entry adds to: water, coffee, alcohol (worked out in code from what it is). */
export function counterOf(name: string, ref: string | null, f: Partial<Figures>) {
  if (ref === "basic:water" || (/^(water|mineral water|soda water|sparkling water)\b/i.test(name) && (f.kj ?? 0) <= 5)) return "water";
  if ((f.alcohol_g ?? 0) > 0) return "alcohol";
  if (COFFEE.test(name)) return "coffee";
  return "";
}
const choice = (c: Candidate): Choice => ({ name: c.brand ? `${c.name} (${c.brand})` : c.name, ref: c.ref, per_100: { kj: c.per100.kj, protein_g: c.per100.protein_g }, basis: c.basis });
const exactFigures = (c: Candidate) => c.kind === "basic" || (c.kind === "his" && (c.source === "label" || c.source === "openfoodfacts"));
const fromProduct = (p: Product): Candidate => ({ ref: `barcode:${p.barcode}`, name: p.name, brand: p.brand, kind: "his", source: "openfoodfacts", basis: p.basis, per100: p.per100, density: null,
  serve_g: p.serve_g, serve_name: p.serve_name ? "serve" : "", measures: [], items: [], barcode: p.barcode, house_key: null, score: 1, uses: 0 });

/** One item in his words to what would be saved, a question, or "nothing like it". Saves nothing. */
export async function resolveItem(item: ItemIn, o: { how: How; snapped?: boolean; fetcher?: typeof fetch } ): Promise<Outcome> {
  const words = item.words.trim().slice(0, 200);
  const parsed = parseAmount([item.portion, words].filter(Boolean).join(" "));
  if (item.count !== undefined) parsed.count = item.count;
  const stated = { ...(item.grams !== undefined ? { grams: item.grams } : {}), ...(item.ml !== undefined ? { ml: item.ml } : {}) };
  let food: Candidate | null = null, product: Product | undefined;
  const house = houseMatch(parsed.rest || words);
  if (item.food_ref) {
    food = candidate(item.food_ref);
    if (!food) throw new Error(`That food (${item.food_ref}) is no longer here. Find it again with find_food.`);
  } else if (item.barcode) {
    const look = await lookupBarcode(item.barcode, { fetcher: o.fetcher });
    if (!look.found) return { status: "unknown", words, question: look.words };
    product = look.product;
    food = look.food ? candidate(look.food) : fromProduct(look.product);
  } else {
    const linked = house && linkedFood(house);
    if (linked) food = candidate(linked);
    if (!food) {
      const found = findFood(parsed.rest || words, { hints: parsed.hints });
      const weak = !found.best || found.best.score < 0.8;
      if (weak && item.estimate) return estimateOutcome(words, item, parsed, house, o);
      if (weak) return { status: "unknown", words, question: `Nothing in his foods or the food data matches "${words}". Ask him what it is, or (only when nothing can match) pass your own estimate, which is kept as rough.` };
      if (!found.certain) {
        const list = [found.best!, ...found.others];
        return { status: "ask", words, question: `Which did he mean: ${[...new Set(list.slice(0, 4).map(c => shortName(c.name)))].join(", or ")}?`, candidates: list.map(choice) };
      }
      food = found.best;
    }
  }
  if (!food) return { status: "unknown", words, question: `Nothing matches "${words}".` };
  if (food.basis === "meal") return mealOutcome(food, words, parsed, house);
  const portion = portionFor({ name: food.name, basis: food.basis, measures: food.measures, density: food.density, serve_g: food.serve_g, serve_name: food.serve_name, exactFigures: exactFigures(food) }, parsed, stated);
  if (!portion.ok) return { status: "ask", words, question: portion.ask, candidates: [choice(food)] };
  let confidence = portion.confidence;
  if (o.snapped && !item.amount_said && confidence !== "rough") confidence = "rough";
  const figures = scaled(food.per100, portion.amount);
  const name = food.brand ? `${food.name} (${food.brand})` : food.name;
  return { status: "ready", words, parsed, house, product, drafts: [{
    words, name, food_ref: food.ref, amount: portion.amount, unit: portion.unit, portion: portion.portion, ...figures, kj: figures.kj ?? 0, confidence, how: o.how,
    estimated_by: "", counter: counterOf(name, food.ref, figures),
  }] };
}
function estimateOutcome(words: string, item: ItemIn, parsed: Parsed, house: HouseItem | null, o: { how: How }): Outcome {
  const e = item.estimate!;
  if (!(e.kj >= 0 && e.kj < 40000)) throw new Error("An estimate needs its energy in kJ.");
  const f = tidy({ ...empty(), ...Object.fromEntries(Object.entries(e).filter(([k]) => (NUTRIENTS as readonly string[]).includes(k))) } as Figures);
  const grams = e.grams ?? item.grams ?? parsed.grams ?? null;
  return { status: "ready", words, parsed, house, drafts: [{
    words, name: words, food_ref: null, amount: grams, unit: "g", portion: grams ? `about ${grams} g` : parsed.said, ...f, kj: f.kj ?? 0, confidence: "rough", how: o.how,
    estimated_by: "bot", counter: counterOf(words, null, f),
  }] };
}
function mealOutcome(meal: Candidate, words: string, parsed: Parsed, house: HouseItem | null): Outcome {
  const times = parsed.count ?? 1;
  const drafts: Draft[] = meal.items.map((it: MealItem & Partial<Figures> & { confidence?: Confidence; words?: string; estimated_by?: string }) => {
    const c = it.food_ref ? candidate(it.food_ref) : null;
    const amount = it.amount === null ? null : round(it.amount * times, 1);
    const f = c && amount !== null && c.basis !== "meal" ? scaled(c.per100, amount) : tidy(Object.fromEntries(NUTRIENTS.map(k => [k, it[k] === null || it[k] === undefined ? null : (it[k] as number) * times])) as Figures);
    return { words: it.words ?? it.name, name: it.name, food_ref: c ? it.food_ref : null, amount, unit: it.unit, portion: it.portion, ...f, kj: f.kj ?? 0,
      confidence: it.confidence ?? "close", how: "repeated" as How, estimated_by: it.estimated_by ?? "", counter: counterOf(it.name, it.food_ref, f) };
  });
  return { status: "ready", words, parsed, house, drafts };
}

/* ---------- saving ---------- */
const row = (r: Entry): Entry => r;
export const entry = (id: string) => (db.prepare("SELECT * FROM eating_log WHERE id = ?").get(id) as Entry | undefined) ?? null;
export const entriesFor = (day: string) => (db.prepare("SELECT * FROM eating_log WHERE local_day = ? ORDER BY at, rowid").all(day) as Entry[]).map(row);
function whenFor(day: string | undefined, meal: Meal | undefined, now: Date) {
  const today = localDay(now);
  if (day !== undefined && !isDay(day)) throw new Error("Write the day as 2026-12-07.");
  if (day && day > today) throw new Error("Food can't be logged for a day that hasn't come yet.");
  if (!day || day === today) return { at: now, day: today, meal: meal ?? guessMeal(now) };
  const m = meal ?? "snack", [h, mi] = MEAL_TIME[m];
  return { at: atLocal(day, h, mi), day, meal: m };
}
/** Save drafts as entries (one batch), then work the day out again. */
export function saveDrafts(drafts: Draft[], o: { day?: string; meal?: Meal; now?: Date; photo?: string | null; note?: string } = {}): Entry[] {
  if (!drafts.length) return [];
  const now = o.now ?? new Date(), w = whenFor(o.day, o.meal, now), batch = newId("batch"), created = nowIso();
  const ins = db.prepare(`INSERT INTO eating_log(id,at,local_day,meal,words,name,food_ref,amount,unit,portion,kj,protein_g,fat_g,sat_fat_g,carb_g,sugars_g,fibre_g,sodium_mg,alcohol_g,confidence,how,estimated_by,counter,photo,note,batch,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const ids: string[] = [];
  db.exec("SAVEPOINT eating_save");
  try {
    for (const d of drafts) {
      const id = newId("eat"); ids.push(id);
      ins.run(id, w.at.toISOString(), w.day, w.meal, d.words, d.name.slice(0, 200), d.food_ref, d.amount, d.unit, d.portion, Math.round(d.kj), d.protein_g, d.fat_g, d.sat_fat_g, d.carb_g, d.sugars_g, d.fibre_g, d.sodium_mg, d.alcohol_g,
        d.confidence, d.how, d.estimated_by, d.counter, o.photo ?? null, (o.note ?? "").slice(0, 500), batch, created);
      if (d.food_ref && !d.food_ref.includes(":")) db.prepare("UPDATE eating_foods SET uses = uses + 1, last_used = ? WHERE id = ?").run(created, d.food_ref);
    }
    db.exec("RELEASE eating_save");
  } catch (error) { db.exec("ROLLBACK TO eating_save; RELEASE eating_save"); throw error; }
  writeDayFacts(w.day, now);
  changed("food");
  return ids.map(id => entry(id)!);
}
/** A product from a barcode becomes one of his foods when he logs it; the draft then names it. */
export function keepScanned(out: Extract<Outcome, { status: "ready" }>) {
  if (!out.product) return;
  const kept = keepProduct(out.product);
  for (const d of out.drafts) if (d.food_ref === `barcode:${out.product.barcode}`) d.food_ref = kept.id;
  if (out.house) linkHouse(kept.id, out.house);
}

/* ---------- changing ---------- */
export type EntryPatch = { amount?: number; meal?: Meal; note?: string; day?: string };
export function editEntry(id: string, patch: EntryPatch, now = new Date()): Entry {
  const e = entry(id);
  if (!e) throw new Error("That entry is no longer here.");
  const sets: string[] = [], args: (string | number | null)[] = [];
  if (patch.amount !== undefined) {
    if (!(patch.amount > 0 && patch.amount <= 10000)) throw new Error("Give the amount in grams or mL, above nothing and up to 10,000.");
    if (!e.amount) throw new Error("This one was an estimate with no amount: delete it and log it again instead.");
    const k = patch.amount / e.amount, f = tidy(Object.fromEntries(NUTRIENTS.map(n => [n, e[n] === null ? null : (e[n] as number) * k])) as Figures);
    sets.push("amount = ?", "portion = ?", ...NUTRIENTS.map(n => `${n} = ?`));
    args.push(round(patch.amount, 1), `${round(patch.amount, 1)} ${e.unit === "ml" ? "mL" : "g"}`, ...NUTRIENTS.map(n => n === "kj" ? Math.round(f.kj ?? 0) : f[n]));
  }
  if (patch.meal !== undefined) { if (!MEALS.includes(patch.meal)) throw new Error("Choose breakfast, lunch, dinner or snack."); sets.push("meal = ?"); args.push(patch.meal); }
  if (patch.note !== undefined) { sets.push("note = ?"); args.push(String(patch.note).slice(0, 500)); }
  let moved: string | null = null;
  if (patch.day !== undefined && patch.day !== e.local_day) {
    const w = whenFor(patch.day, (patch.meal ?? e.meal) as Meal, now);
    sets.push("local_day = ?", "at = ?"); args.push(w.day, w.at.toISOString()); moved = e.local_day;
  }
  if (!sets.length) return e;
  db.prepare(`UPDATE eating_log SET ${sets.join(", ")} WHERE id = ?`).run(...args, id);
  const after = entry(id)!;
  writeDayFacts(after.local_day, now);
  if (moved) writeDayFacts(moved, now);
  changed("food");
  return after;
}
export function deleteEntry(id: string, now = new Date()) {
  const e = entry(id);
  if (!e) throw new Error("That entry is no longer here.");
  db.prepare("DELETE FROM eating_log WHERE id = ?").run(id);
  writeDayFacts(e.local_day, now);
  changed("food");
  return e;
}
/** Take back an entry, or "last": the most recent batch saved (within two days). */
export function undoFood(which: string, now = new Date()) {
  if (which !== "last") return [deleteEntry(which, now)];
  const last = db.prepare("SELECT batch FROM eating_log WHERE created_at >= ? AND batch IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1").get(new Date(now.getTime() - 2 * 86_400_000).toISOString()) as { batch: string } | undefined;
  if (!last) throw new Error("Nothing logged lately to take back.");
  const list = db.prepare("SELECT * FROM eating_log WHERE batch = ?").all(last.batch) as Entry[];
  db.prepare("DELETE FROM eating_log WHERE batch = ?").run(last.batch);
  for (const day of new Set(list.map(e => e.local_day))) writeDayFacts(day, now);
  changed("food");
  return list;
}
/** The same again: entries, or one meal of a day, copied to today (or another day), how "repeated". */
export function repeatEntries(from: { entries?: string[]; day?: string; meal?: Meal }, to: { day?: string; meal?: Meal; now?: Date } = {}) {
  let list: Entry[];
  if (from.entries?.length) list = from.entries.map(id => { const e = entry(id); if (!e) throw new Error("That entry is no longer here."); return e; });
  else {
    if (!from.day || !isDay(from.day)) throw new Error("Say which day to repeat, as 2026-12-07.");
    list = entriesFor(from.day).filter(e => !from.meal || e.meal === from.meal);
  }
  if (!list.length) throw new Error(from.meal ? `Nothing was logged for ${from.meal} that day.` : "Nothing was logged that day.");
  const meal = to.meal ?? (from.meal ?? undefined);
  return saveDrafts(list.map(e => ({ words: e.words, name: e.name, food_ref: e.food_ref, amount: e.amount, unit: e.unit, portion: e.portion, ...pick(e), kj: e.kj,
    confidence: e.confidence, how: "repeated" as How, estimated_by: e.estimated_by, counter: e.counter })), { day: to.day, meal, now: to.now });
}
const pick = (e: Figures): Figures => Object.fromEntries(NUTRIENTS.map(k => [k, e[k]])) as Figures;
/** One tap for a coffee: his last coffee again; the first time, a flat white (a cup) from the food data. */
export async function oneCoffee(o: { meal?: Meal; now?: Date } = {}) {
  const last = db.prepare("SELECT id FROM eating_log WHERE counter = 'coffee' ORDER BY at DESC, rowid DESC LIMIT 1").get() as { id: string } | undefined;
  if (last) return repeatEntries({ entries: [last.id] }, { meal: o.meal, now: o.now });
  const found = findFood("flat white");
  if (!found.certain || !found.best) throw new Error("Choose your coffee once (search for it, or tell your bot). After that, Coffee has it again in one tap.");
  const out = await resolveItem({ words: "a flat white", food_ref: found.best.ref }, { how: "typed" });
  if (out.status !== "ready") throw new Error(out.question);
  return saveDrafts(out.drafts, { meal: o.meal, now: o.now });
}

/* ---------- his foods: saved meals and labels ---------- */
export function saveMeal(name: string, entryIds: string[]) {
  const clean = name.trim().slice(0, 80);
  if (!clean) throw new Error("Give the meal a name, like \"my usual breakfast\".");
  const list = entryIds.map(id => { const e = entry(id); if (!e) throw new Error("One of those entries is no longer here."); return e; });
  if (!list.length) throw new Error("Choose the entries that make the meal.");
  const items = list.map(e => ({ name: e.name, words: e.words, food_ref: e.food_ref, amount: e.amount, unit: e.unit, portion: e.portion, confidence: e.confidence, estimated_by: e.estimated_by, ...pick(e) }));
  const t = added(list), now = nowIso();
  const existing = db.prepare("SELECT id FROM eating_foods WHERE kind = 'meal' AND lower(name) = lower(?)").get(clean) as { id: string } | undefined;
  const id = existing?.id ?? newId("food");
  db.prepare(`INSERT INTO eating_foods(id,kind,name,basis,kj,protein_g,fat_g,sat_fat_g,carb_g,sugars_g,fibre_g,sodium_mg,alcohol_g,serve_name,source,items_json,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET items_json=excluded.items_json, kj=excluded.kj, protein_g=excluded.protein_g, fat_g=excluded.fat_g, sat_fat_g=excluded.sat_fat_g,
    carb_g=excluded.carb_g, sugars_g=excluded.sugars_g, fibre_g=excluded.fibre_g, sodium_mg=excluded.sodium_mg, alcohol_g=excluded.alcohol_g, updated_at=excluded.updated_at`)
    .run(id, "meal", clean, "meal", t.kj, t.protein_g, t.fat_g, t.sat_fat_g, t.carb_g, t.sugars_g, t.fibre_g, t.sodium_mg, t.alcohol_g, "meal", "meal", JSON.stringify(items), now, now);
  changed("food");
  return { food: foodRow(id)!, replaced: !!existing };
}
export type LabelIn = { name: string; brand?: string; barcode?: string; basis?: "g" | "ml"; serve_g?: number; serve_name?: string; per_100g: PanelFigures; per_serve?: PanelFigures };
/** A panel read from a photo: checked in code, and kept among his foods only when it adds up. */
export function saveLabel(input: LabelIn) {
  const check = checkPanel({ per_100: input.per_100g, per_serve: input.per_serve, serve_g: input.serve_g ?? null, basis: input.basis });
  if (!check.ok) return { saved: false as const, problems: check.problems, computed_kj: check.computed_kj };
  const barcode = input.barcode?.replace(/\s/g, "") || null;
  if (barcode && !/^\d{8,14}$/.test(barcode)) throw new Error("A barcode is 8 to 14 digits.");
  const f = check.per100, now = nowIso();
  const existing = barcode ? (db.prepare("SELECT id FROM eating_foods WHERE barcode = ?").get(barcode) as { id: string } | undefined) : undefined;
  const id = existing?.id ?? newId("food");
  db.prepare(`INSERT INTO eating_foods(id,kind,name,brand,basis,kj,protein_g,fat_g,sat_fat_g,carb_g,sugars_g,fibre_g,sodium_mg,alcohol_g,serve_g,serve_name,source,source_id,barcode,checked_json,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, name=excluded.name, brand=excluded.brand, basis=excluded.basis, kj=excluded.kj, protein_g=excluded.protein_g,
    fat_g=excluded.fat_g, sat_fat_g=excluded.sat_fat_g, carb_g=excluded.carb_g, sugars_g=excluded.sugars_g, fibre_g=excluded.fibre_g, sodium_mg=excluded.sodium_mg, alcohol_g=excluded.alcohol_g,
    serve_g=excluded.serve_g, serve_name=excluded.serve_name, source=excluded.source, checked_json=excluded.checked_json, updated_at=excluded.updated_at`)
    .run(id, "label", input.name.trim().slice(0, 120), (input.brand ?? "").trim().slice(0, 80), input.basis ?? "g", f.kj, f.protein_g, f.fat_g, f.sat_fat_g, f.carb_g, f.sugars_g, f.fibre_g, f.sodium_mg, f.alcohol_g,
      input.serve_g ?? null, (input.serve_name ?? "").trim().slice(0, 60), "label", barcode, barcode, JSON.stringify({ computed_kj: check.computed_kj, notes: check.notes, at: now }), now, now);
  const house = houseMatch(input.name);
  if (house) linkHouse(id, house);
  changed("food");
  return { saved: true as const, food: foodRow(id)!, house, notes: check.notes };
}

/* ---------- the day, worked out ---------- */
export function dayTotals(entries: Entry[]) {
  const t = added(entries);
  const roughKj = Math.round(entries.filter(e => e.confidence === "rough").reduce((n, e) => n + e.kj, 0));
  const water = Math.round(entries.filter(e => e.counter === "water").reduce((n, e) => n + (e.amount ?? 0), 0));
  return { ...t, cal: cal(t.kj), rough_kj: roughKj, rough_share: t.kj > 0 ? round(roughKj / t.kj, 2) : 0, water_ml: water,
    coffees: entries.filter(e => e.counter === "coffee").length, std_drinks: standardDrinks(t.alcohol_g), entries: entries.length };
}
export type DayTotals = ReturnType<typeof dayTotals>;
const FRACTIONS: [number, string][] = [[0.25, "a quarter"], [1 / 3, "a third"], [0.5, "half"], [2 / 3, "two thirds"], [0.75, "three quarters"]];
export function roughWords(share: number, today: boolean) {
  const of = today ? "today" : "the day";
  if (share <= 0) return "";
  if (share >= 0.99) return `All of ${of} is rough estimates.`;
  if (share >= 0.88) return `Nearly all of ${of} is rough estimates.`;
  if (share < 0.15) return `A small part of ${of} is rough estimates.`;
  const [, words] = FRACTIONS.reduce((a, b) => Math.abs(b[0] - share) < Math.abs(a[0] - share) ? b : a);
  return `About ${words} of ${of} is rough estimates.`;
}
const litres = (ml: number) => ml >= 1000 ? `${round(ml / 1000, 1)} L` : `${grouped(ml)} mL`;
export function targetFigures(t: DayTotals): Partial<Record<TargetKey, number>> {
  return { energy_kj: t.kj, protein_g: t.protein_g, fat_g: t.fat_g, sat_fat_g: t.sat_fat_g, carb_g: t.carb_g, sugars_g: t.sugars_g, fibre_g: t.fibre_g, sodium_mg: t.sodium_mg, water_ml: t.water_ml, std_drinks: t.std_drinks };
}
/** "1,850 Cal (7,740 kJ), protein 120 g. About a third of today is rough estimates." and the counters and targets. */
export function dayWords(t: DayTotals, today: boolean) {
  const out: string[] = [];
  const onlyWater = t.entries > 0 && t.kj === 0 && t.water_ml > 0;
  if (!onlyWater) out.push(`${energyWords(t.kj)}, protein ${round(t.protein_g, 0)} g.`);
  const rough = roughWords(t.rough_share, today); if (rough) out.push(rough);
  if (t.water_ml > 0) out.push(`Water ${litres(t.water_ml)}.`);
  if (t.coffees > 0) out.push(`${t.coffees} ${t.coffees === 1 ? "coffee" : "coffees"}.`);
  if (t.std_drinks > 0) out.push(`${t.std_drinks} standard ${t.std_drinks === 1 ? "drink" : "drinks"}.`);
  const line = targetsLine(targetFigures(t)); if (line) out.push(line);
  return out.join(" ");
}
export const shown = (e: Pick<Entry, "words" | "name">) => e.words || shortName(e.name);
const FACTS: [string, (t: DayTotals) => number, string][] = [
  ["food_kj", t => t.kj, "kJ"], ["food_protein_g", t => t.protein_g, "g"], ["food_fat_g", t => t.fat_g, "g"], ["food_sat_fat_g", t => t.sat_fat_g, "g"], ["food_carb_g", t => t.carb_g, "g"],
  ["food_sugars_g", t => t.sugars_g, "g"], ["food_fibre_g", t => t.fibre_g, "g"], ["food_sodium_mg", t => t.sodium_mg, "mg"], ["food_alcohol_g", t => t.alcohol_g, "g"],
  ["food_std_drinks", t => t.std_drinks, ""], ["food_water_ml", t => t.water_ml, "mL"], ["food_coffees", t => t.coffees, ""], ["food_rough_share", t => t.rough_share, ""], ["food_entries", t => t.entries, ""],
];
/** The day's food facts in the daily record: one a kind, replaced each time (removed when the day has no entries). */
export function writeDayFacts(day: string, now = new Date()) {
  const ref = `food:${day}`, list = entriesFor(day);
  if (!list.length) { removeFactsFor("food", ref); return null; }
  const t = dayTotals(list), at = list.at(-1)!.at;
  for (const [kind, get, unit] of FACTS) addFact({ source: "food", kind, value: get(t), unit, ref, day, at }, now);
  return t;
}

/* ---------- what the apps and bots read ---------- */
export function foodDay(day: string, now = new Date()) {
  if (!isDay(day)) throw new Error("Write the day as 2026-12-07.");
  const list = entriesFor(day), t = dayTotals(list), today = day === localDay(now);
  return {
    day, today, entries: list, totals: t, words: list.length ? dayWords(t, today) : today ? "Nothing eaten logged yet today." : "Nothing eaten logged that day.",
    meals: MEALS.map(m => { const es = list.filter(e => e.meal === m); return { meal: m, entries: es, kj: Math.round(es.reduce((n, e) => n + e.kj, 0)) }; }).filter(m => m.entries.length),
    targets: targets(), meal_now: guessMeal(now),
  };
}
/** Seven days to `to`: energy, protein and the rough share each day, oldest first. */
export function foodWeek(to: string, days = 7) {
  if (!isDay(to)) throw new Error("Write the day as 2026-12-07.");
  const n = Math.max(1, Math.min(62, days)), from = addDays(to, -(n - 1));
  const rows = db.prepare("SELECT * FROM eating_log WHERE local_day >= ? AND local_day <= ?").all(from, to) as Entry[];
  return Array.from({ length: n }, (_, i) => {
    const day = addDays(from, i), t = dayTotals(rows.filter(e => e.local_day === day));
    return { day, kj: t.kj, cal: t.cal, protein_g: t.protein_g, rough_share: t.rough_share, entries: t.entries };
  });
}
/** What he eats often, for one-tap repeats: the latest of each distinct thing, newest first. */
export function recentEntries(limit = 12) {
  const rows = db.prepare("SELECT * FROM eating_log ORDER BY at DESC, rowid DESC LIMIT 200").all() as Entry[];
  const seen = new Set<string>(), out: Entry[] = [];
  for (const e of rows) { const k = `${e.food_ref ?? e.name}|${e.amount}`; if (seen.has(k)) continue; seen.add(k); out.push(e); if (out.length >= limit) break; }
  return out;
}
export function myFoods() {
  return (db.prepare("SELECT * FROM eating_foods ORDER BY kind = 'meal' DESC, uses DESC, name").all() as FoodRow[]).map(f => ({ ...f, items: JSON.parse(f.items_json) as MealItem[], checked: JSON.parse(f.checked_json) }));
}
export type FoodPatch = { name?: string; brand?: string; serve_g?: number | null; serve_name?: string; per_100g?: PanelFigures };
export function editFood(id: string, patch: FoodPatch) {
  const f = foodRow(id);
  if (!f) throw new Error("That food is no longer here.");
  const sets: string[] = [], args: (string | number | null)[] = [];
  if (patch.name !== undefined) { if (!patch.name.trim()) throw new Error("Give it a name."); sets.push("name = ?"); args.push(patch.name.trim().slice(0, 120)); }
  if (patch.brand !== undefined) { sets.push("brand = ?"); args.push(patch.brand.trim().slice(0, 80)); }
  if (patch.serve_name !== undefined) { sets.push("serve_name = ?"); args.push(patch.serve_name.trim().slice(0, 60)); }
  if (patch.serve_g !== undefined) { if (patch.serve_g !== null && !(patch.serve_g > 0 && patch.serve_g <= 5000)) throw new Error("A serve is between 1 and 5,000 g."); sets.push("serve_g = ?"); args.push(patch.serve_g); }
  if (patch.per_100g) {
    if (f.basis === "meal") throw new Error("A meal's figures come from its parts.");
    const check = checkPanel({ per_100: { ...Object.fromEntries(NUTRIENTS.map(k => [k, f[k] ?? undefined])), ...patch.per_100g }, basis: f.basis === "ml" ? "ml" : "g" });
    if (!check.ok) throw new Error(check.problems.join(" "));
    for (const k of NUTRIENTS) { sets.push(`${k} = ?`); args.push(check.per100[k]); }
  }
  if (!sets.length) return f;
  db.prepare(`UPDATE eating_foods SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...args, nowIso(), id);
  changed("food");
  return foodRow(id)!;
}
/** Two of his foods that are the same thing: entries of the one now name the other; the one goes. */
export function mergeFoods(fromId: string, intoId: string) {
  const a = foodRow(fromId), b = foodRow(intoId);
  if (!a || !b) throw new Error("That food is no longer here.");
  if (a.id === b.id) throw new Error("Choose two different foods.");
  if ((a.kind === "meal") !== (b.kind === "meal")) throw new Error("A meal can only be merged with a meal.");
  db.exec("SAVEPOINT eating_merge");
  try {
    db.prepare("UPDATE eating_log SET food_ref = ? WHERE food_ref = ?").run(b.id, a.id);
    db.prepare("UPDATE eating_foods SET uses = uses + ?, barcode = COALESCE(barcode, ?), house_key = COALESCE(house_key, ?), updated_at = ? WHERE id = ?").run(a.uses, null, a.house_key, nowIso(), b.id);
    db.prepare("DELETE FROM eating_foods WHERE id = ?").run(a.id);
    if (a.barcode && !b.barcode) db.prepare("UPDATE eating_foods SET barcode = ?, source_id = COALESCE(source_id, ?) WHERE id = ?").run(a.barcode, a.barcode, b.id);
    db.exec("RELEASE eating_merge");
  } catch (error) { db.exec("ROLLBACK TO eating_merge; RELEASE eating_merge"); throw error; }
  changed("food");
  return foodRow(b.id)!;
}
/** Delete one of his foods. Entries keep their figures (they were saved as eaten). */
export function deleteFood(id: string) {
  const f = foodRow(id);
  if (!f) throw new Error("That food is no longer here.");
  db.prepare("DELETE FROM eating_foods WHERE id = ?").run(id);
  changed("food");
  return { deleted: id, name: f.name };
}

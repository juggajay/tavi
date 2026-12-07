// The food log's routes for the owner's apps, under /api/hq/body/food/... (body/routes.ts runs them, with the same
// checks). Figures are always worked out here from the food, his label or the stored entry; an app sends what he
// chose (the food, the amount, the meal) and never a figure.
import type { BodyRoutes } from "../body/routes.js";
import { only } from "../body/routes.js";
import { isDay } from "../body/day.js";
import { localDay } from "../time.js";
import { MEALS, type Meal } from "./figures.js";
import { candidate, searchFoods, shortName, type Candidate } from "./find.js";
import { HOUSEHOLD } from "./portions.js";
import { CREDITS } from "./credits.js";
import { referenceStatus } from "./reference.js";
import { deleteEntry, deleteFood, editEntry, editFood, foodDay, foodWeek, keepScanned, mergeFoods, myFoods, oneCoffee, recentEntries, repeatEntries, resolveItem, saveDrafts, type Entry } from "./log.js";
import { lookupBarcode } from "./products.js";
import { setTargets, targets } from "./targets.js";

const E = "(eat_[a-f0-9]{16})", F = "(food_[a-f0-9]{16})";
const dayOf = (raw: string | null) => { if (raw === null) return undefined; if (!isDay(raw)) throw new Error("Write the day as 2026-12-07."); return raw; };
const mealOf = (v: unknown) => { if (v === undefined) return undefined; if (!MEALS.includes(v as Meal)) throw new Error("Choose breakfast, lunch, dinner or snack."); return v as Meal; };
const num = (v: unknown, what: string) => { if (v === undefined) return undefined; if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`Give ${what} as a number.`); return v; };

/** A food as the apps choose it: name, per-100 figures and the portions it can be had in. */
export function portions(c: Candidate) {
  const unit = c.basis === "ml" ? "mL" : "g";
  const list: { label: string; amount: number }[] = [];
  // a serve called by a word ("bar", "can") is said so; a serve written as an amount ("45 g") is just "1 serve"
  const word = /^[a-z][a-z ]{0,20}$/i.test(c.serve_name.trim()) ? c.serve_name.trim().toLowerCase() : "serve";
  if (c.serve_g) list.push({ label: `1 ${word} (${c.serve_g} ${unit})`, amount: c.serve_g });
  for (const m of c.measures) list.push({ label: `1 ${[m.unit, m.size].filter(Boolean).join(", ")} (${Math.round(m.grams)} g)`, amount: Math.round(m.grams * 10) / 10 });
  if (c.basis !== "meal" && !c.measures.some(m => m.unit === "cup") && (c.density || c.basis === "ml")) list.push({ label: `1 cup (250 mL)`, amount: Math.round(HOUSEHOLD.cup * (c.basis === "ml" ? 1 : c.density!) * 10) / 10 });
  return { ref: c.ref, name: c.name, short: shortName(c.name), brand: c.brand, kind: c.kind, source: c.source, basis: c.basis, unit, per100: c.per100, portions: list.slice(0, 8), items: c.items };
}
const screen = (day: string) => ({
  ...foodDay(day), recent: recentEntries(10), usual: myFoods().filter(f => f.kind === "meal" || f.uses > 0).slice(0, 8).map(f => ({ ref: f.id, name: f.name, kind: f.kind, uses: f.uses })),
  reference: referenceStatus(), credits: CREDITS,
});
export const EATING_ROUTES: BodyRoutes = [
  [/^\/food$/, ["GET"], (_m, c) => c.send(200, screen(dayOf(c.url.searchParams.get("day")) ?? localDay()))],
  [/^\/food\/find$/, ["GET"], (_m, c) => {
    const q = (c.url.searchParams.get("q") ?? "").slice(0, 120);
    c.send(200, { foods: searchFoods(q, { limit: 25 }).map(x => ({ ref: x.ref, name: x.name, short: shortName(x.name), brand: x.brand, kind: x.kind, basis: x.basis, per100: x.per100 })) });
  }],
  [/^\/food\/portions$/, ["GET"], (_m, c) => {
    const ref = c.url.searchParams.get("ref") ?? "", food = candidate(ref);
    if (!food) throw new Error("That food is no longer here.");
    c.send(200, portions(food));
  }],
  [/^\/food\/barcode\/(\d{8,14})$/, ["GET"], async (m, c) => {
    const r = await lookupBarcode(m[1]);
    if (!r.found) { c.send(200, r); return; }
    const food = r.food ? candidate(r.food) : null;
    c.send(200, { ...r, choose: food ? portions(food) : { ref: null, name: r.product.name, short: r.product.name, brand: r.product.brand, kind: "his", source: "openfoodfacts", basis: r.product.basis, unit: r.product.basis === "ml" ? "mL" : "g", per100: r.product.per100,
      portions: r.product.serve_g ? [{ label: `1 serve (${r.product.serve_g} ${r.product.basis === "ml" ? "mL" : "g"})`, amount: r.product.serve_g }] : [], items: [] } });
  }],
  [/^\/food\/entries$/, ["POST"], async (_m, c) => {
    const d = only(await c.read(), ["ref", "barcode", "amount", "portion", "meal", "day", "how", "words"]);
    const how = d.how === "scanned" ? "scanned" : "typed";
    const amount = num(d.amount, "the amount");
    if (!d.ref && !d.barcode) throw new Error("Choose a food.");
    const ref = typeof d.ref === "string" ? d.ref : undefined, barcode = typeof d.barcode === "string" ? d.barcode : undefined;
    const food = ref ? candidate(ref) : null;
    if (ref && !food) throw new Error("That food is no longer here.");
    const scanned = !food && barcode ? await lookupBarcode(barcode) : null;
    if (scanned && !scanned.found) throw new Error(scanned.words);
    const unitMl = food ? food.basis === "ml" : scanned?.found ? scanned.product.basis === "ml" : false;
    const name = food ? shortName(food.name) : scanned?.found ? scanned.product.name : "";
    const words = typeof d.words === "string" && d.words.trim() ? d.words.trim().slice(0, 200) : name;
    const out = await resolveItem({ words: words || "food", food_ref: ref, barcode,
      ...(food?.basis === "meal" ? { count: amount ?? 1 } : amount === undefined ? {} : unitMl ? { ml: amount } : { grams: amount }) }, { how });
    if (out.status !== "ready") throw new Error(out.question);
    if (typeof d.portion === "string" && d.portion.trim()) for (const x of out.drafts) if (food?.basis !== "meal") x.portion = d.portion.trim().slice(0, 60);
    keepScanned(out);
    const saved: Entry[] = saveDrafts(out.drafts, { day: dayOf(typeof d.day === "string" ? d.day : null), meal: mealOf(d.meal) });
    c.send(200, { saved, screen: screen(saved[0].local_day) });
  }],
  [new RegExp(`^/food/entries/${E}$`), ["PATCH", "DELETE"], async (m, c) => {
    if (c.method === "DELETE") { const gone = deleteEntry(m[1]); c.send(200, { deleted: m[1], screen: screen(gone.local_day) }); return; }
    const d = only(await c.read(), ["amount", "meal", "note", "day"]);
    const e = editEntry(m[1], { amount: num(d.amount, "the amount"), meal: mealOf(d.meal), note: typeof d.note === "string" ? d.note : undefined, day: typeof d.day === "string" ? d.day : undefined });
    c.send(200, { entry: e, screen: screen(e.local_day) });
  }],
  [/^\/food\/repeat$/, ["POST"], async (_m, c) => {
    const d = only(await c.read(), ["entry", "meal", "day"]);
    if (typeof d.entry !== "string" || !/^eat_[a-f0-9]{16}$/.test(d.entry)) throw new Error("Choose an entry to have again.");
    const saved = repeatEntries({ entries: [d.entry] }, { meal: mealOf(d.meal), day: typeof d.day === "string" ? d.day : undefined });
    c.send(200, { saved, screen: screen(saved[0].local_day) });
  }],
  [/^\/food\/coffee$/, ["POST"], async (_m, c) => {
    const d = only(await c.read(), ["meal"]);
    const saved = await oneCoffee({ meal: mealOf(d.meal) });
    c.send(200, { saved, screen: screen(saved[0].local_day) });
  }],
  [/^\/food\/week$/, ["GET"], (_m, c) => c.send(200, { days: foodWeek(dayOf(c.url.searchParams.get("to")) ?? localDay(), 7) })],
  [/^\/food\/mine$/, ["GET"], (_m, c) => c.send(200, { foods: myFoods(), credits: CREDITS })],
  [new RegExp(`^/food/mine/${F}$`), ["PATCH", "DELETE"], async (m, c) => {
    if (c.method === "DELETE") { c.send(200, deleteFood(m[1])); return; }
    const d = only(await c.read(), ["name", "brand", "serve_g", "serve_name", "per_100g"]);
    c.send(200, { food: editFood(m[1], d as never) });
  }],
  [new RegExp(`^/food/mine/${F}/merge$`), ["POST"], async (m, c) => {
    const d = only(await c.read(), ["into"]);
    if (typeof d.into !== "string") throw new Error("Choose the food to keep.");
    c.send(200, { food: mergeFoods(m[1], d.into) });
  }],
  [/^\/food\/targets$/, ["GET", "PUT"], async (_m, c) => {
    if (c.method === "GET") { c.send(200, { targets: targets() }); return; }
    c.send(200, { targets: setTargets(await c.read() as never) });
  }],
];

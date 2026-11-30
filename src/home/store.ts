import { db, nowIso } from "../store/db.js";
import { audit } from "../store/log.js";
import { localDay } from "../time.js";
import { change, type Food, type PantryChange } from "./shape.js";

const key = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");
const put = (food: Food) => db.prepare("INSERT INTO home_food(key,body) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET body=excluded.body").run(key(food.name), JSON.stringify(food));
export function homeTransaction<T>(fn: () => T): T {
  db.exec("SAVEPOINT home_change");
  try { const result = fn(); db.exec("RELEASE home_change"); return result; }
  catch (error) { db.exec("ROLLBACK TO home_change; RELEASE home_change"); throw error; }
}
function numeric(amount: string) {
  const match = /^(\d+(?:\.\d+)?)\s*(.*)$/.exec(amount);
  return match ? { n: Number(match[1]), unit: match[2].toLowerCase() } : null;
}
function sum(a: string, b: string, subtract = false) {
  const x = numeric(a), y = numeric(b);
  if (x && y && x.unit === y.unit) {
    const n = Math.max(0, Number((x.n + (subtract ? -y.n : y.n)).toFixed(6)));
    return n === 0 ? "0" : `${n}${x.unit ? ` ${x.unit}` : ""}`;
  }
  if (subtract) throw new Error("For amounts in words, set the amount left instead of subtracting.");
  return a === "0" ? b : `${a} + ${b}`;
}
export function pantry(day = localDay(), persist = true): Food[] {
  return homeTransaction(() => {
    const foods = (db.prepare("SELECT body FROM home_food ORDER BY key").all() as { body: string }[]).map(r => JSON.parse(r.body) as Food);
    for (const food of foods) {
      const arrived = food.coming.filter(c => c.day <= day);
      if (!arrived.length) continue;
      for (const part of arrived) food.amount = sum(food.amount, part.amount);
      food.coming = food.coming.filter(c => c.day > day); food.low = false; food.changed = nowIso(); food.source = "order";
      if (persist) { put(food); audit("system", "home.arrived", food.name, { orders: arrived.map(c => c.order) }); }
    }
    return foods;
  });
}
export function changePantry(input: PantryChange[]): Food[] {
  const changes = input.map(c => change.parse(c));
  return homeTransaction(() => {
    const foods = pantry();
    for (const c of changes) {
      let food = foods.find(f => key(f.name) === key(c.name));
      if (!food) { food = { name: c.name, place: c.place ?? "other", amount: "0", low: false, keep: "", source: c.source, changed: nowIso(), coming: [] }; foods.push(food); }
      if (["set", "add", "use"].includes(c.action) && !c.amount) throw new Error("Give the amount for this change.");
      if (c.action === "staple" && c.keep === undefined) throw new Error("Give the amount to keep. Use an empty amount only to remove the staple mark.");
      if (c.action === "set") food.amount = c.amount!;
      if (c.action === "add") food.amount = sum(food.amount, c.amount!);
      if (c.action === "use") food.amount = sum(food.amount, c.amount!, true);
      if (numeric(food.amount)?.n === 0) food.amount = "0";
      if (c.action === "add" || c.action === "set") food.low = food.amount === "0";
      if (c.action === "gone") { food.amount = "0"; food.low = true; }
      if (c.clearComing) food.coming = [];
      if (c.action === "low") food.low = c.low ?? true;
      if (c.action === "staple") food.keep = c.keep ?? "";
      if (c.place) food.place = c.place;
      if (c.low !== undefined) food.low = c.low;
      food.source = c.source; food.changed = nowIso(); put(food);
    }
    audit("brain", "home.changed", null, { changes }); return pantry();
  });
}
export function short(food: Food, amount = food.keep) {
  if (food.amount === "0" || food.low) return true;
  const have = numeric(food.amount), need = numeric(amount);
  return !!have && !!need && have.unit === need.unit && have.n < need.n;
}
export function lookPantry(ingredients: { name: string; amount?: string }[] = [], persist = true) {
  const foods = pantry(localDay(), persist);
  const covered: string[] = [], shortNames: string[] = [], missing: string[] = [], checkAmounts: string[] = [];
  for (const ingredient of ingredients) {
    const food = foods.find(f => key(f.name) === key(ingredient.name));
    if (!food || food.amount === "0") missing.push(ingredient.name);
    else if (short(food, ingredient.amount ?? "")) shortNames.push(ingredient.name);
    else if (ingredient.amount && key(food.amount) !== key(ingredient.amount) && (!numeric(food.amount) || !numeric(ingredient.amount) || numeric(food.amount)!.unit !== numeric(ingredient.amount)!.unit)) checkAmounts.push(ingredient.name);
    else covered.push(ingredient.name);
  }
  return { foods, low: foods.filter(f => f.low || f.amount === "0"), staplesShort: foods.filter(f => f.keep && short(f)), covered, short: shortNames, missing, checkAmounts,
    note: "Names match without letter case. Amounts compare only when both are numbers in the same unit; amounts in words need your judgement. Coming food is kept apart until its day." };
}
export function comingOrder(order: string, lines: { name: string; amount: string; place?: Food["place"] }[], day: string) {
  for (const line of lines) {
    let food = pantry().find(f => key(f.name) === key(line.name));
    if (!food) { changePantry([{ name: line.name, action: "set", amount: "0", place: line.place ?? "other", source: "order" }]); food = pantry().find(f => key(f.name) === key(line.name))!; }
    food.coming.push({ order, amount: line.amount, day }); food.source = "order"; food.changed = nowIso(); put(food);
  }
}
